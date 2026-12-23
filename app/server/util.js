'use strict';

// 通用工具：HTTP 响应、路由、请求体、校验、CSV、限流

const crypto = require('crypto');

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message || '请求失败');
    this.status = status || 500;
    this.extra = extra || null;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function clampInt(v, min, max, def) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

// 读取正整数环境变量（NIU_* 调优项），未设置或非法时回退默认值
function envPositiveInt(name, def) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const s = String(raw).trim();
  if (!/^[0-9]{1,9}$/.test(s)) return def;
  const n = Number(s);
  return n > 0 ? n : def;
}

function str(v, maxLen) {
  if (v === undefined || v === null) return '';
  let s = String(v);
  // 去掉控制字符（保留换行由调用方决定）
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return maxLen ? s.slice(0, maxLen) : s;
}

function oneLine(v, maxLen) {
  return str(v, maxLen).replace(/\s+/g, ' ').trim();
}

function isPhone(v) {
  return /^1[3-9]\d{9}$/.test(String(v || ''));
}

function normalizePhone(v) {
  return String(v || '').replace(/[\s-]/g, '');
}

function sha256hex(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function randomCode(len = 8) {
  // 去除易混淆字符
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[buf[i] % alphabet.length];
  return out;
}

function randomDigits(len) {
  let out = '';
  const buf = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += String(buf[i] % 10);
  return out;
}

function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of String(h).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch (_) {
      out[k] = v;
    }
  }
  return out;
}

function serializeCookie(name, value, opts = {}) {
  let c = `${name}=${encodeURIComponent(value)}`;
  c += `; Path=${opts.path || '/'}`;
  if (opts.maxAge !== undefined) c += `; Max-Age=${Math.floor(opts.maxAge)}`;
  if (opts.httpOnly !== false) c += '; HttpOnly';
  c += `; SameSite=${opts.sameSite || 'Lax'}`;
  if (opts.secure) c += '; Secure';
  return c;
}

function appendHeader(res, name, value) {
  const prev = res.getHeader(name);
  if (prev === undefined) res.setHeader(name, value);
  else res.setHeader(name, [].concat(prev).concat(value));
}

function sendJson(res, status, data, extraHeaders) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(data === undefined ? null : data), 'utf8');
  const headers = Object.assign(
    {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    },
    extraHeaders || {}
  );
  res.writeHead(status, headers);
  res.end(body);
}

function sendText(res, status, text, contentType) {
  if (res.writableEnded) return;
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType || 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendCsv(res, filename, rows) {
  const body = Buffer.from('\ufeff' + toCsv(rows), 'utf8');
  const safeName = encodeURIComponent(filename);
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': body.length,
    'Content-Disposition': `attachment; filename="export.csv"; filename*=UTF-8''${safeName}`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function csvCell(v) {
  let s = v === undefined || v === null ? '' : String(v);
  // 防 CSV 公式注入
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function toCsv(rows) {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        fail(new HttpError(413, '请求内容过大'));
        try { req.destroy(); } catch (_) {}
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (e) => fail(e));
    req.on('aborted', () => fail(new HttpError(400, '请求中断')));
  });
}

async function readJson(req, limit = 1024 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  let data;
  try {
    data = JSON.parse(buf.toString('utf8'));
  } catch (_) {
    throw new HttpError(400, '请求格式错误（需要 JSON）');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, '请求格式错误');
  }
  return data;
}

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const first = String(xff).split(',')[0].trim();
    if (first) return first.slice(0, 64);
  }
  const ra = (req.socket && req.socket.remoteAddress) || '';
  return String(ra).replace(/^::ffff:/, '').slice(0, 64);
}

// 活动时间允许范围：从应用安装时间起最长 100 年（范围由 db.getDateBounds 统一计算）
// 浏览器 datetime-local 可选择到 275760 年，前端提示与表单校验都不能替代服务端校验
function parseDateInput(v, fieldName, bounds) {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${fieldName || '时间'}格式不正确`);
  const t = d.getTime();
  if (bounds && Number.isFinite(bounds.minMs) && Number.isFinite(bounds.maxMs) && (t < bounds.minMs || t > bounds.maxMs)) {
    const p = (n) => String(n).padStart(2, '0');
    const fmt = (ms) => {
      const x = new Date(ms);
      return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`;
    };
    throw new HttpError(400, `${fieldName || '时间'}超出可选范围（${fmt(bounds.minMs)} 至 ${fmt(bounds.maxMs)}）`);
  }
  return d.toISOString();
}

function fmtLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  // 输出 YYYY-MM-DD HH:mm:ss（按运行环境本地时区）
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function maskName(name) {
  const s = String(name || '').trim();
  if (!s) return '匿名用户';
  if (s.length === 1) return s + '*';
  return s[0] + '*'.repeat(Math.min(3, s.length - 1));
}

function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 7) return s;
  return s.slice(0, 3) + '****' + s.slice(-4);
}

// 简单路由
function makeRouter() {
  const routes = [];
  function add(method, pattern, handler) {
    const keys = [];
    const src = '^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/:([A-Za-z0-9_]+)/g, (m, k) => {
      keys.push(k);
      return '([^/]+)';
    }).replace(/\*/g, '(.*)') + '$';
    routes.push({ method: method.toUpperCase(), rx: new RegExp(src), keys, handler });
  }
  function match(method, pathname) {
    const m0 = String(method || 'GET').toUpperCase();
    for (const r of routes) {
      if (r.method !== m0 && !(m0 === 'HEAD' && r.method === 'GET')) continue;
      const m = r.rx.exec(pathname);
      if (!m) continue;
      const params = {};
      r.keys.forEach((k, i) => {
        let val = m[i + 1];
        try { val = decodeURIComponent(val); } catch (_) {}
        params[k] = val;
      });
      return { handler: r.handler, params };
    }
    return null;
  }
  return {
    add,
    match,
    get: (p, h) => add('GET', p, h),
    post: (p, h) => add('POST', p, h),
    put: (p, h) => add('PUT', p, h),
    patch: (p, h) => add('PATCH', p, h),
    del: (p, h) => add('DELETE', p, h),
    delete: (p, h) => add('DELETE', p, h),
  };
}

// 固定窗口限流器（内存）
class RateLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.map = new Map();
    this.timer = setInterval(() => this.cleanup(), Math.min(windowMs, 60000));
    if (this.timer.unref) this.timer.unref();
  }
  hit(key, now = Date.now()) {
    let item = this.map.get(key);
    if (!item || item.reset <= now) {
      item = { count: 0, reset: now + this.windowMs };
      this.map.set(key, item);
    }
    item.count += 1;
    if (item.count > this.limit) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((item.reset - now) / 1000)) };
    }
    return { ok: true, remaining: this.limit - item.count };
  }
  cleanup(now = Date.now()) {
    if (this.map.size < 5000) return;
    for (const [k, v] of this.map) {
      if (v.reset <= now) this.map.delete(k);
    }
  }
}

// 启用内置反向代理时自动生成的公网访问地址（通配证书取裸域名；443 省略端口）
function proxyPublicEndpoint(domain, port) {
  const host = String(domain || '').trim().replace(/^\*\./, '');
  if (!host) return '';
  const p = Number(port) || 0;
  if (!p || p === 443) return `https://${host}`;
  return `https://${host}:${p}`;
}

// 实际生效的前台访问地址：内置反向代理关闭后，历史自动生成的代理地址不再视为有效配置
// （避免取消反向代理后参与链接、大屏链接与二维码仍指向旧代理域名）
function effectiveSiteUrl(conf, httpsPort) {
  const c = conf || {};
  const url = typeof c.site_url === 'string' ? c.site_url.trim().replace(/\/+$/, '') : '';
  if (!url) return '';
  if (c.proxy_enabled === true || c.proxy_enabled === 1 || c.proxy_enabled === '1') return url;
  const domain = typeof c.proxy_cert_domain === 'string' ? c.proxy_cert_domain.trim() : '';
  if (domain) {
    const legacy = proxyPublicEndpoint(domain, c.proxy_port || httpsPort);
    if (legacy && legacy === url) return '';
  }
  return url;
}

module.exports = {
  HttpError,
  nowIso,
  proxyPublicEndpoint,
  effectiveSiteUrl,
  clampInt,
  envPositiveInt,
  str,
  oneLine,
  isPhone,
  normalizePhone,
  sha256hex,
  randomToken,
  randomCode,
  randomDigits,
  parseCookies,
  serializeCookie,
  appendHeader,
  sendJson,
  sendText,
  sendCsv,
  toCsv,
  readBody,
  readJson,
  clientIp,
  parseDateInput,
  fmtLocal,
  maskName,
  maskPhone,
  makeRouter,
  RateLimiter,
};
