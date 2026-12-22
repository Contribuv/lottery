'use strict';

// 飞牛系统证书读取（对齐 OSS internal/fnos/cert.go）
//
// 从飞牛「系统设置 > 证书管理」登记的 network_cert_all.conf 解析证书条目，
// 支持按域名或 SAN 选择、过期/不可读状态说明与最新时间戳副本回退。

const fs = require('fs');
const path = require('path');
const tls = require('tls');
const crypto = require('crypto');

const DEFAULT_CERT_CONF = '/usr/trim/etc/network_cert_all.conf';
const DEFAULT_SSL_DIR = '/usr/trim/var/trim_connect/ssls';

const PERMISSION_HINT =
  '应用无权读取证书私钥：请确认安装包的 config/privilege 包含 join-groups 的 www-data，重新安装或重启应用后生效。';

function envValue(...names) {
  for (const name of names) {
    const v = process.env[name];
    if (v !== undefined && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

function safeDomain(domain) {
  const d = String(domain || '');
  return d !== '' && !/[/\\]/.test(d) && !d.includes('..');
}

function normalizeEntry(raw) {
  const e = raw && typeof raw === 'object' ? raw : {};
  const validTo = Number(e.validTo);
  return {
    domain: typeof e.domain === 'string' ? e.domain.trim() : '',
    san: Array.isArray(e.san) ? e.san.map((x) => String(x || '').trim()).filter(Boolean) : [],
    certificate: typeof e.certificate === 'string' ? e.certificate : '',
    fullchain: typeof e.fullchain === 'string' ? e.fullchain : '',
    privateKey: typeof e.privateKey === 'string' ? e.privateKey : '',
    validTo: Number.isFinite(validTo) ? validTo : 0,
    used: !!e.used,
  };
}

function certChainDer(pem) {
  const out = [];
  const re = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
  let m;
  while ((m = re.exec(String(pem || '')))) {
    try {
      const x509 = new crypto.X509Certificate(m[0]);
      out.push(Buffer.from(x509.raw));
    } catch (_) {
      out.push(Buffer.from(m[0], 'utf8'));
    }
  }
  return out;
}

function certError(err, filePath) {
  const code = err && err.code;
  const msg = String((err && err.message) || err || '读取失败');
  if (code === 'EACCES' || code === 'EPERM' || /permission/i.test(msg)) {
    return new Error(PERMISSION_HINT);
  }
  const file = filePath || (err && err.path) || '';
  if (file) return new Error(`无法读取证书文件 ${file}：${code || msg}`);
  return new Error(`证书无法加载：${msg}`);
}

class FnosStore {
  constructor(confPath, sslDir) {
    this.confPath = confPath || DEFAULT_CERT_CONF;
    this.sslDir = sslDir || DEFAULT_SSL_DIR;
  }

  load() {
    if (!this.confPath) throw new Error('未配置飞牛证书目录');
    let data;
    try {
      data = fs.readFileSync(this.confPath, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw new Error('未找到飞牛证书配置，请先在飞牛系统设置「证书管理」中添加证书');
      }
      if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
        throw new Error(PERMISSION_HINT);
      }
      throw new Error(`无法读取飞牛证书配置：${(err && err.message) || err}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch (err) {
      throw new Error(`飞牛证书配置格式异常：${(err && err.message) || err}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error('飞牛证书配置格式异常：顶层应为数组');
    }
    return parsed.filter((x) => x && typeof x === 'object').map(normalizeEntry);
  }

  // 尝试读取并校验一对 PEM，失败时抛出带文件路径的映射错误
  readPair(certPath, keyPath) {
    let cert;
    try {
      cert = fs.readFileSync(certPath, 'utf8');
    } catch (err) {
      throw certError(err, certPath);
    }
    let key;
    try {
      key = fs.readFileSync(keyPath, 'utf8');
    } catch (err) {
      throw certError(err, keyPath);
    }
    try {
      tls.createSecureContext({ cert, key, minVersion: 'TLSv1.2' });
    } catch (err) {
      throw new Error(`证书无法加载：${(err && err.message) || err}`);
    }
    return { cert, key, chain: certChainDer(cert), certPath, keyPath };
  }

  resolveEntry(entry) {
    const domain = entry.domain;
    let certPath = entry.fullchain || entry.certificate || '';
    const keyPath = entry.privateKey || '';
    if (certPath && keyPath) {
      try {
        return this.readPair(certPath, keyPath);
      } catch (_) {
        // 登记路径可能已过期，下面继续扫描最新时间戳目录
      }
    }

    // 飞牛续期后会写入新的时间戳目录，登记里的旧路径可能已失效。
    // 仅在域名安全且私钥文件名合法时倒序扫描，取最新可读的一对。
    const keyName = keyPath ? path.posix.basename(String(keyPath).replace(/\\/g, '/')) : '';
    if (safeDomain(domain) && keyName && keyName !== '.' && keyName !== '..') {
      const domainDir = path.join(this.sslDir, domain);
      let children = [];
      try {
        children = fs.readdirSync(domainDir, { withFileTypes: true });
      } catch (_) {
        children = [];
      }
      const stamps = [];
      for (const child of children) {
        if (!child.isDirectory()) continue;
        if (!/^[1-9][0-9]*$/.test(child.name)) continue;
        const n = Number(child.name);
        if (Number.isSafeInteger(n) && n > 0) stamps.push(n);
      }
      stamps.sort((a, b) => b - a);
      for (const stamp of stamps) {
        const dir = path.join(domainDir, String(stamp));
        const candCert = path.join(dir, 'fullchain.crt');
        const candKey = path.join(dir, keyName);
        try {
          return this.readPair(candCert, candKey);
        } catch (_) {
          // 继续尝试下一个较旧的时间戳目录
        }
      }
    }

    if (certPath && keyPath) {
      // 再次读取以保留最准确的文件错误原因（权限、非法 PEM 等）
      return this.readPair(certPath, keyPath);
    }
    throw new Error(
      `证书文件不存在或不可读，请在飞牛系统设置「证书管理」中对 ${domain} 重新应用证书`
    );
  }

  // 返回全部登记证书（含过期与不可读项），used 优先、域名升序
  list() {
    const entries = this.load();
    const now = Date.now();
    const infos = entries.map((e) => {
      let err = null;
      try {
        this.resolveEntry(e);
      } catch (ex) {
        err = ex;
      }
      const info = {
        domain: e.domain,
        sans: e.san.slice(),
        expiresAt: e.validTo,
        expired: e.validTo > 0 && now > e.validTo,
        used: e.used,
        readable: !err,
      };
      if (err) info.error = err.message || String(err);
      return info;
    });
    infos.sort((a, b) => {
      if (a.used !== b.used) return a.used ? -1 : 1;
      return a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0;
    });
    return infos;
  }

  resolve(domain) {
    const d = String(domain || '').trim();
    if (!d) throw new Error('请选择要使用的飞牛证书');
    const entries = this.load();
    let found = null;
    for (const e of entries) {
      if (e.domain === d) {
        found = e;
        break;
      }
      if (e.san.includes(d)) {
        found = e;
        break;
      }
    }
    if (!found) {
      throw new Error(`未找到域名 ${d} 的证书，请先在飞牛系统设置「证书管理」中添加`);
    }
    return this.resolveEntry(found);
  }

  // 返回可直接用于 TLS 的 PEM 对与证书链 DER（用于热重载比较）
  certificate(domain) {
    return this.resolve(domain);
  }
}

function defaultStore() {
  const conf = envValue('FNOS_CERT_CONF', 'NIU_FNOS_CERT_INDEX') || DEFAULT_CERT_CONF;
  const ssl = envValue('FNOS_SSL_DIR', 'NIU_FNOS_SSL_DIR') || DEFAULT_SSL_DIR;
  return new FnosStore(conf, ssl);
}

module.exports = {
  FnosStore,
  defaultStore,
  safeDomain,
  certChainDer,
  DEFAULT_CERT_CONF,
  DEFAULT_SSL_DIR,
  PERMISSION_HINT,
};
