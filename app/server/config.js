'use strict';

// 抽奖活动 - 运行配置
// 既支持飞牛 fnOS 安装后的运行环境，也支持本地开发环境。

const path = require('path');
const fs = require('fs');

const APP_DIR = path.resolve(__dirname, '..'); // 应用目录（含 server/、web/、ui/）
const WEB_DIR = path.join(APP_DIR, 'web');
const VERSION = '1.0.0';
const APP_NAME = 'com.haozi.lottery';
const GATEWAY_PREFIX = '/app/com-haozi-lottery';

function boolEnv(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  return !(v === '0' || v === 'false' || v === 'off');
}

// 严格解析端口：仅接受 1024-65535 的纯数字（拒绝空值、前导零、小数与越界值）
function parsePort(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  if (!/^[0-9]{1,5}$/.test(s)) return null;
  if (s.length > 1 && s[0] === '0') return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : null;
}

// 端口优先级：环境变量 NIU_*（生命周期脚本校验后导出）> wizard_*（向导变量）> 默认值
function portEnv(primary, secondary, def) {
  const a = parsePort(process.env[primary]);
  if (a !== null) return a;
  const b = parsePort(process.env[secondary]);
  if (b !== null) return b;
  return def;
}

const isFnos = !!process.env.TRIM_APPDEST || !!process.env.TRIM_PKGVAR;

// 数据目录优先级：生命周期脚本指定的 NIU_DATA_DIR（共享数据目录）> TRIM_PKGVAR > 本地开发目录
const DATA_DIR = process.env.NIU_DATA_DIR || process.env.TRIM_PKGVAR || path.resolve(APP_DIR, '..', '..', '..', '.dev-data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// 上传文件目录：奖品图片等（按子目录分类）
const UPLOAD_DIR = process.env.NIU_UPLOAD_DIR || path.join(DATA_DIR, 'uploads');
const PRIZE_UPLOAD_DIR = path.join(UPLOAD_DIR, 'prizes');
fs.mkdirSync(PRIZE_UPLOAD_DIR, { recursive: true });

const DEV = boolEnv('NIU_DEV', !isFnos);

// 飞牛证书登记文件与证书目录：FNOS_* 优先，兼容旧 NIU_FNOS_* 与 cfg 字段
const FNOS_CERT_INDEX =
  process.env.FNOS_CERT_CONF ||
  process.env.NIU_FNOS_CERT_INDEX ||
  '/usr/trim/etc/network_cert_all.conf';
const FNOS_SSL_DIR =
  process.env.FNOS_SSL_DIR ||
  process.env.NIU_FNOS_SSL_DIR ||
  '/usr/trim/var/trim_connect/ssls';

const cfg = {
  APP_NAME,
  VERSION,
  APP_DIR,
  WEB_DIR,
  GATEWAY_PREFIX,
  IS_FNOS: isFnos,
  DEV,
  // 开发模式下模拟飞牛统一网关的管理员身份（生产环境必须为 false）
  DEV_ADMIN: boolEnv('NIU_DEV_ADMIN', !isFnos),
  // 开发模式下短信验证码直接返回（生产环境必须为 false）
  SMS_DEBUG: boolEnv('NIU_SMS_DEBUG', !isFnos),
  DATA_DIR,
  UPLOAD_DIR,
  PRIZE_UPLOAD_DIR,
  DB_PATH: process.env.NIU_DB || path.join(DATA_DIR, 'huodong.db'),
  // 主服务 HTTP 端口（始终监听并直接提供页面/API）
  HTTP_PORT: portEnv('NIU_HTTP_PORT', 'wizard_http_port', 16689),
  // 默认反向代理 HTTPS 端口（内置反向代理未配置端口时使用）
  HTTPS_PORT: portEnv('NIU_HTTPS_PORT', 'wizard_https_port', 16688),
  // 飞牛统一网关 Unix Socket（开发环境为空，不启用）
  // 兼容生命周期脚本导出的 GATEWAY_SOCKET、SOCKET_PATH 与绝对路径形式的 UNIX_SOCKET
  GATEWAY_SOCKET:
    process.env.SOCKET_PATH ||
    process.env.GATEWAY_SOCKET ||
    process.env.NIU_GATEWAY_SOCKET ||
    (process.env.UNIX_SOCKET && path.isAbsolute(process.env.UNIX_SOCKET) ? process.env.UNIX_SOCKET : '') ||
    '',
  // 总后台里配置的前台访问地址（用于生成参与链接）；安装向导传入的初始值
  WIZARD_SITE_URL: (process.env.wizard_site_url || '').trim(),
  // 飞牛系统证书登记文件与证书目录
  FNOS_CERT_INDEX,
  FNOS_SSL_DIR,
  LISTEN_HOST: process.env.NIU_LISTEN_HOST || '0.0.0.0',
  PID_FILE: process.env.NIU_PID_FILE || path.join(DATA_DIR, 'server.pid'),
};

module.exports = cfg;
