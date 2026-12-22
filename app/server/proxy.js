'use strict';

// 内置反向代理 + 主服务 HTTP 端口 + 飞牛统一网关 Unix Socket
//
//  浏览器 / 统一网关
//        │  主服务 HTTP(TCP 端口，直接提供页面/API)
//        │  可选内置反向代理 HTTPS(TCP 端口，飞牛系统证书)
//        │  飞牛统一网关(Unix Socket)
//        ▼
//  本模块（TLS 终结、安全头、转发头清洗）
//        │  HTTP 反向代理 127.0.0.1:<随机内部端口>
//        ▼
//  内部源站（app.js，仅接受带内部密钥的请求）

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { FnosStore } = require('./fnos-certs');

// 查找系统组 GID（用于把网关 Socket 属组设为 www-data，供统一网关降权进程连接）
function findGroupGid(name) {
  try {
    const lines = fs.readFileSync('/etc/group', 'utf8').split('\n');
    for (const line of lines) {
      const parts = line.split(':');
      if (parts[0] === name && parts[2]) {
        const gid = Number(parts[2]);
        if (Number.isInteger(gid) && gid >= 0) return gid;
      }
    }
  } catch (_) {}
  return -1;
}

function applyGatewaySocketPerms(sockPath) {
  try { fs.chmodSync(sockPath, 0o660); } catch (_) {}
  try {
    if (typeof process.getuid !== 'function' || process.getuid() === 0) return;
    const gid = findGroupGid(process.env.NIU_GATEWAY_GROUP || 'www-data');
    if (gid < 0) return;
    // 应用进程属于 www-data 组时，可直接把属组改为 www-data；失败则保持当前属组
    fs.chownSync(sockPath, process.getuid(), gid);
  } catch (_) {}
}

const LISTEN_BACKLOG = 4096;

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const DROP_REQUEST_HEADERS = new Set([
  'x-niu-proxy-key',
  'x-niu-via',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'x-forwarded-prefix',
  'x-real-ip',
]);

function listenAsync(server, label, port, ...args) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      if (err && typeof err === 'object') {
        try {
          if (label) err.label = label;
          if (port !== undefined && port !== null) err.port = port;
        } catch (_) {}
      }
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(...args);
  });
}

// 比较两张证书的证书链 DER，用于判断是否发生续期/替换
function sameCertificate(a, b) {
  if (!a || !b) return a === b;
  const ca = Array.isArray(a.chain) ? a.chain : [];
  const cb = Array.isArray(b.chain) ? b.chain : [];
  if (ca.length !== cb.length) return false;
  for (let i = 0; i < ca.length; i += 1) {
    const x = Buffer.isBuffer(ca[i]) ? ca[i] : Buffer.from(String(ca[i] || ''));
    const y = Buffer.isBuffer(cb[i]) ? cb[i] : Buffer.from(String(cb[i] || ''));
    if (x.length !== y.length || !x.equals(y)) return false;
  }
  if (ca.length === 0) {
    return String(a.cert || '') === String(b.cert || '') && String(a.key || '') === String(b.key || '');
  }
  return true;
}

function warnLog(logger, msg) {
  if (!logger) return;
  try {
    if (typeof logger === 'function') logger(msg);
    else if (typeof logger.warn === 'function') logger.warn(msg);
  } catch (_) {}
}

// 证书热重载器：每 30 秒轮询飞牛证书，证书变化时通过 onCert 更新 HTTPS 上下文；
// 重载失败继续使用旧证书，同一错误只记录一次事件。
class CertReloader {
  constructor(store, domain, opts = {}) {
    this.store = store;
    this.domain = String(domain || '').trim();
    const interval = Number(opts.intervalMs);
    this.intervalMs = Number.isFinite(interval) && interval > 0 ? interval : 30000;
    this.logger = opts.logger || null;
    this.onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
    this.onCert = typeof opts.onCert === 'function' ? opts.onCert : null;
    this.cert = null;
    this.lastErr = '';
    this.stopped = false;
    this.timer = null;

    // 首次加载失败直接抛错，由启动流程记录“内置反向代理启动失败”
    const initial = this.store.certificate(this.domain);
    this.cert = initial;
    this.lastErr = '';
    this._emit('ok', '证书已加载', `域名 ${this.domain}`);

    this.timer = setInterval(() => { this.checkNow(); }, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  _emit(level, message, detail) {
    if (!this.onEvent) return;
    try { this.onEvent(level, message, detail); } catch (_) {}
  }

  current() {
    return this.cert;
  }

  // 执行一次证书检查（轮询定时器与测试共用）
  checkNow() {
    if (this.stopped) return { changed: false, stopped: true };
    let next;
    try {
      next = this.store.certificate(this.domain);
    } catch (err) {
      const msg = (err && err.message) || String(err);
      warnLog(this.logger, `内置反向代理证书重载失败（${this.domain}）：${msg}`);
      const shouldReport = msg !== this.lastErr;
      this.lastErr = msg;
      if (shouldReport) this._emit('warn', '证书重载失败，继续使用旧证书', msg);
      return { changed: false, error: msg };
    }
    const changed = !sameCertificate(this.cert, next);
    const prev = this.cert;
    this.cert = next;
    this.lastErr = '';
    if (changed) {
      if (this.onCert) {
        try {
          this.onCert(next);
        } catch (err) {
          const msg = (err && err.message) || String(err);
          warnLog(this.logger, `内置反向代理应用新证书失败：${msg}`);
          this.cert = prev;
          this.lastErr = msg;
          this._emit('warn', '证书重载失败，继续使用旧证书', msg);
          return { changed: false, error: msg };
        }
      }
      this._emit('ok', '证书已热重载', `检测到新证书，域名 ${this.domain}`);
    }
    return { changed };
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

function startProxy({ cfg, appHandler, internalToken, logger, proxyLog, getProxySettings, certStore }) {
  const log = logger || (() => {});
  const store = certStore || new FnosStore(cfg.FNOS_CERT_INDEX, cfg.FNOS_SSL_DIR);
  const recordEvent = (level, message, detail) => {
    if (proxyLog && typeof proxyLog.add === 'function') {
      try { proxyLog.add(level, message, detail); } catch (_) {}
    }
  };

  const servers = [];
  let upstream = null;
  let upstreamPort = 0;
  let gatewayServer = null;
  let httpServer = null;
  let httpsServer = null;
  let reloader = null;

  // 到内部源站的连接复用池：限制并发内部连接数，请求排队复用，避免瞬时建连洪峰冲垮源站监听队列
  const upstreamAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 1000,
    maxSockets: 256,
    maxFreeSockets: 256,
    timeout: 60000,
  });

  // HTTP 解析错误 / 端口扫描噪声：不打印日志，直接安全关闭连接
  function onClientError(err, socket) {
    if (!socket || socket.destroyed) return;
    if (err && (err.code === 'ECONNRESET' || err.code === 'EPIPE' || err.code === 'ETIMEDOUT')) {
      try { socket.destroy(); } catch (_) {}
      return;
    }
    try {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      else socket.destroy();
    } catch (_) {
      try { socket.destroy(); } catch (__) {}
    }
  }

  const isGatewayPath = (url) => {
    const p = String(url || '').split('?')[0];
    return p === cfg.GATEWAY_PREFIX || p.startsWith(cfg.GATEWAY_PREFIX + '/');
  };

  // 构造转发到内部源站的请求头
  function buildForwardHeaders(req, { via, proto }) {
    const devGateway = cfg.DEV_ADMIN && via === 'tcp' && isGatewayPath(req.url);
    const effectiveGateway = via === 'gateway' || devGateway;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || v === null) continue;
      const lk = k.toLowerCase();
      if (HOP_BY_HOP.has(lk) || DROP_REQUEST_HEADERS.has(lk) || lk === 'host') continue;
      // TCP 通道不接受客户端伪造的网关头；网关通道保留网关转发的 X-Trim-*
      if (lk.startsWith('x-trim-') && !effectiveGateway) continue;
      headers[lk] = v;
    }
    if (req.headers.host) headers.host = req.headers.host;

    const remote = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress).replace(/^::ffff:/, '') : '';
    // TCP 直连时用真实对端地址，避免客户端伪造 X-Forwarded-For 绕过限流
    headers['x-forwarded-for'] = remote || String(req.headers['x-forwarded-for'] || '');
    headers['x-forwarded-proto'] = proto;
    headers['x-forwarded-host'] = req.headers.host || '';
    headers['x-forwarded-prefix'] = effectiveGateway ? cfg.GATEWAY_PREFIX : '';
    headers['x-niu-proxy-key'] = internalToken;
    headers['x-niu-via'] = effectiveGateway ? 'gateway' : 'tcp';
    if (remote) headers['x-real-ip'] = remote;

    // 开发模式：模拟飞牛统一网关管理员身份（生产环境 DEV_ADMIN=false，不会执行）
    if (devGateway) {
      headers['x-trim-userid'] = process.env.NIU_DEV_UID || '1000';
      headers['x-trim-username'] = process.env.NIU_DEV_USERNAME || 'devadmin';
      headers['x-trim-isadmin'] = process.env.NIU_DEV_ISADMIN === '0' ? 'false' : 'true';
    }
    return headers;
  }

  function applySecurityHeaders(req, opts, out) {
    out['x-content-type-options'] = 'nosniff';
    out['referrer-policy'] = 'same-origin';
    if (!out['x-frame-options']) out['x-frame-options'] = 'SAMEORIGIN';
    if (opts && opts.proto === 'https') out['strict-transport-security'] = 'max-age=31536000';
    if (opts && opts.debugHost) out['x-debug-host'] = req.headers.host || '';
    return out;
  }

  function forward(req, res, opts) {
    const headers = buildForwardHeaders(req, opts);
    const preq = http.request({
      host: '127.0.0.1',
      port: upstreamPort,
      method: req.method,
      path: req.url,
      headers,
      agent: upstreamAgent,
      setHost: false,
    });
    preq.on('response', (pres) => {
      const out = {};
      for (const [k, v] of Object.entries(pres.headers)) {
        const lk = k.toLowerCase();
        if (HOP_BY_HOP.has(lk)) continue;
        out[lk] = v;
      }
      applySecurityHeaders(req, opts, out);
      if (pres.statusMessage) res.writeHead(pres.statusCode || 502, pres.statusMessage, out);
      else res.writeHead(pres.statusCode || 502, out);
      pres.pipe(res);
      pres.on('error', () => {
        try { res.destroy(); } catch (_) {}
      });
    });
    preq.on('error', (err) => {
      log(`反向代理请求失败 ${req.method} ${req.url}: ${err.message}`);
      if (!res.headersSent) {
        const body = Buffer.from('服务暂时不可用，请稍后重试', 'utf8');
        const out = applySecurityHeaders(req, opts, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': body.length,
          'Cache-Control': 'no-store',
        });
        res.writeHead(502, out);
        res.end(body);
      } else {
        try { res.destroy(); } catch (_) {}
      }
    });
    req.on('aborted', () => {
      try { preq.destroy(); } catch (_) {}
    });
    req.pipe(preq);
  }

  // WebSocket 等 Upgrade 请求的反向代理（为后续实时功能预留）
  function forwardUpgrade(req, socket, head, opts) {
    const headers = buildForwardHeaders(req, opts);
    headers.connection = 'Upgrade';
    headers.upgrade = req.headers.upgrade || 'websocket';
    const preq = http.request({
      host: '127.0.0.1',
      port: upstreamPort,
      method: req.method,
      path: req.url,
      headers,
      agent: upstreamAgent,
      setHost: false,
    });
    preq.on('upgrade', (pres, psocket, phead) => {
      let raw = `HTTP/1.1 ${pres.statusCode} ${pres.statusMessage || 'Switching Protocols'}\r\n`;
      for (let i = 0; i < pres.rawHeaders.length; i += 2) {
        raw += `${pres.rawHeaders[i]}: ${pres.rawHeaders[i + 1]}\r\n`;
      }
      if (opts && opts.debugHost) raw += `x-debug-host: ${req.headers.host || ''}\r\n`;
      raw += '\r\n';
      try { socket.write(raw); } catch (_) {}
      if (phead && phead.length) socket.write(phead);
      if (head && head.length) psocket.write(head);
      psocket.pipe(socket);
      socket.pipe(psocket);
      const destroyBoth = () => {
        try { socket.destroy(); } catch (_) {}
        try { psocket.destroy(); } catch (_) {}
      };
      psocket.on('error', destroyBoth);
      socket.on('error', destroyBoth);
      psocket.on('close', () => { try { socket.destroy(); } catch (_) {} });
      socket.on('close', () => { try { psocket.destroy(); } catch (_) {} });
    });
    preq.on('response', (pres) => {
      try {
        let raw = `HTTP/1.1 ${pres.statusCode || 502} ${pres.statusMessage || 'Bad Gateway'}\r\nConnection: close\r\nContent-Length: 0\r\n`;
        if (opts && opts.debugHost) raw += `x-debug-host: ${req.headers.host || ''}\r\n`;
        raw += '\r\n';
        socket.write(raw);
      } catch (_) {}
      socket.destroy();
    });
    preq.on('error', () => {
      try { socket.destroy(); } catch (_) {}
    });
    preq.end();
  }

  return (async () => {
    const listening = {};

    // 任一步监听失败时关闭并清理已创建的服务器/Socket，避免残留句柄
    const cleanupFailedStart = () => {
      try { if (reloader) reloader.stop(); } catch (_) {}
      for (const srv of servers) {
        if (!srv) continue;
        try { srv.closeAllConnections && srv.closeAllConnections(); } catch (_) {}
        try { srv.close(); } catch (_) {}
      }
      try { upstreamAgent.destroy(); } catch (_) {}
      // 仅清理本次成功创建的网关 Socket，避免误删其他进程的 Socket 文件
      if (cfg.GATEWAY_SOCKET && listening.gateway) {
        try { fs.rmSync(cfg.GATEWAY_SOCKET, { force: true }); } catch (_) {}
      }
    };

    try {
      // 1) 内部源站（只监听回环地址，随机端口）
      upstream = http.createServer((req, res) => {
        appHandler(req, res);
      });
      upstream.keepAliveTimeout = 65000;
      upstream.headersTimeout = 70000;
      await listenAsync(upstream, '内部源站', null, { port: 0, host: '127.0.0.1', backlog: LISTEN_BACKLOG });
      upstreamPort = upstream.address().port;
      servers.push(upstream);
      log(`内部源站已启动：127.0.0.1:${upstreamPort}`);

      // 2) 主服务 HTTP 端口：始终监听并直接提供页面/API，不再跳转 HTTPS
      httpServer = http.createServer((req, res) => {
        forward(req, res, { via: 'tcp', proto: 'http' });
      });
      httpServer.on('upgrade', (req, socket, head) => {
        forwardUpgrade(req, socket, head, { via: 'tcp', proto: 'http' });
      });
      httpServer.on('clientError', onClientError);
      httpServer.keepAliveTimeout = 65000;
      httpServer.headersTimeout = 70000;
      await listenAsync(httpServer, 'HTTP', cfg.HTTP_PORT, { port: cfg.HTTP_PORT, host: cfg.LISTEN_HOST, backlog: LISTEN_BACKLOG });
      servers.push(httpServer);
      listening.http = `${cfg.LISTEN_HOST}:${cfg.HTTP_PORT}`;
      log(`主服务 HTTP 端口已监听：${cfg.LISTEN_HOST}:${cfg.HTTP_PORT}`);

      // 3) 飞牛统一网关 Unix Socket（总后台入口）
      if (cfg.GATEWAY_SOCKET) {
        try { fs.mkdirSync(path.dirname(cfg.GATEWAY_SOCKET), { recursive: true }); } catch (_) {}
        try { fs.rmSync(cfg.GATEWAY_SOCKET, { force: true }); } catch (_) {}
        gatewayServer = http.createServer((req, res) => forward(req, res, { via: 'gateway', proto: 'https' }));
        gatewayServer.on('upgrade', (req, socket, head) => forwardUpgrade(req, socket, head, { via: 'gateway', proto: 'https' }));
        gatewayServer.on('clientError', onClientError);
        gatewayServer.keepAliveTimeout = 65000;
        gatewayServer.headersTimeout = 70000;
        await listenAsync(gatewayServer, '统一网关', cfg.GATEWAY_SOCKET, { path: cfg.GATEWAY_SOCKET, backlog: LISTEN_BACKLOG });
        applyGatewaySocketPerms(cfg.GATEWAY_SOCKET);
        servers.push(gatewayServer);
        listening.gateway = cfg.GATEWAY_SOCKET;
        log(`飞牛统一网关 Socket 已监听：${cfg.GATEWAY_SOCKET}`);
      }
    } catch (err) {
      cleanupFailedStart();
      throw err;
    }

    // 4) 内置反向代理 HTTPS（可选，默认关闭）：支持进程内热重载，无需重启整个应用
    //    这样在飞牛 fnOS 上修改设置不会打断系统对应用主进程的监管
    function stopBuiltin() {
      if (reloader) {
        try { reloader.stop(); } catch (_) {}
        reloader = null;
      }
      if (httpsServer) {
        const idx = servers.indexOf(httpsServer);
        if (idx >= 0) servers.splice(idx, 1);
        try { httpsServer.closeAllConnections && httpsServer.closeAllConnections(); } catch (_) {}
        try { httpsServer.close(); } catch (_) {}
        httpsServer = null;
      }
      delete listening.https;
    }

    // 按当前配置重新应用内置 HTTPS 监听；返回结果供总后台提示成功或失败原因
    async function reloadBuiltin() {
      stopBuiltin();
      let settings = null;
      try {
        settings = typeof getProxySettings === 'function' ? getProxySettings() : null;
      } catch (err) {
        const msg = (err && err.message) || String(err);
        log(`读取反向代理设置失败，未启动 HTTPS 入口：${msg}`);
        recordEvent('warn', '读取反向代理设置失败，未启动 HTTPS 入口', msg);
        return { ok: false, enabled: false, error: `读取反向代理设置失败：${msg}` };
      }
      if (!settings || !settings.proxy_enabled) {
        log('内置反向代理：未启用');
        recordEvent('ok', '内置反向代理已关闭', '按新设置停止 HTTPS 监听');
        return { ok: true, enabled: false };
      }
      const port = settings.proxy_port || cfg.HTTPS_PORT;
      const domain = String(settings.proxy_cert_domain || '').trim();
      let builtinReloader = null;
      let builtinServer = null;
      try {
        if (!domain) throw new Error('请选择要使用的飞牛证书');
        try {
          builtinReloader = new CertReloader(store, domain, {
            intervalMs: 30000,
            logger: log,
            onEvent: (level, message, detail) => recordEvent(level, message, detail),
            onCert: (cert) => {
              if (builtinServer) builtinServer.setSecureContext({ key: cert.key, cert: cert.cert, minVersion: 'TLSv1.2' });
            },
          });
        } catch (err) {
          throw new Error(`加载飞牛证书失败：${(err && err.message) || err}`);
        }
        const initial = builtinReloader.current();
        builtinServer = https.createServer(
          { key: initial.key, cert: initial.cert, minVersion: 'TLSv1.2' },
          (req, res) => forward(req, res, { via: 'tcp', proto: 'https', debugHost: true })
        );
        builtinServer.on('upgrade', (req, socket, head) => forwardUpgrade(req, socket, head, { via: 'tcp', proto: 'https', debugHost: true }));
        // TLS 握手失败/扫描噪声静默处理，不记录、不中断服务
        builtinServer.on('tlsClientError', () => {});
        builtinServer.on('clientError', onClientError);
        builtinServer.keepAliveTimeout = 65000;
        builtinServer.headersTimeout = 70000;
        await listenAsync(builtinServer, '内置反向代理 HTTPS', port, { port, host: cfg.LISTEN_HOST, backlog: LISTEN_BACKLOG });
        httpsServer = builtinServer;
        reloader = builtinReloader;
        servers.push(httpsServer);
        const addrObj = httpsServer.address();
        const addr = addrObj && typeof addrObj === 'object'
          ? `${addrObj.address}:${addrObj.port}`
          : `${cfg.LISTEN_HOST}:${port}`;
        listening.https = addr;
        log(`内置反向代理 HTTPS 端口已监听：${addr}（证书域名 ${domain}）`);
        recordEvent('ok', '内置反向代理已启动', `监听 ${addr}，证书域名 ${domain}`);
        httpsServer.on('error', (err) => {
          const msg = (err && err.message) || String(err);
          log(`内置反向代理监听中断：${msg}`);
          recordEvent('err', '内置反向代理监听中断', msg);
        });
        return { ok: true, enabled: true, addr, port, domain };
      } catch (err) {
        const msg = (err && err.message) || String(err);
        const text = err && err.code === 'EADDRINUSE'
          ? `${port} 端口已被占用，请更换 HTTPS 端口后重试`
          : msg;
        log(`内置反向代理启动失败：${text}`);
        recordEvent('err', '内置反向代理启动失败', text);
        if (builtinReloader) { try { builtinReloader.stop(); } catch (_) {} }
        if (builtinServer) {
          try { builtinServer.closeAllConnections && builtinServer.closeAllConnections(); } catch (_) {}
          try { builtinServer.close(); } catch (_) {}
        }
        return { ok: false, enabled: false, error: text };
      }
    }

    // 启动时按已保存配置应用一次；失败只记录事件，不影响主服务
    await reloadBuiltin();

    for (const srv of [upstream, httpServer, gatewayServer]) {
      if (!srv) continue;
      srv.on('error', (err) => {
        log(`服务错误：${(err && err.message) || err}`);
      });
    }

    function stop() {
      try { if (reloader) reloader.stop(); } catch (_) {}
      for (const srv of servers) {
        if (!srv) continue;
        try { srv.closeAllConnections && srv.closeAllConnections(); } catch (_) {}
        try { srv.close(); } catch (_) {}
      }
      try { upstreamAgent.destroy(); } catch (_) {}
      if (cfg.GATEWAY_SOCKET && listening.gateway) {
        try { fs.rmSync(cfg.GATEWAY_SOCKET, { force: true }); } catch (_) {}
      }
    }

    return { stop, upstreamPort, listening, reloadBuiltin, get reloader() { return reloader; }, get httpsServer() { return httpsServer; } };
  })();
}

module.exports = { startProxy, CertReloader, sameCertificate };
