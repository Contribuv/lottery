#!/usr/bin/env node
'use strict';

// 抽奖活动 - 服务入口

const fs = require('fs');
const crypto = require('crypto');
const cfg = require('./config');
const { openDb, getConfig } = require('./db');
const { FnosStore } = require('./fnos-certs');
const { ProxyLog } = require('./proxy-log');
const { startProxy } = require('./proxy');
const { createApp } = require('./app');
const { startCountdownTimer, cleanupOrphanUploads } = require('./services');

function log(msg) {
  console.log(`[${new Date().toISOString()}] [haodong] ${msg}`);
}

async function main() {
  log(`抽奖活动 v${cfg.VERSION} 启动中（Node ${process.version}，${cfg.IS_FNOS ? '飞牛 fnOS' : '开发模式'}）`);

  if (cfg.HTTPS_PORT === cfg.HTTP_PORT) {
    log(`启动失败：默认反向代理 HTTPS 端口与主服务 HTTP 端口不能相同（当前均为 ${cfg.HTTPS_PORT}），请修改端口配置后重试`);
    process.exit(1);
  }

  const db = openDb(cfg.DB_PATH);
  try {
    const cleaned = cleanupOrphanUploads(db, cfg);
    if (cleaned > 0) log(`已清理 ${cleaned} 个未被引用的过期奖品图片`);
  } catch (_) {}
  const certStore = new FnosStore(cfg.FNOS_CERT_INDEX, cfg.FNOS_SSL_DIR);
  const proxyLog = new ProxyLog(200);
  const internalToken = crypto.randomBytes(24).toString('hex');
  const handler = createApp({ db, cfg, logger: log, internalToken, proxyLog });

  let proxy;
  try {
    proxy = await startProxy({
      cfg,
      appHandler: handler,
      internalToken,
      logger: log,
      proxyLog,
      certStore,
      getProxySettings: () => getConfig(db, cfg),
    });
  } catch (err) {
    const label = err && err.label ? `${err.label} ` : '';
    const port = err && err.port !== undefined && err.port !== null && err.port !== '' ? String(err.port) : '';
    const target = port && port.startsWith('/')
      ? `${label}${port}`
      : `${label}端口${port ? ` ${port}` : ''}`.trim();
    if (err && err.code === 'EADDRINUSE') {
      log(`启动失败：${target} 已被占用，请停止占用该端口的程序或在应用设置中更换端口后重试（${err.message}）`);
    } else if (err && err.code === 'EACCES') {
      log(`启动失败：${target} 无权限监听（1024 以下端口需要 root 权限），请改用 1024-65535 之间的端口（${err.message}）`);
    } else {
      log(`启动失败：${(err && err.message) || err}`);
    }
    try { db.close(); } catch (_) {}
    process.exit(1);
  }

  const timer = startCountdownTimer(db, log);

  try {
    fs.writeFileSync(cfg.PID_FILE, String(process.pid));
  } catch (_) {}

  const conf = getConfig(db, cfg);
  log(`启动完成：主服务 HTTP ${cfg.HTTP_PORT} / 默认反向代理 HTTPS ${cfg.HTTPS_PORT}${cfg.GATEWAY_SOCKET ? ` / 统一网关 ${cfg.GATEWAY_SOCKET}` : ''}`);
  if (conf.proxy_enabled) {
    log(`内置反向代理：已启用（端口 ${conf.proxy_port || cfg.HTTPS_PORT}，证书域名 ${conf.proxy_cert_domain || '未选择'}）`);
  } else {
    log('内置反向代理：未启用（可在总后台「反向代理」中开启，重启应用后生效）');
  }
  log(`数据目录：${cfg.DATA_DIR}`);
  log(`数据库：${cfg.DB_PATH}`);
  if (cfg.DEV) {
    log(`总后台调试地址：http://127.0.0.1:${cfg.HTTP_PORT}${cfg.GATEWAY_PREFIX}/admin/`);
    log(`商户后台：http://127.0.0.1:${cfg.HTTP_PORT}/m/  参与首页：http://127.0.0.1:${cfg.HTTP_PORT}/`);
  }

  let stopping = false;
  function shutdown(sig) {
    if (stopping) return;
    stopping = true;
    log(`收到 ${sig}，正在停止…`);
    try { clearInterval(timer); } catch (_) {}
    try { proxy.stop(); } catch (_) {}
    try { db.close(); } catch (_) {}
    try { fs.rmSync(cfg.PID_FILE, { force: true }); } catch (_) {}
    setTimeout(() => process.exit(0), 200);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('uncaughtException', (err) => {
    log(`未捕获异常：${(err && err.stack) || err}`);
  });
  process.on('unhandledRejection', (err) => {
    log(`未处理的 Promise 拒绝：${(err && err.stack) || err}`);
  });
}

main().catch((err) => {
  log(`致命错误：${(err && err.stack) || err}`);
  process.exit(1);
});
