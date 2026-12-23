'use strict';

// 数据层：node:sqlite（Node.js 22.5+ 内置，无需编译原生模块）

const { DatabaseSync } = require('node:sqlite');
const { nowIso } = require('./util');

function openDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  // 首次初始化数据库时记录安装时间，作为活动日期时间可选范围的起点
  ensureInstalledAt(db);
  return db;
}

function migrate(db) {
  const row = db.prepare('PRAGMA user_version').get();
  const ver = Number(row && row.user_version) || 0;
  if (ver < 1) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS merchants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        created_by TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS merchant_sessions (
        token_hash TEXT PRIMARY KEY,
        merchant_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        ua TEXT NOT NULL DEFAULT '',
        FOREIGN KEY (merchant_id) REFERENCES merchants(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_msessions_merchant ON merchant_sessions(merchant_id);

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        merchant_id INTEGER NOT NULL,
        code TEXT NOT NULL UNIQUE,
        screen_key TEXT NOT NULL,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL DEFAULT 'wheel',
        join_mode TEXT NOT NULL DEFAULT 'open',
        require_sms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'draft',
        start_at TEXT,
        end_at TEXT,
        draw_at TEXT,
        countdown_settled INTEGER NOT NULL DEFAULT 0,
        collect_address INTEGER NOT NULL DEFAULT 0,
        theme TEXT NOT NULL DEFAULT 'red',
        rules_text TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (merchant_id) REFERENCES merchants(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_events_merchant ON events(merchant_id);

      CREATE TABLE IF NOT EXISTS prizes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        icon TEXT NOT NULL DEFAULT '',
        is_thanks INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 1,
        remaining INTEGER NOT NULL DEFAULT 1,
        weight INTEGER NOT NULL DEFAULT 1,
        need_address INTEGER NOT NULL DEFAULT 0,
        sort INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_prizes_event ON prizes(event_id);

      CREATE TABLE IF NOT EXISTS prelist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        participant_id INTEGER,
        created_at TEXT NOT NULL,
        UNIQUE (event_id, phone),
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS participants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'self',
        token_hash TEXT NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        ua TEXT NOT NULL DEFAULT '',
        joined_at TEXT NOT NULL,
        drawn_at TEXT,
        prize_id INTEGER,
        is_win INTEGER NOT NULL DEFAULT 0,
        prize_name TEXT NOT NULL DEFAULT '',
        prize_level TEXT NOT NULL DEFAULT '',
        prize_icon TEXT NOT NULL DEFAULT '',
        prize_desc TEXT NOT NULL DEFAULT '',
        need_address INTEGER NOT NULL DEFAULT 0,
        address_json TEXT,
        address_at TEXT,
        shipped INTEGER NOT NULL DEFAULT 0,
        tracking_no TEXT NOT NULL DEFAULT '',
        UNIQUE (event_id, phone),
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_participants_event ON participants(event_id);
      CREATE INDEX IF NOT EXISTS idx_participants_token ON participants(token_hash);

      CREATE TABLE IF NOT EXISTS sms_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL,
        phone TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        consumed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        ip TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_sms_codes_lookup ON sms_codes(event_id, phone, id);

      CREATE TABLE IF NOT EXISTS sms_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        phone TEXT NOT NULL DEFAULT '',
        event_id INTEGER,
        purpose TEXT NOT NULL DEFAULT '',
        ok INTEGER NOT NULL DEFAULT 0,
        message TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `);
    db.exec('PRAGMA user_version = 1;');
  }
  if (ver < 2) {
    // v2：发放方式（快递邮寄 / 线下当面领取 / 两者均可）、奖品图片、中奖图片快照与领取方式
    const hasCol = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
    if (!hasCol('events', 'delivery_mode')) {
      db.exec("ALTER TABLE events ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'express';");
    }
    if (!hasCol('prizes', 'image')) {
      db.exec("ALTER TABLE prizes ADD COLUMN image TEXT NOT NULL DEFAULT '';");
    }
    if (!hasCol('participants', 'prize_image')) {
      db.exec("ALTER TABLE participants ADD COLUMN prize_image TEXT NOT NULL DEFAULT '';");
    }
    if (!hasCol('participants', 'receive_method')) {
      db.exec("ALTER TABLE participants ADD COLUMN receive_method TEXT NOT NULL DEFAULT '';");
    }

    // 旧数据回填：根据旧开关 collect_address / need_address 推断发放方式
    const evs = db.prepare('SELECT id, collect_address FROM events').all();
    const hasAddressPrize = db.prepare('SELECT 1 AS ok FROM prizes WHERE event_id = ? AND is_thanks = 0 AND need_address = 1 LIMIT 1');
    const updEv = db.prepare('UPDATE events SET delivery_mode = ? WHERE id = ?');
    for (const ev of evs) {
      let mode = 'onsite';
      if (Number(ev.collect_address) === 1) mode = 'express';
      else if (hasAddressPrize.get(ev.id)) mode = 'both';
      updEv.run(mode, ev.id);
    }

    // 旧中奖记录：需要/已填收货地址的视为快递邮寄；其余视为线下领取；未中奖保持空
    db.exec(`
      UPDATE participants
         SET receive_method = 'express', need_address = 1
       WHERE is_win = 1 AND drawn_at IS NOT NULL AND (need_address = 1 OR address_json IS NOT NULL);
      UPDATE participants
         SET receive_method = 'onsite', need_address = 0
       WHERE is_win = 1 AND drawn_at IS NOT NULL AND receive_method = '';
    `);
    db.exec('PRAGMA user_version = 2;');
  }
  if (ver < 3) {
    // v3：用户头像（base64 data URL 直接存库，避免新增上传目录与权限配置）
    const hasAvatar = db.prepare('PRAGMA table_info(merchants)').all().some((c) => c.name === 'avatar');
    if (!hasAvatar) db.exec("ALTER TABLE merchants ADD COLUMN avatar TEXT NOT NULL DEFAULT '';");
    db.exec('PRAGMA user_version = 3;');
  }
  if (ver < 4) {
    // v4：奖品内定（用户权限默认关闭，奖品可指定内定中奖人手机号与备注）
    const cols = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    const mc = cols('merchants');
    if (!mc.has('can_fix_prize')) db.exec('ALTER TABLE merchants ADD COLUMN can_fix_prize INTEGER NOT NULL DEFAULT 0;');
    const pc = cols('prizes');
    if (!pc.has('fixed_phone')) db.exec("ALTER TABLE prizes ADD COLUMN fixed_phone TEXT NOT NULL DEFAULT '';");
    if (!pc.has('fixed_name')) db.exec("ALTER TABLE prizes ADD COLUMN fixed_name TEXT NOT NULL DEFAULT '';");
    db.exec('PRAGMA user_version = 4;');
  }
  if (ver < 5) {
    // v5：活动后台自助注册验证（注册邀请码与短信验证码记录，默认关闭注册）
    db.exec(`
      CREATE TABLE IF NOT EXISTS registration_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        phone TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        consumed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        ip TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_reg_codes_lookup ON registration_codes(phone, id);
    `);
    db.exec('PRAGMA user_version = 5;');
  }
}

// 简易事务封装（同步函数）
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw err;
  }
}

function getSetting(db, key, def) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return def;
  try {
    return JSON.parse(row.value);
  } catch (_) {
    return def;
  }
}

function setSetting(db, key, value) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, JSON.stringify(value), nowIso());
}

// 安装时间：首次初始化数据库时写入；老版本升级时取已有记录中最早的时间作为近似安装时间
function ensureInstalledAt(db) {
  const saved = getSetting(db, 'installed_at', '');
  const savedMs = saved ? new Date(saved).getTime() : NaN;
  if (Number.isFinite(savedMs) && savedMs > 0) return saved;
  let t = Date.now();
  try {
    const row = db
      .prepare(
        `SELECT MIN(ts) AS ts FROM (
           SELECT created_at AS ts FROM merchants
           UNION ALL SELECT created_at AS ts FROM events
           UNION ALL SELECT joined_at AS ts FROM participants
         ) WHERE ts IS NOT NULL AND ts <> ''`
      )
      .get();
    const ms = row && row.ts ? new Date(row.ts).getTime() : NaN;
    if (Number.isFinite(ms) && ms > 0 && ms < t) t = ms;
  } catch (_) {}
  const at = new Date(t).toISOString();
  setSetting(db, 'installed_at', at);
  return at;
}

// 活动日期时间可选范围：从应用安装时间起，最长 100 年
// 按分钟向下取整，与前端分钟精度的日期时间输入保持一致，避免安装秒数造成边界差
function getDateBounds(db) {
  const installedAt = ensureInstalledAt(db);
  const base = new Date(installedAt);
  const baseMs = Number.isFinite(base.getTime()) ? base.getTime() : Date.now();
  const minMs = Math.floor(baseMs / 60000) * 60000;
  const end = new Date(minMs);
  end.setFullYear(end.getFullYear() + 100);
  const maxMs = Math.floor(end.getTime() / 60000) * 60000;
  return { installed_at: installedAt, minMs, maxMs };
}

function defaultSmsConfig() {
  return {
    enabled: false,
    accessKeyId: '',
    accessKeySecret: '',
    signName: '',
    templateCode: '',
  };
}

function defaultConfig() {
  return {
    site_url: '',
    site_title: '抽奖活动',
    proxy_enabled: false, // 内置反向代理：默认关闭，启用并重启后按飞牛证书提供 HTTPS 入口
    proxy_port: 0, // 0 表示使用默认反向代理端口（cfg.HTTPS_PORT）
    proxy_cert_domain: '', // 选用的飞牛证书域名
    allow_register: false, // 活动后台自助注册：默认关闭，由总后台管理员开启
    register_invite_code: '', // 未配置短信 API 时的管理员邀请码（默认随机生成，可随时轮换）
    sms: defaultSmsConfig(),
  };
}

function normalizeProxyPort(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const i = Math.floor(n);
  return i >= 1 && i <= 65535 ? i : 0;
}

// 读取系统配置（合并默认值；自动丢弃旧证书优先级字段并归一代理字段）
function getConfig(db, cfg) {
  const saved = getSetting(db, 'config', null);
  const base = defaultConfig();
  const out = Object.assign({}, base, saved && typeof saved === 'object' ? saved : {});
  out.sms = Object.assign(defaultSmsConfig(), (saved && saved.sms) || {});
  // 向导传入的站点地址作为初始值（仅在后台尚未保存过时生效）
  if (!saved && cfg && cfg.WIZARD_SITE_URL) out.site_url = cfg.WIZARD_SITE_URL;
  // 旧版本默认品牌名为“牛牛抽奖”或“千盈活动”，读取时自动迁移为“抽奖活动”
  if (!out.site_title || out.site_title === '牛牛抽奖' || out.site_title === '千盈活动') out.site_title = '抽奖活动';
  out.site_url = typeof out.site_url === 'string' ? out.site_url.trim().slice(0, 300) : '';
  // 旧版证书配置已移除，不再保留
  delete out.cert_prefer;
  delete out.cert_system_domain;
  out.proxy_enabled = out.proxy_enabled === true || out.proxy_enabled === 1 || out.proxy_enabled === '1';
  out.proxy_port = normalizeProxyPort(out.proxy_port);
  out.proxy_cert_domain = typeof out.proxy_cert_domain === 'string' ? out.proxy_cert_domain.trim().slice(0, 100) : '';
  out.allow_register = out.allow_register === true || out.allow_register === 1 || out.allow_register === '1';
  out.register_invite_code = typeof out.register_invite_code === 'string' ? out.register_invite_code.trim().slice(0, 32) : '';
  return out;
}

function saveConfig(db, patch, current) {
  const next = Object.assign({}, current);
  if (patch.site_url !== undefined) next.site_url = patch.site_url;
  if (patch.site_title !== undefined) next.site_title = patch.site_title;
  if (patch.proxy_enabled !== undefined) next.proxy_enabled = !!patch.proxy_enabled;
  if (patch.proxy_port !== undefined) next.proxy_port = normalizeProxyPort(patch.proxy_port);
  if (patch.proxy_cert_domain !== undefined) next.proxy_cert_domain = patch.proxy_cert_domain;
  if (patch.allow_register !== undefined) next.allow_register = !!patch.allow_register;
  if (patch.register_invite_code !== undefined) next.register_invite_code = String(patch.register_invite_code || '').trim().slice(0, 32);
  if (patch.sms && typeof patch.sms === 'object') {
    next.sms = Object.assign({}, current.sms, patch.sms);
  }
  delete next.cert_prefer;
  delete next.cert_system_domain;
  setSetting(db, 'config', next);
  return next;
}

module.exports = {
  openDb,
  tx,
  getSetting,
  setSetting,
  getConfig,
  saveConfig,
  getDateBounds,
  ensureInstalledAt,
  defaultConfig,
  defaultSmsConfig,
};
