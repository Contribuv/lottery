'use strict';

// 参与者前台 API + 大屏公开 API（TCP 端口访问）

const {
  HttpError,
  readJson,
  normalizePhone,
  oneLine,
  isPhone,
  randomToken,
  sha256hex,
  clientIp,
  nowIso,
  RateLimiter,
  envPositiveInt,
  sendJson,
} = require('../util');
const { participantCookie, getParticipant } = require('../auth');
const services = require('../services');
const { issueSmsCode, verifySmsCode } = require('../sms');
const { tx } = require('../db');

function publicError(status, message) {
  return new HttpError(status, message);
}

function register(router, { db, cfg }) {
  // 默认值按 500 人同出口 IP（会场 Wi-Fi / 同一 NAT）同时参与预留余量，可通过 NIU_* 调整：
  //   NIU_SMS_IP_LIMIT：同一 IP 每 10 分钟获取验证码次数（默认 600）
  //   NIU_JOIN_IP_LIMIT：同一 IP 每 10 分钟加入请求次数（默认 1500）
  const smsLimiter = new RateLimiter(envPositiveInt('NIU_SMS_IP_LIMIT', 600), 10 * 60 * 1000);
  const joinLimiter = new RateLimiter(envPositiveInt('NIU_JOIN_IP_LIMIT', 1500), 10 * 60 * 1000);

  function mustEvent(code) {
    const ev = services.getEventByCode(db, code);
    if (!ev) throw new HttpError(404, '活动不存在或链接已失效');
    return ev;
  }

  // 倒计时活动到点后自动结算，并返回最新活动行
  function maybeSettle(event) {
    if (event.type === 'countdown' && event.status === 'running' && event.draw_at && !event.countdown_settled) {
      if (Date.now() >= new Date(event.draw_at).getTime()) {
        services.settleCountdown(db, event.id);
        return services.getEventByCode(db, event.code) || event;
      }
    }
    return event;
  }

  // 活动公开信息 + 当前参与者状态
  router.get('/api/join/events/:code', (req, res, params) => {
    let event = maybeSettle(mustEvent(params.code));
    const p = getParticipant(db, event.id, req);
    if (p && event.countdown_settled && !p.drawn_at) {
      // 结算后读取最新记录
      const fresh = db.prepare('SELECT * FROM participants WHERE id = ?').get(p.id);
      return sendJson(res, 200, { event: services.publicEventView(db, event), me: services.participantSelfView(fresh, event), server_time: nowIso() });
    }
    sendJson(res, 200, {
      event: services.publicEventView(db, event),
      me: p ? services.participantSelfView(p, event) : null,
      server_time: nowIso(),
    });
  });

  // 发送短信验证码
  router.post('/api/join/events/:code/sms', async (req, res, params) => {
    const lim = smsLimiter.hit('sms:' + clientIp(req));
    if (!lim.ok) throw new HttpError(429, `发送太频繁，请 ${lim.retryAfter} 秒后再试`);
    const event = mustEvent(params.code);
    services.assertEventOpen(event);
    const body = await readJson(req, 8 * 1024);
    const phone = normalizePhone(body.phone);
    if (!isPhone(phone)) throw new HttpError(400, '请填写正确的 11 位手机号');
    if (!event.require_sms) throw new HttpError(400, '本活动无需短信验证码');

    const existing = db.prepare('SELECT id FROM participants WHERE event_id = ? AND phone = ?').get(event.id, phone);
    if (existing) throw new HttpError(409, '该手机号已参与过本活动，每人仅限一次');

    // 仅名单模式：提前校验手机号是否在名单中
    if (event.join_mode === 'list') {
      const pre = db.prepare('SELECT used FROM prelist WHERE event_id = ? AND phone = ?').get(event.id, phone);
      if (!pre) throw new HttpError(403, '该手机号不在参与名单中，请核对后重试');
      if (Number(pre.used) === 1) throw new HttpError(409, '该手机号已参与过本活动');
    }

    const result = await issueSmsCode({ db, cfg, event, phone, ip: clientIp(req), purpose: 'join' });
    sendJson(res, 200, result);
  });

  // 加入活动（一人一次，手机号唯一）
  router.post('/api/join/events/:code/join', async (req, res, params) => {
    const lim = joinLimiter.hit('join:' + clientIp(req));
    if (!lim.ok) throw new HttpError(429, '操作过于频繁，请稍后再试');
    const event = mustEvent(params.code);
    services.assertEventOpen(event);
    const body = await readJson(req, 16 * 1024);
    const name = oneLine(body.name, 20);
    const phone = normalizePhone(body.phone);
    const smsCode = String(body.code || '').trim();
    if (!name) throw new HttpError(400, '请填写姓名');
    if (name.length > 20) throw new HttpError(400, '姓名过长');
    if (!isPhone(phone)) throw new HttpError(400, '请填写正确的 11 位手机号');

    if (event.join_mode === 'list') {
      const pre = db.prepare('SELECT * FROM prelist WHERE event_id = ? AND phone = ?').get(event.id, phone);
      if (!pre) throw new HttpError(403, '该手机号不在参与名单中，请核对后重试');
      if (Number(pre.used) === 1) throw new HttpError(409, '该手机号已参与过本活动，每人仅限一次');
      if (pre.name.trim() !== name) throw new HttpError(403, '姓名与参与名单不一致，请核对后重试');
    }

    const existing = db.prepare('SELECT id FROM participants WHERE event_id = ? AND phone = ?').get(event.id, phone);
    if (existing) throw new HttpError(409, '该手机号已参与过本活动，每人仅限一次');

    if (event.require_sms) verifySmsCode(db, event.id, phone, smsCode);

    const token = randomToken(32);
    let pid;
    try {
      pid = tx(db, () => {
        const dup = db.prepare('SELECT id FROM participants WHERE event_id = ? AND phone = ?').get(event.id, phone);
        if (dup) throw new HttpError(409, '该手机号已参与过本活动，每人仅限一次');

        const pre = db.prepare('SELECT * FROM prelist WHERE event_id = ? AND phone = ?').get(event.id, phone);
        let source = 'self';
        if (pre) {
          if (Number(pre.used) === 1) throw new HttpError(409, '该手机号已参与过本活动，每人仅限一次');
          if (pre.name.trim() !== name) throw new HttpError(403, '姓名与参与名单不一致，请核对后重试');
          source = 'list';
        } else if (event.join_mode === 'list') {
          throw new HttpError(403, '该手机号不在参与名单中，请核对后重试');
        }

        const now = nowIso();
        const ins = db
          .prepare('INSERT INTO participants (event_id, name, phone, source, token_hash, ip, ua, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(event.id, name, phone, source, sha256hex(token), clientIp(req), String(req.headers['user-agent'] || '').slice(0, 200), now);
        const participantId = Number(ins.lastInsertRowid);
        if (source === 'list') {
          const upd = db.prepare('UPDATE prelist SET used = 1, participant_id = ? WHERE id = ? AND used = 0').run(participantId, pre.id);
          if (Number(upd.changes) !== 1) throw new HttpError(409, '该手机号已参与过本活动，每人仅限一次');
        }
        return participantId;
      });
    } catch (err) {
      if (String(err && err.message).includes('UNIQUE constraint failed: participants')) {
        throw new HttpError(409, '该手机号已参与过本活动，每人仅限一次');
      }
      throw err;
    }

    const p = db.prepare('SELECT * FROM participants WHERE id = ?').get(pid);
    res.setHeader('Set-Cookie', participantCookie(req, token));
    sendJson(res, 200, {
      token,
      participant: services.participantSelfView(p, event),
      event: services.publicEventView(db, event),
    });
  });

  // 立即抽奖
  router.post('/api/join/events/:code/draw', async (req, res, params) => {
    const event = mustEvent(params.code);
    const p = getParticipant(db, event.id, req);
    if (!p) throw new HttpError(401, '请先加入活动再抽奖');
    const updated = services.drawNow(db, event, p);
    sendJson(res, 200, { participant: updated });
  });

  // 查询我的抽奖/中奖状态（倒计时开奖轮询用）
  router.get('/api/join/events/:code/result', (req, res, params) => {
    let event = maybeSettle(mustEvent(params.code));
    const p = getParticipant(db, event.id, req);
    if (!p) throw new HttpError(401, '你还没有加入本活动');
    const fresh = db.prepare('SELECT * FROM participants WHERE id = ?').get(p.id);
    sendJson(res, 200, {
      participant: services.participantSelfView(fresh, event),
      event: {
        status: event.status,
        type: event.type,
        draw_at: event.draw_at,
        countdown_settled: !!event.countdown_settled,
        server_time: nowIso(),
      },
    });
  });

  // 中奖者选择/切换领取方式（仅“快递邮寄 / 线下当面领取”两者均可的活动）
  router.post('/api/join/events/:code/receive-method', async (req, res, params) => {
    const event = maybeSettle(mustEvent(params.code));
    const p = getParticipant(db, event.id, req);
    if (!p) throw new HttpError(401, '你还没有加入本活动');
    const body = await readJson(req, 4 * 1024);
    const fresh = services.setReceiveMethod(db, event, p, body.method);
    sendJson(res, 200, { participant: services.participantSelfView(fresh, event) });
  });

  // 填写/修改收货地址
  router.post('/api/join/events/:code/address', async (req, res, params) => {
    const event = mustEvent(params.code);
    const p = getParticipant(db, event.id, req);
    if (!p) throw new HttpError(401, '你还没有加入本活动');
    const body = await readJson(req, 16 * 1024);
    services.submitAddress(db, event, p, body);
    const fresh = db.prepare('SELECT * FROM participants WHERE id = ?').get(p.id);
    sendJson(res, 200, { participant: services.participantSelfView(fresh, event) });
  });

  // 大屏公开数据（凭活动 screen_key 访问）
  router.get('/api/public/screen/:code', (req, res, params) => {
    let event = mustEvent(params.code);
    const key = String((req.query && req.query.key) || '');
    if (!key || key !== event.screen_key) throw new HttpError(403, '大屏访问密钥无效');
    event = maybeSettle(event);
    sendJson(res, 200, { screen: services.screenData(db, event), server_time: nowIso() });
  });
}

module.exports = { register };
