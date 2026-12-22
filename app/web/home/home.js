/* 抽奖活动 - 首页交互 */
(function () {
  'use strict';
  const { qs, toast } = window.NiuUI;

  const form = qs('#code-form');
  const input = qs('#code-input');
  if (!form || !input) return;

  // 从 URL 预填活动码：/?code=XXXXXXXX 或 /?c=XXXXXXXX
  try {
    const sp = new URLSearchParams(location.search);
    const pre = (sp.get('code') || sp.get('c') || '').trim();
    if (pre) input.value = pre.toUpperCase();
  } catch (_) {}

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = input.value.trim().toUpperCase().replace(/\s+/g, '');
    if (!raw) {
      toast('请输入活动码', 'warn');
      input.focus();
      return;
    }
    if (!/^[A-Z0-9]{4,16}$/.test(raw)) {
      toast('活动码格式不正确，应为 4-16 位字母或数字', 'warn');
      input.focus();
      input.select();
      return;
    }
    location.href = '/j/' + encodeURIComponent(raw);
  });

  input.addEventListener('input', () => {
    const pos = input.selectionStart;
    const upper = input.value.toUpperCase();
    if (upper !== input.value) {
      input.value = upper;
      try { input.setSelectionRange(pos, pos); } catch (_) {}
    }
  });

  // 页面加载后不自动聚焦，避免移动端弹出键盘遮挡首屏视觉
})();
