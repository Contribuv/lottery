'use strict';

// 活动后台 API（主服务端口访问，账号由总后台创建）

const crypto = require('crypto');
const {
  HttpError,
  readJson,
  oneLine,
  normalizePhone,
  isPhone,
  proxyPublicEndpoint,
  effectiveSiteUrl,
  clientIp,
  nowIso,
  RateLimiter,
  sendJson,
  sendCsv,
  clampInt,
} = require('../util');
const {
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
} = require('../auth');
const { getConfig, getDateBounds } = require('../db');
const { isSmsReady, issueSmsCode, verifySmsCode } = require('../sms');
const services = require('../services');

const DUMMY_HASH = hashPassword('niuniu-dummy-password-2026');
const AVATAR_RX = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const AVATAR_MAX_LEN = 160000;

function merchantView(m) {
  return {
    id: m.id,
    username: m.username,
    display_name: m.display_name,
    avatar: m && AVATAR_RX.test(String(m.avatar || '')) ? m.avatar : '',
    phone: m.phone || '',
    note: m.note || '',
    status: m.status,
    can_fix_prize: !!Number(m.can_fix_prize || 0),
    created_at: m.created_at,
    updated_at: m.updated_at,
  };
}

function register(router, { db, cfg }) {
  const ipLimiter = new RateLimiter(40, 10 * 60 * 1000);
  const acctLimiter = new RateLimiter(10, 10 * 60 * 1000);
  const pwLimiter = new RateLimiter(10, 10 * 60 * 1000);
  const uploadLimiter = new RateLimiter(60, 10 * 60 * 1000);
  const regLimiter = new RateLimiter(20, 10 * 60 * 1000);
  const regSubmitLimiter = new RateLimiter(10, 10 * 60 * 1000);

  function canFixPrize(merchantId) {
    const row = db.prepare('SELECT can_fix_prize FROM merchants WHERE id = ?').get(merchantId);
    return !!(row && Number(row.can_fix_prize) === 1);
  }

  function ownedEvent(session, id) {
    const ev = services.getEventById(db, Number(id));
    if (!ev || Number(ev.merchant_id) !== Number(session.merchantId)) throw new HttpError(404, '活动不存在');
    return ev;
  }

  function ownedPrize(session, pid) {
    const row = db
      .prepare('SELECT p.*, e.merchant_id, e.id AS ev_id FROM prizes p JOIN events e ON e.id = p.event_id WHERE p.id = ?')
      .get(Number(pid));
    if (!row || Number(row.merchant_id) !== Number(session.merchantId)) throw new HttpError(404, '奖品不存在');
    return { prize: row, event: services.getEventById(db, row.ev_id) };
  }

  function ownedParticipant(session, pid) {
    const row = db
      .prepare(
        `SELECT p.*, e.merchant_id, e.title AS event_title, e.code AS event_code
         FROM participants p JOIN events e ON e.id = p.event_id WHERE p.id = ?`
      )
      .get(Number(pid));
    if (!row || Number(row.merchant_id) !== Number(session.merchantId)) throw new HttpError(404, '参与记录不存在');
    return row;
  }

  router.get('/api/registration/config', (req, res) => {
    const conf = getConfig(db, cfg);
    const smsReady = isSmsReady(conf.sms);
    sendJson(res, 200, {
      enabled: !!conf.allow_register,
      mode: smsReady ? 'sms' : 'invite',
      site_title: conf.site_title,
    });
  });

  router.get('/api/registration/sms', async (req, res) => {
    const conf = getConfig(db, cfg);
    if (!conf.allow_register) throw new HttpError(403, '当前未开放活动后台注册');
    if (!isSmsReady(conf.sms)) throw new HttpError(400, '未配置阿里云短信服务，请使用管理员邀请码注册');
    const lim = regLimiter.hit('reg-sms-ip:' + clientIp(req));
    if (!lim.ok) throw new HttpError(429, `发送太频繁，请 ${lim.retryAfter} 秒后再试`);
    const body = await readJson(req, 8 * 1024);
    const phone = normalizePhone(body.phone);
    if (!isPhone(phone)) throw new HttpError(400, '请填写正确的 11 位手机号');
    if (db.prepare('SELECT id FROM merchants WHERE phone = ?').get(phone)) throw new HttpError(409, '该手机号已注册，请直接登录');
    const now = Date.now();
    const code = randomDigits(6);
    const resBody = await issueSmsCode({
      db,
      cfg,
      event: { id: 0 },
      phone,
      ip: clientIp(req),
      purpose: 'register',
      codeHash: sha256hex(`register:${phone}:${code}`),
      table: 'registration_codes',
    });
    sendJson(res, 200, resBody);
  });

  router.post('/api/registration/register', async (req, res) => {
    const conf = getConfig(db, cfg);
    if (!conf.allow_register) throw new HttpError(403, '活动后台注册未开放，请联系总后台管理员');
    const lim = regSubmitLimiter.hit('reg-submit-ip:' + clientIp(req));
    if (!lim.ok) throw new HttpError(429, '提交过于频繁，请稍后再试');
    const body = await readJson(req, 16 * 1024);
    const username = validateUsername(body.username);
    const password = validatePassword(body.password);
    const displayName = oneLine(body.display_name, 30) || username;
    const phone = normalizePhone(body.phone);
    if (!isPhone(phone)) throw new HttpError(400, '请填写正确的 11 位手机号');
    const smsReady = isSmsReady(conf.sms);
    if (smsReady) {
      verifySmsCode(db, 0, phone, body.code, { table: 'registration_codes', salt: 'register' });
    } else {
      const invite = String(body.invite_code || '').trim();
      const expected = String(conf.register_invite_code || '').trim();
      if (!expected) throw new HttpError(503, '管理员尚未设置注册邀请码，请联系总后台管理员');
      const inviteBuf = Buffer.from(invite, 'utf8');
      const expectedBuf = Buffer.from(expected, 'utf8');
      if (inviteBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(inviteBuf, expectedBuf)) {
        throw new HttpError(400, '注册邀请码不正确');
      }
    }
    if (db.prepare('SELECT id FROM merchants WHERE username = ?').get(username)) throw new HttpError(409, '该账号已存在，请更换账号名');
    if (db.prepare('SELECT id FROM merchants WHERE phone = ?').get(phone)) throw new HttpError(409, '该手机号已注册，请直接登录');
    const now = nowIso();
    const ins = db
      .prepare('INSERT INTO merchants (username, password_hash, display_name, phone, note, status, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(username, hashPassword(password), displayName, phone, '自助注册', 'active', now, now, 'register');
    const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(Number(ins.lastInsertRowid));
    const s = createMerchantSession(db, m.id, req);
    res.setHeader('Set-Cookie', sessionCookie(req, s.token, SESSION_TTL_MS / 1000));
    sendJson(res, 200, { ok: true, merchant: merchantView(m), verification: smsReady ? 'sms' : 'invite' });
  });

  // ---------- 登录 / 会话 ----------

  router.post('/api/merchant-auth/login', async (req, res) => {
    const ip = clientIp(req);
    const lim = ipLimiter.hit('login-ip:' + ip);
    if (!lim.ok) throw new HttpError(429, `操作过于频繁，请 ${lim.retryAfter} 秒后再试`);
    const body = await readJson(req, 8 * 1024);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) throw new HttpError(400, '请输入账号和密码');
    if (username.length > 64 || password.length > 200) throw new HttpError(400, '账号或密码格式不正确');
    const acct = acctLimiter.hit('login-acct:' + username.toLowerCase());
    if (!acct.ok) throw new HttpError(429, `尝试次数过多，请 ${acct.retryAfter} 秒后再试`);

    const m = db.prepare('SELECT * FROM merchants WHERE username = ?').get(username);
    const ok = verifyPassword(password, m ? m.password_hash : DUMMY_HASH);
    if (!m || !ok) throw new HttpError(401, '账号或密码错误');
    if (m.status !== 'active') throw new HttpError(403, '账号已被停用，请联系管理员');

    // 清理过期会话
    db.prepare('DELETE FROM merchant_sessions WHERE expires_at <= ?').run(nowIso());
    const s = createMerchantSession(db, m.id, req);
    res.setHeader('Set-Cookie', sessionCookie(req, s.token, SESSION_TTL_MS / 1000));
    sendJson(res, 200, { ok: true, merchant: merchantView(m) });
  });

  router.post('/api/merchant-auth/logout', (req, res) => {
    destroyMerchantSession(db, req);
    res.setHeader('Set-Cookie', clearSessionCookie(req));
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/merchant-auth/me', (req, res) => {
    const session = requireMerchant(db, req);
    const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(session.merchantId);
    const conf = getConfig(db, cfg);
    const dbBounds = getDateBounds(db);
    sendJson(res, 200, {
      merchant: merchantView(m),
      site: {
        site_url: effectiveSiteUrl(conf, cfg.HTTPS_PORT),
        site_title: conf.site_title,
        sms_ready: cfg.SMS_DEBUG || isSmsReady(conf.sms),
      },
      // 活动日期时间可选范围：应用安装时间起最长 100 年（毫秒时间戳，前端按本地时区展示）
      date_bounds: { min_ms: dbBounds.minMs, max_ms: dbBounds.maxMs, installed_at: dbBounds.installed_at },
    });
  });

  router.post('/api/merchant-auth/change-password', async (req, res) => {
    const session = requireMerchant(db, req);
    const lim = pwLimiter.hit('chpw:' + session.merchantId);
    if (!lim.ok) throw new HttpError(429, `操作过于频繁，请 ${lim.retryAfter} 秒后再试`);
    const body = await readJson(req, 8 * 1024);
    const oldPw = String(body.old_password || '');
    const newPw = validatePassword(body.new_password);
    const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(session.merchantId);
    if (!m || !verifyPassword(oldPw, m.password_hash)) throw new HttpError(400, '原密码不正确');
    if (oldPw === newPw) throw new HttpError(400, '新密码不能与原密码相同');
    db.prepare('UPDATE merchants SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(newPw), nowIso(), m.id);
    // 使所有旧会话失效，并给当前浏览器换发新会话
    db.prepare('DELETE FROM merchant_sessions WHERE merchant_id = ?').run(m.id);
    const s = createMerchantSession(db, m.id, req);
    res.setHeader('Set-Cookie', sessionCookie(req, s.token, SESSION_TTL_MS / 1000));
    sendJson(res, 200, { ok: true });
  });

  // 头像：前端裁成 160x160 的 JPEG data URL，这里只做格式与长度校验
  router.post('/api/merchant-auth/avatar', async (req, res) => {
    const session = requireMerchant(db, req);
    const lim = uploadLimiter.hit('avatar:' + session.merchantId);
    if (!lim.ok) throw new HttpError(429, `头像上传过于频繁，请 ${lim.retryAfter} 秒后再试`);
    const body = await readJson(req, 256 * 1024);
    const avatar = body && body.avatar !== undefined ? String(body.avatar || '') : '';
    if (avatar && (!AVATAR_RX.test(avatar) || avatar.length > AVATAR_MAX_LEN)) {
      throw new HttpError(400, '头像格式不正确，请使用 JPG / PNG / WebP 图片');
    }
    db.prepare('UPDATE merchants SET avatar = ?, updated_at = ? WHERE id = ?').run(avatar, nowIso(), session.merchantId);
    const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(session.merchantId);
    sendJson(res, 200, { ok: true, merchant: merchantView(m) });
  });

  // ---------- 概览 ----------

  router.get('/api/merchant/overview', (req, res) => {
    const session = requireMerchant(db, req);
    const mid = session.merchantId;
    const evRow = db
      .prepare("SELECT COUNT(*) AS events, SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running FROM events WHERE merchant_id = ?")
      .get(mid);
    const pRow = db
      .prepare(
        `SELECT COUNT(*) AS participants, SUM(CASE WHEN p.is_win = 1 THEN 1 ELSE 0 END) AS winners,
                SUM(CASE WHEN p.is_win = 1 AND p.receive_method = 'express' AND p.address_json IS NOT NULL THEN 1 ELSE 0 END) AS addresses,
                SUM(CASE WHEN p.is_win = 1 AND p.receive_method = 'onsite' THEN 1 ELSE 0 END) AS onsite,
                SUM(CASE WHEN p.is_win = 1 AND p.receive_method = '' THEN 1 ELSE 0 END) AS pending_method,
                SUM(CASE WHEN p.is_win = 1 AND (p.receive_method = '' OR (p.receive_method = 'express' AND p.address_json IS NULL)) THEN 1 ELSE 0 END) AS unfilled,
                SUM(CASE WHEN p.is_win = 1 AND p.shipped = 0 AND ((p.receive_method = 'express' AND p.address_json IS NOT NULL) OR p.receive_method = 'onsite') THEN 1 ELSE 0 END) AS unshipped,
                SUM(CASE WHEN p.is_win = 1 AND p.shipped = 1 THEN 1 ELSE 0 END) AS shipped
         FROM participants p JOIN events e ON e.id = p.event_id WHERE e.merchant_id = ?`
      )
      .get(mid);
    const events = services.listEvents(db, mid);
    sendJson(res, 200, {
      merchant: merchantView(db.prepare('SELECT * FROM merchants WHERE id = ?').get(mid)),
      stats: {
        events: Number(evRow.events || 0),
        running: Number(evRow.running || 0),
        participants: Number(pRow.participants || 0),
        winners: Number(pRow.winners || 0),
        addresses: Number(pRow.addresses || 0),
        onsite: Number(pRow.onsite || 0),
        pending_method: Number(pRow.pending_method || 0),
        unfilled: Number(pRow.unfilled || 0),
        unshipped: Number(pRow.unshipped || 0),
        shipped: Number(pRow.shipped || 0),
      },
      recent_events: events.slice(0, 6),
    });
  });

  // ---------- 活动 ----------

  router.get('/api/merchant/events', (req, res) => {
    const session = requireMerchant(db, req);
    sendJson(res, 200, { events: services.listEvents(db, session.merchantId) });
  });

  router.post('/api/merchant/events', async (req, res) => {
    const session = requireMerchant(db, req);
    const body = await readJson(req, 64 * 1024);
    const ev = services.createEvent(db, cfg, session.merchantId, body);
    sendJson(res, 200, { event: ev, prizes: [] });
  });

  router.get('/api/merchant/events/:id', (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const conf = getConfig(db, cfg);
    sendJson(res, 200, {
      event: ev,
      prizes: services.listPrizes(db, ev.id),
      sms_ready: cfg.SMS_DEBUG || isSmsReady(conf.sms),
      server_time: nowIso(),
    });
  });

  router.put('/api/merchant/events/:id', async (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const body = await readJson(req, 64 * 1024);
    const updated = services.updateEvent(db, cfg, ev, body);
    sendJson(res, 200, { event: updated });
  });

  router.delete('/api/merchant/events/:id', (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    services.deleteEvent(db, ev, cfg);
    sendJson(res, 200, { ok: true });
  });

  router.post('/api/merchant/events/:id/status', async (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const body = await readJson(req, 4096);
    const updated = services.setEventStatus(db, ev, String(body.status || ''));
    sendJson(res, 200, { event: updated });
  });

  // ---------- 奖品 ----------

  // 上传奖品图片：请求体 { data: 'data:image/...;base64,...' }，服务端校验格式与大小后保存到 uploads/prizes
  router.post('/api/merchant/prizes/image', async (req, res) => {
    const session = requireMerchant(db, req);
    const lim = uploadLimiter.hit('prize-img:' + session.merchantId);
    if (!lim.ok) throw new HttpError(429, `图片上传过于频繁，请 ${lim.retryAfter} 秒后再试`);
    const body = await readJson(req, 4 * 1024 * 1024);
    const out = services.savePrizeImage(db, cfg, body);
    sendJson(res, 200, out);
  });

  router.post('/api/merchant/events/:id/prizes', async (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const body = await readJson(req, 16 * 1024);
    const prize = services.addPrize(db, ev, body, { allowFixed: canFixPrize(session.merchantId) });
    sendJson(res, 200, { prize });
  });

  router.put('/api/merchant/prizes/:pid', async (req, res, params) => {
    const session = requireMerchant(db, req);
    const { event } = ownedPrize(session, params.pid);
    const body = await readJson(req, 16 * 1024);
    const prize = services.updatePrize(db, cfg, event, Number(params.pid), body, { allowFixed: canFixPrize(session.merchantId) });
    sendJson(res, 200, { prize });
  });

  router.delete('/api/merchant/prizes/:pid', (req, res, params) => {
    const session = requireMerchant(db, req);
    const { prize, event } = ownedPrize(session, params.pid);
    services.deletePrize(db, cfg, event, prize.id);
    sendJson(res, 200, { ok: true });
  });

  // ---------- 预录名单 ----------

  router.get('/api/merchant/events/:id/prelist', (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const limit = clampInt(req.query && req.query.limit, 20, 2000, 500);
    sendJson(res, 200, services.listPrelist(db, ev.id, limit));
  });

  router.post('/api/merchant/events/:id/prelist/import', async (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const body = await readJson(req, 600 * 1024);
    const result = services.importPrelist(db, ev, body.text);
    sendJson(res, 200, result);
  });

  router.delete('/api/merchant/events/:id/prelist', (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    sendJson(res, 200, services.clearPrelist(db, ev.id));
  });

  router.delete('/api/merchant/prelist/:rid', (req, res, params) => {
    const session = requireMerchant(db, req);
    const row = db
      .prepare('SELECT l.id, l.event_id FROM prelist l JOIN events e ON e.id = l.event_id WHERE l.id = ?')
      .get(Number(params.rid));
    if (!row) throw new HttpError(404, '名单记录不存在');
    const ev = services.getEventById(db, row.event_id);
    if (!ev || Number(ev.merchant_id) !== Number(session.merchantId)) throw new HttpError(404, '名单记录不存在');
    db.prepare('DELETE FROM prelist WHERE id = ?').run(row.id);
    sendJson(res, 200, { ok: true });
  });

  // ---------- 参与结果 / 中奖与收货 ----------

  router.get('/api/merchant/events/:id/participants', (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const q = req.query || {};
    const items = services.listParticipants(db, ev.id, {
      winOnly: q.win === '1',
      method: q.method === 'express' || q.method === 'onsite' ? q.method : '',
      pendingMethod: q.pending_method === '1',
      needAddress: q.need_address === '1',
      addressOnly: q.address_only === '1',
      unfilled: q.unfilled === '1',
      unshipped: q.unshipped === '1',
      shipped: q.shipped === '1',
      q: String(q.q || '').trim().slice(0, 40),
      limit: clampInt(q.limit, 1, 1000, 300),
    });
    sendJson(res, 200, { items, stats: ev.stats });
  });

  router.post('/api/merchant/participants/:pid/ship', async (req, res, params) => {
    const session = requireMerchant(db, req);
    const row = ownedParticipant(session, params.pid);
    const body = await readJson(req, 4096);
    const participant = services.setShipping(db, row.id, { shipped: !!body.shipped, tracking_no: body.tracking_no });
    sendJson(res, 200, { participant });
  });

  router.get('/api/merchant/events/:id/export', (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const rows = services.exportParticipantsCsv(db, ev);
    sendCsv(res, `${ev.title}-参与名单.csv`, rows);
  });

  // 本活动中奖与发货导出：仅本活动中奖记录，筛选条件与列表保持一致
  router.get('/api/merchant/events/:id/winners/export', (req, res, params) => {
    const session = requireMerchant(db, req);
    const ev = ownedEvent(session, params.id);
    const q = req.query || {};
    const rows = services.exportWinnersCsv(db, {
      eventId: ev.id,
      method: q.method === 'express' || q.method === 'onsite' ? q.method : '',
      pendingMethod: q.pending_method === '1',
      needAddress: q.need_address === '1',
      addressOnly: q.address_only === '1',
      unfilled: q.unfilled === '1',
      unshipped: q.unshipped === '1',
      shipped: q.shipped === '1',
      q: String(q.q || '').trim().slice(0, 40),
      limit: 2000,
    });
    sendCsv(res, `${ev.title}-中奖与发货.csv`, rows);
  });
}

module.exports = { register, merchantView, validateUsername, validatePassword, oneLine, normalizePhone, isPhone };
