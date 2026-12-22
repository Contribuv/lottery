'use strict';

// 内置反向代理运行事件（仅内存保存，重启应用后清空；对齐 OSS ProxyLog）

class ProxyLog {
  constructor(max = 200) {
    const n = Number(max);
    this.max = Number.isFinite(n) && n > 0 ? Math.floor(n) : 200;
    this.entries = [];
  }

  add(level, message, detail) {
    let lv = level;
    if (lv !== 'ok' && lv !== 'warn' && lv !== 'err') lv = 'ok';
    const item = {
      time: new Date().toISOString(),
      level: lv,
      message: String(message === undefined || message === null ? '' : message),
    };
    if (detail !== undefined && detail !== null && String(detail) !== '') {
      item.detail = String(detail);
    }
    this.entries.push(item);
    if (this.entries.length > this.max) {
      this.entries.splice(0, this.entries.length - this.max);
    }
    return item;
  }

  // 倒序返回最近 limit 条；limit 非法或 <= 0 返回全部
  list(limit) {
    const len = this.entries.length;
    if (!len) return [];
    let n = Number(limit);
    if (!Number.isFinite(n) || n <= 0 || n > len) n = len;
    n = Math.floor(n);
    return this.entries.slice(len - n).reverse();
  }

  clear() {
    this.entries = [];
  }
}

module.exports = { ProxyLog };
