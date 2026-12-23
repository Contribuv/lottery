'use strict';

// 总后台 API（仅通过飞牛统一网关访问，需要 NAS 管理员身份）

const os = require('os');
const {
  HttpError,
  readJson,
  oneLine,
  sendJson,
  sendCsv,
  nowIso,
  clampInt,
  randomDigits,
  isPhone,
  normalizePhone,
  str,
  proxyPublicEndpoint,
  effectiveSiteUrl,
} = require('../util');
const { validatePassword, validateUsername, hashPassword, getAdmin } = require('../auth');
const { getConfig, saveConfig } = require('../db');
const { isSmsReady, aliyunSendSms, logSms } = require('../sms');
const services = require('../services');
const { FnosStore } = require('../fnos-certs');
const { restartScript, triggerRestart } = require('../restart');

const SECRET_MASK = '********';

// 本机可用的局域网 IPv4 地址：优先 192.168 / 10 / 172.16-31 私网地址，跳过虚拟网卡与回环
function lanIPv4List() {
  const out = [];
  let ifs = {};
  try { ifs = os.networkInterfaces(); } catch (_) {}
  const skipName = /vethernet|wsl|hyper-v|docker|virtualbox|vmware|vmnet|loopback|tailscale/i;
  Object.keys(ifs || {}).forEach((name) => {
    if (skipName.test(name)) return;
    (ifs[name] || []).forEach((info) => {
      if (!info || info.internal) return;
      const family = typeof info.family === 'string' ? info.family : (info.family === 4 ? 'IPv4' : '');
      if (family !== 'IPv4') return;
      const ip = String(info.address || '').trim();
      if (ip && !out.includes(ip)) out.push(ip);
    });
  });
  const rank = (ip) => {
    if (/^192\.168\./.test(ip)) return 0;
    if (/^10\./.test(ip)) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    if (/^169\.254\./.test(ip)) return 9;
    return 3;
  };
  return out.sort((a, b) => rank(a) - rank(b));
}

// 保存前校验代理配置：先校验端口范围，再校验不能与主服务端口冲突，最后在启用时加载证书
function validateProxySettings(settings, httpPort, defaultProxyPort, store) {
  const s = settings || {};
  const enabled = s.proxy_enabled !== undefined ? !!s.proxy_enabled : !!s.proxyEnabled;
  const rawPort = s.proxy_port !== undefined ? s.proxy_port : s.proxyPort;
  const domain = oneLine(s.proxy_cert_domain !== undefined ? s.proxy_cert_domain : s.proxyCertDomain, 100);
  let port = rawPort;
  if (port === 0 || port === null || port === undefined || port === '') port = defaultProxyPort;
  const n = typeof port === 'number' || typeof port === 'string' ? Number(port) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new HttpError(400, 'HTTPS 端口无效，请填写 1-65535 之间的端口');
  }
  if (n === httpPort) {
    throw new HttpError(400, '内置反向代理端口不能与主服务端口相同');
  }
  if (!enabled) return null;
  if (!domain) {
    throw new HttpError(400, '启用内置反向代理时请选择飞牛证书');
  }
  try {
    return store.certificate(domain);
  } catch (err) {
    throw new HttpError(400, '无法使用所选证书：' + ((err && err.message) || err));
  }
}

function merchantView(m) {
  return {
    id: m.id,
    username: m.username,
    display_name: m.display_name,
    phone: m.phone || '',
    note: m.note || '',
    status: m.status,
    can_fix_prize: !!Number(m.can_fix_prize || 0),
    created_at: m.created_at,
    updated_at: m.updated_at,
    created_by: m.created_by || '',
    event_count: Number(m.event_count || 0),
    participant_count: Number(m.participant_count || 0),
  };
}

function register(router, { db, cfg, proxyLog, getProxy }) {
  function certStore() {
    return new FnosStore(cfg.FNOS_CERT_INDEX, cfg.FNOS_SSL_DIR);
  }

  function admin(req, requireIsAdmin = true) {
    const a = getAdmin(req);
    if (!a) throw new HttpError(401, '请通过飞牛 fnOS 统一网关访问总后台');
    if (requireIsAdmin && !a.isAdmin) throw new HttpError(403, '仅飞牛 fnOS 管理员账号可访问总后台');
    return a;
  }

  function mustEvent(id) {
    const ev = services.getEventById(db, Number(id));
    if (!ev) throw new HttpError(404, '活动不存在');
    return ev;
  }

  // ---------- 身份 ----------

  router.get('/api/admin/me', (req, res) => {
    const a = admin(req, false);
    sendJson(res, 200, { admin: { uid: a.uid, username: a.username, isAdmin: a.isAdmin }, version: cfg.VERSION, site_title: getConfig(db, cfg).site_title });
  });

  // ---------- 概览 ----------

  router.get('/api/admin/overview', (req, res) => {
    admin(req);
    const mRow = db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active FROM merchants").get();
    const eRow = db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running FROM events").get();
    const pRow = db
      .prepare(
        `SELECT COUNT(*) AS participants, SUM(CASE WHEN is_win = 1 THEN 1 ELSE 0 END) AS winners,
                SUM(CASE WHEN is_win = 1 AND receive_method = 'express' AND address_json IS NOT NULL THEN 1 ELSE 0 END) AS addresses,
                SUM(CASE WHEN is_win = 1 AND receive_method = 'onsite' THEN 1 ELSE 0 END) AS onsite,
                SUM(CASE WHEN is_win = 1 AND receive_method = '' THEN 1 ELSE 0 END) AS pending_method,
                SUM(CASE WHEN is_win = 1 AND shipped = 0 AND ((receive_method = 'express' AND address_json IS NOT NULL) OR receive_method = 'onsite') THEN 1 ELSE 0 END) AS unshipped,
                SUM(CASE WHEN is_win = 1 AND shipped = 1 THEN 1 ELSE 0 END) AS shipped,
                SUM(CASE WHEN is_win = 1 AND (receive_method = '' OR (receive_method = 'express' AND address_json IS NULL)) THEN 1 ELSE 0 END) AS unfilled
         FROM participants`
      )
      .get();
    const events = services.listEvents(db).slice(0, 8);
    const winners = services.listAllWinners(db, { limit: 8 });
    const conf = getConfig(db, cfg);
    const lanIps = lanIPv4List();
    sendJson(res, 200, {
      stats: {
        merchants: Number(mRow.total || 0),
        active_merchants: Number(mRow.active || 0),
        events: Number(eRow.total || 0),
        running_events: Number(eRow.running || 0),
        participants: Number(pRow.participants || 0),
        winners: Number(pRow.winners || 0),
        addresses: Number(pRow.addresses || 0),
        onsite: Number(pRow.onsite || 0),
        pending_method: Number(pRow.pending_method || 0),
        unshipped: Number(pRow.unshipped || 0),
        shipped: Number(pRow.shipped || 0),
        unfilled: Number(pRow.unfilled || 0),
      },
      recent_events: events,
      recent_winners: winners,
      system: {
        version: cfg.VERSION,
        http_port: cfg.HTTP_PORT,
        proxy_port_default: cfg.HTTPS_PORT,
        proxy_enabled: !!conf.proxy_enabled,
        proxy_port: conf.proxy_port || cfg.HTTPS_PORT,
        proxy_cert_domain: conf.proxy_cert_domain || '',
        gateway_prefix: cfg.GATEWAY_PREFIX,
        lan_ip: lanIps[0] || '',
        lan_ips: lanIps,
        sms_ready: cfg.SMS_DEBUG || isSmsReady(conf.sms),
        sms_debug: !!cfg.SMS_DEBUG,
        site_url: conf.site_url,
      },
    });
  });

  // ---------- 用户管理 ----------

  router.get('/api/admin/merchants', (req, res) => {
    admin(req);
    const rows = db
      .prepare(
        `SELECT m.*,
          (SELECT COUNT(*) FROM events e WHERE e.merchant_id = m.id) AS event_count,
          (SELECT COUNT(*) FROM participants p JOIN events e ON e.id = p.event_id WHERE e.merchant_id = m.id) AS participant_count
         FROM merchants m ORDER BY m.id DESC`
      )
      .all();
    sendJson(res, 200, { merchants: rows.map(merchantView) });
  });

  router.post('/api/admin/merchants', async (req, res) => {
    const a = admin(req);
    const body = await readJson(req, 16 * 1024);
    const username = validateUsername(body.username);
    const password = validatePassword(body.password);
    const displayName = oneLine(body.display_name, 30) || username;
    const phone = oneLine(body.phone, 20);
    const note = oneLine(body.note, 100);
    const canFix = body.can_fix_prize ? 1 : 0;
    if (phone && !/^[0-9+\-\s]{5,20}$/.test(phone)) throw new HttpError(400, '联系电话格式不正确');
    const dup = db.prepare('SELECT id FROM merchants WHERE username = ?').get(username);
    if (dup) throw new HttpError(409, '该用户账号已存在，请更换账号名');
    const now = nowIso();
    const ins = db
      .prepare('INSERT INTO merchants (username, password_hash, display_name, phone, note, status, created_at, updated_at, created_by, can_fix_prize) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(username, hashPassword(password), displayName, phone, note, 'active', now, now, a.username || a.uid, canFix);
    const row = db.prepare('SELECT * FROM merchants WHERE id = ?').get(Number(ins.lastInsertRowid));
    sendJson(res, 200, { merchant: merchantView(row) });
  });

  router.put('/api/admin/merchants/:id', async (req, res, params) => {
    admin(req);
    const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(Number(params.id));
    if (!m) throw new HttpError(404, '用户不存在');
    const body = await readJson(req, 16 * 1024);
    const displayName = body.display_name !== undefined ? oneLine(body.display_name, 30) : m.display_name;
    if (!displayName) throw new HttpError(400, '请填写用户名称');
    const phone = body.phone !== undefined ? oneLine(body.phone, 20) : m.phone;
    if (phone && !/^[0-9+\-\s]{5,20}$/.test(phone)) throw new HttpError(400, '联系电话格式不正确');
    const note = body.note !== undefined ? oneLine(body.note, 100) : m.note;
    let status = m.status;
    if (body.status !== undefined) {
      if (!['active', 'disabled'].includes(body.status)) throw new HttpError(400, '状态不正确');
      status = body.status;
    }
    const canFix = body.can_fix_prize !== undefined ? (body.can_fix_prize ? 1 : 0) : Number(m.can_fix_prize || 0);
    db.prepare('UPDATE merchants SET display_name = ?, phone = ?, note = ?, status = ?, can_fix_prize = ?, updated_at = ? WHERE id = ?').run(displayName, phone, note, status, canFix, nowIso(), m.id);
    // 关闭内定权限时同步清除该用户所有奖品的内定设置，释放预留库存
    if (!canFix) {
      db.prepare("UPDATE prizes SET fixed_phone = '', fixed_name = '' WHERE fixed_phone <> '' AND event_id IN (SELECT id FROM events WHERE merchant_id = ?)").run(m.id);
    }
    if (status === 'disabled') db.prepare('DELETE FROM merchant_sessions WHERE merchant_id = ?').run(m.id);
    const row = db
      .prepare(
        `SELECT m.*,
          (SELECT COUNT(*) FROM events e WHERE e.merchant_id = m.id) AS event_count,
          (SELECT COUNT(*) FROM participants p JOIN events e ON e.id = p.event_id WHERE e.merchant_id = m.id) AS participant_count
         FROM merchants m WHERE m.id = ?`
      )
      .get(m.id);
    sendJson(res, 200, { merchant: merchantView(row) });
  });

  router.post('/api/admin/merchants/:id/reset-password', async (req, res, params) => {
    admin(req);
    const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(Number(params.id));
    if (!m) throw new HttpError(404, '用户不存在');
    const body = await readJson(req, 8 * 1024);
    const password = validatePassword(body.password);
    db.prepare('UPDATE merchants SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(password), nowIso(), m.id);
    db.prepare('DELETE FROM merchant_sessions WHERE merchant_id = ?').run(m.id);
    sendJson(res, 200, { ok: true });
  });

  router.delete('/api/admin/merchants/:id', (req, res, params) => {
    admin(req);
    const m = db.prepare('SELECT * FROM merchants WHERE id = ?').get(Number(params.id));
    if (!m) throw new HttpError(404, '用户不存在');
    const n = Number(db.prepare('SELECT COUNT(*) AS c FROM events WHERE merchant_id = ?').get(m.id).c);
    if (n > 0) throw new HttpError(400, `该用户下还有 ${n} 个活动，请先删除或转移活动后再删除用户`);
    db.prepare('DELETE FROM merchants WHERE id = ?').run(m.id);
    sendJson(res, 200, { ok: true });
  });

  // ---------- 活动总览 ----------

  router.get('/api/admin/events', (req, res) => {
    admin(req);
    const q = req.query || {};
    let events = services.listEvents(db);
    if (q.merchant_id) events = events.filter((e) => Number(e.merchant_id) === Number(q.merchant_id));
    if (q.status) events = events.filter((e) => e.status === q.status);
    if (q.type) events = events.filter((e) => e.type === q.type);
    if (q.q) {
      const kw = String(q.q).trim().toLowerCase();
      events = events.filter((e) => `${e.title} ${e.merchant_name} ${e.merchant_username} ${e.code}`.toLowerCase().includes(kw));
    }
    sendJson(res, 200, { events });
  });

  router.get('/api/admin/events/:id', (req, res, params) => {
    admin(req);
    const ev = mustEvent(params.id);
    sendJson(res, 200, { event: ev, prizes: services.listPrizes(db, ev.id) });
  });

  router.post('/api/admin/events/:id/status', async (req, res, params) => {
    admin(req);
    const ev = mustEvent(params.id);
    const body = await readJson(req, 4096);
    const updated = services.setEventStatus(db, ev, String(body.status || ''));
    sendJson(res, 200, { event: updated });
  });

  router.delete('/api/admin/events/:id', (req, res, params) => {
    admin(req);
    const ev = mustEvent(params.id);
    services.deleteEvent(db, ev, cfg);
    sendJson(res, 200, { ok: true });
  });

  // ---------- 中奖 / 邮寄地址 ----------

  function winnerFilters(q) {
    return {
      method: q.method === 'express' || q.method === 'onsite' ? q.method : '',
      pendingMethod: q.pending_method === '1',
      needAddress: q.need_address === '1',
      addressOnly: q.address_only === '1',
      unfilled: q.unfilled === '1',
      unshipped: q.unshipped === '1',
      eventId: q.event_id ? Number(q.event_id) : undefined,
      q: String(q.q || '').trim().slice(0, 40),
      limit: clampInt(q.limit, 1, 2000, 300),
    };
  }

  router.get('/api/admin/winners', (req, res) => {
    admin(req);
    const q = req.query || {};
    const filters = winnerFilters(q);
    const items = services.listAllWinners(db, filters);
    sendJson(res, 200, { items });
  });

  router.get('/api/admin/export/winners', (req, res) => {
    admin(req);
    const filters = winnerFilters(req.query || {});
    const rows = services.exportWinnersCsv(db, Object.assign({}, filters, { limit: 2000 }));
    sendCsv(res, `抽奖活动-中奖与收货汇总-${new Date().toISOString().slice(0, 10)}.csv`, rows);
  });

  router.post('/api/admin/participants/:pid/ship', async (req, res, params) => {
    admin(req);
    const p = services.getParticipantById(db, Number(params.pid));
    if (!p) throw new HttpError(404, '参与记录不存在');
    const body = await readJson(req, 4096);
    const participant = services.setShipping(db, p.id, { shipped: !!body.shipped, tracking_no: body.tracking_no });
    sendJson(res, 200, { participant });
  });

  // ---------- 系统设置 ----------

  function settingsView() {
    const conf = getConfig(db, cfg);
    const proxyPort = conf.proxy_port || cfg.HTTPS_PORT;
    const effectiveSite = effectiveSiteUrl(conf, cfg.HTTPS_PORT);
    return {
      settings: {
        siteTitle: conf.site_title,
        publicEndpoint: conf.proxy_enabled
          ? proxyPublicEndpoint(conf.proxy_cert_domain, proxyPort)
          : effectiveSite,
        proxyEnabled: !!conf.proxy_enabled,
        proxyPort,
        proxyCertDomain: conf.proxy_cert_domain || '',
        allowRegister: !!conf.allow_register,
        registerInviteCode: conf.register_invite_code || '',
        registerMode: cfg.SMS_DEBUG || isSmsReady(conf.sms) ? 'sms' : 'invite',
      },
      config: {
        site_url: effectiveSite,
        site_title: conf.site_title,
        proxy_enabled: !!conf.proxy_enabled,
        proxy_port: conf.proxy_port,
        proxy_cert_domain: conf.proxy_cert_domain || '',
        allow_register: !!conf.allow_register,
        register_invite_code: conf.register_invite_code || '',
        sms: {
          enabled: !!conf.sms.enabled,
          accessKeyId: conf.sms.accessKeyId || '',
          accessKeySecret: conf.sms.accessKeySecret ? SECRET_MASK : '',
          signName: conf.sms.signName || '',
          templateCode: conf.sms.templateCode || '',
        },
      },
      network: {
        port: cfg.HTTP_PORT,
        proxyDefaultPort: cfg.HTTPS_PORT,
        gatewayPrefix: cfg.GATEWAY_PREFIX,
        dataDir: cfg.DATA_DIR,
      },
      sms_ready: cfg.SMS_DEBUG || isSmsReady(conf.sms),
      sms_debug: !!cfg.SMS_DEBUG,
      secret_mask: SECRET_MASK,
    };
  }

  router.get('/api/admin/settings', (req, res) => {
    admin(req);
    sendJson(res, 200, settingsView());
  });

  async function saveSettings(req, res) {
    admin(req);
    const body = await readJson(req, 32 * 1024);
    const cur = getConfig(db, cfg);
    const patch = {};

    if (body.site_url !== undefined || body.publicEndpoint !== undefined) {
      let u = String(body.publicEndpoint !== undefined ? body.publicEndpoint : body.site_url || '').trim().replace(/\/+$/, '');
      if (u && !/^https?:\/\/[^\s/?#]+$/i.test(u)) {
        throw new HttpError(400, `前台访问地址格式不正确，示例：https://nas.example.com:${cfg.HTTPS_PORT}`);
      }
      if (u.length > 200) throw new HttpError(400, '前台访问地址过长');
      patch.site_url = u;
    }
    if (body.site_title !== undefined) {
      const t = oneLine(body.site_title, 20);
      if (!t) throw new HttpError(400, '请填写品牌名称');
      patch.site_title = t;
    }
    if (body.allow_register !== undefined) patch.allow_register = !!body.allow_register;
    if (body.register_invite_code !== undefined) {
      const code = oneLine(body.register_invite_code, 32);
      if (code && !/^[A-Za-z0-9_-]{4,32}$/.test(code)) {
        throw new HttpError(400, '注册邀请码需为 4-32 位字母、数字、下划线或连字符');
      }
      patch.register_invite_code = code;
    }

    const hasEnabled = body.proxyEnabled !== undefined || body.proxy_enabled !== undefined;
    const hasPort = body.proxyPort !== undefined || body.proxy_port !== undefined;
    const hasDomain = body.proxyCertDomain !== undefined || body.proxy_cert_domain !== undefined;
    const proxyTouched = hasEnabled || hasPort || hasDomain;

    const enabled = hasEnabled
      ? !!(body.proxyEnabled !== undefined ? body.proxyEnabled : body.proxy_enabled)
      : !!cur.proxy_enabled;
    const domain = hasDomain
      ? oneLine(body.proxyCertDomain !== undefined ? body.proxyCertDomain : body.proxy_cert_domain, 100)
      : cur.proxy_cert_domain || '';

    let storedPort = cur.proxy_port;
    if (hasPort) {
      const raw = body.proxyPort !== undefined ? body.proxyPort : body.proxy_port;
      if (raw === null || raw === 0 || raw === '0' || (typeof raw === 'string' && raw.trim() === '')) {
        storedPort = 0;
      } else if (typeof raw === 'number' || typeof raw === 'string') {
        storedPort = Number(raw);
      } else {
        storedPort = NaN;
      }
    }
    let normalizedPort = storedPort;
    if (hasPort) {
      // 校验通过后回落保存值（0 表示使用默认反向代理端口）
      validateProxySettings(
        { proxy_enabled: enabled, proxy_port: storedPort, proxy_cert_domain: domain },
        cfg.HTTP_PORT,
        cfg.HTTPS_PORT,
        certStore()
      );
      normalizedPort = storedPort === 0 ? 0 : Number(storedPort);
    } else if (proxyTouched) {
      validateProxySettings(
        { proxy_enabled: enabled, proxy_port: cur.proxy_port, proxy_cert_domain: domain },
        cfg.HTTP_PORT,
        cfg.HTTPS_PORT,
        certStore()
      );
    }

    if (proxyTouched) {
      if (hasEnabled) patch.proxy_enabled = enabled;
      if (hasPort) patch.proxy_port = normalizedPort;
      if (hasDomain) patch.proxy_cert_domain = domain;
    }

    if (body.sms && typeof body.sms === 'object') {
      const s = body.sms;
      const sms = {};
      if (s.enabled !== undefined) sms.enabled = !!s.enabled;
      if (s.accessKeyId !== undefined) sms.accessKeyId = oneLine(s.accessKeyId, 100);
      if (s.accessKeySecret !== undefined && s.accessKeySecret !== SECRET_MASK) sms.accessKeySecret = str(s.accessKeySecret, 200).trim();
      if (s.signName !== undefined) sms.signName = oneLine(s.signName, 50);
      if (s.templateCode !== undefined) sms.templateCode = oneLine(s.templateCode, 50);
      patch.sms = sms;
    }

    const finalEnabled = hasEnabled ? enabled : !!cur.proxy_enabled;
    const finalDomain = hasDomain ? domain : cur.proxy_cert_domain || '';
    const finalStoredPort = hasPort ? normalizedPort : cur.proxy_port;
    const oldProxyAuto = cur.proxy_cert_domain
      ? proxyPublicEndpoint(cur.proxy_cert_domain, cur.proxy_port || cfg.HTTPS_PORT)
      : '';
    const submittedEndpoint = body.site_url !== undefined || body.publicEndpoint !== undefined
      ? String(body.publicEndpoint !== undefined ? body.publicEndpoint : body.site_url || '').trim().replace(/\/+$/, '')
      : undefined;
    // 启用内置反向代理后，公网访问地址始终由证书域名与生效端口自动生成
    if (finalEnabled) {
      patch.site_url = proxyPublicEndpoint(finalDomain, finalStoredPort || cfg.HTTPS_PORT);
    } else {
      // 关闭内置反向代理后，历史自动生成的代理地址不再保留，自动回退到当前访问地址；
      // 显式填写了其它外部代理地址时仍按用户填写保留
      const candidate = submittedEndpoint !== undefined
        ? submittedEndpoint
        : (patch.site_url !== undefined ? String(patch.site_url).trim().replace(/\/+$/, '') : String(cur.site_url || '').trim().replace(/\/+$/, ''));
      const legacyAutos = [
        oldProxyAuto,
        finalDomain ? proxyPublicEndpoint(finalDomain, finalStoredPort || cfg.HTTPS_PORT) : '',
      ].filter(Boolean);
      if (candidate && legacyAutos.includes(candidate)) patch.site_url = '';
      else if (submittedEndpoint !== undefined) patch.site_url = candidate;
    }
    saveConfig(db, patch, cur);
    sendJson(res, 200, settingsView());
  }

  router.put('/api/admin/settings', saveSettings);
  router.patch('/api/admin/settings', saveSettings);

  router.post('/api/admin/sms/test', async (req, res) => {
    admin(req);
    const body = await readJson(req, 4096);
    const phone = normalizePhone(body.phone);
    if (!isPhone(phone)) throw new HttpError(400, '请填写正确的 11 位手机号');
    if (cfg.SMS_DEBUG) {
      const code = randomDigits(6);
      logSms(db, phone, null, 'test', 1, '[dev] 测试短信未真实发送');
      sendJson(res, 200, { ok: true, debug: true, debug_code: code, message: '开发调试模式：未真实发送短信，验证码见调试信息' });
      return;
    }
    const conf = getConfig(db, cfg);
    if (!isSmsReady(conf.sms)) throw new HttpError(400, '请先完整填写并启用阿里云短信配置');
    const code = randomDigits(6);
    try {
      await aliyunSendSms(conf.sms, phone, code);
      logSms(db, phone, null, 'test', 1, '测试短信发送成功');
      sendJson(res, 200, { ok: true, message: '测试短信已发送，请留意手机' });
    } catch (err) {
      logSms(db, phone, null, 'test', 0, err.message);
      throw new HttpError(502, err.message);
    }
  });

  // ---------- 飞牛证书 / 反向代理运行事件 / 自动重启 ----------

  router.get('/api/admin/certificates', (req, res) => {
    admin(req);
    const store = certStore();
    try {
      const certs = store.list();
      sendJson(res, 200, { source: store.confPath, certs });
    } catch (err) {
      sendJson(res, 200, {
        source: store.confPath,
        certs: [],
        error: (err && err.message) || String(err),
      });
    }
  });

  router.get('/api/admin/proxy-events', (req, res) => {
    admin(req);
    const q = req.query || {};
    const limit = q.limit === undefined ? undefined : Number(q.limit);
    sendJson(res, 200, { items: proxyLog ? proxyLog.list(limit) : [] });
  });

  // 应用反向代理设置：在进程内热重载内置 HTTPS 监听，不重启整个应用进程
  // （飞牛 fnOS 由应用中心监管主进程，自重启会被判定为「已停止」且不会自动启动）
  router.post('/api/admin/restart', async (req, res) => {
    admin(req);
    const proxy = typeof getProxy === 'function' ? getProxy() : null;
    if (proxy && typeof proxy.reloadBuiltin === 'function') {
      const result = await proxy.reloadBuiltin();
      if (!result.ok) {
        throw new HttpError(400, result.error || '应用反向代理设置失败，请检查端口与证书后重试。', { code: 'proxy_reload_failed' });
      }
      sendJson(res, 200, { ok: true, reloaded: true, enabled: !!result.enabled, addr: result.addr || '' });
      return;
    }
    // 未挂接代理对象时的兜底（仅开发环境可能触发）
    const script = restartScript();
    if (!script) {
      throw new HttpError(501, '当前环境无法应用设置，请手动停止并重新启动应用。', { code: 'restart_unavailable' });
    }
    sendJson(res, 202, { ok: true, restarting: true });
    triggerRestart(script);
  });

  // ---------- 系统信息 ----------

  router.get('/api/admin/system', (req, res) => {
    admin(req);
    const conf = getConfig(db, cfg);
    const lanIps = lanIPv4List();
    sendJson(res, 200, {
      version: cfg.VERSION,
      node: process.version,
      platform: `${process.platform}/${process.arch}`,
      pid: process.pid,
      uptime_sec: Math.round(process.uptime()),
      is_fnos: cfg.IS_FNOS,
      dev_mode: cfg.DEV,
      sms_debug: !!cfg.SMS_DEBUG,
      http_port: cfg.HTTP_PORT,
      proxy_port_default: cfg.HTTPS_PORT,
      proxy_enabled: !!conf.proxy_enabled,
      proxy_port: conf.proxy_port || cfg.HTTPS_PORT,
      proxy_cert_domain: conf.proxy_cert_domain || '',
      listen_host: cfg.LISTEN_HOST,
      gateway_prefix: cfg.GATEWAY_PREFIX,
      lan_ip: lanIps[0] || '',
      lan_ips: lanIps,
      gateway_socket: cfg.GATEWAY_SOCKET || '(开发模式未启用)',
      site_url: effectiveSiteUrl(conf, cfg.HTTPS_PORT),
      data_dir: cfg.DATA_DIR,
      db_path: cfg.DB_PATH,
      fnos_cert_index: cfg.FNOS_CERT_INDEX,
      fnos_ssl_dir: cfg.FNOS_SSL_DIR,
      sms_ready: cfg.SMS_DEBUG || isSmsReady(conf.sms),
      gateway_user: getAdmin(req) || null,
      server_time: nowIso(),
    });
  });
}

module.exports = { register, proxyPublicEndpoint, validateProxySettings };
