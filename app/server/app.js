'use strict';

// 内部源站：页面路由、静态资源、API 路由
// 仅接受来自内置反向代理（带内部密钥）的请求

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { promisify } = require('util');
const { HttpError, makeRouter, sendJson, clientIp } = require('./util');
const gzipAsync = promisify(zlib.gzip);
const brotliAsync = promisify(zlib.brotliCompress);

// 静态与页面文本资源启用压缩与 ETag 协商缓存（按文件 mtime+size 自动失效）
function isCompressibleType(contentType) {
  const ct = String(contentType || '').toLowerCase();
  return ct.startsWith('text/') || ct.startsWith('application/javascript') || ct.startsWith('application/json') || ct.startsWith('image/svg+xml');
}

function encodingAllowed(header, name) {
  const re = new RegExp(`(?:^|,)\\s*${name}\\s*(?:;\\s*q\\s*=\\s*([0-9.]+))?\\s*(?=,|$)`);
  const m = header.match(re);
  if (m) return m[1] === undefined || Number(m[1]) > 0;
  const star = header.match(/(?:^|,)\s*\*\s*(?:;\s*q\s*=\s*([0-9.]+))?\s*(?=,|$)/);
  return !!star && (star[1] === undefined || Number(star[1]) > 0);
}

function pickEncoding(req) {
  const h = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (!h) return 'identity';
  if (encodingAllowed(h, 'br')) return 'br';
  if (encodingAllowed(h, 'gzip')) return 'gzip';
  return 'identity';
}

function etagMatches(header, etag) {
  if (!header) return false;
  const target = String(etag).replace(/^W\//, '');
  for (const part of String(header).split(',')) {
    const t = part.trim();
    if (!t) continue;
    if (t === '*') return true;
    if (t.replace(/^W\//, '') === target) return true;
  }
  return false;
}
const joinRoutes = require('./routes/join');
const merchantRoutes = require('./routes/merchant');
const adminRoutes = require('./routes/admin');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const STATIC_FOLDERS = new Set(['shared', 'home', 'join', 'merchant', 'screen', 'admin', 'vendor']);
const STATIC_EXT = new Set(Object.keys(MIME));

function htmlEscape(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function errorPage(title, message) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlEscape(title)}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f3ee;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#2b2118}main{max-width:520px;padding:32px 24px;text-align:center}h1{font-size:22px;margin:0 0 12px}p{color:#7a6a5c;line-height:1.7;margin:0}</style></head>
<body><main><h1>${htmlEscape(title)}</h1><p>${htmlEscape(message)}</p></main></body></html>`;
}

function createApp({ db, cfg, logger, internalToken, proxyLog }) {
  const log = logger || (() => {});
  const router = makeRouter();
  joinRoutes.register(router, { db, cfg });
  merchantRoutes.register(router, { db, cfg });
  adminRoutes.register(router, { db, cfg, proxyLog });

  const webDir = path.resolve(cfg.WEB_DIR);

  // 静态/页面文件缓存：文件内容、ETag、gzip/br 压缩结果（每个文件只压缩一次）
  const assetCache = new Map();

  async function loadAsset(filePath, stat) {
    const version = `${stat.mtimeMs}:${stat.size}`;
    let entry = assetCache.get(filePath);
    if (!entry || entry.version !== version) {
      entry = { version, ready: null, buf: null, etag: '', gzip: null, gzipTask: null, br: null, brTask: null };
      assetCache.set(filePath, entry);
    }
    if (!entry.ready) {
      entry.ready = fsp.readFile(filePath).then((buf) => {
        entry.buf = buf;
        entry.etag = `W/"${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 24)}"`;
      }, (err) => {
        entry.ready = null;
        throw err;
      });
    }
    await entry.ready;
    return entry;
  }

  async function compressedAsset(entry, enc) {
    if (enc === 'br') {
      if (entry.br) return entry.br;
      if (!entry.brTask) {
        entry.brTask = brotliAsync(entry.buf, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.buf.length,
          },
        }).then((out) => {
          entry.br = out;
          entry.brTask = null;
          return out;
        }, (err) => {
          entry.brTask = null;
          throw err;
        });
      }
      return entry.brTask;
    }
    if (entry.gzip) return entry.gzip;
    if (!entry.gzipTask) {
      entry.gzipTask = gzipAsync(entry.buf, { level: 6 }).then((out) => {
        entry.gzip = out;
        entry.gzipTask = null;
        return out;
      }, (err) => {
        entry.gzipTask = null;
        throw err;
      });
    }
    return entry.gzipTask;
  }

  async function serveFile(req, res, fileRel, contentType, cacheControl, extraHeaders) {
    const filePath = path.resolve(webDir, fileRel);
    if (!filePath.startsWith(webDir + path.sep)) throw new HttpError(404, '资源不存在');
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch (_) {
      throw new HttpError(404, '资源不存在');
    }
    if (!stat.isFile()) throw new HttpError(404, '资源不存在');
    let entry;
    try {
      entry = await loadAsset(filePath, stat);
    } catch (_) {
      throw new HttpError(404, '资源不存在');
    }
    const ct = contentType || 'application/octet-stream';
    const headers = Object.assign({
      'Content-Type': ct,
      'Cache-Control': cacheControl || 'no-cache',
      ETag: entry.etag,
    }, extraHeaders || {});
    const compressible = stat.size >= 512 && isCompressibleType(ct);
    if (compressible) headers.Vary = 'Accept-Encoding';
    if (etagMatches(req.headers['if-none-match'], entry.etag)) {
      // 协商缓存命中：不传响应体（304 不带 Content-Length）
      res.writeHead(304, headers);
      res.end();
      return;
    }
    let out = entry.buf;
    if (compressible) {
      const enc = pickEncoding(req);
      if (enc !== 'identity') {
        try {
          const compressed = await compressedAsset(entry, enc);
          if (compressed.length < out.length) {
            out = compressed;
            headers['Content-Encoding'] = enc;
          }
        } catch (_) {
          // 压缩失败时回退为原文，不影响访问
        }
      }
    }
    headers['Content-Length'] = out.length;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(out);
  }

  async function serveStatic(req, res, rel) {
    let decoded;
    try {
      decoded = decodeURIComponent(rel);
    } catch (_) {
      throw new HttpError(400, '路径格式错误');
    }
    if (!decoded || decoded.includes('\0') || decoded.includes('\\') || decoded.includes('..')) throw new HttpError(404, '资源不存在');
    if (!/^[A-Za-z0-9._\-/]+$/.test(decoded)) throw new HttpError(404, '资源不存在');
    const parts = decoded.split('/').filter(Boolean);
    if (parts.length < 2) throw new HttpError(404, '资源不存在');
    const folder = parts[0];
    if (!STATIC_FOLDERS.has(folder)) throw new HttpError(404, '资源不存在');
    const ext = path.extname(decoded).toLowerCase();
    if (!STATIC_EXT.has(ext)) throw new HttpError(404, '资源不存在');
    const folderRoot = path.join(webDir, folder);
    const filePath = path.resolve(webDir, decoded);
    if (!filePath.startsWith(folderRoot + path.sep)) throw new HttpError(404, '资源不存在');
    await serveFile(req, res, decoded, MIME[ext] || 'application/octet-stream', 'no-cache');
  }

  // 奖品图片（上传目录 uploads/prizes，白名单文件名 + 长缓存）
  async function serveUpload(req, res, rel) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '请求方法不支持');
    let name;
    try { name = decodeURIComponent(rel); } catch (_) { throw new HttpError(404, '资源不存在'); }
    if (!/^[A-Za-z0-9_-]{8,80}\.(png|jpg|jpeg|webp)$/.test(name)) throw new HttpError(404, '资源不存在');
    const base = path.join(cfg.UPLOAD_DIR, 'prizes');
    const filePath = path.resolve(base, name);
    if (!filePath.startsWith(base + path.sep)) throw new HttpError(404, '资源不存在');
    let stat;
    try { stat = await fsp.stat(filePath); } catch (_) { throw new HttpError(404, '资源不存在'); }
    if (!stat.isFile()) throw new HttpError(404, '资源不存在');
    const ext = path.extname(name).toLowerCase();
    const type = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const buf = await fsp.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(buf);
  }

  function redirect(res, location) {
    res.writeHead(302, { Location: location, 'Content-Length': 0, 'Cache-Control': 'no-store' });
    res.end();
  }

  async function dispatch(req, res) {
    const url = new URL(req.url, 'http://internal');
    req.query = Object.fromEntries(url.searchParams.entries());
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch (_) {
      throw new HttpError(400, '路径格式错误');
    }
    if (pathname.includes('\0') || pathname.includes('\\')) throw new HttpError(400, '路径格式错误');

    // 网关路径保留 /app/com-haozi-lottery 前缀，这里解析出应用内子路径
    let sub;
    if (req.niu.via === 'gateway') {
      if (pathname === cfg.GATEWAY_PREFIX) sub = '/';
      else if (pathname.startsWith(cfg.GATEWAY_PREFIX + '/')) sub = pathname.slice(cfg.GATEWAY_PREFIX.length);
      else throw new HttpError(404, '页面不存在');
    } else {
      if (pathname === '/app' || pathname.startsWith('/app/')) throw new HttpError(404, '页面不存在');
      sub = pathname;
    }
    req.subPath = sub;

    // 静态资源：两种访问通道都可使用 /static/...
    if (sub.startsWith('/static/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '请求方法不支持');
      await serveStatic(req, res, sub.slice('/static/'.length));
      return;
    }

    // 奖品图片：上传目录（管理后台通过网关访问时需带 /app/com-haozi-lottery 前缀）
    if (sub.startsWith('/uploads/prizes/')) {
      await serveUpload(req, res, sub.slice('/uploads/prizes/'.length));
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (sub === '/' || sub === '/index.html') {
        await serveFile(req, res, 'home/index.html', 'text/html; charset=utf-8');
        return;
      }
      if (sub === '/favicon.ico' || sub === '/favicon.png') {
        redirect(res, '/static/shared/favicon.png');
        return;
      }
      if (sub === '/robots.txt') {
        const body = Buffer.from('User-agent: *\nDisallow: /\n');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
        res.end(body);
        return;
      }
      if (/^\/j\/[A-Za-z0-9]{4,16}\/?$/.test(sub)) {
        await serveFile(req, res, 'join/index.html', 'text/html; charset=utf-8');
        return;
      }
      if (sub === '/m') {
        redirect(res, '/m/');
        return;
      }
      if (sub === '/m/' || sub.startsWith('/m/')) {
        await serveFile(req, res, 'merchant/index.html', 'text/html; charset=utf-8');
        return;
      }
      if (/^\/screen\/[A-Za-z0-9]{4,16}\/?$/.test(sub)) {
        await serveFile(req, res, 'screen/index.html', 'text/html; charset=utf-8');
        return;
      }
      if (sub === '/admin' || sub === '/admin/' || sub.startsWith('/admin/')) {
        if (req.niu.via !== 'gateway') throw new HttpError(404, '页面不存在');
        await serveFile(req, res, 'admin/index.html', 'text/html; charset=utf-8');
        return;
      }
    }

    // API 路由
    const matched = router.match(req.method, sub);
    if (matched) {
      if (sub.startsWith('/api/admin') && req.niu.via !== 'gateway') throw new HttpError(404, '接口不存在');
      await matched.handler(req, res, matched.params);
      return;
    }
    if (sub.startsWith('/api/')) throw new HttpError(404, '接口不存在');
    throw new HttpError(404, '页面不存在');
  }

  function handleError(req, res, err) {
    if (res.headersSent || res.writableEnded) {
      try { res.destroy(); } catch (_) {}
      return;
    }
    const sub = req.subPath || '';
    const isApi = sub.startsWith('/api/');
    if (err instanceof HttpError) {
      if (!isApi && (req.method === 'GET' || req.method === 'HEAD')) {
        const title = err.status === 404 ? '页面不存在' : err.status === 403 ? '无权访问' : '请求无法完成';
        const html = errorPage(title, err.message);
        res.writeHead(err.status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : html);
        return;
      }
      sendJson(res, err.status, Object.assign({ ok: false, error: err.message }, err.extra || {}));
      return;
    }
    log(`请求处理失败 ${req.method} ${req.url}: ${(err && err.stack) || err}`);
    sendJson(res, 500, { ok: false, error: '服务器内部错误，请稍后重试' });
  }

  function handler(req, res) {
    if (req.headers['x-niu-proxy-key'] !== internalToken) {
      sendJson(res, 403, { ok: false, error: 'Forbidden' });
      return;
    }
    req.niu = {
      via: req.headers['x-niu-via'] === 'gateway' ? 'gateway' : 'tcp',
      proto: req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http',
      ip: clientIp(req),
    };
    dispatch(req, res).catch((err) => handleError(req, res, err));
  }

  return handler;
}

module.exports = { createApp };
