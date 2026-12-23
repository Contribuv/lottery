'use strict';

// 业务服务层：活动、奖品、名单、参与者、抽奖、开奖结算、导出

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  HttpError,
  nowIso,
  clampInt,
  str,
  oneLine,
  isPhone,
  normalizePhone,
  randomCode,
  randomToken,
  parseDateInput,
  fmtLocal,
  maskName,
} = require('./util');
const { tx, getConfig, getDateBounds } = require('./db');
const { isSmsReady } = require('./sms');

const EVENT_TYPES = ['wheel', 'scratch', 'shake', 'countdown'];
const JOIN_MODES = ['open', 'list', 'both'];
const THEMES = ['red', 'purple', 'gold', 'blue', 'pink', 'teal'];
const DELIVERY_MODES = ['express', 'onsite', 'both'];
const DELIVERY_MODE_LABELS = {
  express: '快递邮寄',
  onsite: '线下当面领取',
  both: '快递邮寄 / 线下当面领取',
};
const RECEIVE_METHOD_LABELS = { express: '快递邮寄', onsite: '线下当面领取', '': '未选择' };
const TYPE_LABELS = {
  wheel: '大转盘',
  scratch: '刮刮奖',
  shake: '摇一摇抽奖',
  countdown: '倒计时开奖',
};
const JOIN_MODE_LABELS = { open: '游客自助加入', list: '仅预录名单', both: '名单 + 游客' };

function normalizeDeliveryMode(v) {
  return DELIVERY_MODES.includes(v) ? v : '';
}

// ---------- 活动 ----------

function generateEventCode(db) {
  for (let i = 0; i < 20; i++) {
    const code = randomCode(8);
    const row = db.prepare('SELECT id FROM events WHERE code = ?').get(code);
    if (!row) return code;
  }
  throw new HttpError(500, '生成活动码失败，请重试');
}

function normalizeEventPayload(db, cfg, body, existing, participantCount) {
  const smsReady = isSmsReady(getConfig(db, cfg).sms) || cfg.SMS_DEBUG;
  const out = {};
  out.title = oneLine(body.title, 40);
  if (!out.title) throw new HttpError(400, '请填写活动名称');
  out.subtitle = oneLine(body.subtitle, 80);
  out.description = str(body.description, 2000).trim();
  out.rules_text = str(body.rules_text, 2000).trim();
  out.type = String(body.type || '');
  if (!EVENT_TYPES.includes(out.type)) throw new HttpError(400, '请选择正确的活动类型');
  out.join_mode = String(body.join_mode || '');
  if (!JOIN_MODES.includes(out.join_mode)) throw new HttpError(400, '请选择正确的参与方式');
  out.theme = String(body.theme || 'red');
  if (!THEMES.includes(out.theme)) out.theme = 'red';
  out.require_sms = body.require_sms ? 1 : 0;
  if (out.require_sms && !smsReady) {
    throw new HttpError(400, '尚未配置阿里云短信服务，无法开启短信验证码（请先在总后台的「系统设置」中配置）');
  }
  // 奖品发放方式：express 快递邮寄 / onsite 线下当面领取 / both 两者均可（中奖者自行选择）
  const dm = String(body.delivery_mode || '');
  if (DELIVERY_MODES.includes(dm)) {
    out.delivery_mode = dm;
  } else if (existing && DELIVERY_MODES.includes(existing.delivery_mode)) {
    out.delivery_mode = existing.delivery_mode;
  } else if (body.collect_address !== undefined) {
    // 兼容旧参数：collect_address=true 视为快递邮寄，false 视为线下领取
    out.delivery_mode = body.collect_address ? 'express' : 'onsite';
  } else {
    out.delivery_mode = 'express';
  }
  // 旧字段保留同步，仅作兼容展示
  out.collect_address = out.delivery_mode === 'express' ? 1 : 0;
  const bounds = getDateBounds(db);
  out.start_at = parseDateInput(body.start_at, '开始时间', bounds);
  out.end_at = parseDateInput(body.end_at, '结束时间', bounds);
  out.draw_at = parseDateInput(body.draw_at, '开奖时间', bounds);
  if (out.start_at && out.end_at && new Date(out.end_at) <= new Date(out.start_at)) {
    throw new HttpError(400, '结束时间必须晚于开始时间');
  }
  if (out.type === 'countdown') {
    const settled = !!(existing && existing.type === 'countdown' && Number(existing.countdown_settled) === 1);
    // 已开奖后不允许再改开奖时间
    if (settled) out.draw_at = existing.draw_at;
    if (!out.draw_at) throw new HttpError(400, '倒计时开奖需要设置开奖时间');
    const drawMs = new Date(out.draw_at).getTime();
    if (out.start_at && drawMs < new Date(out.start_at).getTime()) {
      throw new HttpError(400, '开奖时间不能早于开始时间');
    }
    if (out.end_at && new Date(out.end_at) < new Date(out.draw_at)) {
      throw new HttpError(400, '结束时间不能早于开奖时间');
    }
    const drawChanged = !existing || out.draw_at !== existing.draw_at;
    if (!settled && drawChanged && drawMs <= Date.now()) {
      throw new HttpError(400, '开奖时间需要晚于当前时间');
    }
  } else {
    out.draw_at = null;
  }
  if (existing) {
    if (existing.type !== out.type && participantCount > 0) {
      throw new HttpError(400, '已有参与者后不能修改活动类型');
    }
    if (existing.type === 'countdown' && Number(existing.countdown_settled) === 1) {
      if (out.type !== 'countdown') throw new HttpError(400, '活动已开奖，不能修改活动类型');
    }
  }
  return out;
}

function eventSelectSql() {
  return `
    SELECT e.*, m.display_name AS merchant_name, m.username AS merchant_username,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id) AS participant_count,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id AND p.drawn_at IS NOT NULL) AS drawn_count,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id AND p.is_win = 1) AS winner_count,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id AND p.is_win = 1 AND p.receive_method = 'express' AND p.address_json IS NOT NULL) AS address_count,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id AND p.is_win = 1 AND p.receive_method = 'onsite') AS onsite_count,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id AND p.is_win = 1 AND p.receive_method = '') AS pending_method_count,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id AND p.is_win = 1 AND ((p.receive_method = 'express' AND p.address_json IS NULL) OR p.receive_method = '')) AS unfilled_count,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id AND p.is_win = 1 AND p.shipped = 0 AND ((p.receive_method = 'express' AND p.address_json IS NOT NULL) OR p.receive_method = 'onsite')) AS unshipped_count,
      (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id AND p.is_win = 1 AND p.shipped = 1) AS shipped_count,
      (SELECT COUNT(*) FROM prelist l WHERE l.event_id = e.id) AS prelist_count,
      (SELECT COUNT(*) FROM prizes p WHERE p.event_id = e.id AND p.fixed_phone <> '') AS fixed_count
    FROM events e JOIN merchants m ON m.id = e.merchant_id
  `;
}

function listEvents(db, merchantId) {
  if (merchantId) {
    return db.prepare(`${eventSelectSql()} WHERE e.merchant_id = ? ORDER BY e.id DESC`).all(merchantId).map(eventView);
  }
  return db.prepare(`${eventSelectSql()} ORDER BY e.id DESC`).all().map(eventView);
}

function getEventById(db, id) {
  const row = db.prepare(`${eventSelectSql()} WHERE e.id = ?`).get(id);
  return row ? eventView(row) : null;
}

function getEventByCode(db, code) {
  const row = db.prepare(`${eventSelectSql()} WHERE e.code = ?`).get(String(code || ''));
  return row ? eventView(row) : null;
}

function getEventByIdRaw(db, id) {
  return db.prepare('SELECT * FROM events WHERE id = ?').get(id) || null;
}

function eventView(e) {
  if (!e) return null;
  return {
    id: e.id,
    merchant_id: e.merchant_id,
    merchant_name: e.merchant_name,
    merchant_username: e.merchant_username,
    code: e.code,
    screen_key: e.screen_key,
    title: e.title,
    subtitle: e.subtitle,
    description: e.description,
    type: e.type,
    type_label: TYPE_LABELS[e.type] || e.type,
    join_mode: e.join_mode,
    join_mode_label: JOIN_MODE_LABELS[e.join_mode] || e.join_mode,
    require_sms: !!e.require_sms,
    status: e.status,
    start_at: e.start_at,
    end_at: e.end_at,
    draw_at: e.draw_at,
    countdown_settled: !!e.countdown_settled,
    delivery_mode: e.delivery_mode || 'express',
    delivery_mode_label: DELIVERY_MODE_LABELS[e.delivery_mode] || DELIVERY_MODE_LABELS.express,
    collect_address: (e.delivery_mode || 'express') === 'express',
    theme: e.theme,
    rules_text: e.rules_text,
    created_at: e.created_at,
    updated_at: e.updated_at,
    stats: {
      participants: Number(e.participant_count || 0),
      drawn: Number(e.drawn_count || 0),
      winners: Number(e.winner_count || 0),
      addresses: Number(e.address_count || 0),
      onsite: Number(e.onsite_count || 0),
      pending_method: Number(e.pending_method_count || 0),
      unfilled: Number(e.unfilled_count || 0),
      unshipped: Number(e.unshipped_count || 0),
      shipped: Number(e.shipped_count || 0),
      prelist: Number(e.prelist_count || 0),
      fixed: Number(e.fixed_count || 0),
    },
  };
}

function createEvent(db, cfg, merchantId, body) {
  const data = normalizeEventPayload(db, cfg, body, null, 0);
  const now = nowIso();
  const ins = db
    .prepare(
      `INSERT INTO events (merchant_id, code, screen_key, title, subtitle, description, type, join_mode, require_sms, status,
        start_at, end_at, draw_at, collect_address, delivery_mode, theme, rules_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      merchantId,
      generateEventCode(db),
      randomToken(18),
      data.title,
      data.subtitle,
      data.description,
      data.type,
      data.join_mode,
      data.require_sms,
      data.start_at,
      data.end_at,
      data.draw_at,
      data.collect_address,
      data.delivery_mode,
      data.theme,
      data.rules_text,
      now,
      now
    );
  return getEventById(db, Number(ins.lastInsertRowid));
}

function updateEvent(db, cfg, event, body) {
  const pc = Number(db.prepare('SELECT COUNT(*) AS c FROM participants WHERE event_id = ?').get(event.id).c);
  const data = normalizeEventPayload(db, cfg, body, event, pc);
  if (data.delivery_mode !== event.delivery_mode) {
    const drawn = Number(db.prepare('SELECT COUNT(*) AS c FROM participants WHERE event_id = ? AND drawn_at IS NOT NULL').get(event.id).c);
    if (drawn > 0) throw new HttpError(400, '已有参与者完成抽奖，不能修改中奖发放方式');
  }
  db.prepare(
    `UPDATE events SET title = ?, subtitle = ?, description = ?, type = ?, join_mode = ?, require_sms = ?, start_at = ?, end_at = ?,
       draw_at = ?, collect_address = ?, delivery_mode = ?, theme = ?, rules_text = ?, updated_at = ? WHERE id = ?`
  ).run(
    data.title,
    data.subtitle,
    data.description,
    data.type,
    data.join_mode,
    data.require_sms,
    data.start_at,
    data.end_at,
    data.draw_at,
    data.collect_address,
    data.delivery_mode,
    data.theme,
    data.rules_text,
    nowIso(),
    event.id
  );
  return getEventById(db, event.id);
}

function setEventStatus(db, event, target) {
  if (!['draft', 'running', 'ended'].includes(target)) throw new HttpError(400, '状态不正确');
  // 倒计时活动已到开奖时间但定时器尚未结算时，先在状态变更前完成结算，避免手动结束跳过开奖
  if (
    event.type === 'countdown' &&
    event.status === 'running' &&
    Number(event.countdown_settled) !== 1 &&
    event.draw_at &&
    Date.now() >= new Date(event.draw_at).getTime()
  ) {
    settleCountdown(db, event.id);
    event = getEventById(db, event.id) || event;
  }
  if (target === 'draft') {
    if (event.status === 'draft') return event;
    throw new HttpError(400, '活动开始或结束后不能退回草稿');
  }
  if (target === 'running') {
    if (event.type === 'countdown' && Number(event.countdown_settled) === 1) {
      throw new HttpError(400, '本活动已开奖，不能重新开始');
    }
    if (event.status === 'running') return event;
    const prizes = db.prepare('SELECT * FROM prizes WHERE event_id = ?').all(event.id);
    const real = prizes.filter((p) => Number(p.is_thanks) !== 1);
    if (!real.length) throw new HttpError(400, '请先至少配置一个实物/虚拟奖品，再开始活动');
    if (!real.some((p) => Number(p.remaining) > 0)) throw new HttpError(400, '所有奖品库存均为 0，请先补充奖品');
    if (event.type === 'countdown') {
      if (!event.draw_at) throw new HttpError(400, '倒计时开奖活动需要先设置开奖时间');
      if (new Date(event.draw_at).getTime() <= Date.now()) throw new HttpError(400, '开奖时间已过，请先修改开奖时间后再开始活动');
    }
    if (event.end_at && new Date(event.end_at).getTime() < Date.now()) {
      throw new HttpError(400, '活动结束时间已过，请先修改结束时间');
    }
  }
  if (target === 'ended' && event.status === 'ended') return getEventById(db, event.id);
  db.prepare('UPDATE events SET status = ?, updated_at = ? WHERE id = ?').run(target, nowIso(), event.id);
  return getEventById(db, event.id);
}

function deleteEvent(db, event, cfg) {
  // 记录活动关联的奖品图片与中奖快照，删除后清理不再被引用的上传文件
  const images = new Set();
  for (const r of db.prepare("SELECT DISTINCT image AS u FROM prizes WHERE event_id = ? AND image <> ''").all(event.id)) {
    if (r.u) images.add(r.u);
  }
  for (const r of db.prepare("SELECT DISTINCT prize_image AS u FROM participants WHERE event_id = ? AND prize_image <> ''").all(event.id)) {
    if (r.u) images.add(r.u);
  }
  // 活动数据与参与记录一并删除，由外键级联完成
  db.prepare('DELETE FROM events WHERE id = ?').run(event.id);
  if (cfg) for (const u of images) cleanupUploadIfUnused(db, cfg, u);
  if (cfg && cfg.DEV) {
    // 开发环境打印，便于排查
    console.log(`[event] deleted event #${event.id}`);
  }
}

// 活动是否处于可参与/可抽奖的时间窗口
function assertEventOpen(event) {
  // 倒计时已开奖时优先提示“已开奖”，而不是笼统的“活动已结束”
  if (event.type === 'countdown' && Number(event.countdown_settled) === 1) throw new HttpError(403, '活动已开奖');
  if (event.status !== 'running') {
    throw new HttpError(403, event.status === 'draft' ? '活动尚未开始' : '活动已结束');
  }
  const now = Date.now();
  if (event.type === 'countdown') {
    if (event.draw_at && now >= new Date(event.draw_at).getTime()) throw new HttpError(403, '活动已到开奖时间');
  }
  if (event.start_at && now < new Date(event.start_at).getTime()) {
    throw new HttpError(403, `活动将于 ${fmtLocal(event.start_at)} 开始`);
  }
  if (event.end_at && now > new Date(event.end_at).getTime()) {
    throw new HttpError(403, '活动已结束');
  }
}

// ---------- 奖品 ----------

function prizeWinnersByPrize(db, eventId) {
  const map = new Map();
  for (const r of db.prepare('SELECT prize_id, phone FROM participants WHERE event_id = ? AND is_win = 1 AND prize_id IS NOT NULL').all(eventId)) {
    if (!map.has(r.prize_id)) map.set(r.prize_id, new Set());
    map.get(r.prize_id).add(r.phone);
  }
  return map;
}

function isFixedClaimed(p, winners) {
  if (!p || !p.fixed_phone) return false;
  const set = winners && winners.get(p.id);
  return !!(set && set.has(p.fixed_phone));
}

function listPrizes(db, eventId, opts = {}) {
  const rows = db.prepare('SELECT * FROM prizes WHERE event_id = ? ORDER BY sort ASC, id ASC').all(eventId);
  const winners = prizeWinnersByPrize(db, eventId);
  return rows.map((p) => prizeView(p, opts.publicOnly, isFixedClaimed(p, winners)));
}

function prizeView(p, publicOnly, fixedClaimed) {
  const claimed = !!fixedClaimed;
  const reserved = !!(p.fixed_phone && !claimed && Number(p.remaining) > 0);
  const out = {
    id: p.id,
    event_id: p.event_id,
    name: p.name,
    level: p.level,
    description: p.description,
    icon: p.icon,
    image: p.image || '',
    is_thanks: !!p.is_thanks,
    total: Number(p.total),
    remaining: Number(p.remaining),
    weight: Number(p.weight),
    need_address: !!p.need_address,
    sort: Number(p.sort),
  };
  if (publicOnly) {
    delete out.id;
    delete out.event_id;
    delete out.weight;
    delete out.sort;
    if (out.is_thanks) {
      out.total = 0;
      out.remaining = 0;
    } else if (reserved) {
      // 公开库存扣除内定预留的 1 份，不暴露内定信息
      out.remaining = Math.max(0, out.remaining - 1);
    }
  } else {
    out.fixed_phone = p.fixed_phone || '';
    out.fixed_name = p.fixed_name || '';
    out.fixed_claimed = claimed;
    out.fixed_reserved = reserved;
  }
  return out;
}

const PRIZE_IMAGE_RX = /^\/uploads\/prizes\/[A-Za-z0-9_-]{8,80}\.(png|jpg|jpeg|webp)$/;

// 内置奖品图标白名单（与前端 PRIZE_ICON_OPTIONS 对应）
const PRIZE_ICON_KEYS = new Set([
  'gift', 'trophy', 'medal', 'ticket', 'cash', 'coin', 'phone', 'iphone', 'ipad', 'macbook',
  'keyboard', 'headphone', 'earbuds', 'mic', 'watch', 'camera', 'cup', 'coffee', 'drink', 'tea',
  'snack', 'cake', 'bear', 'car', 'flight', 'hotel', 'meal', 'key', 'book', 'game',
  'lamp', 'flower', 'speaker', 'powerbank', 'bag', 'perfume', 'pen', 'umbrella', 'mystery',
]);
const PRIZE_ICON_KEY_RX = /^[a-z][a-z0-9-]{0,23}$/;

function normalizePrizeIcon(v) {
  const s = oneLine(v, 24);
  if (!s) return '';
  if (PRIZE_ICON_KEY_RX.test(s)) {
    if (!PRIZE_ICON_KEYS.has(s)) throw new HttpError(400, '奖品图标不存在，请重新选择');
    return s;
  }
  // 兼容历史单字/表情符号标识：沿用原有截断规则（最多 4 个字符）
  return Array.from(s).slice(0, 4).join('');
}

function normalizePrizeImage(v, fallback) {
  if (v === undefined || v === null) return fallback || '';
  const s = String(v).trim();
  if (!s) return '';
  if (s.length > 200 || !PRIZE_IMAGE_RX.test(s)) throw new HttpError(400, '奖品图片地址不正确，请重新上传');
  return s;
}

function normalizePrizePayload(body, existing) {
  const name = oneLine(body.name, 30);
  if (!name) throw new HttpError(400, '请填写奖品名称');
  const isThanks = body.is_thanks ? 1 : 0;
  const out = {
    name,
    level: oneLine(body.level, 20),
    description: oneLine(body.description, 100),
    icon: isThanks ? '' : normalizePrizeIcon(body.icon),
    image: normalizePrizeImage(body.image, existing ? existing.image : ''),
    is_thanks: isThanks,
    weight: clampInt(body.weight, 0, 1000000, 1),
    need_address: 0, // 发货方式由活动级 delivery_mode 决定，旧字段不再使用
    total: 0,
  };
  if (isThanks) {
    out.total = 0;
    // “谢谢参与”不展示自定义图片与图标，统一使用礼物图标
    out.image = '';
    out.icon = '';
    if (out.weight <= 0) out.weight = 1;
  } else {
    out.total = clampInt(body.total, 1, 1000000, 1);
  }
  if (existing && existing.id) out.id = existing.id;
  return out;
}

// 奖品内定：仅已开通权限的用户可设置；一个活动内一个手机号只能内定一个奖品
function normalizeFixedPayload(db, event, body, existing, allowFixed, prizeId) {
  let phone = body.fixed_phone !== undefined ? normalizePhone(body.fixed_phone || '') : (existing ? existing.fixed_phone || '' : '');
  let name = body.fixed_name !== undefined ? oneLine(body.fixed_name, 20) : (existing ? existing.fixed_name || '' : '');
  if (!phone) return { fixed_phone: '', fixed_name: '' };
  if (!allowFixed) throw new HttpError(403, '用户未开通奖品内定权限，请联系总后台管理员');
  if (!isPhone(phone)) throw new HttpError(400, '内定中奖人手机号需为 11 位手机号');
  const dup = db.prepare('SELECT id, name FROM prizes WHERE event_id = ? AND fixed_phone = ? AND id <> ?').get(event.id, phone, prizeId || 0);
  if (dup) throw new HttpError(409, `该手机号已内定为奖品「${dup.name}」`);
  // 保持原有内定手机号不变时允许保存（内定中奖后仍需能编辑奖品名称、库存等字段）
  const unchanged = !!(existing && existing.fixed_phone === phone);
  const part = db.prepare('SELECT drawn_at FROM participants WHERE event_id = ? AND phone = ?').get(event.id, phone);
  if (part && part.drawn_at && !unchanged) throw new HttpError(400, '该手机号已参与并完成抽奖，不能再设为内定中奖人');
  return { fixed_phone: phone, fixed_name: name };
}

// 奖品图片文件路径（仅允许上传目录 prizes 下的白名单文件名）
function prizeImagePath(cfg, url) {
  if (!url || !PRIZE_IMAGE_RX.test(url)) return null;
  const base = path.basename(String(url));
  if (!/^[A-Za-z0-9_-]{8,80}\.(png|jpg|jpeg|webp)$/.test(base)) return null;
  return path.join(cfg.UPLOAD_DIR, 'prizes', base);
}

// 若图片已不再被任何奖品或中奖记录引用，则删除文件
function cleanupUploadIfUnused(db, cfg, url) {
  if (!cfg || !url) return;
  try {
    const used = db.prepare('SELECT (SELECT COUNT(*) FROM prizes WHERE image = ?) + (SELECT COUNT(*) FROM participants WHERE prize_image = ?) AS c').get(url, url);
    if (used && Number(used.c) > 0) return;
    const fp = prizeImagePath(cfg, url);
    if (fp) fs.rmSync(fp, { force: true });
  } catch (_) {}
}

// 清理未被引用的临时上传文件（超过 24 小时）
function cleanupOrphanUploads(db, cfg) {
  try {
    const dir = path.join(cfg.UPLOAD_DIR, 'prizes');
    if (!fs.existsSync(dir)) return 0;
    const referenced = new Set();
    for (const r of db.prepare("SELECT DISTINCT image AS u FROM prizes WHERE image <> ''").all()) {
      if (r.u) referenced.add(path.basename(r.u));
    }
    for (const r of db.prepare("SELECT DISTINCT prize_image AS u FROM participants WHERE prize_image <> ''").all()) {
      if (r.u) referenced.add(path.basename(r.u));
    }
    let removed = 0;
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      if (!/^[A-Za-z0-9_-]{8,80}\.(png|jpg|jpeg|webp)$/.test(name)) continue;
      if (referenced.has(name)) continue;
      const fp = path.join(dir, name);
      try {
        const st = fs.statSync(fp);
        if (now - st.mtimeMs < 24 * 3600 * 1000) continue;
        fs.rmSync(fp, { force: true });
        removed += 1;
      } catch (_) {}
    }
    return removed;
  } catch (_) {
    return 0;
  }
}

// 校验并保存奖品图片（Data URL：PNG / JPEG / WebP，解码后不超过 2 MB）
function savePrizeImage(db, cfg, body) {
  const dataUrl = String((body && body.data) || '').trim();
  const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (!m) throw new HttpError(400, '图片格式不正确，请上传 PNG / JPG / WebP 图片');
  const b64 = m[2].replace(/\s+/g, '');
  let buf;
  try {
    buf = Buffer.from(b64, 'base64');
  } catch (_) {
    throw new HttpError(400, '图片数据无法解析，请重新选择图片');
  }
  const MAX_BYTES = 2 * 1024 * 1024;
  if (!buf.length) throw new HttpError(400, '图片内容为空');
  if (buf.length > MAX_BYTES) throw new HttpError(413, '图片不能超过 2 MB，请压缩后重试');
  const kind = sniffImage(buf);
  if (!kind) throw new HttpError(400, '仅支持 PNG / JPG / WebP 格式的图片');
  const dir = path.join(cfg.UPLOAD_DIR, 'prizes');
  fs.mkdirSync(dir, { recursive: true });
  const filename = crypto.randomBytes(12).toString('hex') + '.' + kind.ext;
  fs.writeFileSync(path.join(dir, filename), buf, { mode: 0o644 });
  return { url: '/uploads/prizes/' + filename, bytes: buf.length, width: kind.width, height: kind.height, format: kind.ext };
}

// 通过文件头与尺寸信息识别图片类型，拒绝伪造扩展名的内容
function sniffImage(buf) {
  if (buf.length < 24) return null;
  // PNG：8 字节签名 + IHDR
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    if (w <= 0 || h <= 0 || w > 20000 || h > 20000) return null;
    return { ext: 'png', width: w, height: h };
  }
  // JPEG：FF D8 FF，扫描 SOF 段取尺寸
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i += 1; continue; }
      let marker = buf[i + 1];
      while (marker === 0xff && i + 2 < buf.length) { i += 1; marker = buf[i + 1]; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) break;
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) return null;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (i + 8 >= buf.length) return null;
        const h = buf.readUInt16BE(i + 5);
        const w = buf.readUInt16BE(i + 7);
        if (w <= 0 || h <= 0 || w > 20000 || h > 20000) return null;
        return { ext: 'jpg', width: w, height: h };
      }
      i += 2 + len;
    }
    return null;
  }
  // WebP：RIFF....WEBP，读取 VP8 / VP8L / VP8X 尺寸
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' && buf.length >= 30) {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') {
      if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
      const w = buf.readUInt16LE(26) & 0x3fff;
      const h = buf.readUInt16LE(28) & 0x3fff;
      if (w <= 0 || h <= 0) return null;
      return { ext: 'webp', width: w, height: h };
    }
    if (chunk === 'VP8L') {
      if (buf[20] !== 0x2f) return null;
      const bits = buf.readUInt32LE(21);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >> 14) & 0x3fff) + 1;
      return { ext: 'webp', width: w, height: h };
    }
    if (chunk === 'VP8X') {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      if (w <= 0 || h <= 0) return null;
      return { ext: 'webp', width: w, height: h };
    }
    return null;
  }
  return null;
}

function addPrize(db, event, body, opts = {}) {
  const data = normalizePrizePayload(body, null);
  const fixed = data.is_thanks ? { fixed_phone: '', fixed_name: '' } : normalizeFixedPayload(db, event, body, null, !!opts.allowFixed, 0);
  const count = Number(db.prepare('SELECT COUNT(*) AS c FROM prizes WHERE event_id = ?').get(event.id).c);
  if (count >= 30) throw new HttpError(400, '每个活动最多配置 30 个奖品');
  const now = nowIso();
  const ins = db
    .prepare(
      `INSERT INTO prizes (event_id, name, level, description, icon, image, is_thanks, total, remaining, weight, need_address, sort, fixed_phone, fixed_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(event.id, data.name, data.level, data.description, data.icon, data.image, data.is_thanks, data.total, data.total, data.weight, data.need_address, count, fixed.fixed_phone, fixed.fixed_name);
  db.prepare('UPDATE events SET updated_at = ? WHERE id = ?').run(now, event.id);
  return prizeView(db.prepare('SELECT * FROM prizes WHERE id = ?').get(Number(ins.lastInsertRowid)), false, false);
}

function updatePrize(db, cfg, event, prizeId, body, opts = {}) {
  const old = db.prepare('SELECT * FROM prizes WHERE id = ? AND event_id = ?').get(prizeId, event.id);
  if (!old) throw new HttpError(404, '奖品不存在');
  const data = normalizePrizePayload(body, old);
  const fixed = data.is_thanks ? { fixed_phone: '', fixed_name: '' } : normalizeFixedPayload(db, event, body, old, !!opts.allowFixed, old.id);
  let remaining;
  if (data.is_thanks) {
    remaining = 0;
  } else {
    const delta = data.total - Number(old.total);
    remaining = Math.max(0, Number(old.remaining) + delta);
    if (Number(old.is_thanks) === 1) remaining = data.total; // 从"谢谢参与"改为实物奖品时重新计算库存
  }
  // 库存与内定约束：总数不能少于已中奖数量；未领取的内定必须保留至少 1 份库存
  const fixedClaimed = !!(fixed.fixed_phone && db.prepare('SELECT 1 AS ok FROM participants WHERE event_id = ? AND is_win = 1 AND prize_id = ? AND phone = ? LIMIT 1').get(event.id, prizeId, fixed.fixed_phone));
  if (!data.is_thanks) {
    const wonCount = Number(db.prepare('SELECT COUNT(*) AS c FROM participants WHERE event_id = ? AND prize_id = ? AND is_win = 1').get(event.id, prizeId).c);
    if (data.total < wonCount) {
      throw new HttpError(400, `奖品总数不能少于已中奖数量（${wonCount} 份）`);
    }
    if (fixed.fixed_phone && !fixedClaimed && remaining <= 0) {
      throw new HttpError(400, '该奖品库存已抽完，无法保留内定中奖名额，请先增加奖品数量或清空内定');
    }
  }
  db.prepare(
    `UPDATE prizes SET name = ?, level = ?, description = ?, icon = ?, image = ?, is_thanks = ?, total = ?, remaining = ?, weight = ?, need_address = ?, fixed_phone = ?, fixed_name = ? WHERE id = ? AND event_id = ?`
  ).run(data.name, data.level, data.description, data.icon, data.image, data.is_thanks, data.total, remaining, data.weight, data.need_address, fixed.fixed_phone, fixed.fixed_name, prizeId, event.id);
  db.prepare('UPDATE events SET updated_at = ? WHERE id = ?').run(nowIso(), event.id);
  if (old.image && old.image !== data.image) cleanupUploadIfUnused(db, cfg, old.image);
  const updated = db.prepare('SELECT * FROM prizes WHERE id = ?').get(prizeId);
  return prizeView(updated, false, fixedClaimed);
}

function deletePrize(db, cfg, event, prizeId) {
  const old = db.prepare('SELECT * FROM prizes WHERE id = ? AND event_id = ?').get(prizeId, event.id);
  if (!old) throw new HttpError(404, '奖品不存在');
  const r = db.prepare('DELETE FROM prizes WHERE id = ? AND event_id = ?').run(prizeId, event.id);
  if (Number(r.changes) !== 1) throw new HttpError(404, '奖品不存在');
  db.prepare('UPDATE events SET updated_at = ? WHERE id = ?').run(nowIso(), event.id);
  if (old.image) cleanupUploadIfUnused(db, cfg, old.image);
}

// ---------- 预录名单 ----------

function listPrelist(db, eventId, limit = 500) {
  const rows = db.prepare('SELECT id, name, phone, used, participant_id, created_at FROM prelist WHERE event_id = ? ORDER BY id DESC LIMIT ?').all(eventId, limit);
  const total = Number(db.prepare('SELECT COUNT(*) AS c FROM prelist WHERE event_id = ?').get(eventId).c);
  const used = Number(db.prepare('SELECT COUNT(*) AS c FROM prelist WHERE event_id = ? AND used = 1').get(eventId).c);
  return { total, used, items: rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone, used: !!r.used, participant_id: r.participant_id, created_at: r.created_at })) };
}

function parsePrelistText(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const items = [];
  const errors = [];
  let lineNo = 0;
  for (const rawLine of lines) {
    lineNo += 1;
    let line = rawLine.trim();
    if (!line) continue;
    // 跳过表头
    if (lineNo === 1 && /姓名|名字|name/i.test(line) && /手机|电话|phone|mobile/i.test(line)) continue;
    line = line.replace(/^[\s\d.、)]+/, ''); // 去掉行首序号
    const m = line.match(/1[3-9]\d{9}/g);
    if (!m) {
      errors.push({ line: lineNo, reason: '未找到 11 位手机号', text: rawLine.slice(0, 40) });
      continue;
    }
    const phone = m[m.length - 1];
    let name = line.replace(phone, '').replace(/[,\t，;；|/]+/g, ' ').replace(/\s+/g, ' ').trim();
    name = name.replace(/^[-—:：\s]+|[-—:：\s]+$/g, '');
    if (!name) {
      errors.push({ line: lineNo, reason: '缺少姓名', text: rawLine.slice(0, 40) });
      continue;
    }
    if (name.length > 20) name = name.slice(0, 20);
    items.push({ name, phone });
  }
  return { items, errors };
}

function importPrelist(db, event, text) {
  const raw = String(text || '');
  if (raw.length > 500 * 1024) throw new HttpError(413, '导入内容过大（单次最多 500KB）');
  const { items, errors } = parsePrelistText(raw);
  if (!items.length && !errors.length) throw new HttpError(400, '未解析到有效数据');
  let added = 0;
  let duplicated = 0;
  let addedErrors = errors;
  tx(db, () => {
    const exists = db.prepare('SELECT id FROM prelist WHERE event_id = ? AND phone = ?');
    const ins = db.prepare('INSERT INTO prelist (event_id, name, phone, created_at) VALUES (?, ?, ?, ?)');
    for (const it of items) {
      if (exists.get(event.id, it.phone)) {
        duplicated += 1;
        continue;
      }
      ins.run(event.id, it.name, it.phone, nowIso());
      added += 1;
    }
  });
  return { added, duplicated, skipped: addedErrors.length, errors: addedErrors.slice(0, 30) };
}

function clearPrelist(db, eventId) {
  const r = db.prepare('DELETE FROM prelist WHERE event_id = ?').run(eventId);
  return { deleted: Number(r.changes) };
}

// ---------- 参与者 ----------

function eventDeliveryMode(event) {
  return event && DELIVERY_MODES.includes(event.delivery_mode) ? event.delivery_mode : 'express';
}

// 中奖者实际生效的领取方式：express 快递邮寄 / onsite 线下当面领取 / ''（两者均可时尚未选择）
function effectiveReceiveMethod(p, event) {
  if (!p || !p.drawn_at || !p.is_win) return '';
  if (p.receive_method === 'express' || p.receive_method === 'onsite') return p.receive_method;
  const mode = eventDeliveryMode(event);
  if (mode === 'express') return 'express';
  if (mode === 'onsite') return 'onsite';
  return '';
}

// 中奖者后续流转状态：none / pending_method（待选领取方式）/ pending_address（待填地址）/ pending_ship（待发货）/ pending_claim（待线下发放）/ shipped（已发货或已领取）
function claimStatusOf(p, event) {
  if (!p || !p.drawn_at || !p.is_win) return 'none';
  if (p.shipped) return 'shipped';
  const method = effectiveReceiveMethod(p, event);
  if (!method) return 'pending_method';
  if (method === 'express') return p.address_json ? 'pending_ship' : 'pending_address';
  return 'pending_claim';
}

function parseAddress(p) {
  if (!p.address_json) return null;
  try { return JSON.parse(p.address_json); } catch (_) { return null; }
}

function participantView(p, event) {
  const ev = event || { delivery_mode: p.receive_method === 'onsite' ? 'onsite' : 'express' };
  const mode = eventDeliveryMode(ev);
  const method = effectiveReceiveMethod(p, ev);
  const drawn = !!p.drawn_at;
  const isWin = !!p.is_win;
  return {
    id: p.id,
    event_id: p.event_id,
    name: p.name,
    phone: p.phone,
    source: p.source,
    joined_at: p.joined_at,
    drawn,
    drawn_at: p.drawn_at || null,
    is_win: isWin,
    delivery_mode: mode,
    delivery_mode_label: DELIVERY_MODE_LABELS[mode],
    prize: drawn
      ? {
          id: p.prize_id || null,
          name: isWin ? p.prize_name : p.prize_name || '谢谢参与',
          level: isWin ? p.prize_level || '' : '',
          icon: isWin ? p.prize_icon || '' : '',
          image: isWin ? p.prize_image || '' : '',
          description: isWin ? p.prize_desc || '' : '',
        }
      : null,
    receive_method: method,
    receive_method_label: RECEIVE_METHOD_LABELS[method] || RECEIVE_METHOD_LABELS[''],
    need_address: method === 'express',
    claim_status: claimStatusOf(p, ev),
    address: parseAddress(p),
    address_at: p.address_at || null,
    shipped: !!p.shipped,
    tracking_no: p.tracking_no || '',
  };
}

// 面向参与者的当前状态
function participantSelfView(p, event) {
  const mode = eventDeliveryMode(event);
  const method = effectiveReceiveMethod(p, event);
  const base = {
    joined: true,
    name: p.name,
    phone: p.phone,
    joined_at: p.joined_at,
    drawn: !!p.drawn_at,
    drawn_at: p.drawn_at || null,
    is_win: !!p.is_win,
    prize: p.drawn_at
      ? {
          name: p.is_win ? p.prize_name : p.prize_name || '谢谢参与',
          level: p.is_win ? p.prize_level || '' : '',
          icon: p.is_win ? p.prize_icon || '' : '',
          image: p.is_win ? p.prize_image || '' : '',
          description: p.is_win ? p.prize_desc || '' : '',
        }
      : null,
    delivery_mode: mode,
    delivery_mode_label: DELIVERY_MODE_LABELS[mode],
    receive_method: method,
    receive_method_label: RECEIVE_METHOD_LABELS[method] || RECEIVE_METHOD_LABELS[''],
    claim_status: claimStatusOf(p, event),
    can_choose_method: !!(p.drawn_at && p.is_win && !p.shipped && mode === 'both'),
    need_address: method === 'express',
    address: parseAddress(p),
    address_at: p.address_at || null,
    shipped: !!p.shipped,
    tracking_no: p.tracking_no || '',
    pending_draw: event.type === 'countdown' && !p.drawn_at && !!event.draw_at,
  };
  return base;
}

function listParticipants(db, eventId, opts = {}) {
  const where = ['event_id = ?'];
  const args = [eventId];
  if (opts.winOnly) where.push('is_win = 1');
  if (opts.method === 'express' || opts.method === 'onsite') {
    where.push('is_win = 1 AND receive_method = ?');
    args.push(opts.method);
  } else if (opts.method === 'none') {
    where.push("is_win = 1 AND receive_method = ''");
  }
  if (opts.pendingMethod) where.push("is_win = 1 AND receive_method = ''");
  if (opts.needAddress) where.push("is_win = 1 AND receive_method = 'express'");
  if (opts.addressOnly) where.push("is_win = 1 AND receive_method = 'express' AND address_json IS NOT NULL");
  if (opts.unfilled) where.push("is_win = 1 AND (receive_method = '' OR (receive_method = 'express' AND address_json IS NULL))");
  if (opts.unshipped) where.push("is_win = 1 AND shipped = 0 AND ((receive_method = 'express' AND address_json IS NOT NULL) OR receive_method = 'onsite')");
  if (opts.shipped) where.push('is_win = 1 AND shipped = 1');
  if (opts.q) {
    where.push("(name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR address_json LIKE ? ESCAPE '\\')");
    const q = '%' + String(opts.q).replace(/[\\%_]/g, '\\$&') + '%';
    args.push(q, q, q);
  }
  const limit = clampInt(opts.limit, 1, 1000, 200);
  const ev = getEventByIdRaw(db, eventId) || { delivery_mode: 'express' };
  const rows = db.prepare(`SELECT * FROM participants WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, limit);
  return rows.map((p) => participantView(p, ev));
}

function getParticipantById(db, id) {
  return db.prepare('SELECT * FROM participants WHERE id = ?').get(id) || null;
}

function submitAddress(db, event, participant, body) {
  const p = getParticipantById(db, participant.id) || participant;
  const mode = eventDeliveryMode(event);
  const method = effectiveReceiveMethod(p, event);
  if (!p.drawn_at || !p.is_win) {
    throw new HttpError(400, '本次未中奖，无需填写收货地址');
  }
  if (p.receive_method === '' && mode === 'both') {
    throw new HttpError(400, '请先选择领取方式为“快递邮寄”，再填写收货地址');
  }
  if (method !== 'express') {
    throw new HttpError(400, mode === 'onsite' ? '本活动为线下当面领取，无需填写收货地址' : '你已选择线下当面领取，如需邮寄请先切换领取方式');
  }
  if (p.shipped) throw new HttpError(400, '奖品已寄出，如需修改地址请联系主办方');
  const name = oneLine(body.name, 20);
  const phone = normalizePhone(body.phone);
  const region = oneLine(body.region, 100);
  const detail = str(body.detail, 200).trim();
  if (!name) throw new HttpError(400, '请填写收货人姓名');
  if (!isPhone(phone)) throw new HttpError(400, '请填写正确的收货手机号');
  if (!region) throw new HttpError(400, '请填写所在地区（省/市/区）');
  if (detail.length < 4) throw new HttpError(400, '请填写详细收货地址');
  const addr = { name, phone, region, detail };
  const now = nowIso();
  db.prepare("UPDATE participants SET address_json = ?, address_at = ?, receive_method = 'express', need_address = 1 WHERE id = ?").run(JSON.stringify(addr), now, p.id);
  return { address: addr, address_at: now };
}

// 中奖者选择/切换领取方式（仅“两者均可”的活动）
function setReceiveMethod(db, event, participant, method) {
  const m = String(method || '');
  if (!['express', 'onsite'].includes(m)) throw new HttpError(400, '请选择正确的领取方式');
  const p = getParticipantById(db, participant.id);
  if (!p) throw new HttpError(404, '参与记录不存在');
  if (!p.drawn_at || !p.is_win) throw new HttpError(400, '未中奖无需选择领取方式');
  if (p.shipped) throw new HttpError(400, '奖品已发放，不能修改领取方式');
  if (eventDeliveryMode(event) !== 'both') throw new HttpError(400, '本活动发放方式已固定，不支持切换领取方式');
  db.prepare('UPDATE participants SET receive_method = ?, need_address = ? WHERE id = ?').run(m, m === 'express' ? 1 : 0, p.id);
  return getParticipantById(db, p.id);
}

function setShipping(db, participantId, body) {
  const p = getParticipantById(db, participantId);
  if (!p) throw new HttpError(404, '参与者不存在');
  if (!p.is_win || !p.drawn_at) throw new HttpError(400, '该参与者未中奖');
  const ev = getEventByIdRaw(db, p.event_id) || { delivery_mode: 'express' };
  const method = effectiveReceiveMethod(p, ev);
  const shipped = body.shipped ? 1 : 0;
  const trackingNo = oneLine(body.tracking_no, 60);
  if (shipped) {
    if (!method) throw new HttpError(400, '中奖者尚未选择领取方式，请先让中奖者选择快递邮寄或线下领取后再确认发放');
    if (method === 'express' && !p.address_json) throw new HttpError(400, '中奖者尚未填写收货地址，无法标记已发货');
  }
  const finalTracking = shipped && method === 'express' ? trackingNo : '';
  db.prepare('UPDATE participants SET shipped = ?, tracking_no = ? WHERE id = ?').run(shipped, finalTracking, p.id);
  return participantView(getParticipantById(db, p.id), ev);
}

// ---------- 抽奖 ----------

// 按权重从剩余奖品中抽取；内定手机号优先必中指定奖品；谢谢参与不扣库存
function pickPrize(db, eventId, phone = '', depth = 0) {
  const prizes = db.prepare('SELECT * FROM prizes WHERE event_id = ? ORDER BY sort ASC, id ASC').all(eventId);
  const winners = prizeWinnersByPrize(db, eventId);
  const claimed = (p) => isFixedClaimed(p, winners);
  // 内定中奖人：命中手机号且该奖品仍有库存时直接获得
  if (phone) {
    const fixed = prizes.find((p) => !Number(p.is_thanks) && p.fixed_phone && p.fixed_phone === phone && Number(p.remaining) > 0 && !claimed(p));
    if (fixed) {
      const upd = db.prepare('UPDATE prizes SET remaining = remaining - 1 WHERE id = ? AND remaining > 0').run(fixed.id);
      if (Number(upd.changes) === 1) return { prize: fixed, win: true };
    }
  }
  const cands = prizes.filter((p) => {
    if (!(Number(p.weight) > 0)) return false;
    if (Number(p.is_thanks) === 1) return true;
    const rem = Number(p.remaining);
    if (rem <= 0) return false;
    // 未领取的内定奖品保留 1 份库存，其他参与者只能抽走剩余部分
    if (p.fixed_phone && !claimed(p) && rem <= 1) return false;
    return true;
  });
  if (!cands.length) return null;
  const totalW = cands.reduce((a, p) => a + Number(p.weight), 0);
  let r = crypto.randomInt(totalW); // 加密安全随机数，范围 [0, totalW)
  let chosen = cands[cands.length - 1];
  for (const p of cands) {
    r -= Number(p.weight);
    if (r < 0) {
      chosen = p;
      break;
    }
  }
  if (Number(chosen.is_thanks) === 1) return { prize: chosen, win: false };
  const cond = chosen.fixed_phone && !claimed(chosen) ? 'remaining > 1' : 'remaining > 0';
  const upd = db.prepare(`UPDATE prizes SET remaining = remaining - 1 WHERE id = ? AND ${cond}`).run(chosen.id);
  if (Number(upd.changes) !== 1) {
    if (depth < 5) return pickPrize(db, eventId, phone, depth + 1);
    return null;
  }
  return { prize: chosen, win: true };
}

// 为参与者写入抽奖结果（需在事务中调用）
function applyDraw(db, event, participant, nowStr) {
  const pick = pickPrize(db, event.id, participant.phone || '');
  const prize = pick ? pick.prize : null;
  const isWin = !!(pick && pick.win);
  const prizeName = prize ? prize.name : '谢谢参与';
  const prizeLevel = prize && !Number(prize.is_thanks) ? prize.level : '';
  const prizeIcon = prize ? prize.icon || '' : '';
  const prizeImage = isWin && prize ? prize.image || '' : '';
  const prizeDesc = prize && !Number(prize.is_thanks) ? prize.description : '';
  // 中奖时按活动发放方式决定领取方式：快递邮寄直接待填地址；线下直接线下领取；“两者均可”由中奖者稍后自行选择
  const mode = eventDeliveryMode(event);
  let receiveMethod = '';
  if (isWin) receiveMethod = mode === 'onsite' ? 'onsite' : mode === 'express' ? 'express' : '';
  const needAddress = receiveMethod === 'express' ? 1 : 0;
  db.prepare(
    `UPDATE participants SET drawn_at = ?, prize_id = ?, is_win = ?, prize_name = ?, prize_level = ?, prize_icon = ?, prize_desc = ?, prize_image = ?,
       receive_method = ?, need_address = ?
     WHERE id = ? AND drawn_at IS NULL`
  ).run(nowStr, prize ? prize.id : null, isWin ? 1 : 0, prizeName, prizeLevel, prizeIcon, prizeDesc, prizeImage, receiveMethod, needAddress, participant.id);
  return db.prepare('SELECT * FROM participants WHERE id = ?').get(participant.id);
}

// 立即抽奖（大转盘 / 刮刮奖 / 摇一摇）
function drawNow(db, event, participant) {
  if (event.type === 'countdown') {
    throw new HttpError(400, '本活动为倒计时开奖，请等待开奖时间自动揭晓');
  }
  assertEventOpen(event);
  return tx(db, () => {
    const fresh = db.prepare('SELECT * FROM participants WHERE id = ?').get(participant.id);
    if (!fresh) throw new HttpError(404, '参与记录不存在');
    if (fresh.drawn_at) throw new HttpError(409, '你已经抽过奖了，每人仅有一次机会');
    const updated = applyDraw(db, event, fresh, nowIso());
    return participantSelfView(updated, event);
  });
}

// 倒计时开奖结算（幂等，可重复调用）
function settleCountdown(db, eventId, now = Date.now()) {
  return tx(db, () => {
    const ev = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
    if (!ev || ev.type !== 'countdown' || !ev.draw_at || ev.status !== 'running' || Number(ev.countdown_settled) === 1) return ev;
    if (now < new Date(ev.draw_at).getTime()) return ev;
    const nowStr = new Date(now).toISOString();
    const rows = db.prepare('SELECT * FROM participants WHERE event_id = ? AND drawn_at IS NULL ORDER BY id ASC').all(eventId);
    for (const p of rows) applyDraw(db, ev, p, nowStr);
    db.prepare("UPDATE events SET countdown_settled = 1, status = 'ended', updated_at = ? WHERE id = ?").run(nowStr, eventId);
    return db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
  });
}

// 定时器：自动结算到点的倒计时活动
function startCountdownTimer(db, logger) {
  const tick = () => {
    try {
      const rows = db
        .prepare("SELECT id FROM events WHERE type = 'countdown' AND status = 'running' AND countdown_settled = 0 AND draw_at IS NOT NULL AND draw_at <= ?")
        .all(new Date().toISOString());
      for (const r of rows) {
        try {
          settleCountdown(db, r.id);
          if (logger) logger(`倒计时活动 #${r.id} 已自动开奖`);
        } catch (err) {
          if (logger) logger(`倒计时活动 #${r.id} 开奖失败: ${err.message}`);
        }
      }
    } catch (err) {
      if (logger) logger(`倒计时定时任务异常: ${err.message}`);
    }
  };
  const timer = setInterval(tick, 5000);
  if (timer.unref) timer.unref();
  tick();
  return timer;
}

// ---------- 视图 ----------

function publicEventView(db, event) {
  const prizes = listPrizes(db, event.id, { publicOnly: true });
  const participantCount = Number(db.prepare('SELECT COUNT(*) AS c FROM participants WHERE event_id = ?').get(event.id).c);
  return {
    code: event.code,
    title: event.title,
    subtitle: event.subtitle,
    description: event.description,
    rules_text: event.rules_text,
    type: event.type,
    type_label: TYPE_LABELS[event.type] || event.type,
    join_mode: event.join_mode,
    require_sms: !!event.require_sms,
    status: event.status,
    start_at: event.start_at,
    end_at: event.end_at,
    draw_at: event.draw_at,
    countdown_settled: !!event.countdown_settled,
    collect_address: eventDeliveryMode(event) === 'express',
    delivery_mode: eventDeliveryMode(event),
    delivery_mode_label: DELIVERY_MODE_LABELS[eventDeliveryMode(event)],
    theme: event.theme,
    merchant_name: event.merchant_name,
    prizes,
    participant_count: participantCount,
    server_time: nowIso(),
  };
}

function screenData(db, event) {
  const prizes = listPrizes(db, event.id, { publicOnly: true });
  const stats = db
    .prepare(
      `SELECT COUNT(*) AS joined,
              SUM(CASE WHEN drawn_at IS NOT NULL THEN 1 ELSE 0 END) AS drawn,
              SUM(CASE WHEN is_win = 1 THEN 1 ELSE 0 END) AS winners
       FROM participants WHERE event_id = ?`
    )
    .get(event.id);
  const winners = db
    .prepare("SELECT name, prize_name, prize_level, prize_icon, prize_image, drawn_at FROM participants WHERE event_id = ? AND is_win = 1 ORDER BY drawn_at DESC, id DESC LIMIT 30")
    .all(event.id)
    .map((w) => ({ name: maskName(w.name), prize_name: w.prize_name, prize_level: w.prize_level, prize_icon: w.prize_icon, prize_image: w.prize_image || '', drawn_at: w.drawn_at }));
  return {
    title: event.title,
    subtitle: event.subtitle,
    type: event.type,
    type_label: TYPE_LABELS[event.type] || event.type,
    delivery_mode: eventDeliveryMode(event),
    delivery_mode_label: DELIVERY_MODE_LABELS[eventDeliveryMode(event)],
    theme: event.theme,
    status: event.status,
    code: event.code,
    draw_at: event.draw_at,
    countdown_settled: !!event.countdown_settled,
    start_at: event.start_at,
    end_at: event.end_at,
    merchant_name: event.merchant_name,
    prizes,
    stats: {
      joined: Number(stats.joined || 0),
      drawn: Number(stats.drawn || 0),
      winners: Number(stats.winners || 0),
    },
    recent_winners: winners,
    server_time: nowIso(),
  };
}

// ---------- 导出 ----------

function exportParticipantsCsv(db, event) {
  const rows = db.prepare('SELECT * FROM participants WHERE event_id = ? ORDER BY id ASC').all(event.id);
  const mode = eventDeliveryMode(event);
  const header = [
    '序号', '姓名', '手机号', '参与来源', '加入时间', '是否已抽奖', '抽奖时间', '是否中奖', '奖品', '奖品等级',
    '活动发放方式', '领取方式', '收货人', '收货手机号', '所在地区', '详细地址', '地址填写时间', '是否已发放', '快递单号',
  ];
  const out = [header];
  rows.forEach((p, i) => {
    const method = effectiveReceiveMethod(p, event);
    const addr = method === 'express' ? parseAddress(p) || {} : {};
    const shipText = p.shipped ? (method === 'onsite' ? '已领取' : '已发货') : '否';
    out.push([
      i + 1, p.name, p.phone, p.source === 'list' ? '预录名单' : '游客加入', fmtLocal(p.joined_at), p.drawn_at ? '是' : '否', fmtLocal(p.drawn_at),
      p.is_win ? '是' : '否', p.drawn_at ? (p.is_win ? p.prize_name : p.prize_name || '谢谢参与') : '', p.is_win ? p.prize_level : '',
      DELIVERY_MODE_LABELS[mode], p.drawn_at && p.is_win ? RECEIVE_METHOD_LABELS[method] : '',
      addr.name || '', addr.phone || '', addr.region || '', addr.detail || '', method === 'express' ? fmtLocal(p.address_at) : '',
      shipText, p.shipped && method === 'express' ? p.tracking_no || '' : '',
    ]);
  });
  return out;
}

// 全局中奖名单（总后台导出/展示）
function listAllWinners(db, opts = {}) {
  const where = ['p.is_win = 1'];
  const args = [];
  if (opts.method === 'express' || opts.method === 'onsite') {
    where.push('p.receive_method = ?');
    args.push(opts.method);
  } else if (opts.method === 'none') {
    where.push("p.receive_method = ''");
  }
  if (opts.pendingMethod) where.push("p.receive_method = ''");
  if (opts.needAddress) where.push("p.receive_method = 'express'");
  if (opts.addressOnly) where.push("p.receive_method = 'express' AND p.address_json IS NOT NULL");
  if (opts.unfilled) where.push("(p.receive_method = '' OR (p.receive_method = 'express' AND p.address_json IS NULL))");
  if (opts.unshipped) where.push("p.shipped = 0 AND ((p.receive_method = 'express' AND p.address_json IS NOT NULL) OR p.receive_method = 'onsite')");
  if (opts.shipped) where.push('p.shipped = 1');
  if (opts.eventId) { where.push('p.event_id = ?'); args.push(opts.eventId); }
  if (opts.q) {
    where.push("(p.name LIKE ? ESCAPE '\\' OR p.phone LIKE ? ESCAPE '\\' OR e.title LIKE ? ESCAPE '\\' OR p.address_json LIKE ? ESCAPE '\\')");
    const q = '%' + String(opts.q).replace(/[\\%_]/g, '\\$&') + '%';
    args.push(q, q, q, q);
  }
  const limit = clampInt(opts.limit, 1, 2000, 300);
  const rows = db
    .prepare(
      `SELECT p.*, e.title AS event_title, e.code AS event_code, e.type AS event_type, e.delivery_mode AS event_delivery_mode,
              e.merchant_id, m.display_name AS merchant_name, m.username AS merchant_username
       FROM participants p JOIN events e ON e.id = p.event_id JOIN merchants m ON m.id = e.merchant_id
       WHERE ${where.join(' AND ')} ORDER BY p.drawn_at DESC, p.id DESC LIMIT ?`
    )
    .all(...args, limit);
  return rows.map((p) => {
    const ev = { delivery_mode: p.event_delivery_mode || 'express' };
    const method = effectiveReceiveMethod(p, ev);
    return {
      id: p.id,
      event_id: p.event_id,
      event_title: p.event_title,
      event_code: p.event_code,
      event_type: p.event_type,
      delivery_mode: eventDeliveryMode(ev),
      delivery_mode_label: DELIVERY_MODE_LABELS[eventDeliveryMode(ev)],
      merchant_id: p.merchant_id,
      merchant_name: p.merchant_name,
      merchant_username: p.merchant_username,
      name: p.name,
      phone: p.phone,
      prize_name: p.prize_name,
      prize_level: p.prize_level,
      prize_icon: p.prize_icon,
      prize_image: p.prize_image || '',
      drawn_at: p.drawn_at,
      receive_method: method,
      receive_method_label: RECEIVE_METHOD_LABELS[method] || RECEIVE_METHOD_LABELS[''],
      claim_status: claimStatusOf(p, ev),
      need_address: method === 'express',
      address: method === 'express' ? parseAddress(p) : null,
      address_at: method === 'express' ? p.address_at || null : null,
      shipped: !!p.shipped,
      tracking_no: p.tracking_no || '',
    };
  });
}

function exportWinnersCsv(db, opts = {}) {
  const winners = listAllWinners(db, Object.assign({ limit: 2000 }, opts));
  const header = ['序号', '活动名称', '所属用户', '奖品', '奖品等级', '中奖人', '手机号', '中奖时间', '活动发放方式', '领取方式', '收货人', '收货手机号', '所在地区', '详细地址', '地址填写时间', '是否已发放', '快递单号'];
  const out = [header];
  winners.forEach((w, i) => {
    const isExpress = w.receive_method === 'express';
    const a = (isExpress && w.address) || {};
    const shipText = w.shipped ? (w.receive_method === 'onsite' ? '已领取' : '已发货') : '否';
    out.push([
      i + 1, w.event_title, `${w.merchant_name}(${w.merchant_username})`, w.prize_name, w.prize_level, w.name, w.phone, fmtLocal(w.drawn_at),
      w.delivery_mode_label, w.receive_method_label, a.name || '', a.phone || '', a.region || '', a.detail || '', isExpress ? fmtLocal(w.address_at) : '',
      shipText, w.shipped && isExpress ? w.tracking_no || '' : '',
    ]);
  });
  return out;
}

module.exports = {
  EVENT_TYPES,
  JOIN_MODES,
  THEMES,
  DELIVERY_MODES,
  DELIVERY_MODE_LABELS,
  RECEIVE_METHOD_LABELS,
  TYPE_LABELS,
  JOIN_MODE_LABELS,
  listEvents,
  getEventById,
  getEventByCode,
  getEventByIdRaw,
  eventView,
  createEvent,
  updateEvent,
  setEventStatus,
  deleteEvent,
  assertEventOpen,
  listPrizes,
  prizeView,
  addPrize,
  updatePrize,
  deletePrize,
  savePrizeImage,
  cleanupOrphanUploads,
  cleanupUploadIfUnused,
  listPrelist,
  parsePrelistText,
  importPrelist,
  clearPrelist,
  participantView,
  participantSelfView,
  listParticipants,
  getParticipantById,
  submitAddress,
  setReceiveMethod,
  setShipping,
  drawNow,
  settleCountdown,
  startCountdownTimer,
  publicEventView,
  screenData,
  exportParticipantsCsv,
  listAllWinners,
  exportWinnersCsv,
};
