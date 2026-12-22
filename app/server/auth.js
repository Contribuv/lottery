'use strict';

// 认证：商户账号密码、商户会话、参与者令牌、统一网关管理员身份

const crypto = require('crypto');
const { HttpError, nowIso, randomToken, sha256hex, parseCookies, serializeCookie } = require('./util');

const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MERCHANT_COOKIE = 'niu_msid';
const PARTICIPANT_COOKIE = 'niu_pt';
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64, SCRYPT_OPTS);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const got = crypto.scryptSync(String(password), salt, expected.length, SCRYPT_OPTS);
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  } catch (_) {
    return false;
  }
}

function validatePassword(pw) {
  const s = String(pw || '');
  if (s.length < 8 || s.length > 128) throw new HttpError(400, '密码长度需为 8-128 位');
  if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) throw new HttpError(400, '密码需同时包含字母和数字');
  return s;
}

function validateUsername(name) {
  const s = String(name || '').trim();
  if (!/^[A-Za-z0-9_.@-]{3,32}$/.test(s)) throw new HttpError(400, '商户账号需为 3-32 位字母、数字或 _ . @ -');
  return s;
}

function sessionCookie(req, token, maxAgeSec) {
  return serializeCookie(MERCHANT_COOKIE, token, {
    maxAge: maxAgeSec,
    httpOnly: true,
    sameSite: 'Lax',
    secure: !!(req.niu && req.niu.proto === 'https'),
  });
}

function clearSessionCookie(req) {
  return serializeCookie(MERCHANT_COOKIE, '', {
    maxAge: 0,
    httpOnly: true,
    sameSite: 'Lax',
    secure: !!(req.niu && req.niu.proto === 'https'),
  });
}

function createMerchantSession(db, merchantId, req) {
  const token = randomToken(32);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  db.prepare(
    'INSERT INTO merchant_sessions (token_hash, merchant_id, created_at, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(sha256hex(token), merchantId, now.toISOString(), expires.toISOString(), String((req && req.niu && req.niu.ip) || '').slice(0, 64), String((req && req.headers['user-agent']) || '').slice(0, 200));
  return { token, expiresAt: expires.toISOString() };
}

function getMerchantSession(db, req) {
  const token = parseCookies(req)[MERCHANT_COOKIE];
  if (!token) return null;
  const row = db.prepare(
    `SELECT s.token_hash, s.expires_at, m.id AS merchant_id, m.username, m.display_name, m.phone, m.status, m.created_at AS merchant_created_at
     FROM merchant_sessions s JOIN merchants m ON m.id = s.merchant_id
     WHERE s.token_hash = ?`
  ).get(sha256hex(token));
  if (!row) return null;
  if (row.status !== 'active') return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM merchant_sessions WHERE token_hash = ?').run(row.token_hash);
    return null;
  }
  return {
    tokenHash: row.token_hash,
    merchantId: row.merchant_id,
    username: row.username,
    displayName: row.display_name,
    phone: row.phone,
  };
}

function destroyMerchantSession(db, req) {
  const token = parseCookies(req)[MERCHANT_COOKIE];
  if (token) db.prepare('DELETE FROM merchant_sessions WHERE token_hash = ?').run(sha256hex(token));
}

function requireMerchant(db, req) {
  const session = getMerchantSession(db, req);
  if (!session) throw new HttpError(401, '请先登录商户后台');
  return session;
}

// 参与者令牌：优先请求头 X-Participant-Token，其次 Cookie
function getParticipantToken(req) {
  const h = req.headers['x-participant-token'];
  if (h && /^[A-Za-z0-9_-]{20,100}$/.test(String(h))) return String(h);
  return parseCookies(req)[PARTICIPANT_COOKIE] || '';
}

function participantCookie(req, token) {
  return serializeCookie(PARTICIPANT_COOKIE, token, {
    maxAge: 30 * 24 * 3600,
    httpOnly: true,
    sameSite: 'Lax',
    secure: !!(req.niu && req.niu.proto === 'https'),
  });
}

function getParticipant(db, eventId, req) {
  const token = getParticipantToken(req);
  if (!token) return null;
  const row = db.prepare('SELECT * FROM participants WHERE event_id = ? AND token_hash = ?').get(eventId, sha256hex(token));
  return row || null;
}

// 统一网关管理员身份：只信任由网关监听器转发的 X-Trim-* 请求头
function getAdmin(req) {
  if (!req.niu || req.niu.via !== 'gateway') return null;
  const uid = req.headers['x-trim-userid'];
  if (!uid) return null;
  return {
    uid: String(uid).slice(0, 64),
    username: String(req.headers['x-trim-username'] || '').slice(0, 100),
    isAdmin: String(req.headers['x-trim-isadmin'] || '').toLowerCase() === 'true',
    source: 'gateway',
  };
}

function requireAdmin(req) {
  const admin = getAdmin(req);
  if (!admin) throw new HttpError(401, '请通过飞牛 fnOS 统一网关登录后访问');
  if (!admin.isAdmin) throw new HttpError(403, '需要飞牛 fnOS 管理员账号才能访问总后台');
  return admin;
}

module.exports = {
  MERCHANT_COOKIE,
  PARTICIPANT_COOKIE,
  SESSION_TTL_MS,
  hashPassword,
  verifyPassword,
  validatePassword,
  validateUsername,
  sessionCookie,
  clearSessionCookie,
  createMerchantSession,
  getMerchantSession,
  destroyMerchantSession,
  requireMerchant,
  getParticipantToken,
  participantCookie,
  getParticipant,
  getAdmin,
  requireAdmin,
};
