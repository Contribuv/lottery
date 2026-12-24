/* 抽奖活动 - 参与前台（/j/:code） */
(function () {
  'use strict';

  const UI = window.NiuUI;
  const {
    esc, qs, el, api, toast, openModal, confetti, icon, typeIcon, prizeIconId, prizeIconInfo,
    assetUrl, hasPrizeImage,
    DELIVERY_MODE_LABELS, RECEIVE_METHOD_LABELS, CLAIM_STATUS_LABELS, prizeMarkup,
  } = UI;

  const CODE = (location.pathname.match(/^\/j\/([A-Za-z0-9]{4,16})/) || [])[1] || '';
  const BASE = '/api/join/events/' + encodeURIComponent(CODE);

  const S = {
    event: null,
    me: null,
    token: '',
    offset: 0,
    panelKey: '',
    panelTick: null,
    timers: [],
    timeouts: [],
    cleanup: [],
    celebrated: {},
    busy: false,
    holdPoll: false,
    polling: false,
    pollingResult: false,
    lastResultPoll: 0,
    smsUntil: 0,
    smsSending: false,
    revealed: false,
    seq: 0,
  };

  // ---------- 基础工具 ----------
  function nowMs() { return Date.now() + S.offset; }
  function setServerTime(v) {
    if (!v) return;
    const t = new Date(v).getTime();
    if (!Number.isNaN(t)) S.offset = t - Date.now();
  }
  function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }
  function every(ms, fn) { const id = setInterval(fn, ms); S.timers.push(id); return id; }
  function after(ms, fn) { const id = setTimeout(fn, ms); S.timeouts.push(id); return id; }
  function shareLink() { return location.origin + '/j/' + encodeURIComponent(CODE); }
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    const v = m ? parseInt(m[1], 16) : 0;
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function rgbToHex(r, g, b) {
    const to2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    return '#' + to2(r) + to2(g) + to2(b);
  }
  // 颜色混合：t 越大越接近 b
  function mixHex(a, b, t) {
    const x = hexToRgb(a), y = hexToRgb(b);
    return rgbToHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
  }
  function rgba(hex, alpha) {
    const c = hexToRgb(hex);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + alpha + ')';
  }
  // 相对亮度：用于决定扇区文字取白色还是深色，保证对比度
  function luminance(hex) {
    const c = hexToRgb(hex).map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function clearPanelRuntime() {
    S.timers.forEach((id) => clearInterval(id));
    S.timeouts.forEach((id) => clearTimeout(id));
    S.timers = [];
    S.timeouts = [];
    S.cleanup.forEach((fn) => { try { fn(); } catch (_) {} });
    S.cleanup = [];
    S.panelTick = null;
  }

  // ---------- App 外壳：顶部状态、抽屉与底部导航 ----------
  const DRAWERS = {
    prizes: { section: '#prizes-section', btn: '#prizes-toggle', body: '#prizes-body' },
    desc: { section: '#desc-section', btn: '#desc-toggle', body: '#desc-body' },
    rules: { section: '#rules-section', btn: '#rules-toggle', body: '#rules-body' },
  };

  function setDrawer(key, open) {
    const d = DRAWERS[key];
    if (!d) return;
    const sec = qs(d.section);
    const btn = qs(d.btn);
    const body = qs(d.body);
    if (!sec || !btn || !body) return;
    const willOpen = !!open && !sec.hidden;
    sec.classList.toggle('is-open', willOpen);
    btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    body.hidden = !willOpen;
  }

  function isDrawerOpen(key) {
    const d = DRAWERS[key];
    const body = d && qs(d.body);
    return !!(body && !body.hidden);
  }

  // 只有触屏窄设备进入手机 App 模式；PC 任意窗口宽度都用网页版式（窄窗为单列网页，宽屏为双栏）
  const APP_MQ = window.matchMedia('(max-width: 560px) and (hover: none), (max-width: 560px) and (pointer: coarse)');
  let appMode = APP_MQ.matches;

  function applyLayoutMode() {
    if (!S.event) return;
    // 网页版式默认展开抽屉；App 模式默认收起并停在抽奖
    setDrawer('prizes', !appMode);
    setDrawer('desc', !appMode);
    setDrawer('rules', !appMode);
    if (appMode) setActiveTab('draw');
    else syncTabFromDrawers();
  }

  function bindLayoutMode() {
    const onAppModeChange = (e) => {
      const next = !!e.matches;
      if (next === appMode) return;
      appMode = next;
      applyLayoutMode();
    };
    if (typeof APP_MQ.addEventListener === 'function') APP_MQ.addEventListener('change', onAppModeChange);
    else if (typeof APP_MQ.addListener === 'function') APP_MQ.addListener(onAppModeChange);
  }

  function setActiveTab(name) {
    document.querySelectorAll('.app-tab').forEach((b) => {
      const on = !!name && b.dataset.tab === name;
      b.classList.toggle('is-active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }

  function syncTabFromDrawers() {
    if (isDrawerOpen('desc') || isDrawerOpen('rules')) setActiveTab('rules');
    else if (isDrawerOpen('prizes')) setActiveTab('prizes');
    else setActiveTab('draw');
  }

  function setTabbar(show) {
    const bar = qs('#app-tabbar');
    if (bar) bar.hidden = !show;
    if (!show) setActiveTab('');
  }

  function scrollMainTop() {
    const main = qs('.join-main');
    if (main && typeof main.scrollTo === 'function') main.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function revealSection(node) {
    if (!node) return;
    try { node.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) { node.scrollIntoView(); }
  }

  function openDrawer(key) {
    setDrawer(key, true);
    revealSection(qs(DRAWERS[key].section));
  }

  function bindAppNav() {
    const bar = qs('#app-tabbar');
    if (bar) {
      bar.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('.app-tab') : null;
        if (!btn || !S.event) return;
        const tab = btn.dataset.tab;
        if (tab === 'draw') {
          setActiveTab('draw');
          scrollMainTop();
        } else if (tab === 'prizes') {
          if (qs('#prizes-section').hidden) return;
          openDrawer('prizes');
          setActiveTab('prizes');
        } else if (tab === 'rules') {
          const desc = qs('#desc-section');
          const rules = qs('#rules-section');
          const hasDesc = !!(desc && !desc.hidden);
          const hasRules = !!(rules && !rules.hidden);
          if (!hasDesc && !hasRules) { toast('本活动暂无活动介绍与规则', 'info'); return; }
          if (hasDesc) setDrawer('desc', true);
          if (hasRules) setDrawer('rules', true);
          setActiveTab('rules');
          revealSection(hasDesc ? desc : rules);
        } else if (tab === 'share') {
          setActiveTab('share');
          UI.copyWithToast(shareLink(), '活动链接已复制，快分享给朋友吧');
          after(900, () => { const b = qs('#app-tabbar'); if (b && !b.hidden) syncTabFromDrawers(); });
        }
      });
    }
    Object.keys(DRAWERS).forEach((key) => {
      const btn = qs(DRAWERS[key].btn);
      if (!btn) return;
      btn.addEventListener('click', () => {
        setDrawer(key, !isDrawerOpen(key));
        syncTabFromDrawers();
      });
    });
  }

  // ---------- 活动状态 ----------
  function openState(ev, now) {
    if (ev.status === 'draft') return { open: false, tone: 'wait', reason: '活动尚未开始' };
    if (ev.type === 'countdown' && ev.countdown_settled) return { open: false, tone: 'ended', reason: '活动已开奖' };
    if (ev.status === 'ended') return { open: false, tone: 'ended', reason: '活动已结束' };
    if (ev.start_at && now < new Date(ev.start_at).getTime()) {
      return { open: false, tone: 'wait', reason: '活动将于 ' + UI.fmtDateTime(ev.start_at) + ' 开始' };
    }
    if (ev.end_at && now > new Date(ev.end_at).getTime()) {
      return { open: false, tone: 'ended', reason: '活动已结束' };
    }
    return { open: true };
  }

  function panelKey(now) {
    const ev = S.event;
    if (!ev) return '';
    const me = S.me;
    if (me && me.drawn) return 'result';
    const st = openState(ev, now === undefined ? nowMs() : now);
    if (!st.open) return 'closed|' + st.reason;
    if (!me) return 'join';
    if (ev.type === 'countdown') return 'countdown';
    return 'interact';
  }

  // ---------- 头部 / 奖品 / 文案 ----------
  function renderHero() {
    const ev = S.event;
    document.body.dataset.theme = ev.theme || 'red';
    qs('#hero-icon').innerHTML = typeIcon(ev.type, 26);
    qs('#hero-title').textContent = ev.title || '抽奖活动';
    const sub = qs('#hero-sub');
    sub.textContent = ev.subtitle || '';
    sub.hidden = !ev.subtitle;
    const es = UI.eventState(ev);
    const statusText = es.label;
    const chips = [];
    chips.push('<span class="ev-chip ev-chip-status st-' + esc(es.key) + '"><i></i>' + esc(statusText) + '</span>');
    chips.push('<span class="ev-chip">' + typeIcon(ev.type, 12) + esc(ev.type_label || UI.TYPE_LABELS[ev.type] || '') + '</span>');
    chips.push('<span class="ev-chip">' + icon('users', 12) + (Number(ev.participant_count) || 0) + ' 人已参与</span>');
    if (ev.merchant_name) chips.push('<span class="ev-chip">' + icon('store', 12) + esc(ev.merchant_name) + '</span>');
    if (ev.delivery_mode_label) chips.push('<span class="ev-chip">' + icon(ev.delivery_mode === 'onsite' ? 'store' : 'truck', 12) + esc(ev.delivery_mode_label) + '</span>');
    if (ev.type === 'countdown' && ev.draw_at) {
      chips.push('<span class="ev-chip">' + icon('clock', 12) + (ev.countdown_settled ? '已开奖' : esc(UI.fmtShort(ev.draw_at)) + ' 开奖') + '</span>');
    }
    qs('#hero-meta').innerHTML = chips.join('');
    document.title = (ev.title || '抽奖活动') + ' · 抽奖活动';
    const topCode = qs('#top-code');
    topCode.hidden = false;
    topCode.innerHTML = icon('copy', 12) + '活动码 ' + esc(ev.code || CODE);
    // 顶部状态胶囊（进行中 / 未开始 / 已结束 / 已开奖）
    const pill = qs('#top-status');
    if (pill) {
      pill.hidden = false;
      pill.className = 'status-pill st-' + es.key;
      pill.innerHTML = '<i></i><span>' + esc(statusText) + '</span>';
    }
  }

  function prizeRowHtml(p) {
    const thanks = !!p.is_thanks;
    const remaining = Number(p.remaining) || 0;
    const total = Number(p.total) || 0;
    const out = !thanks && remaining <= 0;
    const pct = thanks ? 0 : (total ? Math.max(0, Math.min(100, Math.round((remaining / total) * 100))) : 0);
    const stockText = thanks ? '谢谢参与' : out ? '已抽完' : '剩 ' + remaining + ' / ' + total;
    const stockCls = thanks || out ? 'badge-muted' : (remaining <= Math.max(1, total * 0.2) ? 'badge-warn' : 'badge-theme');
    const badgeHtml = prizeMarkup(p, { cls: 'prize-badge' + (thanks ? '' : ' theme'), thanks });
    return '<div class="pk-item' + (thanks ? ' is-thanks' : '') + (out ? ' is-out' : '') + '">' +
      '<div class="pk-icon">' + badgeHtml + '</div>' +
      '<div class="pk-main">' +
        '<div class="pk-name">' + esc(p.name || '奖品') + (p.level && !thanks ? ' <span class="badge badge-gold">' + esc(p.level) + '</span>' : '') + '</div>' +
        (p.description ? '<div class="pk-desc">' + esc(p.description) + '</div>' : '') +
        (thanks ? '' : '<div class="pk-bar"><i style="width:' + pct + '%"></i></div>') +
      '</div>' +
      '<div class="pk-stock"><span class="badge ' + stockCls + '">' + stockText + '</span><span class="pk-total">' + (thanks ? '未中奖' : '共 ' + total + ' 份') + '</span></div>' +
    '</div>';
  }

  function renderPrizes() {
    const ev = S.event;
    const prizes = ev.prizes || [];
    const kinds = prizes.filter((p) => !p.is_thanks).length;
    qs('#prizes-sub').textContent = '共 ' + kinds + ' 种奖品 · ' + (Number(ev.participant_count) || 0) + ' 人已参与';
    const list = qs('#prize-list');
    if (!prizes.length) {
      list.innerHTML = '<div class="card empty"><span class="empty-icon">' + icon('gift', 18) + '</span><div class="empty-title">暂未公布奖品</div>奖品将在活动开始前公布</div>';
      return;
    }
    list.innerHTML = prizes.map(prizeRowHtml).join('');
  }

  function renderRules() {
    const ev = S.event;
    const descSec = qs('#desc-section');
    descSec.hidden = !ev.description;
    if (!ev.description) setDrawer('desc', false);
    if (ev.description) qs('#desc-text').textContent = ev.description;
    const rulesSec = qs('#rules-section');
    rulesSec.hidden = !ev.rules_text;
    if (!ev.rules_text) setDrawer('rules', false);
    if (ev.rules_text) qs('#rules-text').textContent = ev.rules_text;
  }

  // ---------- 统一刷新入口 ----------
  function applyView(opts) {
    opts = opts || {};
    const ev = S.event;
    if (!ev) return;
    renderHero();
    renderPrizes();
    renderRules();
    const key = panelKey();
    if (key !== S.panelKey || opts.rerender) {
      S.panelKey = key;
      renderPanel();
    }
    if (S.me && S.me.drawn) openReveal(S.me, !!opts.forceCelebrate);
    updateCountdownDom();
  }

  function renderPanel() {
    clearPanelRuntime();
    const panel = qs('#panel');
    const key = S.panelKey;
    if (key === 'join') return renderJoin(panel);
    if (key === 'result') return renderResult(panel);
    if (key === 'countdown') return renderCountdown(panel);
    if (key === 'interact') return renderInteract(panel);
    if (key.indexOf('closed|') === 0) return renderClosed(panel, key.slice(7));
    panel.innerHTML = '';
  }

  // ---------- 开奖结果弹窗 ----------
  function openReveal(me, force) {
    if (!me || !me.drawn) return;
    const key = String(me.drawn_at || '') + '|' + (me.prize ? me.prize.name : '');
    if (S.celebrated[key]) return;
    const age = nowMs() - new Date(me.drawn_at).getTime();
    if (!force && (Number.isNaN(age) || age > 150000)) { S.celebrated[key] = 1; return; }
    S.celebrated[key] = 1;
    const win = !!me.is_win;
    const prize = me.prize || {};
    let tip = '';
    if (win && !me.shipped) {
      if (me.claim_status === 'pending_address') tip = '别忘记在下方填写收货地址，方便主办方寄出奖品';
      else if (me.claim_status === 'pending_method') tip = '请在下方选择领取方式：快递邮寄或线下当面领取';
      else if (me.claim_status === 'pending_claim') tip = '奖品为线下当面领取，请凭中奖记录联系主办方领取';
      else if (me.claim_status === 'pending_ship') tip = '收货地址已提交，请等待主办方发货';
    }
    const body = el('div', { class: 'reveal' + (win ? ' is-win' : ' is-lose') },
      el('div', { class: 'reveal-glyph', html: prizeMarkup(prize, { cls: 'prize-badge' + (win ? ' theme' : ''), thanks: !win, iconSize: 30 }) }),
      el('div', { class: 'reveal-kicker' }, win ? '恭喜中奖' : '开奖结果'),
      el('div', { class: 'reveal-name' }, win ? (prize.name || '恭喜中奖') : '谢谢参与'),
      win && prize.level ? el('div', { class: 'reveal-level' }, el('span', { class: 'badge badge-gold' }, prize.level)) : null,
      el('div', { class: 'reveal-desc' }, win ? (prize.description || '好运连连，请按页面提示领取奖品。') : '很遗憾这次没有中奖，感谢参与，下次好运！'),
      tip ? el('div', { class: 'reveal-addr-tip' }, tip) : null
    );
    openModal({
      title: win ? '中奖啦' : '开奖结果',
      body,
      actions: [{ text: win ? '太棒了' : '知道了', kind: win ? 'primary' : 'ghost', onClick: () => true }],
      onClose: () => {
        if (win && !me.shipped && me.claim_status !== 'shipped') {
          const card = qs('.claim-card', qs('#panel'));
          if (card) {
            after(180, () => {
              card.scrollIntoView({ behavior: 'smooth', block: 'center' });
              if (me.claim_status === 'pending_address') {
                after(380, () => { const f = qs('#addr-name'); if (f) { try { f.focus({ preventScroll: true }); } catch (_) {} } });
              }
            });
          }
        }
      },
    });
    if (win) confetti(3600);
  }

  // ---------- 未开放提示 ----------
  function renderClosed(panel, reason) {
    const ev = S.event;
    const me = S.me;
    const ended = reason === '活动已结束' || reason === '活动已开奖';
    let hint;
    if (reason === '活动已开奖') {
      hint = me ? '本次活动已经开奖，感谢参与！' : '本次活动已经开奖，感谢关注，下次活动再来吧。';
    } else if (ended) {
      hint = me ? '感谢参与，下次活动再见。' : '本次活动已经结束，感谢关注，下次活动再来吧。';
      if (me && !me.drawn && ev.type === 'countdown') hint = '活动已结束，本次未能开奖，感谢关注。';
    } else if (reason === '活动尚未开始') {
      hint = '主办方还没有开始活动，请稍后再来看看。';
    } else {
      hint = '请耐心等待活动开始，页面会自动刷新。';
    }
    const startMs = ev.start_at ? new Date(ev.start_at).getTime() : 0;
    const showCd = !ended && ev.status === 'running' && startMs;
    panel.innerHTML =
      '<div class="card notice-card">' +
        '<div class="notice-ico">' + icon(ended ? 'calendar' : 'clock', 22) + '</div>' +
        '<h2>' + esc(reason) + '</h2>' +
        '<p class="hint">' + esc(hint) + '</p>' +
        (showCd ? '<div class="notice-cd">距离开始 <b data-cd="start">' + esc(UI.fmtCountdownLong(startMs - nowMs())) + '</b></div>' : '') +
      '</div>';
  }

  // ---------- 参与表单 ----------
  function renderJoin(panel) {
    const ev = S.event;
    const requireSms = !!ev.require_sms;
    const modeTip = ev.join_mode === 'list'
      ? icon('list', 13) + ' 本活动仅限预录名单参与，请填写名单中登记的姓名和手机号。'
      : ev.join_mode === 'both'
        ? icon('list', 13) + ' 名单内成员按名单登记信息参与；未在名单中的朋友也可以直接填写信息参与。'
        : icon('info', 13) + ' 填写姓名与手机号即可参与，每位参与者仅有一次抽奖机会。';
    panel.innerHTML =
      '<div class="card join-card">' +
        '<div class="join-card-head">' +
          '<div>' +
            '<h2>填写信息，参与抽奖</h2>' +
            '<p class="hint">手机号将作为唯一参与凭证，请确认填写无误。</p>' +
          '</div>' +
          '<span class="badge badge-theme">' + esc(ev.type_label || UI.TYPE_LABELS[ev.type] || '抽奖') + '</span>' +
        '</div>' +
        '<div class="form-error" id="join-error" hidden></div>' +
        '<form id="join-form" novalidate autocomplete="off">' +
          '<div class="field">' +
            '<label class="label" for="j-name">姓名 <span class="req">*</span></label>' +
            '<input class="input" id="j-name" name="name" maxlength="20" placeholder="请输入姓名" autocomplete="name" enterkeyhint="next">' +
          '</div>' +
          '<div class="field">' +
            '<label class="label" for="j-phone">手机号 <span class="req">*</span></label>' +
            '<input class="input" id="j-phone" name="phone" type="tel" inputmode="numeric" maxlength="11" placeholder="请输入 11 位手机号" autocomplete="tel" enterkeyhint="' + (requireSms ? 'next' : 'done') + '">' +
          '</div>' +
          (requireSms
            ? '<div class="field">' +
                '<label class="label" for="j-code">短信验证码 <span class="req">*</span></label>' +
                '<div class="input-group">' +
                  '<input class="input" id="j-code" name="code" inputmode="numeric" maxlength="6" placeholder="6 位验证码" autocomplete="one-time-code" enterkeyhint="done">' +
                  '<button class="btn btn-soft" type="button" id="j-sms">获取验证码</button>' +
                '</div>' +
                '<div class="hint">验证码 5 分钟内有效，将发送至你的手机。</div>' +
              '</div>'
            : '') +
          '<button class="btn btn-theme btn-lg btn-block" type="submit" id="j-submit">' + (ev.type === 'countdown' ? '立即报名参与' : '立即参与抽奖') + '</button>' +
        '</form>' +
        '<div class="join-mode-tip">' + modeTip + '</div>' +
      '</div>';

    const form = qs('#join-form', panel);
    const nameI = qs('#j-name', panel);
    const phoneI = qs('#j-phone', panel);
    const codeI = qs('#j-code', panel);
    const smsBtn = qs('#j-sms', panel);
    const submitBtn = qs('#j-submit', panel);
    const errEl = qs('#join-error', panel);

    function hideErr() { errEl.hidden = true; errEl.textContent = ''; }
    function showErr(msg) {
      errEl.textContent = msg;
      errEl.hidden = false;
      try { errEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
    }
    function markInvalid(input, msg) {
      if (input) { input.classList.add('is-invalid'); input.focus(); }
      showErr(msg);
    }

    if (phoneI) {
      phoneI.addEventListener('input', () => {
        const v = phoneI.value.replace(/\D/g, '').slice(0, 11);
        if (v !== phoneI.value) phoneI.value = v;
        phoneI.classList.remove('is-invalid');
        hideErr();
      });
    }
    if (codeI) {
      codeI.addEventListener('input', () => {
        const v = codeI.value.replace(/\D/g, '').slice(0, 6);
        if (v !== codeI.value) codeI.value = v;
        codeI.classList.remove('is-invalid');
        hideErr();
      });
    }
    if (nameI) {
      nameI.addEventListener('input', () => { nameI.classList.remove('is-invalid'); hideErr(); });
    }

    function updateSms() {
      if (!smsBtn) return;
      const left = Math.ceil((S.smsUntil - Date.now()) / 1000);
      if (S.smsSending) {
        smsBtn.disabled = true;
        smsBtn.textContent = '发送中…';
      } else if (left > 0) {
        smsBtn.disabled = true;
        smsBtn.textContent = left + 's 后重发';
      } else {
        smsBtn.disabled = false;
        smsBtn.textContent = '获取验证码';
      }
    }
    if (smsBtn) {
      S.panelTick = updateSms;
      updateSms();
      smsBtn.addEventListener('click', async () => {
        hideErr();
        const phone = phoneI.value.replace(/\D/g, '');
        if (!/^1[3-9]\d{9}$/.test(phone)) { markInvalid(phoneI, '请先填写正确的 11 位手机号'); return; }
        if (S.smsSending || Date.now() < S.smsUntil) return;
        S.smsSending = true;
        updateSms();
        try {
          const res = await api('POST', BASE + '/sms', { phone });
          S.smsUntil = Date.now() + 60000;
          if (res && res.debug_code) {
            codeI.value = String(res.debug_code);
            codeI.classList.remove('is-invalid');
            toast('测试模式验证码：' + res.debug_code + '（已自动填入）', 'ok', 4200);
          } else {
            toast('验证码已发送，请注意查收短信', 'ok');
            codeI.focus();
          }
        } catch (err) {
          showErr(err.message || '验证码发送失败，请稍后重试');
        } finally {
          S.smsSending = false;
          updateSms();
        }
      });
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      hideErr();
      [nameI, phoneI, codeI].forEach((i) => { if (i) i.classList.remove('is-invalid'); });
      const name = nameI.value.trim().replace(/\s+/g, ' ');
      const phone = phoneI.value.replace(/\D/g, '');
      const code = codeI ? codeI.value.replace(/\D/g, '') : '';
      if (!name) return markInvalid(nameI, '请填写姓名');
      if (!/^1[3-9]\d{9}$/.test(phone)) return markInvalid(phoneI, '请填写正确的 11 位手机号');
      if (requireSms) {
        if (!codeI) return;
        if (!/^\d{6}$/.test(code)) return markInvalid(codeI, '请填写 6 位短信验证码');
      }
      UI.setBusy(submitBtn, true, '正在加入…');
      try {
        const res = await api('POST', BASE + '/join', requireSms ? { name, phone, code } : { name, phone });
        S.token = res.token;
        UI.saveToken(CODE, res.token);
        S.me = res.participant;
        if (res.event) S.event = res.event;
        setServerTime(res.event && res.event.server_time);
        S.smsUntil = 0;
        S.revealed = false;
        S.holdPoll = false;
        UI.toast(ev.type === 'countdown' ? '报名成功，等待开奖！' : '加入成功，开始抽奖吧！', 'ok');
        applyView({});
        try { qs('#panel').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) {}
      } catch (err) {
        UI.setBusy(submitBtn, false);
        showErr(err.message || '加入失败，请稍后重试');
      }
    });
  }

  // ---------- 结果与收货地址 ----------
  function addressFieldsHtml(prefillName, prefillPhone, addr) {
    const a = addr || {};
    return (
      '<div class="form-grid">' +
        '<div class="field"><label class="label">收货人 <span class="req">*</span></label>' +
          '<input class="input" id="addr-name" maxlength="20" placeholder="收货人姓名" autocomplete="name" value="' + esc(a.name || prefillName || '') + '"></div>' +
        '<div class="field"><label class="label">手机号 <span class="req">*</span></label>' +
          '<input class="input" id="addr-phone" type="tel" inputmode="numeric" maxlength="11" placeholder="收货手机号" autocomplete="tel" value="' + esc(a.phone || prefillPhone || '') + '"></div>' +
        '<div class="field span-2"><label class="label">所在地区 <span class="req">*</span></label>' +
          '<input class="input" id="addr-region" maxlength="100" placeholder="如：广东省 深圳市 南山区" autocomplete="address-level1" value="' + esc(a.region || '') + '"></div>' +
        '<div class="field span-2"><label class="label">详细地址 <span class="req">*</span></label>' +
          '<textarea class="textarea" id="addr-detail" maxlength="200" rows="2" placeholder="街道、门牌号、小区楼栋等">' + esc(a.detail || '') + '</textarea></div>' +
      '</div>'
    );
  }

  function bindPhoneDigits(root) {
    root.querySelectorAll('input, textarea').forEach((inp) => {
      inp.addEventListener('input', () => {
        inp.classList.remove('is-invalid');
        if (inp.type === 'tel') {
          const v = inp.value.replace(/\D/g, '').slice(0, 11);
          if (v !== inp.value) inp.value = v;
        }
      });
    });
  }

  function readAddressForm(root) {
    const name = (root.querySelector('#addr-name').value || '').trim();
    const phone = (root.querySelector('#addr-phone').value || '').replace(/\D/g, '');
    const region = (root.querySelector('#addr-region').value || '').trim();
    const detail = (root.querySelector('#addr-detail').value || '').trim();
    if (!name) return { error: '请填写收货人姓名', field: 'addr-name' };
    if (!/^1[3-9]\d{9}$/.test(phone)) return { error: '请填写正确的 11 位收货手机号', field: 'addr-phone' };
    if (!region) return { error: '请填写所在地区（省/市/区）', field: 'addr-region' };
    if (detail.length < 4) return { error: '请填写详细收货地址（不少于 4 个字）', field: 'addr-detail' };
    return { data: { name, phone, region, detail } };
  }

  function saveAddress(data) {
    return api('POST', BASE + '/address', data, { token: S.token }).then((res) => {
      S.me = res.participant;
      return res;
    });
  }

  function openAddressModal(me) {
    const wrap = el('div', { class: 'addr-modal' });
    wrap.innerHTML = '<div class="form-error" id="addr-edit-error" hidden></div>' + addressFieldsHtml(me.name, me.phone, me.address);
    bindPhoneDigits(wrap);
    openModal({
      title: '修改收货地址',
      body: wrap,
      actions: [
        { text: '取消', kind: 'ghost', onClick: () => true },
        {
          text: '保存地址',
          kind: 'primary',
          onClick: async () => {
            const errEl = wrap.querySelector('#addr-edit-error');
            errEl.hidden = true;
            const r = readAddressForm(wrap);
            if (r.error) {
              errEl.textContent = r.error;
              errEl.hidden = false;
              const f = wrap.querySelector('#' + r.field);
              if (f) f.focus();
              throw Object.assign(new Error(r.error), { __shown: true });
            }
            try {
              await saveAddress(r.data);
            } catch (err) {
              const msg = err.message || '保存失败，请重试';
              errEl.textContent = msg;
              errEl.hidden = false;
              throw Object.assign(new Error(msg), { __shown: true });
            }
            toast('收货地址已更新', 'ok');
            applyView({ rerender: true });
            return true;
          },
        },
      ],
    });
  }

  // 选择/切换领取方式（仅“两者均可”的活动）
  async function setReceiveMethod(method, btn) {
    if (S.busy) return;
    S.busy = true;
    if (btn) UI.setBusy(btn, true, '保存中…');
    try {
      const res = await api('POST', BASE + '/receive-method', { method }, { token: S.token });
      S.me = res.participant;
      toast(method === 'express' ? '已选择快递邮寄，请填写收货地址' : '已选择线下当面领取', 'ok');
      applyView({ rerender: true });
    } catch (err) {
      if (btn) UI.setBusy(btn, false);
      toast((err && err.message) || '保存失败，请重试', 'err');
    } finally {
      S.busy = false;
    }
  }

  function chooseMethodHtml(method) {
    return (
      '<div class="claim-choose claim-card" id="claim-choose">' +
        '<div class="addr-head"><h3>' + icon('gift', 15) + '选择领取方式</h3><span class="badge badge-theme">两者均可</span></div>' +
        '<p class="hint">本活动支持快递邮寄或线下当面领取，请任选一种；主办方发放前可随时更换。</p>' +
        '<div class="method-grid">' +
          '<button type="button" class="method-opt' + (method === 'express' ? ' is-active' : '') + '" data-method="express">' +
            '<span class="mo-ico">' + icon('truck', 18) + '</span>' +
            '<span class="mo-name">快递邮寄</span>' +
            '<span class="mo-desc">填写收货地址，主办方寄出</span>' +
          '</button>' +
          '<button type="button" class="method-opt' + (method === 'onsite' ? ' is-active' : '') + '" data-method="onsite">' +
            '<span class="mo-ico">' + icon('store', 18) + '</span>' +
            '<span class="mo-name">线下当面领取</span>' +
            '<span class="mo-desc">无需地址，凭中奖记录领取</span>' +
          '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function addressSectionHtml(me) {
    const addr = me.address;
    const shipped = !!me.shipped;
    const tracking = me.tracking_no || '';
    const modeNote = me.delivery_mode === 'both'
      ? ''
      : '<div class="claim-mode-note">' + icon(me.delivery_mode === 'onsite' ? 'store' : 'truck', 13) + ' 本活动发放方式：' + esc(me.delivery_mode_label || DELIVERY_MODE_LABELS[me.delivery_mode] || '') + '</div>';
    if (!addr) {
      return (
        '<div class="addr-card claim-card" id="addr-card">' +
          '<div class="addr-head"><h3>' + icon('pin', 15) + '填写收货地址</h3><span class="badge badge-warn">待填写</span></div>' +
          '<p class="hint">恭喜中奖！请填写收货信息，主办方将按此地址寄出奖品。</p>' +
          '<div class="form-error" id="addr-error" hidden></div>' +
          '<form id="addr-form" class="addr-form" novalidate autocomplete="off">' +
            addressFieldsHtml(me.name, me.phone, null) +
            '<button class="btn btn-theme btn-block" type="submit" id="addr-submit">保存收货地址</button>' +
          '</form>' +
          modeNote +
        '</div>'
      );
    }
    return (
      '<div class="addr-card claim-card' + (shipped ? ' is-shipped' : '') + '" id="addr-card">' +
        '<div class="addr-head"><h3>' + icon('pin', 15) + '收货地址</h3>' + (shipped ? '<span class="badge badge-ok">已发货</span>' : '<span class="badge badge-info">待发货</span>') + '</div>' +
        '<div class="addr-lines">' +
          '<div class="addr-line"><span class="addr-k">收货人</span><span class="addr-v">' + esc(addr.name) + '</span></div>' +
          '<div class="addr-line"><span class="addr-k">手机号</span><span class="addr-v">' + esc(addr.phone) + '</span></div>' +
          '<div class="addr-line"><span class="addr-k">所在地</span><span class="addr-v">' + esc(addr.region) + '</span></div>' +
          '<div class="addr-line"><span class="addr-k">详细地址</span><span class="addr-v">' + esc(addr.detail) + '</span></div>' +
        '</div>' +
        (shipped
          ? '<div class="addr-ship"><span>' + icon('truck', 14) + ' 快递单号</span><b class="mono">' + esc(tracking || '主办方暂未填写单号') + '</b>' +
              (tracking ? '<button class="btn btn-ghost btn-xs" type="button" id="addr-copy">复制</button>' : '') + '</div>'
          : '<div class="addr-actions"><span class="hint">奖品寄出前可修改收货地址</span>' +
              '<button class="btn btn-soft btn-sm" type="button" id="addr-edit">修改地址</button></div>') +
        modeNote +
      '</div>'
    );
  }

  function onsiteSectionHtml(me) {
    const prize = me.prize || {};
    const shipped = !!me.shipped;
    return (
      '<div class="addr-card onsite-card claim-card' + (shipped ? ' is-shipped' : '') + '" id="onsite-card">' +
        '<div class="addr-head"><h3>' + icon('store', 15) + '线下领取凭证</h3>' + (shipped ? '<span class="badge badge-ok">已领取</span>' : '<span class="badge badge-warn">待线下发放</span>') + '</div>' +
        '<div class="addr-lines">' +
          '<div class="addr-line"><span class="addr-k">活动</span><span class="addr-v">' + esc(S.event.title || '') + '</span></div>' +
          '<div class="addr-line"><span class="addr-k">奖品</span><span class="addr-v">' + esc(prize.name || '') + (prize.level ? ' <span class="badge badge-gold">' + esc(prize.level) + '</span>' : '') + '</span></div>' +
          '<div class="addr-line"><span class="addr-k">中奖者</span><span class="addr-v">' + esc(me.name || '') + '</span></div>' +
          '<div class="addr-line"><span class="addr-k">手机号</span><span class="addr-v mono">' + esc(me.phone || '') + '</span></div>' +
          '<div class="addr-line"><span class="addr-k">中奖时间</span><span class="addr-v">' + esc(UI.fmtDateTime(me.drawn_at)) + '</span></div>' +
        '</div>' +
        '<div class="onsite-tip">' + icon('info', 14) + ' ' + (shipped
          ? '主办方已确认发放，感谢参与。'
          : '请携带本页面或出示中奖手机号，在活动主办方处线下当面领取奖品，无需填写收货地址。') + '</div>' +
      '</div>'
    );
  }

  function pendingMethodHtml() {
    return (
      '<div class="addr-card claim-card" id="claim-pending">' +
        '<div class="addr-head"><h3>' + icon('gift', 15) + '领取方式</h3><span class="badge badge-warn">待选择</span></div>' +
        '<p class="hint">请选择快递邮寄或线下当面领取后，页面会显示对应的领奖信息。</p>' +
      '</div>'
    );
  }

  function claimSectionHtml(me) {
    const mode = me.delivery_mode || 'express';
    const method = me.receive_method || '';
    let html = '';
    if (mode === 'both' && me.can_choose_method) html += chooseMethodHtml(method);
    if (method === 'express') html += addressSectionHtml(me);
    else if (method === 'onsite') html += onsiteSectionHtml(me);
    else if (!(mode === 'both' && me.can_choose_method)) html += pendingMethodHtml();
    return html;
  }

  function renderResult(panel) {
    const me = S.me;
    const win = !!me.is_win;
    const prize = me.prize || {};
    const claimLabel = win ? (me.shipped ? (me.receive_method === 'onsite' ? '已领取' : '已发货') : (CLAIM_STATUS_LABELS[me.claim_status] || '')) : '';
    panel.innerHTML =
      '<div class="card result-card ' + (win ? 'is-win' : 'is-lose') + '">' +
        '<div class="result-kicker">' + (win ? '恭喜中奖' : '开奖结果') + '</div>' +
        '<div class="result-glyph">' + prizeMarkup(prize, { cls: 'prize-badge' + (win ? ' theme' : ''), thanks: !win, iconSize: 32 }) + '</div>' +
        '<div class="result-name">' + (win ? esc(prize.name || '恭喜中奖') : '谢谢参与') + '</div>' +
        (win && prize.level ? '<div class="result-level"><span class="badge badge-gold">' + esc(prize.level) + '</span></div>' : '') +
        '<p class="result-desc">' + (win
          ? esc(prize.description || '好运连连！请按下方提示领取奖品。')
          : '很遗憾这次没有中奖，感谢你的参与，下次好运！') + '</p>' +
        '<div class="result-meta ' + (win ? 'is-win' : 'is-lose') + '">' +
          '<div class="result-fact">' +
            '<span class="fact-ico">' + icon('user', 14) + '</span>' +
            '<span class="fact-text"><span class="fact-label">' + (win ? '中奖人' : '参与人') + '</span><b class="fact-value">' + esc(me.name) + '</b></span>' +
          '</div>' +
          '<div class="result-fact">' +
            '<span class="fact-ico">' + icon('send', 14) + '</span>' +
            '<span class="fact-text"><span class="fact-label">手机号</span><b class="fact-value">' + esc(me.phone) + '</b></span>' +
          '</div>' +
          '<div class="result-fact is-wide">' +
            '<span class="fact-ico">' + icon('clock', 14) + '</span>' +
            '<span class="fact-text"><span class="fact-label">开奖时间</span><b class="fact-value">' + esc(UI.fmtDateTime(me.drawn_at)) + '</b></span>' +
          '</div>' +
          (win && me.delivery_mode_label
            ? '<div class="result-fact">' +
                '<span class="fact-ico">' + icon(me.delivery_mode === 'onsite' ? 'store' : 'truck', 14) + '</span>' +
                '<span class="fact-text"><span class="fact-label">领取方式</span><b class="fact-value">' + esc(me.delivery_mode_label) + '</b></span>' +
              '</div>'
            : '') +
          (win && claimLabel
            ? '<div class="result-fact">' +
                '<span class="fact-ico">' + icon('check', 14) + '</span>' +
                '<span class="fact-text"><span class="fact-label">领取状态</span><b class="fact-value">' + esc(claimLabel) + '</b></span>' +
              '</div>'
            : '') +
        '</div>' +
        (win ? claimSectionHtml(me) : '') +
        '<div class="result-actions">' +
          '<button class="btn btn-ghost btn-sm" type="button" id="res-share">' + icon('share', 13) + '分享活动</button>' +
          (win ? '<button class="btn btn-soft btn-sm" type="button" id="res-cheer">再撒一次彩纸</button>' : '') +
        '</div>' +
      '</div>';

    const shareBtn = qs('#res-share', panel);
    if (shareBtn) shareBtn.addEventListener('click', () => UI.copyWithToast(shareLink(), '活动链接已复制，快分享给朋友吧'));
    const cheerBtn = qs('#res-cheer', panel);
    if (cheerBtn) cheerBtn.addEventListener('click', () => confetti(3000));

    // 选择/切换领取方式
    panel.querySelectorAll('.method-opt').forEach((b) => {
      b.addEventListener('click', () => {
        const m = b.dataset.method;
        if (m === me.receive_method) return;
        setReceiveMethod(m, b);
      });
    });

    const addrForm = qs('#addr-form', panel);
    if (addrForm) {
      bindPhoneDigits(addrForm);
      const errEl = qs('#addr-error', panel);
      addrForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        errEl.hidden = true;
        const r = readAddressForm(addrForm);
        if (r.error) {
          errEl.textContent = r.error;
          errEl.hidden = false;
          const f = addrForm.querySelector('#' + r.field);
          if (f) { f.classList.add('is-invalid'); f.focus(); }
          return;
        }
        const btn = qs('#addr-submit', addrForm);
        UI.setBusy(btn, true, '正在保存…');
        try {
          await saveAddress(r.data);
          UI.toast('收货地址已保存', 'ok');
          applyView({ rerender: true });
          const card = qs('#addr-card');
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (err) {
          errEl.textContent = err.message || '保存失败，请稍后重试';
          errEl.hidden = false;
          UI.setBusy(btn, false);
        }
      });
    }
    const editBtn = qs('#addr-edit', panel);
    if (editBtn) editBtn.addEventListener('click', () => openAddressModal(S.me));
    const copyBtn = qs('#addr-copy', panel);
    if (copyBtn) copyBtn.addEventListener('click', () => UI.copyWithToast(S.me.tracking_no || '', '快递单号已复制'));
  }

  // ---------- 立即抽奖 ----------
  async function requestDraw() {
    const res = await api('POST', BASE + '/draw', {}, { token: S.token });
    return res.participant;
  }

  function handleDrawError(err, btn) {
    UI.setBusy(btn, false);
    const status = err && err.status;
    if (status === 409) {
      toast((err && err.message) || '你已经抽过奖了', 'warn');
      pollResult();
      return;
    }
    if (status === 401) {
      toast('参与状态已失效，请重新加入活动', 'err');
      S.token = '';
      S.me = null;
      pollEvent();
      return;
    }
    toast((err && err.message) || '抽奖失败，请重试', 'err');
  }

  // ---------- 三种即时玩法 ----------
  function renderInteract(panel) {
    const type = S.event.type;
    if (type === 'wheel') return renderWheel(panel);
    if (type === 'scratch') return renderScratch(panel);
    return renderShake(panel);
  }

  // ===== 大转盘 =====
  function buildWheelSectors() {
    const prizes = S.event.prizes || [];
    const sectors = [];
    prizes.forEach((p) => {
      if (p.is_thanks) return;
      if (Number(p.remaining) > 0) {
        sectors.push({
          prizeId: p.id,
          name: p.name,
          // 图标标识用于定位扇区；新数据为内置图标键，旧数据为历史标识
          iconId: prizeIconId(p.icon),
          // 绘制素材：自定义图片优先，其次内置线性图标；都没有时画“无图片”占位图标，转盘不再绘制单字
          iconKey: prizeIconInfo(p.icon).key,
          image: hasPrizeImage(p) ? assetUrl(p.image) : '',
          is_thanks: false,
        });
      }
    });
    const thanks = prizes.find((p) => p.is_thanks);
    if (thanks) sectors.push({ name: thanks.name || '谢谢参与', iconId: '', iconKey: '', image: '', is_thanks: true });
    else sectors.push({ name: '谢谢参与', iconId: '', iconKey: '', image: '', is_thanks: true, virtual: true });
    return sectors;
  }

  // 转盘画布图片缓存：奖品图与线性图标按地址加载，就绪后触发重绘
  const WHEEL_IMG_CACHE = new Map();
  function wheelImage(src, onReady) {
    let entry = WHEEL_IMG_CACHE.get(src);
    if (!entry) {
      entry = { img: new Image(), state: 'loading', waiters: new Set() };
      WHEEL_IMG_CACHE.set(src, entry);
      const settle = (state) => {
        if (entry.state !== 'loading') return;
        entry.state = state;
        const fns = Array.from(entry.waiters);
        entry.waiters.clear();
        fns.forEach((fn) => { try { fn(); } catch (_) {} });
      };
      entry.img.onload = () => settle(entry.img.naturalWidth > 0 ? 'ready' : 'error');
      entry.img.onerror = () => settle('error');
      entry.img.src = src;
      if (entry.img.complete && entry.img.naturalWidth > 0) settle('ready');
    }
    if (entry.state === 'loading' && typeof onReady === 'function') entry.waiters.add(onReady);
    return entry;
  }

  // 内置线性 SVG 图标转画布可用的 data URL，并替换描边颜色
  const WHEEL_SVG_CACHE = new Map();
  function wheelIconSrc(key, color) {
    const id = key + '|' + color;
    if (WHEEL_SVG_CACHE.has(id)) return WHEEL_SVG_CACHE.get(id);
    const raw = UI.icon(key, 64)
      .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
      .replace(/currentColor/g, color);
    const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(raw);
    WHEEL_SVG_CACHE.set(id, src);
    return src;
  }

  // 转盘扇区文字折行：中文逐字、英文与数字按单词，宽度以中文字宽为 1 个单位估算
  function wrapLabel(name, maxUnits, maxLines) {
    const s = String(name || '').trim();
    if (!s || maxUnits <= 0 || maxLines <= 0) return [];
    const CJK_RX = /[\u3400-\u9fff\uf900-\ufaff]/;
    const charW = (ch) => (CJK_RX.test(ch) ? 1 : 0.56);
    const textW = (str) => Array.from(str).reduce((sum, ch) => sum + charW(ch), 0);
    if (textW(s) <= maxUnits + 0.01) return [s];

    // 拆分折行单元：中文每字一项，英文/数字按单词一项，并记录前面是否带空格
    const parts = s.match(/[\u3400-\u9fff\uf900-\ufaff]|[^\s\u3400-\u9fff\uf900-\ufaff]+|\s+/g) || [];
    const tokens = [];
    let sep = false;
    parts.forEach((part) => {
      if (/^\s+$/.test(part)) { sep = tokens.length > 0; return; }
      tokens.push({ text: part, w: textW(part), sep });
      sep = false;
    });
    const joinTokens = (list) => list.map((t, i) => (i > 0 && t.sep ? ' ' : '') + t.text).join('');
    const widthOf = (list) => list.reduce((sum, t, i) => sum + t.w + (i > 0 && t.sep ? 0.5 : 0), 0);

    // 整名能在两行内放下时，在接近一半宽度的位置均衡折成两行
    if (maxLines >= 2 && textW(s) <= maxUnits * 2 + 0.5) {
      const half = textW(s) / 2;
      let cut = -1;
      let bestDiff = Infinity;
      for (let i = 1; i < tokens.length; i++) {
        const w1 = widthOf(tokens.slice(0, i));
        const w2 = widthOf(tokens.slice(i));
        if (w1 > maxUnits + 0.01 || w2 > maxUnits + 0.01) continue;
        const diff = Math.abs(w1 - half);
        if (diff < bestDiff) { bestDiff = diff; cut = i; }
      }
      if (cut > 0) return [joinTokens(tokens.slice(0, cut)), joinTokens(tokens.slice(cut))];
    }

    // 贪心折行；超过最大行数时截断末行并加省略号
    const lines = [];
    let cur = [];
    let curW = 0;
    tokens.forEach((t) => {
      const add = t.w + (cur.length && t.sep ? 0.5 : 0);
      if (cur.length && curW + add > maxUnits + 0.01) {
        lines.push(cur);
        cur = [];
        curW = 0;
      }
      curW += t.w + (cur.length && t.sep ? 0.5 : 0);
      cur.push(t);
    });
    if (cur.length) lines.push(cur);
    const rendered = lines.map(joinTokens);
    if (rendered.length <= maxLines) return rendered;
    const out = rendered.slice(0, maxLines - 1);
    const rest = rendered.slice(maxLines - 1).join(' ');
    let trimmed = '';
    let w = 0;
    for (const ch of Array.from(rest)) {
      const cw = charW(ch);
      if (w + cw > maxUnits - 0.75) break;
      trimmed += ch; w += cw;
    }
    out.push((trimmed || Array.from(rest)[0] || '') + '…');
    return out;
  }

  function createWheel(canvas, sectors) {
    const theme = S.event.theme || 'red';
    const colors = UI.THEME_COLORS[theme] || UI.THEME_COLORS.red;
    const main = colors.main || '#d7262e';
    const deep = colors.deep || main;
    const TAU = Math.PI * 2;
    const W = { sectors, rotation: 0, spinning: false, size: 0, dpr: 1, ctx: null };

    W.resize = function () {
      const stage = canvas.parentElement;
      const available = (stage && stage.clientWidth) || 320;
      const maxCss = APP_MQ.matches ? 360 : 400;
      const cssSize = Math.max(240, Math.min(available, maxCss));
      W.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      W.size = cssSize;
      canvas.style.width = cssSize + 'px';
      canvas.style.height = cssSize + 'px';
      canvas.width = Math.round(cssSize * W.dpr);
      canvas.height = Math.round(cssSize * W.dpr);
      W.ctx = canvas.getContext('2d');
    };

    const redraw = () => { if (W.ctx) W.draw(); };

    // 扇区徽章：奖品图片优先，其次内置线性图标；都没有时画“无图片”占位图标
    function drawBadge(ctx, sec, x, y, r) {
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU);
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(48, 30, 18, 0.08)'; ctx.stroke();

      let kind = '';
      let entry = null;
      if (sec.image) {
        const e = wheelImage(sec.image, redraw);
        if (e.state === 'ready') { kind = 'photo'; entry = e; }
        else if (e.state === 'loading') kind = 'pending';
      }
      if (!kind) {
        const src = sec.iconKey ? wheelIconSrc(sec.iconKey, deep)
          : sec.is_thanks ? wheelIconSrc('gift', deep)
          : wheelIconSrc('imageOff', '#a39488');
        const e = wheelImage(src, redraw);
        if (e.state === 'ready') { kind = 'icon'; entry = e; }
        else if (e.state === 'loading') kind = 'pending';
      }
      if (!entry) return;

      ctx.save();
      ctx.beginPath(); ctx.arc(x, y, r - 1, 0, TAU); ctx.clip();
      if (kind === 'photo') {
        const img = entry.img;
        const nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
        if (nw > 0 && nh > 0) {
          const d = (r - 1) * 2;
          const scale = Math.max(d / nw, d / nh);
          const sw = d / scale, sh = d / scale;
          ctx.drawImage(img, (nw - sw) / 2, (nh - sh) / 2, sw, sh, x - r + 1, y - r + 1, d, d);
        }
      } else {
        const s = r * 1.34;
        ctx.drawImage(entry.img, x - s / 2, y - s / 2, s, s);
      }
      ctx.restore();
    }

    W.draw = function () {
      const ctx = W.ctx;
      if (!ctx) return;
      const size = W.size;
      ctx.setTransform(W.dpr, 0, 0, W.dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      const cx = size / 2, cy = size / 2;
      const RIM = 9;
      const RP = size / 2 - 18;
      const R = RP - RIM;
      const n = Math.max(1, W.sectors.length);
      const arc = TAU / n;
      const CREAM = '#fffaf4';
      const DARK = '#33241b';
      const odd = n % 2 === 1;
      const tint1 = mixHex(main, CREAM, 0.88);
      const tint2 = mixHex(main, CREAM, 0.70);
      const tint3 = mixHex(main, CREAM, 0.60);
      const fillOf = (i) => {
        if (!odd) return i % 2 === 0 ? main : tint1;
        if (i === n - 1 && n % 3 === 1) return tint3;
        return i % 3 === 0 ? main : i % 3 === 1 ? tint1 : tint2;
      };

      // 1. 外盘：暖白底盘 + 柔和投影
      ctx.save();
      ctx.shadowColor = 'rgba(48, 30, 18, 0.20)';
      ctx.shadowBlur = 16; ctx.shadowOffsetY = 6;
      ctx.beginPath(); ctx.arc(cx, cy, RP, 0, TAU);
      ctx.fillStyle = CREAM; ctx.fill();
      ctx.restore();
      ctx.beginPath(); ctx.arc(cx, cy, RP, 0, TAU);
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(48, 30, 18, 0.10)'; ctx.stroke();

      // 2. 外圈刻度：每 6 度细刻度，每 30 度主刻度
      for (let deg = 0; deg < 360; deg += 6) {
        const a = (deg * Math.PI) / 180 - Math.PI / 2;
        const major = deg % 30 === 0;
        const r0 = R + 1.5;
        const r1 = R + (major ? 6.6 : 4.2);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.lineWidth = major ? 1.6 : 1;
        ctx.strokeStyle = major ? 'rgba(70, 52, 38, 0.42)' : 'rgba(70, 52, 38, 0.20)';
        ctx.stroke();
      }

      ctx.save();
      ctx.translate(cx, cy);

      // 3. 扇区底色：偶数扇区主题色与浅色交替，奇数扇区三色循环避免首尾同色
      for (let i = 0; i < n; i++) {
        const start = -Math.PI / 2 - arc / 2 + i * arc + W.rotation;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, R, start, start + arc);
        ctx.closePath();
        ctx.fillStyle = fillOf(i);
        ctx.fill();
      }
      // 扇区之间留暖白细缝
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 - arc / 2 + i * arc + W.rotation;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R);
        ctx.lineWidth = 2; ctx.strokeStyle = CREAM; ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU);
      ctx.lineWidth = 2; ctx.strokeStyle = CREAM; ctx.stroke();

      // 4. 图标徽章与切向文字：徽章靠内，文字靠外
      let badgeR, iconR, labelR, font, chars, lines;
      if (n <= 6) { badgeR = R * 0.125; iconR = R * 0.54; labelR = R * 0.795; font = Math.max(11.5, R * 0.078); chars = 7.2; lines = 2; }
      else if (n <= 8) { badgeR = R * 0.105; iconR = R * 0.55; labelR = R * 0.80; font = Math.max(10.5, R * 0.068); chars = 6.4; lines = 2; }
      else if (n <= 12) { badgeR = R * 0.088; iconR = R * 0.57; labelR = R * 0.80; font = Math.max(10, R * 0.062); chars = 5.4; lines = 2; }
      else if (n <= 16) { badgeR = R * 0.07; iconR = R * 0.60; labelR = R * 0.80; font = Math.max(8.5, R * 0.050); chars = 3.4; lines = 2; }
      else { badgeR = R * 0.05; iconR = R * 0.62; labelR = 0; font = 0; chars = 0; lines = 0; }
      const lineH = font > 0 ? font + 2.5 : 0;

      for (let i = 0; i < n; i++) {
        const sec = W.sectors[i];
        const fill = fillOf(i);
        const ink = luminance(fill) <= 0.183 ? '#ffffff' : DARK;
        const mid = -Math.PI / 2 + i * arc + W.rotation;

        drawBadge(ctx, sec, Math.cos(mid) * iconR, Math.sin(mid) * iconR, badgeR);

        if (font > 0) {
          const rows = wrapLabel(sec.name, chars, lines);
          if (rows.length) {
            ctx.save();
            ctx.translate(Math.cos(mid) * labelR, Math.sin(mid) * labelR);
            ctx.rotate(mid + Math.PI / 2);
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = ink;
            ctx.font = '600 ' + font.toFixed(1) + 'px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';
            rows.forEach((ln, j) => {
              ctx.fillText(ln, 0, (j - (rows.length - 1) / 2) * lineH);
            });
            ctx.restore();
          }
        }
      }

      // 5. 中心轴帽：暖白压环 + 主题色实心圆 + 无衬线粗体“抽奖”
      const hubR = Math.max(34, R * 0.25);
      ctx.save();
      ctx.shadowColor = 'rgba(48, 30, 18, 0.22)';
      ctx.shadowBlur = 10; ctx.shadowOffsetY = 4;
      ctx.beginPath(); ctx.arc(0, 0, hubR + 5, 0, TAU);
      ctx.fillStyle = CREAM; ctx.fill();
      ctx.restore();
      ctx.beginPath(); ctx.arc(0, 0, hubR, 0, TAU);
      ctx.fillStyle = main; ctx.fill();
      ctx.beginPath(); ctx.arc(0, 0, hubR - 4, 0, TAU);
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)'; ctx.stroke();
      ctx.fillStyle = luminance(main) <= 0.183 ? '#ffffff' : DARK;
      ctx.font = '700 ' + Math.round(hubR * 0.56) + 'px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('抽奖', 0, 1);

      // 6. 顶部指针：主题色简洁倒三角
      const baseY = -(R + RIM - 2);
      const tipY = -(R - 7);
      ctx.save();
      ctx.shadowColor = 'rgba(48, 30, 18, 0.22)';
      ctx.shadowBlur = 5; ctx.shadowOffsetY = 2;
      ctx.beginPath();
      ctx.moveTo(0, tipY);
      ctx.lineTo(-10, baseY);
      ctx.lineTo(10, baseY);
      ctx.closePath();
      ctx.fillStyle = main;
      ctx.strokeStyle = main;
      ctx.lineWidth = 2; ctx.lineJoin = 'round';
      ctx.fill(); ctx.stroke();
      ctx.restore();

      ctx.restore();
    };

    W.spinTo = function (index, duration) {
      return new Promise((resolve) => {
        const n = W.sectors.length;
        const arc = Math.PI * 2 / n;
        const TAU = Math.PI * 2;
        const targetMod = (((-index * arc) % TAU) + TAU) % TAU;
        const curMod = (((W.rotation % TAU) + TAU) % TAU);
        let delta = targetMod - curMod;
        if (delta < 0) delta += TAU;
        const turns = 5 + Math.floor(Math.random() * 2);
        const from = W.rotation;
        const to = from + turns * TAU + delta;
        const dur = duration || 4200;
        const t0 = performance.now();
        W.spinning = true;
        function frame(t) {
          const p = Math.min(1, (t - t0) / dur);
          const e = 1 - Math.pow(1 - p, 3);
          W.rotation = from + (to - from) * e;
          W.draw();
          if (p < 1) {
            requestAnimationFrame(frame);
          } else {
            W.rotation = ((to % TAU) + TAU) % TAU;
            W.draw();
            W.spinning = false;
            resolve();
          }
        }
        requestAnimationFrame(frame);
      });
    };

    return W;
  }

  function findSectorIndex(sectors, me) {
    const p = me.prize || {};
    let idx = -1;
    if (!me.is_win) idx = sectors.findIndex((s) => s.is_thanks);
    else {
      // 优先按奖品 ID 精确匹配，旧数据缺少 ID 时按名称与图标标识依次匹配
      if (p.id) idx = sectors.findIndex((s) => !s.is_thanks && s.prizeId === p.id);
      if (idx < 0) idx = sectors.findIndex((s) => !s.is_thanks && s.name === p.name);
      if (idx < 0) {
        const pIcon = prizeIconId(p.icon);
        idx = sectors.findIndex((s) => !s.is_thanks && s.iconId === pIcon);
      }
    }
    return idx < 0 ? 0 : idx;
  }

  function renderWheel(panel) {
    panel.innerHTML =
      '<div class="card play-card">' +
        '<div class="play-head">' +
          '<h2>幸运大转盘</h2>' +
          '<p class="hint">点击下方按钮开始抽奖，转盘停下的位置就是你的结果，每人仅有一次机会。</p>' +
        '</div>' +
        '<div class="wheel-stage" id="wheel-stage">' +
          '<canvas id="wheel-canvas" class="wheel-canvas" aria-label="抽奖转盘"></canvas>' +
        '</div>' +
        '<button class="btn btn-theme btn-lg btn-block" type="button" id="draw-btn">' + icon('wheel', 17) + '开始抽奖</button>' +
        '<p class="hint center mt-12">转盘结果由系统公平随机决定，中奖后请按提示领奖</p>' +
      '</div>';

    const canvas = qs('#wheel-canvas', panel);
    const btn = qs('#draw-btn', panel);
    const sectors = buildWheelSectors();
    const W = createWheel(canvas, sectors);
    W.resize();
    W.draw();

    const onResize = UI.debounce(() => {
      if (W.spinning) return;
      W.resize();
      W.draw();
    }, 160);
    window.addEventListener('resize', onResize);
    S.cleanup.push(() => window.removeEventListener('resize', onResize));

    btn.addEventListener('click', async () => {
      if (W.spinning || S.busy) return;
      S.busy = true;
      UI.setBusy(btn, true, '正在抽奖…');
      let me;
      try {
        me = await requestDraw();
      } catch (err) {
        S.busy = false;
        handleDrawError(err, btn);
        return;
      }
      const idx = findSectorIndex(sectors, me);
      await W.spinTo(idx, 4200);
      S.busy = false;
      S.me = me;
      applyView({ forceCelebrate: true });
      pollEvent();
    });
  }

  // ===== 刮刮卡 =====
  function renderScratch(panel) {
    panel.innerHTML =
      '<div class="card play-card">' +
        '<div class="play-head">' +
          '<h2>幸运刮刮卡</h2>' +
          '<p class="hint">点击“开始刮奖”领取刮刮卡，然后用<span class="hl">手指刮开银色涂层</span>，看看你中了什么。</p>' +
        '</div>' +
        '<div class="scratch-stage">' +
          '<div class="scratch-card" id="scratch-card">' +
            '<div class="scratch-under" id="scratch-under"><div class="scratch-q">?</div><div class="scratch-q-sub">点击下方按钮开始刮奖</div></div>' +
            '<canvas id="scratch-canvas" class="scratch-canvas" hidden aria-label="刮刮卡涂层"></canvas>' +
          '</div>' +
        '</div>' +
        '<button class="btn btn-theme btn-lg btn-block" type="button" id="draw-btn">' + icon('ticket', 17) + '开始刮奖</button>' +
        '<p class="hint center mt-12">刮开超过一半涂层会自动揭晓结果</p>' +
      '</div>';

    const btn = qs('#draw-btn', panel);
    btn.addEventListener('click', async () => {
      if (S.busy) return;
      S.busy = true;
      UI.setBusy(btn, true, '正在领取刮刮卡…');
      let me;
      try {
        me = await requestDraw();
      } catch (err) {
        S.busy = false;
        handleDrawError(err, btn);
        return;
      }
      S.busy = false;
      S.holdPoll = true;
      S.revealed = false;
      setupScratchCard(me, btn);
    });
  }

  function setupScratchCard(me, btn) {
    const card = qs('#scratch-card');
    const under = qs('#scratch-under');
    const canvas = qs('#scratch-canvas');
    if (!card || !under || !canvas) return;
    const p = me.prize || {};
    const win = !!me.is_win;
    under.innerHTML =
      '<div class="scratch-state ' + (win ? 'is-win' : 'is-lose') + '">' +
        '<div class="scratch-prize-icon">' + prizeMarkup(p, { cls: 'prize-badge' + (win ? ' theme' : ''), thanks: !win, iconSize: 26 }) + '</div>' +
        '<div class="scratch-prize-name">' + (win ? esc(p.name || '恭喜中奖') : '谢谢参与') + '</div>' +
        (win && p.level ? '<div class="scratch-prize-level"><span class="badge badge-gold">' + esc(p.level) + '</span></div>' : '') +
        '<div class="scratch-prize-note">' + (win ? '恭喜中奖！' : '感谢参与，下次好运') + '</div>' +
      '</div>';
    btn.disabled = true;
    btn.classList.remove('is-loading');
    btn.classList.add('is-disabled');
    btn.innerHTML = icon('ticket', 17) + '用手指刮开涂层';

    const cssW = card.clientWidth || 320;
    const cssH = card.clientHeight || 200;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 银色涂层：金属渐变 + 斜向高光 + 票券双线边框
    const rr = (x, y, w, h, r) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    };
    const g = ctx.createLinearGradient(0, 0, cssW, cssH);
    g.addColorStop(0, '#d4dae3'); g.addColorStop(0.2, '#f3f5f8'); g.addColorStop(0.46, '#c3cbd6');
    g.addColorStop(0.68, '#e8ecf2'); g.addColorStop(1, '#bcc5d1');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, cssW, cssH);
    // 斜向高光带
    const sheen = ctx.createLinearGradient(0, cssH, cssW, 0);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.42, 'rgba(255,255,255,.42)');
    sheen.addColorStop(0.58, 'rgba(255,255,255,.12)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, cssW, cssH);
    // 细斜纹与星点
    ctx.save();
    ctx.globalAlpha = 0.24; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 8;
    for (let x = -cssH; x < cssW + cssH; x += 40) {
      ctx.beginPath(); ctx.moveTo(x, cssH + 12); ctx.lineTo(x + cssH + 24, -12); ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = 'rgba(255,255,255,.6)';
    for (let yy = 12; yy < cssH; yy += 24) {
      for (let xx = 12; xx < cssW; xx += 24) {
        ctx.beginPath(); ctx.arc(xx + ((Math.floor(yy / 24) % 2) ? 12 : 0), yy, 1.5, 0, Math.PI * 2); ctx.fill();
      }
    }
    // 票券双线边框
    rr(9, 9, cssW - 18, cssH - 18, 14);
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,.72)'; ctx.stroke();
    ctx.save();
    ctx.setLineDash([7, 6]); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,255,255,.6)';
    rr(16, 16, cssW - 32, cssH - 32, 9); ctx.stroke();
    ctx.restore();
    // 标题与提示
    const titleY = cssH / 2 - Math.max(12, cssH * 0.07);
    const subY = titleY + Math.max(30, cssH * 0.18);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.save();
    ctx.shadowColor = 'rgba(255,255,255,.65)'; ctx.shadowBlur = 1; ctx.shadowOffsetY = 1;
    ctx.fillStyle = 'rgba(64,76,94,.94)';
    ctx.font = '800 ' + Math.max(20, Math.round(cssW * 0.07)) + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('刮开涂层', cssW / 2, titleY);
    ctx.fillStyle = 'rgba(86,99,118,.9)';
    ctx.font = '600 ' + Math.max(12, Math.round(cssW * 0.037)) + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('用手指在这里涂抹', cssW / 2, subY);
    ctx.restore();
    // 两侧小星芒
    const sparkR = Math.max(5, cssW * 0.018);
    const sp = (sx, sy) => {
      ctx.beginPath();
      ctx.moveTo(sx, sy - sparkR);
      ctx.quadraticCurveTo(sx, sy, sx + sparkR, sy);
      ctx.quadraticCurveTo(sx, sy, sx, sy + sparkR);
      ctx.quadraticCurveTo(sx, sy, sx - sparkR, sy);
      ctx.quadraticCurveTo(sx, sy, sx, sy - sparkR);
      ctx.fill();
    };
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    sp(cssW / 2 - Math.min(cssW * 0.3, 128), titleY);
    sp(cssW / 2 + Math.min(cssW * 0.3, 128), titleY);

    canvas.hidden = false;
    requestAnimationFrame(() => canvas.classList.add('is-ready'));

    let drawing = false, last = null, revealed = false, lastCheck = 0, eraseCount = 0;
    const radius = Math.max(20, cssW * 0.068);

    function pos(e) {
      const r = canvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) * (cssW / r.width), y: (e.clientY - r.top) * (cssH / r.height) };
    }
    function eraseAt(x, y) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 0.35;
      ctx.beginPath(); ctx.arc(x, y, radius * 1.45, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      eraseCount++;
    }
    function eraseLine(a, b) {
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.ceil(dist / (radius * 0.4)));
      for (let i = 1; i <= steps; i++) eraseAt(a.x + (b.x - a.x) * i / steps, a.y + (b.y - a.y) * i / steps);
    }
    function scratchedRatio() {
      try {
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const stepX = Math.max(4, Math.floor(canvas.width / 64));
        const stepY = Math.max(4, Math.floor(canvas.height / 64));
        let total = 0, clear = 0;
        for (let y = 0; y < canvas.height; y += stepY) {
          for (let x = 0; x < canvas.width; x += stepX) {
            total++;
            if (data[(y * canvas.width + x) * 4 + 3] < 40) clear++;
          }
        }
        return total ? clear / total : 0;
      } catch (_) { return 0; }
    }
    function reveal(auto) {
      if (revealed) return;
      revealed = true;
      canvas.classList.add('is-revealed');
      after(520, () => { canvas.style.pointerEvents = 'none'; canvas.hidden = true; });
      if (auto === 'timeout') toast('已为你自动刮开涂层', 'info');
      S.holdPoll = false;
      S.me = me;
      applyView({ forceCelebrate: true });
      pollEvent();
    }

    canvas.addEventListener('pointerdown', (e) => {
      if (revealed) return;
      e.preventDefault();
      drawing = true;
      last = pos(e);
      eraseAt(last.x, last.y);
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing || revealed) return;
      e.preventDefault();
      const pt = pos(e);
      if (last) eraseLine(last, pt); else eraseAt(pt.x, pt.y);
      last = pt;
      const now = performance.now();
      if (now - lastCheck > 240 && eraseCount > 6) {
        lastCheck = now;
        if (scratchedRatio() >= 0.55) reveal('ratio');
      }
    });
    function endDraw() {
      if (!drawing) return;
      drawing = false; last = null;
      if (!revealed && eraseCount > 3 && scratchedRatio() >= 0.55) reveal('ratio');
    }
    canvas.addEventListener('pointerup', endDraw);
    canvas.addEventListener('pointercancel', endDraw);
    canvas.addEventListener('lostpointercapture', endDraw);
    after(60000, () => { if (!revealed) reveal('timeout'); });
  }

  // ===== 摇一摇 =====
  function renderShake(panel) {
    const hasMotion = typeof window.DeviceMotionEvent !== 'undefined';
    const needPerm = hasMotion && typeof window.DeviceMotionEvent.requestPermission === 'function';
    const tip = needPerm
      ? '首次使用请点击下方按钮开启“摇一摇”权限；也可以直接点击按钮抽奖。'
      : hasMotion ? '拿起手机摇一摇即可抽奖，也可以直接点击下方按钮。' : '当前设备不支持摇一摇，直接点击下方按钮即可抽奖。';
    panel.innerHTML =
      '<div class="card play-card">' +
        '<div class="play-head center">' +
          '<h2>摇一摇抽奖</h2>' +
          '<p class="hint" id="shake-hint">' + tip + '</p>' +
        '</div>' +
        '<div class="shake-stage" id="shake-stage">' +
          '<div class="shake-rings" aria-hidden="true"><i></i><i></i><i></i></div>' +
          '<div class="shake-phone" id="shake-phone"><span class="shake-ico">' + icon('shake', 44) + '</span></div>' +
        '</div>' +
        '<button class="btn btn-theme btn-lg btn-block" type="button" id="draw-btn">' + (needPerm ? '开启摇一摇' : '摇一摇 / 点击抽奖') + '</button>' +
        '<p class="hint center mt-12">' + (hasMotion ? '摇动幅度稍大一些更容易触发，也可以点击按钮抽奖' : '点击按钮即可抽奖') + '</p>' +
      '</div>';

    const btn = qs('#draw-btn', panel);
    const phone = qs('#shake-phone', panel);
    const stage = qs('#shake-stage', panel);
    const hint = qs('#shake-hint', panel);
    let permGranted = false, permDenied = false, listening = false, shaking = false;
    let lastX = null, lastY = null, lastZ = null, acc = 0, lastMotionAt = 0, lastShakeAt = 0;

    function onMotion(e) {
      if (shaking || S.busy) return;
      const a = e.accelerationIncludingGravity || e.acceleration;
      if (!a) return;
      const now = performance.now();
      const x = Number(a.x) || 0, y = Number(a.y) || 0, z = Number(a.z) || 0;
      if (lastX !== null && now - lastMotionAt < 320) {
        acc += Math.abs(x - lastX) + Math.abs(y - lastY) + Math.abs(z - lastZ);
      } else {
        acc = 0;
      }
      lastX = x; lastY = y; lastZ = z; lastMotionAt = now;
      if (acc > 34 && now - lastShakeAt > 1600) {
        acc = 0; lastShakeAt = now;
        doShake('motion');
      }
    }
    function attachMotion() {
      if (listening || !hasMotion) return;
      window.addEventListener('devicemotion', onMotion);
      listening = true;
      S.cleanup.push(() => { if (listening) { window.removeEventListener('devicemotion', onMotion); listening = false; } });
    }

    async function doShake(src) {
      if (shaking || S.busy) return;
      shaking = true;
      S.busy = true;
      stage.classList.add('is-shaking');
      phone.classList.add('is-shaking');
      UI.setBusy(btn, true, '摇动中…');
      if (src === 'motion') toast('检测到摇动，正在抽奖…', 'info', 1500);
      try { if (navigator.vibrate) navigator.vibrate([30, 50, 30, 50, 60]); } catch (_) {}
      let me = null, err = null;
      const pReq = requestDraw().then((r) => { me = r; }).catch((e) => { err = e; });
      await Promise.all([pReq, delay(1300)]);
      shaking = false;
      S.busy = false;
      stage.classList.remove('is-shaking');
      phone.classList.remove('is-shaking');
      if (err) { handleDrawError(err, btn); return; }
      S.me = me;
      applyView({ forceCelebrate: true });
      pollEvent();
    }

    btn.addEventListener('click', async () => {
      if (shaking || S.busy) return;
      if (needPerm && !permGranted && !permDenied) {
        UI.setBusy(btn, true, '请求权限中…');
        let perm = 'denied';
        try { perm = await window.DeviceMotionEvent.requestPermission(); } catch (_) { perm = 'denied'; }
        UI.setBusy(btn, false);
        if (perm === 'granted') {
          permGranted = true;
          attachMotion();
          hint.textContent = '摇一摇已开启，摇动手机即可抽奖，也可以点击下方按钮。';
          btn.textContent = '摇一摇 / 点击抽奖';
          toast('摇一摇已开启，摇动手机试试吧！', 'ok');
          return;
        }
        permDenied = true;
        hint.textContent = '未能开启摇一摇，直接点击下方按钮抽奖即可。';
        btn.textContent = '点击抽奖';
        toast('未能开启摇一摇，点击按钮也可以抽奖', 'info');
        return;
      }
      doShake('click');
    });

    if (hasMotion && !needPerm) attachMotion();
  }

  // ===== 倒计时开奖 =====
  function countdownBaseStatus() {
    const ev = S.event;
    const count = Number(ev.participant_count) || 0;
    const kinds = (ev.prizes || []).filter((p) => !p.is_thanks).length;
    return icon('users', 13) + ' 已有 <b>' + count + '</b> 人参与 · ' + icon('gift', 13) + ' <b>' + kinds + '</b> 种奖品等你来拿';
  }

  function renderCountdown(panel) {
    const ev = S.event;
    const when = ev.draw_at ? UI.fmtDateTime(ev.draw_at) : '';
    panel.innerHTML =
      '<div class="card play-card cd-card">' +
        '<div class="play-head center">' +
          '<div class="cd-badge">' + icon('clock', 13) + '倒计时开奖</div>' +
          '<h2>已加入，等待开奖</h2>' +
          '<p class="hint">' + (when ? '将于 <b>' + esc(when) + '</b> 统一开奖，' : '') + '到点系统会自动揭晓结果，请耐心等待。</p>' +
        '</div>' +
        '<div class="cd-timer" id="cd-timer" role="timer">' +
          '<div class="cd-unit cd-days" id="cd-days"><b id="cd-d">00</b><span>天</span></div>' +
          '<div class="cd-unit"><b id="cd-h">00</b><span>时</span></div>' +
          '<i class="cd-sep">:</i>' +
          '<div class="cd-unit"><b id="cd-m">00</b><span>分</span></div>' +
          '<i class="cd-sep">:</i>' +
          '<div class="cd-unit"><b id="cd-s">00</b><span>秒</span></div>' +
        '</div>' +
        '<div class="cd-status" id="cd-status">' + countdownBaseStatus() + '</div>' +
        '<div class="cd-foot"><span class="spinner"></span><span>开奖结果会自动刷新，无需手动操作</span></div>' +
      '</div>';
    updateCountdownDom();
  }

  function updateCountdownDom(nowArg) {
    const now = nowArg === undefined ? nowMs() : nowArg;
    const ev = S.event;
    if (!ev) return;
    const startEls = document.querySelectorAll('[data-cd="start"]');
    if (startEls.length && ev.start_at) {
      const ms = new Date(ev.start_at).getTime() - now;
      const txt = ms > 0 ? UI.fmtCountdownLong(ms) : '即将开始';
      startEls.forEach((e) => { if (e.textContent !== txt) e.textContent = txt; });
    }
    const timer = qs('#cd-timer');
    if (!timer || !ev.draw_at) return;
    const ms = new Date(ev.draw_at).getTime() - now;
    const p = UI.countdownParts(ms);
    const set = (id, v) => { const e = qs('#' + id); if (e && e.textContent !== v) e.textContent = v; };
    const daysEl = qs('#cd-days');
    if (daysEl) daysEl.hidden = p.days <= 0;
    set('cd-d', UI.pad2(p.days));
    set('cd-h', UI.pad2(p.hours));
    set('cd-m', UI.pad2(p.minutes));
    set('cd-s', UI.pad2(p.seconds));
    const statusEl = qs('#cd-status');
    if (statusEl) {
      const html = p.total <= 0 ? '<span class="spinner"></span>正在开奖，马上揭晓结果…' : countdownBaseStatus();
      if (statusEl.dataset.html !== html) { statusEl.innerHTML = html; statusEl.dataset.html = html; }
    }
  }

  // ---------- 轮询与定时 ----------
  async function pollEvent() {
    if (S.polling || S.busy || S.holdPoll || !CODE || !S.event) return;
    S.polling = true;
    try {
      const usedToken = !!S.token;
      let data = await api('GET', BASE, null, S.token ? { token: S.token } : {});
      if (usedToken && !data.me) {
        // 本地令牌失效（例如服务端数据被重置），清除后改用 Cookie 再试一次
        S.token = '';
        UI.clearToken(CODE);
        data = await api('GET', BASE, null, {});
      }
      if (!data || !data.event) return;
      setServerTime(data.server_time || data.event.server_time);
      S.event = data.event;
      const prev = S.me;
      S.me = data.me || null;
      const becameDrawn = !!(S.me && S.me.drawn && !(prev && prev.drawn));
      applyView({ forceCelebrate: becameDrawn });
    } catch (err) {
      if (err && err.status === 404) showError('活动不存在', '活动不存在或链接已失效，请核对活动码后重试。');
    } finally {
      S.polling = false;
    }
  }

  async function pollResult() {
    if (S.pollingResult || S.busy || S.holdPoll || !S.token || !CODE || !S.event) return;
    S.pollingResult = true;
    S.lastResultPoll = Date.now();
    try {
      const data = await api('GET', BASE + '/result', null, { token: S.token });
      const prev = S.me;
      if (data.event) {
        setServerTime(data.event.server_time);
        S.event.status = data.event.status;
        S.event.countdown_settled = !!data.event.countdown_settled;
      }
      if (data.participant) S.me = data.participant;
      const becameDrawn = !!(S.me && S.me.drawn && !(prev && prev.drawn));
      applyView({ forceCelebrate: becameDrawn });
    } catch (err) {
      if (err && (err.status === 401 || err.status === 404)) {
        if (err.status === 401) { S.token = ''; UI.clearToken(CODE); }
        pollEvent();
      }
    } finally {
      S.pollingResult = false;
    }
  }

  function tick() {
    if (!S.event) return;
    const now = nowMs();
    updateCountdownDom(now);
    if (S.panelTick) { try { S.panelTick(now); } catch (_) {} }
    const key = panelKey(now);
    if (key !== S.panelKey) {
      S.panelKey = key;
      renderPanel();
    }
    if (S.panelKey === 'countdown' && S.event.draw_at && now >= new Date(S.event.draw_at).getTime()) {
      if (Date.now() - S.lastResultPoll > 1300) pollResult();
    }
  }

  function startLoops() {
    if (S.loopsStarted) return;
    S.loopsStarted = true;
    setInterval(tick, 500);
    setInterval(() => { if (!document.hidden) pollEvent(); }, 15000);
    setInterval(() => { if (!document.hidden && S.panelKey === 'countdown') pollResult(); }, 2500);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      pollEvent();
      if (S.panelKey === 'countdown') pollResult();
    });
    window.addEventListener('pageshow', (e) => { if (e.persisted) pollEvent(); });
  }

  // ---------- 展示与启动 ----------
  function showError(title, msg) {
    S.event = null;
    qs('#view-loading').hidden = true;
    qs('#view-event').hidden = true;
    qs('#view-error').hidden = false;
    // 错误视图隐藏底部导航、状态胶囊与活动码按钮
    setTabbar(false);
    const pill = qs('#top-status');
    if (pill) pill.hidden = true;
    const topCode = qs('#top-code');
    if (topCode) topCode.hidden = true;
    qs('#err-ico').innerHTML = icon(title === '活动不存在' ? 'search' : 'alert', 22);
    qs('#err-title').textContent = title;
    qs('#err-msg').textContent = msg;
    document.title = title + ' · 抽奖活动';
  }

  async function loadEvent() {
    try {
      let data = await api('GET', BASE, null, S.token ? { token: S.token } : {});
      if (S.token && data && !data.me) {
        S.token = '';
        UI.clearToken(CODE);
        data = await api('GET', BASE, null, {});
      }
      if (!data || !data.event) throw Object.assign(new Error('活动不存在'), { status: 404 });
      setServerTime(data.server_time || data.event.server_time);
      S.event = data.event;
      S.me = data.me || null;
      qs('#view-loading').hidden = true;
      qs('#view-error').hidden = true;
      qs('#view-event').hidden = false;
      setTabbar(true);
      S.panelKey = '';
      applyView({});
      // 抽屉可见性在 applyView 中同步后再套用布局模式：网页版式默认展开抽屉，App 模式默认收起并停在抽奖标签
      applyLayoutMode();
      startLoops();
    } catch (err) {
      if (err && err.status === 404) showError('活动不存在', '活动不存在或链接已失效，请核对活动码后重试。');
      else if (err && err.status === 403) showError('暂时无法访问', err.message || '活动暂时无法访问，请稍后再试。');
      else showError('加载失败', (err && err.message) || '网络连接失败，请检查网络后重试。');
    }
  }

  function init() {
    const copyShare = () => UI.copyWithToast(shareLink(), '活动链接已复制，快分享给朋友吧');
    qs('#top-code').addEventListener('click', copyShare);
    qs('#hero-share').addEventListener('click', copyShare);
    qs('#err-retry').addEventListener('click', () => location.reload());
    bindAppNav();
    bindLayoutMode();
    setTabbar(false);
    if (!CODE) {
      showError('链接无效', '活动链接格式不正确，请通过主办方分享的二维码或链接进入。');
      return;
    }
    S.token = UI.getToken(CODE) || '';
    loadEvent();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
