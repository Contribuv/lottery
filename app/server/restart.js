'use strict';

// 自动重启支持（对齐 OSS internal/admin/restore.go）
//
// 仅信任安装在 /var/apps/*/cmd/main 的生命周期脚本；开发环境与 Windows
// 下找不到该脚本时返回 501，由用户手动重启，不会触碰当前运行的服务。

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const posix = path.posix;

// 只信任 /var/apps/*/cmd/main，避免被恢复的数据或环境变量指向任意脚本
function validInstallScript(p) {
  const s = String(p === undefined || p === null ? '' : p).trim();
  if (!s) return false;
  const cleaned = posix.normalize(s);
  if (!cleaned.startsWith('/var/apps/')) return false;
  return posix.basename(cleaned) === 'main' && posix.basename(posix.dirname(cleaned)) === 'cmd';
}

function restartCandidates() {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    const v = String(p === undefined || p === null ? '' : p).trim();
    if (!v || v === '.' || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };

  const varDir = String(process.env.TRIM_PKGVAR || '').trim();
  if (varDir) {
    try {
      const data = fs.readFileSync(path.join(varDir, 'restart-script'), 'utf8');
      const p = posix.normalize(String(data || '').trim());
      if (validInstallScript(p)) add(p);
    } catch (_) {}
  }

  let appname = String(process.env.TRIM_APPNAME || '').trim();
  const dest = String(process.env.TRIM_APPDEST || '').trim();
  if (!appname && dest) {
    appname = path.basename(dest.replace(/[/\\]+$/, ''));
  }
  if (appname && appname !== '.' && appname !== '..' && !/[/\\]/.test(appname)) {
    add(posix.join('/var/apps', appname, 'cmd', 'main'));
  }

  if (dest) add(path.join(dest, 'cmd', 'main'));
  return out;
}

function restartScript() {
  for (const p of restartCandidates()) {
    try {
      const st = fs.statSync(p);
      if (st && !st.isDirectory()) return p;
    } catch (_) {}
  }
  return '';
}

// 800ms 后由 bash 调用生命周期脚本 restart，让响应先到达网关
function triggerRestart(script) {
  const target = String(script || '').trim();
  if (!target) return;
  const timer = setTimeout(() => {
    let stdio = 'ignore';
    let logFd = null;
    const varDir = String(process.env.TRIM_PKGVAR || '').trim();
    if (varDir) {
      try {
        logFd = fs.openSync(path.join(varDir, 'app.log'), 'a', 0o644);
        stdio = ['ignore', logFd, logFd];
      } catch (_) {
        logFd = null;
        stdio = 'ignore';
      }
    }
    try {
      const child = spawn('bash', [target, 'restart'], {
        cwd: path.dirname(path.dirname(target)),
        detached: true,
        stdio,
        windowsHide: true,
      });
      child.on('error', () => {});
      child.unref();
    } catch (_) {
      // 忽略启动失败：控制台仍可通过手动重启应用生效
    } finally {
      if (logFd !== null) {
        try { fs.closeSync(logFd); } catch (_) {}
      }
    }
  }, 800);
  if (timer.unref) timer.unref();
}

module.exports = {
  restartCandidates,
  restartScript,
  validInstallScript,
  triggerRestart,
};
