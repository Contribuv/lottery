'use strict';

// 短信验证码：阿里云短信（Dysmsapi 2017-05-25，ACS3-HMAC-SHA256 签名）
// 未配置/未启用时，需要短信验证的活动会提示"短信服务未配置"。

const crypto = require('crypto');
const { HttpError, nowIso, randomDigits, sha256hex, envPositiveInt } = require('./util');
const { getConfig } = require('./db');

const SMS_COOLDOWN_MS = 60 * 1000;
const SMS_DAILY_LIMIT = 10;
// 同 IP 每小时验证码上限：默认按 1000 人同出口 IP 同时参与预留余量，可通过 NIU_SMS_IP_HOURLY_LIMIT 调整
const SMS_IP_HOURLY_LIMIT = envPositiveInt('NIU_SMS_IP_HOURLY_LIMIT', 2000);
const CODE_TTL_MS = 5 * 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;

function isSmsReady(sms) {
  return !!(sms && sms.enabled && sms.accessKeyId && sms.accessKeySecret && sms.signName && sms.templateCode);
}

function percentEncode(str) {
  return encodeURIComponent(String(str)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function sha256hexBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hmacSha256Hex(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest('hex');
}

// 调用阿里云 SendSms 接口，发送验证码短信
async function aliyunSendSms(sms, phone, code) {
  const params = {
    Action: 'SendSms',
    Version: '2017-05-25',
    PhoneNumbers: phone,
    SignName: sms.signName,
    TemplateCode: sms.templateCode,
    TemplateParam: JSON.stringify({ code: String(code) }),
  };
  const canonicalQuery = Object.keys(params)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(params[k])}`)
    .join('&');

  const host = 'dysmsapi.aliyuncs.com';
  const now = new Date();
  const acsDate = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const nonce = crypto.randomUUID();
  const contentType = 'application/x-www-form-urlencoded';
  const emptyBodyHash = sha256hexBuffer(Buffer.alloc(0));

  const headers = {
    'content-type': contentType,
    host,
    'x-acs-action': params.Action,
    'x-acs-content-sha256': emptyBodyHash,
    'x-acs-date': acsDate,
    'x-acs-signature-nonce': nonce,
    'x-acs-version': params.Version,
  };
  const signedKeys = Object.keys(headers).sort();
  const canonicalHeaders = signedKeys.map((k) => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = signedKeys.join(';');
  const canonicalRequest = ['POST', '/', canonicalQuery, canonicalHeaders, signedHeaders, emptyBodyHash].join('\n');
  const stringToSign = `ACS3-HMAC-SHA256\n${sha256hexBuffer(Buffer.from(canonicalRequest, 'utf8'))}`;
  const signature = hmacSha256Hex(sms.accessKeySecret, stringToSign);
  const authorization = `ACS3-HMAC-SHA256 Credential=${sms.accessKeyId},SignedHeaders=${signedHeaders},Signature=${signature}`;

  const url = `https://${host}/?${canonicalQuery}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        'x-acs-action': params.Action,
        'x-acs-content-sha256': emptyBodyHash,
        'x-acs-date': acsDate,
        'x-acs-signature-nonce': nonce,
        'x-acs-version': params.Version,
        Authorization: authorization,
      },
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    throw new Error('无法连接阿里云短信服务，请检查 NAS 网络');
  }
  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    // ignore
  }
  if (!res.ok || !data || data.Code !== 'OK') {
    const msg = (data && (data.Message || data.Code)) || `HTTP ${res.status}`;
    throw new Error(`阿里云短信返回错误：${msg}`);
  }
  return data;
}

function logSms(db, phone, eventId, purpose, ok, message) {
  try {
    db.prepare('INSERT INTO sms_logs (phone, event_id, purpose, ok, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      String(phone || ''),
      eventId || null,
      String(purpose || ''),
      ok ? 1 : 0,
      String(message || '').slice(0, 300),
      nowIso()
    );
  } catch (_) {
    // 日志写入失败不影响主流程
  }
}

// 发送验证码：限流 + 入库 + 调用短信通道
async function issueSmsCode({ db, cfg, event, phone, ip, purpose, codeHash, table = 'sms_codes' }) {
  const conf = getConfig(db, cfg);
  const sms = conf.sms;
  const now = Date.now();
  const nowIsoStr = new Date(now).toISOString();
  const eventId = event ? Number(event.id) || 0 : 0;
  const scope = table === 'registration_codes' ? 'registration' : 'event';
  const deleteOldSql = `DELETE FROM ${table} WHERE phone = ? AND expires_at <= ? AND consumed = 0`;

  // 同手机号 60 秒冷却
  const last = db.prepare(`SELECT created_at FROM ${table} WHERE phone = ? ORDER BY id DESC LIMIT 1`).get(phone);
  if (last) {
    const elapsed = now - new Date(last.created_at).getTime();
    if (elapsed < SMS_COOLDOWN_MS) {
      const wait = Math.ceil((SMS_COOLDOWN_MS - elapsed) / 1000);
      throw new HttpError(429, `发送太频繁，请 ${wait} 秒后再试`);
    }
  }
  // 同手机号每日次数
  const dayStart = new Date(now - 24 * 3600 * 1000).toISOString();
  const daySql = scope === 'registration'
    ? `SELECT COUNT(*) AS c FROM ${table} WHERE phone = ? AND created_at > ?`
    : `SELECT COUNT(*) AS c FROM ${table} WHERE event_id = ? AND phone = ? AND created_at > ?`;
  const dayCount = (scope === 'registration'
    ? db.prepare(daySql).get(phone, dayStart)
    : db.prepare(daySql).get(eventId, phone, dayStart)).c;
  if (Number(dayCount) >= SMS_DAILY_LIMIT) throw new HttpError(429, '该手机号今日获取验证码次数已达上限');
  // 同 IP 每小时次数
  if (ip) {
    const hourStart = new Date(now - 3600 * 1000).toISOString();
    const ipCount = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ip = ? AND created_at > ?`).get(ip, hourStart).c;
    if (Number(ipCount) >= SMS_IP_HOURLY_LIMIT) throw new HttpError(429, '操作过于频繁，请稍后再试');
  }

  const code = randomDigits(6);
  const hash = codeHash || sha256hex(`${eventId}:${phone}:${code}`);
  const insertSql = `INSERT INTO ${table} (${scope === 'registration' ? '' : 'event_id, '}phone, code_hash, expires_at, created_at, ip) VALUES (${scope === 'registration' ? '' : '?, '}?, ?, ?, ?, ?)`;
  const insertArgs = scope === 'registration' ? [phone, hash, new Date(now + CODE_TTL_MS).toISOString(), nowIsoStr, ip || ''] : [eventId, phone, hash, new Date(now + CODE_TTL_MS).toISOString(), nowIsoStr, ip || ''];

  try { db.prepare(deleteOldSql).run(phone, nowIsoStr); } catch (_) {}

  if (cfg.SMS_DEBUG) {
    // 开发模式：不真正发送，验证码可直接用于调试
    db.prepare(insertSql).run(...insertArgs);
    logSms(db, phone, eventId || null, purpose || 'code', 1, '[dev] 验证码已生成（调试模式）');
    return { ok: true, debug_code: code, expires_in: CODE_TTL_MS / 1000 };
  }

  if (!isSmsReady(sms)) {
    throw new HttpError(503, '短信服务未配置，请联系活动主办方（管理员可在总后台配置阿里云短信）');
  }

  // 先占位，防止并发重复发送
  const ins = db.prepare(insertSql).run(...insertArgs);
  const rowId = Number(ins.lastInsertRowid);
  try {
    await aliyunSendSms(sms, phone, code);
    logSms(db, phone, event.id, purpose || 'code', 1, '发送成功');
    return { ok: true, expires_in: CODE_TTL_MS / 1000 };
  } catch (err) {
    // 发送失败：删除本次验证码记录，允许用户重试
    try { db.prepare('DELETE FROM sms_codes WHERE id = ?').run(rowId); } catch (_) {}
    logSms(db, phone, event.id, purpose || 'code', 0, err.message);
    throw new HttpError(502, `短信发送失败：${err.message}`);
  }
}

function verifySmsCode(db, eventId, phone, code, opts = {}) {
  const c = String(code || '').trim();
  if (!/^\d{6}$/.test(c)) throw new HttpError(400, '请输入 6 位短信验证码');
  const table = opts.table || 'sms_codes';
  const scope = table === 'registration_codes' ? 'registration' : 'event';
  const evId = Number(eventId) || 0;
  const lookupSql = scope === 'registration'
    ? `SELECT * FROM ${table} WHERE phone = ? AND consumed = 0 ORDER BY id DESC LIMIT 1`
    : `SELECT * FROM ${table} WHERE event_id = ? AND phone = ? AND consumed = 0 ORDER BY id DESC LIMIT 1`;
  const row = (scope === 'registration' ? db.prepare(lookupSql).get(phone) : db.prepare(lookupSql).get(evId, phone));
  if (!row) throw new HttpError(400, '请先获取短信验证码');
  if (new Date(row.expires_at).getTime() < Date.now()) throw new HttpError(400, '验证码已过期，请重新获取');
  if (Number(row.attempts) >= CODE_MAX_ATTEMPTS) throw new HttpError(429, '验证码错误次数过多，请重新获取');
  const salt = opts.salt || '';
  const expected = salt ? sha256hex(`${salt}:${phone}:${c}`) : sha256hex(`${evId}:${phone}:${c}`);
  if (row.code_hash !== expected) {
    db.prepare(`UPDATE ${table} SET attempts = attempts + 1 WHERE id = ?`).run(row.id);
    throw new HttpError(400, '验证码不正确');
  }
  const r = db.prepare(`UPDATE ${table} SET consumed = 1 WHERE id = ? AND consumed = 0`).run(row.id);
  if (Number(r.changes) !== 1) throw new HttpError(400, '验证码已失效，请重新获取');
  return true;
}

module.exports = {
  isSmsReady,
  aliyunSendSms,
  issueSmsCode,
  verifySmsCode,
  logSms,
  CODE_TTL_MS,
};
