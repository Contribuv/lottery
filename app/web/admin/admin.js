/* 抽奖活动 - 总后台单页应用（无依赖，依赖 shared/ui.js 与二维码库） */
(function () {
  'use strict';

  const P = '/app/com-haozi-lottery';
  const WECHAT_ID = 'HaoGG0824';
  const WELCOME_KEY = 'niu_admin_welcome_v1';
  const ONBOARD_KEY = 'niu_admin_onboard_v1';
  const U = window.NiuUI;
  const {
    esc, el, qs, qsa, toast, openModal, confirmDialog, alertDialog, setBusy, download,
    qrSvg, copyWithToast, debounce, pad2,
    fmtDateTime, fmtShort,
    TYPE_LABELS, TYPE_ICONS, THEMES, THEME_LABELS, JOIN_MODE_LABELS, STATUS_LABELS, STATUS_BADGES,
    DELIVERY_MODE_LABELS, RECEIVE_METHOD_LABELS, CLAIM_STATUS_LABELS,
    assetUrl, hasPrizeImage, prizeMarkup, prizeIconInfo,
  } = U;
  const rawApi = U.api;

  const UNAUTHORIZED_TIPS = [
    '请从飞牛 fnOS 桌面打开「抽奖活动」，再进入总后台。',
    '总后台仅支持通过飞牛统一网关访问，独立端口和活动后台不能访问总后台。',
    '若已从桌面进入，请刷新页面或重新登录飞牛 fnOS 后再试。',
  ];
  const FORBIDDEN_TIPS = [
    '当前飞牛 fnOS 账号不是管理员，无法管理用户与系统设置。',
    '请使用飞牛 fnOS 管理员账号登录后，从桌面重新打开应用。',
    '普通账号请前往活动后台登录使用。',
  ];

  // ---------- 全局状态 ----------
  const S = {
    me: null,
    meta: {},
    seq: 0,
    timers: [],
    cleanups: [],
    gateVisible: false,
  };

  function api(method, path, body) {
    return rawApi(method, P + path, body, { on401: (err) => handleUnauthorized(err) });
  }

  function resetPage() {
    S.cleanups.forEach((fn) => { try { fn(); } catch (_) {} });
    S.cleanups = [];
    S.timers.forEach((t) => clearInterval(t));
    S.timers = [];
  }

  function closeAllModals() {
    qsa('.modal-mask').forEach((m) => m.remove());
    document.body.style.overflow = '';
  }

  // ---------- 未授权 / 非管理员 ----------
  function showGate(opts) {
    const o = opts || {};
    S.me = null;
    S.gateVisible = true;
    S.seq += 1;
    resetPage();
    closeAllModals();
    setNavOpen(false);
    qs('#boot-view').hidden = true;
    qs('#app-view').hidden = true;
    qs('#gate-view').hidden = false;
    qs('#gate-title').textContent = o.title || '无法访问总后台';
    qs('#gate-desc').textContent = o.desc || '';
    qs('#gate-tips').innerHTML = (o.tips || []).map((t) => `<div>${esc(t)}</div>`).join('');
    qs('#gate-reload').textContent = o.reloadText || '重新验证身份';
    document.title = (o.title || '无法访问') + ' · 抽奖活动';
  }

  function showUnauthorizedGate(desc) {
    showGate({
      title: '请从飞牛 fnOS 桌面进入总后台',
      desc: desc || '请通过飞牛 fnOS 统一网关访问总后台',
      tips: UNAUTHORIZED_TIPS,
      reloadText: '重新验证身份',
    });
  }

  function showForbiddenGate(desc) {
    showGate({
      title: '需要飞牛管理员权限',
      desc: desc || '仅飞牛 fnOS 管理员账号可访问总后台',
      tips: FORBIDDEN_TIPS,
      reloadText: '重新验证身份',
    });
  }

  function handleUnauthorized(err) {
    if (S.gateVisible) return;
    showUnauthorizedGate(err && err.message);
  }

  function handleForbidden(err) {
    if (S.gateVisible) return;
    showForbiddenGate(err && err.message);
  }

  // ---------- 基础小工具 ----------
  function n(v) { return Number(v || 0); }

  function loadingHtml(text) {
    return `<div class="loading-box"><span class="spinner spinner-lg"></span><span>${esc(text || '加载中…')}</span></div>`;
  }

  function errorCard(message, onRetry) {
    return el('div', { class: 'card' }, el('div', { class: 'empty' },
      el('span', { class: 'empty-icon', html: U.icon('alert', 18) }),
      el('div', { class: 'mb-16' }, message || '请稍后重试'),
      el('button', { class: 'btn btn-primary', type: 'button', onclick: () => { if (typeof onRetry === 'function') onRetry(); } }, '重试')
    ));
  }

  function greeting() {
    const h = new Date().getHours();
    if (h < 5) return '夜深了';
    if (h < 9) return '早上好';
    if (h < 12) return '上午好';
    if (h < 14) return '中午好';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  function fmtDateTimeSec(v) {
    if (!v) return '—';
    const d = v instanceof Date ? v : new Date(v);
    if (Number.isNaN(d.getTime())) return '—';
    return `${fmtDateTime(d)}:${pad2(d.getSeconds())}`;
  }

  // 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前
  function fmtAgo(v) {
    if (!v) return '—';
    const d = v instanceof Date ? v : new Date(v);
    if (Number.isNaN(d.getTime())) return '—';
    const diff = Date.now() - d.getTime();
    if (diff < 60000) return '刚刚';
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `${mins} 分钟前`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} 小时前`;
    return `${Math.floor(hours / 24)} 天前`;
  }

  function formatUptime(sec) {
    let s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400); s %= 86400;
    const h = Math.floor(s / 3600); s %= 3600;
    const m = Math.floor(s / 60); s %= 60;
    if (d > 0) return `${d} 天 ${h} 小时 ${m} 分`;
    if (h > 0) return `${h} 小时 ${m} 分 ${s} 秒`;
    if (m > 0) return `${m} 分 ${s} 秒`;
    return `${s} 秒`;
  }

  function frontPhone(v) {
    let s = String(v || '').replace(/[\s\-()]/g, '').replace(/^\+/, '');
    if (/^86\d{11}$/.test(s)) s = s.slice(2);
    return s;
  }

  function autoPublicBase() {
    const m = S.meta || {};
    if (m.proxy_enabled && m.proxy_cert_domain) {
      const host = String(m.proxy_cert_domain).trim().replace(/^\*\./, '');
      const p = Number(m.proxy_port || m.proxy_port_default || 16688);
      if (host) return p === 443 ? `https://${host}` : `https://${host}:${p}`;
    }
    if (!m.is_fnos) return location.origin;
    const p = Number(m.http_port || 16689);
    const host = String(location.hostname || '').includes(':') ? `[${location.hostname}]` : location.hostname;
    return `http://${host}${p === 443 ? '' : ':' + p}`;
  }

  function publicBase() {
    const m = S.meta || {};
    let saved = String(m.site_url || '').trim().replace(/\/+$/, '');
    // 内置反向代理已关闭时忽略历史自动生成的代理地址，回退到按当前访问地址计算的公网地址
    if (saved && !m.proxy_enabled && m.proxy_cert_domain) {
      const legacy = proxyAddress(m.proxy_cert_domain, m.proxy_port || m.proxy_port_default);
      if (legacy && legacy === saved) saved = '';
    }
    if (saved) return saved;
    return autoPublicBase();
  }

  function joinUrl(ev) { return `${publicBase()}/j/${ev.code}`; }
  function screenUrl(ev) { return `${publicBase()}/screen/${ev.code}?key=${encodeURIComponent(ev.screen_key || '')}`; }
  function openScreen(ev) { window.open(screenUrl(ev), '_blank', 'noopener'); }

  function themeOf(ev) { return THEMES.includes(ev && ev.theme) ? ev.theme : 'red'; }

  function statusBadgeHtml(ev) {
    const st = U.eventState(ev);
    return `<span class="badge ${st.badge}">${esc(st.label)}</span>`;
  }

  function rangeText(ev) {
    if (ev.start_at && ev.end_at) return `${fmtShort(ev.start_at)} ~ ${fmtShort(ev.end_at)}`;
    if (ev.start_at) return `${fmtShort(ev.start_at)} 开始`;
    if (ev.end_at) return `${fmtShort(ev.end_at)} 截止`;
    return '长期有效';
  }

  function copyFieldHtml(text, msg) {
    return `<div class="copy-field"><span>${esc(text)}</span><button class="btn btn-ghost btn-sm" type="button" data-copy="${esc(text)}" data-copy-msg="${esc(msg || '已复制')}">复制</button></div>`;
  }

  function onClickCopy(e) {
    if (!e.target || !e.target.closest) return false;
    const btn = e.target.closest('[data-copy]');
    if (!btn) return false;
    copyWithToast(btn.getAttribute('data-copy') || '', btn.getAttribute('data-copy-msg') || '已复制');
    return true;
  }

  function applyMe() {
    if (!S.me || !S.me.admin) return;
    const name = S.me.admin.username || '管理员';
    qs('#side-name').textContent = name;
    qs('#side-account').textContent = 'UID ' + (S.me.admin.uid || '—');
    qs('#side-avatar').textContent = Array.from(name)[0] || '管';
  }

  // ---------- 启动 ----------
  async function boot() {
    S.gateVisible = false;
    S.me = null;
    qs('#app-view').hidden = true;
    qs('#gate-view').hidden = true;
    qs('#boot-view').hidden = false;
    try {
      const me = await rawApi('GET', P + '/api/admin/me');
      if (!me || !me.admin) throw new Error('无法读取管理员身份');
      if (!me.admin.isAdmin) {
        showForbiddenGate('仅飞牛 fnOS 管理员账号可访问总后台');
        return;
      }
      S.me = me;
      let sys = null;
      try {
        sys = await rawApi('GET', P + '/api/admin/system');
      } catch (sysErr) {
        if (sysErr && (sysErr.status === 401 || sysErr.status === 403)) throw sysErr;
      }
      S.meta = sys || {};
      applyMe();
      qs('#boot-view').hidden = true;
      qs('#gate-view').hidden = true;
      qs('#app-view').hidden = false;
      if (!location.hash || location.hash === '#' || location.hash === '#/') {
        history.replaceState(null, '', '#/overview');
      }
      render();
      maybeWelcome();
    } catch (err) {
      if (err && err.status === 401) { showUnauthorizedGate(err.message); return; }
      if (err && err.status === 403) { showForbiddenGate(err.message); return; }
      showGate({
        title: '总后台暂时无法访问',
        desc: (err && err.message) || '网络异常，请稍后重试',
        tips: ['请确认「抽奖活动」应用正在运行。', '如问题持续，请在飞牛 fnOS 应用中心查看应用状态或重启应用后重试。'],
        reloadText: '重试',
      });
    }
  }

  // ---------- 路由 ----------
  function parseRoute() {
    const raw = (location.hash || '').replace(/^#/, '') || '/';
    const parts = raw.split('?');
    let path = parts[0] || '/';
    if (path.charAt(0) !== '/') path = '/' + path;
    const q = {};
    if (parts[1]) {
      try { new URLSearchParams(parts[1]).forEach((v, k) => { q[k] = v; }); } catch (_) {}
    }
    return { path, q };
  }

  function matchRoute(path) {
    if (path === '/' || path === '/overview') return { name: 'overview' };
    if (path === '/merchants') return { name: 'merchants' };
    if (path === '/events') return { name: 'events' };
    if (path === '/winners') return { name: 'winners' };
    if (path === '/https') return { name: 'https' };
    if (path === '/settings') return { name: 'settings' };
    if (path === '/guide') return { name: 'guide' };
    if (path === '/feedback') return { name: 'feedback' };
    return { name: 'notfound' };
  }

  function setPageTitle(title) {
    qs('#page-title').textContent = title || '概览';
    document.title = (title ? title + ' · ' : '') + '总后台 · 抽奖活动';
  }

  function setNav(m) {
    qsa('.ad-nav a').forEach((a) => {
      const on = a.dataset.nav === m.name;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }

  async function render() {
    if (!S.me) return;
    setNavOpen(false);
    resetPage();
    const seq = ++S.seq;
    S.gateVisible = false;
    const route = parseRoute();
    const m = matchRoute(route.path);
    setNav(m);
    const view = qs('#view');
    view.innerHTML = loadingHtml();
    try {
      if (m.name === 'overview') await renderOverview(view, seq);
      else if (m.name === 'merchants') await renderMerchants(view, seq, route.q);
      else if (m.name === 'events') await renderEvents(view, seq, route.q);
      else if (m.name === 'winners') await renderWinners(view, seq, route.q);
      else if (m.name === 'https') await renderProxy(view, seq);
      else if (m.name === 'settings') await renderSettings(view, seq);
      else if (m.name === 'guide') await renderGuide(view, seq);
      else if (m.name === 'feedback') renderFeedback(view, seq);
      else {
        setPageTitle('页面不存在');
        view.innerHTML = '';
        view.appendChild(el('div', { class: 'card' }, el('div', { class: 'empty' },
          el('span', { class: 'empty-icon', html: U.icon('search', 18) }),
          el('div', { class: 'mb-16' }, '你访问的页面不存在或已被移动。'),
          el('a', { class: 'btn btn-primary', href: '#/overview' }, '返回概览')
        )));
      }
    } catch (err) {
      if (seq !== S.seq) return;
      if (err && err.status === 401) { handleUnauthorized(err); return; }
      if (err && err.status === 403) { handleForbidden(err); return; }
      setPageTitle('加载失败');
      view.innerHTML = '';
      view.appendChild(errorCard((err && err.message) || '网络异常，请稍后重试', () => render()));
    }
  }

  // 桌面端内容面板（.ad-main）是独立滚动容器，移动端退回整页滚动；两处滚动位置都需要保留与重置。
  function resetScroll() {
    const main = qs('.ad-main');
    if (main) { try { main.scrollTop = 0; } catch (_) {} }
    try { window.scrollTo(0, 0); } catch (_) {}
  }

  function rerenderKeepScroll() {
    const main = qs('.ad-main');
    const y = main ? main.scrollTop : 0;
    const wy = window.scrollY || 0;
    render().then(() => {
      try {
        window.scrollTo(0, wy);
        if (main) main.scrollTop = y;
      } catch (_) {}
    }).catch(() => {});
  }

  // ---------- 三步上手引导 ----------
  function onboardState() {
    try {
      const raw = JSON.parse(localStorage.getItem(ONBOARD_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        return { hidden: !!raw.hidden, autoCollapsed: !!raw.autoCollapsed };
      }
    } catch (_) {}
    return { hidden: false, autoCollapsed: false };
  }

  function saveOnboardState(patch) {
    const next = Object.assign(onboardState(), patch || {});
    try { localStorage.setItem(ONBOARD_KEY, JSON.stringify(next)); } catch (_) {}
    return next;
  }

  // 三步清单与真实数据联动：有启用的负责人、已创建活动、已产生中奖记录
  function onboardModel(stats) {
    const st = stats || {};
    const hasOwner = n(st.active_merchants) > 0;
    const hasEvent = n(st.events) > 0;
    const hasWinner = n(st.winners) > 0;
    const mUrl = publicBase() + '/m/';
    return [
      {
        key: 'owner',
        title: '新增活动负责人',
        desc: '在「用户管理」创建账号和初始密码，负责人用它登录活动后台。',
        descHtml: '在「用户管理」创建账号和初始密码，负责人用它登录活动后台（<span class="mono">/m/</span>）。',
        done: hasOwner,
        action: {
          label: hasOwner ? '管理用户' : '新增用户',
          href: hasOwner ? '#/merchants' : '#/merchants?new=1',
          icon: hasOwner ? 'users' : 'plus',
        },
      },
      {
        key: 'event',
        title: '打开活动后台创建活动',
        desc: '用负责人账号登录活动后台，新建活动并配置玩法、奖品与库存。',
        done: hasEvent,
        action: { label: '打开活动后台', href: mUrl, external: true, icon: 'external' },
      },
      {
        key: 'share',
        title: '分享参与链接并登记中奖',
        desc: '在活动详情复制参与链接或二维码发给参与者；中奖后在「中奖与收货」登记发货或线下发放。',
        done: hasWinner,
        action: hasEvent
          ? { label: '查看活动总览', href: '#/events', icon: 'calendar' }
          : { label: '先创建活动', disabled: true, icon: 'calendar' },
        extra: hasWinner ? { label: '中奖与收货', href: '#/winners', icon: 'truck' } : null,
      },
    ];
  }

  // 数据全部就绪后只自动收起一次；用户点「重看引导」后不再自动收起
  function autoCollapseOnboard(model) {
    if (!model.every((s) => s.done)) return;
    const state = onboardState();
    if (state.autoCollapsed) return;
    saveOnboardState({ hidden: true, autoCollapsed: true });
  }

  function onboardCollapsedHtml(model) {
    const total = model.length;
    const doneCount = model.filter((s) => s.done).length;
    const allDone = doneCount === total;
    return `<div class="card onboard-collapsed" id="onboard">
      <span class="onboard-collapsed-ico${allDone ? ' ok' : ''}">${U.icon(allDone ? 'check' : 'book', 14)}</span>
      <span class="onboard-collapsed-text"><b>${allDone ? '三步上手已完成' : '三步上手引导已收起'}</b><span>已完成 ${doneCount} / ${total}</span></span>
      <span class="onboard-collapsed-actions">
        <a class="btn btn-ghost btn-sm" href="#/guide">${U.icon('book', 13)}使用说明</a>
        <button class="btn btn-soft btn-sm" type="button" data-onboard="expand">${U.icon('refresh', 13)}重看引导</button>
      </span>
    </div>`;
  }

  function onboardCardHtml(model, opts) {
    const o = opts || {};
    const total = model.length;
    const doneCount = model.filter((s) => s.done).length;
    const allDone = doneCount === total;
    const pct = Math.round((doneCount / total) * 100);
    const firstUndone = model.findIndex((s) => !s.done);
    const stepsHtml = model.map((s, i) => {
      const cls = s.done ? 'done' : (i === firstUndone ? 'current' : 'todo');
      const mark = s.done ? U.icon('check', 14) : String(i + 1);
      let act = '';
      if (s.action) {
        if (s.action.disabled) {
          act += `<button class="btn btn-ghost btn-sm" type="button" disabled title="先完成上一步">${U.icon(s.action.icon || 'calendar', 13)}${esc(s.action.label)}</button>`;
        } else {
          const btnCls = cls === 'current' ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
          const ext = s.action.external ? ' target="_blank" rel="noopener"' : '';
          act += `<a class="${btnCls}" href="${esc(s.action.href)}"${ext}>${U.icon(s.action.icon || 'chevronRight', 13)}${esc(s.action.label)}</a>`;
        }
      }
      if (s.extra) {
        act += `<a class="btn btn-ghost btn-sm" href="${esc(s.extra.href)}">${U.icon(s.extra.icon || 'truck', 13)}${esc(s.extra.label)}</a>`;
      }
      return `<li class="onboard-step ${cls}">
        <span class="onboard-mark" aria-hidden="true">${mark}</span>
        <div class="onboard-text">
          <div class="onboard-step-title">${esc(s.title)}${s.done ? '<span class="onboard-done-tag">已完成</span>' : ''}</div>
          <p class="onboard-desc">${s.descHtml || esc(s.desc || '')}</p>
        </div>
        <div class="onboard-act">${act}</div>
      </li>`;
    }).join('');
    const tools = [];
    if (o.showGuideLink) tools.push(`<a class="btn btn-ghost btn-sm" href="#/guide">${U.icon('book', 13)}完整说明</a>`);
    if (o.collapsible) tools.push(`<button class="btn btn-ghost btn-sm" type="button" data-onboard="collapse">${U.icon('close', 13)}收起</button>`);
    const subText = allDone
      ? (o.collapsible ? '全部步骤已完成，可收起引导，或在「使用说明」中随时重看。' : '全部步骤已完成，下面是完整的操作顺序，可随时回来对照。')
      : `按顺序做一遍就能跑通一场活动，已完成 ${doneCount} / ${total}。`;
    return `<section class="card onboard-card" id="onboard" aria-label="三步上手引导">
      <div class="onboard-head">
        <div class="onboard-head-main">
          <div class="card-title">${U.icon('book', 15)}三步上手</div>
          <div class="card-sub">${esc(subText)}</div>
        </div>
        <div class="onboard-tools">${tools.join('')}</div>
      </div>
      <div class="onboard-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${doneCount}" aria-label="上手进度"><span style="width:${pct}%"></span></div>
      <ol class="onboard-steps">${stepsHtml}</ol>
    </section>`;
  }

  function bindOnboard(root, model, onChange) {
    if (!root) return;
    root.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-onboard]') : null;
      if (!btn) return;
      const act = btn.getAttribute('data-onboard');
      if (act === 'collapse') {
        saveOnboardState({ hidden: true });
        if (typeof onChange === 'function') onChange();
      } else if (act === 'expand') {
        const state = onboardState();
        saveOnboardState({ hidden: false, autoCollapsed: state.autoCollapsed || model.every((s) => s.done) });
        if (typeof onChange === 'function') onChange();
      }
    });
  }

  // ---------- 概览 ----------
  async function renderOverview(view, seq) {
    const data = await api('GET', '/api/admin/overview');
    if (seq !== S.seq) return;
    setPageTitle('概览');
    const st = data.stats || {};
    const sys = data.system || {};
    S.meta = Object.assign({}, S.meta || {}, {
      site_url: sys.site_url !== undefined ? sys.site_url : (S.meta && S.meta.site_url) || '',
      proxy_port_default: sys.proxy_port_default || (S.meta && S.meta.proxy_port_default) || 16688,
      proxy_port: sys.proxy_port || (S.meta && S.meta.proxy_port) || 16688,
      proxy_enabled: sys.proxy_enabled !== undefined ? !!sys.proxy_enabled : !!(S.meta && S.meta.proxy_enabled),
      proxy_cert_domain: sys.proxy_cert_domain !== undefined ? sys.proxy_cert_domain : ((S.meta && S.meta.proxy_cert_domain) || ''),
      http_port: sys.http_port || (S.meta && S.meta.http_port) || 16689,
    });

    const adminName = (S.me && S.me.admin && S.me.admin.username) || '管理员';
    const recentEvents = data.recent_events || [];
    const recentWinners = data.recent_winners || [];
    const running = n(st.running_events);
    const heroLine = `共 ${n(st.merchants)} 个用户（启用 ${n(st.active_merchants)} 个）、${n(st.events)} 个活动；` +
      (running > 0
        ? `当前有 ${running} 个活动正在进行中${n(st.unshipped) > 0 ? `，还有 ${n(st.unshipped)} 位中奖者等待发放。` : '，暂无待发放提醒。'}`
        : '当前没有进行中的活动，可前往活动总览查看全部活动。');

    const statCards = [
      { label: '用户总数', num: n(st.merchants), ico: 'store', sub: `启用中 ${n(st.active_merchants)} 个`, cls: '', href: '#/merchants' },
      { label: '活动总数', num: n(st.events), ico: 'calendar', sub: `进行中 ${running} 个`, cls: '', href: '#/events' },
      { label: '参与人次', num: n(st.participants), ico: 'users', sub: '所有活动的参与记录', cls: '', href: '#/events' },
      { label: '中奖人数', num: n(st.winners), ico: 'trophy', sub: '所有活动的中奖记录', cls: 'accent', href: '#/winners' },
      { label: '已填快递地址', num: n(st.addresses), ico: 'pin', sub: '选择快递且已填地址', cls: '', href: '#/winners?method=express&address_only=1' },
      { label: '线下领取', num: n(st.onsite), ico: 'store', sub: '选择线下当面领取', cls: '', href: '#/winners?method=onsite' },
      { label: '待发放', num: n(st.unshipped), ico: 'truck', sub: n(st.unshipped) > 0 ? '待发货或待线下发放' : '暂无待发放', cls: n(st.unshipped) > 0 ? 'warn' : '', href: '#/winners?unshipped=1' },
      { label: '待补全', num: n(st.unfilled), ico: 'mail', sub: n(st.unfilled) > 0 ? `待选方式 ${n(st.pending_method)} · 待填地址` : '暂无待补全', cls: n(st.unfilled) > 0 ? 'warn' : '', href: '#/winners?unfilled=1' },
    ];
    const statHtml = statCards.map((c) => `<a class="stat-card link ${c.cls}" href="${c.href}">
      <div class="stat-card-top"><span class="stat-label">${esc(c.label)}</span><span class="stat-ico">${U.icon(c.ico, 16)}</span></div>
      <div class="stat-num">${c.num}</div>
      <div class="stat-sub">${esc(c.sub)}</div>
    </a>`).join('');

    const smsReady = !!sys.sms_ready;
    const smsDebug = !!sys.sms_debug;
    const proxyEnabled = !!sys.proxy_enabled;
    const proxyPort = sys.proxy_port || sys.proxy_port_default || 16688;
    const proxyStateText = proxyEnabled
      ? `已启用（HTTPS ${proxyPort}${sys.proxy_cert_domain ? ` · ${sys.proxy_cert_domain}` : ''}）`
      : '未启用';
    const sysStrip = `<div class="sys-strip">
      <span class="sys-item sys-item-sms"><span class="sys-dot ${smsReady ? '' : 'warn'}"></span><span class="sys-label">短信服务：</span><b>${smsReady ? (smsDebug ? '调试模式可用' : '已就绪') : '未配置'}</b></span>
      <span class="sys-item sys-item-proxy"><span class="sys-dot ${proxyEnabled ? '' : 'warn'}"></span><span class="sys-label">内置反向代理：</span><b>${esc(proxyStateText)}</b></span>
      <span class="sys-item sys-item-port"><span class="sys-label">端口：</span><b>主服务 HTTP ${esc(String(sys.http_port || '—'))} / 默认反代 HTTPS ${esc(String(sys.proxy_port_default || '—'))}</b></span>
      <span class="sys-item sys-item-version"><span class="sys-label">版本：</span><b>v${esc(String(sys.version || '—'))}</b></span>
      <span class="sys-spacer"></span>
      <a href="#/settings">系统设置</a>
    </div>`;
    const sysNotice = '';

    const onboard = onboardModel(st);
    autoCollapseOnboard(onboard);
    const onboardHtml = onboardState().hidden
      ? onboardCollapsedHtml(onboard)
      : onboardCardHtml(onboard, { collapsible: true, showGuideLink: true });

    const evHtml = recentEvents.length ? recentEvents.map((ev) => {
      const s2 = ev.stats || {};
      return `<div class="recent-item" data-ev-id="${ev.id}" role="button" tabindex="0" aria-label="查看活动：${esc(ev.title)}">
        <div class="recent-ico">${U.typeIcon(ev.type, 18)}</div>
        <div class="grow">
          <div class="recent-title">${esc(ev.title)}</div>
          <div class="recent-sub">${esc(ev.merchant_name || '—')} · ${esc(TYPE_LABELS[ev.type] || ev.type || '')} · 参与 ${n(s2.participants)} · 中奖 ${n(s2.winners)}</div>
        </div>
        <div class="recent-right">${statusBadgeHtml(ev)}<span class="cell-sub">${esc(fmtShort(ev.updated_at || ev.created_at))}</span></div>
      </div>`;
    }).join('') : `<div class="recent-empty"><span class="big">${U.icon('calendar', 18)}</span>还没有活动，可在活动后台创建活动。</div>`;

    const winHtml = recentWinners.length ? recentWinners.map((w) => {
      let tag = '';
      if (w.receive_method === 'express') {
        if (!w.address) tag = '<span class="mini-tag warn">待填地址</span>';
        else if (!w.shipped) tag = '<span class="mini-tag info">待发货</span>';
        else tag = '<span class="mini-tag ok">已发货</span>';
      } else if (w.receive_method === 'onsite') {
        tag = w.shipped ? '<span class="mini-tag ok">已领取</span>' : '<span class="mini-tag info">待线下发放</span>';
      } else {
        tag = '<span class="mini-tag warn">待选方式</span>';
      }
      const prizeText = `${w.prize_level ? w.prize_level + ' · ' : ''}${w.prize_name || '奖品'}`;
      return `<div class="mini-item">
        <span class="mini-ico">${prizeMarkup({ icon: w.prize_icon, image: w.prize_image, name: w.prize_name }, { cls: 'prize-badge theme' })}</span>
        <div class="grow">
          <div class="mini-title">${esc(w.name || '—')}<span class="mini-prize">${esc(prizeText)}</span></div>
          <div class="mini-sub">${esc(w.event_title || '')} · ${esc(w.merchant_name || '')}</div>
        </div>
        <div class="mini-right"><span class="mini-time">${esc(fmtShort(w.drawn_at))}</span>${tag}</div>
      </div>`;
    }).join('') : `<div class="recent-empty"><span class="big">${U.icon('trophy', 18)}</span>还没有中奖记录，活动开始并有人中奖后会显示在这里。</div>`;

    view.innerHTML = `
      <div class="ad-hero">
        <div class="ad-hero-copy">
          <h2>${greeting()}，${esc(adminName)}</h2>
          <p>${esc(heroLine)}</p>
        </div>
        <div class="ad-hero-actions">
          <a class="btn btn-primary" href="#/merchants?new=1">${U.icon('plus', 14)}新增用户</a>
          <a class="btn btn-ghost" href="#/guide">${U.icon('book', 14)}使用说明</a>
          <a class="btn btn-ghost" href="#/events">活动总览</a>
          <a class="btn btn-ghost" href="#/winners">中奖与收货</a>
        </div>
      </div>
      ${onboardHtml}
      <div class="stat-grid">${statHtml}</div>
      ${sysStrip}${sysNotice}
      <div class="ov-grid">
        <section class="card ov-card">
          <div class="card-head">
            <div><div class="card-title">最近活动</div><div class="card-sub">最近创建的活动，点击查看详情</div></div>
            <a class="ov-more" href="#/events">全部活动</a>
          </div>
          <div class="recent-list" id="ov-events">${evHtml}</div>
        </section>
        <section class="card ov-card">
          <div class="card-head">
            <div><div class="card-title">最近中奖</div><div class="card-sub">最新中奖记录，含领取方式与发放状态</div></div>
            <a class="ov-more" href="#/winners">全部中奖</a>
          </div>
          <div class="recent-list" id="ov-winners">${winHtml}</div>
        </section>
      </div>
    `;

    const onboardEl = qs('#onboard', view);
    bindOnboard(onboardEl, onboard, () => { if (seq === S.seq) rerenderKeepScroll(); });

    const evBox = qs('#ov-events', view);
    if (evBox) {
      evBox.addEventListener('click', (e) => {
        if (seq !== S.seq) return;
        const it = e.target.closest('[data-ev-id]');
        if (it) openEventDetailModal(Number(it.dataset.evId));
      });
      evBox.addEventListener('keydown', (e) => {
        if (seq !== S.seq) return;
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const it = e.target.closest('[data-ev-id]');
        if (!it) return;
        e.preventDefault();
        openEventDetailModal(Number(it.dataset.evId));
      });
    }
  }

  // ---------- 用户管理 ----------
  function openMerchantModal(merchant, onDone) {
    const isEdit = !!merchant;
    const m = merchant || {};
    const body = el('div');
    const pwFields = isEdit ? '' : [
      '<div class="field">',
      '<label class="label" for="mm-password">初始登录密码<span class="req">*</span></label>',
      '<input class="input" id="mm-password" type="password" maxlength="128" placeholder="8-128 位，需同时包含字母和数字" autocomplete="new-password">',
      '</div>',
      '<div class="field">',
      '<label class="label" for="mm-password2">确认初始密码<span class="req">*</span></label>',
      '<input class="input" id="mm-password2" type="password" maxlength="128" placeholder="请再次输入初始密码" autocomplete="new-password">',
      '</div>',
    ].join('');
    body.innerHTML = `
      <div class="form-error" id="mm-error" hidden></div>
      <div class="form-grid">
        <div class="field">
          <label class="label" for="mm-username">用户账号<span class="req">*</span></label>
          <input class="input" id="mm-username" maxlength="32" value="${esc(m.username || '')}" placeholder="3-32 位字母、数字或 _ . @ -" autocomplete="off" autocapitalize="off" spellcheck="false"${isEdit ? ' disabled' : ''}>
          <div class="hint">${isEdit ? '账号创建后不可修改，用户使用该账号登录。' : '3-32 位字母、数字或 _ . @ -，创建后不可修改。'}</div>
        </div>
        <div class="field">
          <label class="label" for="mm-name">用户名称<span class="req">*</span></label>
          <input class="input" id="mm-name" maxlength="30" value="${esc(m.display_name || '')}" placeholder="例如：市场部 / 张三" autocomplete="off">
        </div>
        <div class="field">
          <label class="label" for="mm-phone">联系电话</label>
          <input class="input" id="mm-phone" maxlength="20" value="${esc(m.phone || '')}" placeholder="选填，用于联系用户" autocomplete="off" inputmode="tel">
        </div>
        <div class="field">
          <label class="label" for="mm-note">备注</label>
          <input class="input" id="mm-note" maxlength="100" value="${esc(m.note || '')}" placeholder="选填，最多 100 字" autocomplete="off">
        </div>
        <div class="field">
          <label class="switch">
            <input type="checkbox" id="mm-fix"${m.can_fix_prize ? ' checked' : ''}>
            <span class="switch-track"></span>
            <span class="switch-text">允许奖品内定</span>
          </label>
          <div class="hint">默认关闭。开启后，该用户可在活动奖品中指定内定中奖人手机号；关闭会清除该用户已有奖品的内定设置并释放预留库存。</div>
        </div>
        ${pwFields}
      </div>
      ${isEdit ? '<div class="hint">如需重置登录密码，请使用列表中的「改密」。</div>' : '<div class="hint">创建后请将账号与初始密码告知负责人，负责人可登录活动后台自行修改密码。</div>'}
    `;
    const errBox = qs('#mm-error', body);
    const fail = (msg, sel) => {
      errBox.textContent = msg;
      errBox.hidden = false;
      const node = sel ? qs(sel, body) : null;
      if (node) { node.classList.add('is-invalid'); try { node.focus(); } catch (_) {} }
      return false;
    };
    body.addEventListener('input', (e) => { if (e.target && e.target.classList) e.target.classList.remove('is-invalid'); });
    openModal({
      title: isEdit ? '编辑用户' : '新增用户',
      body,
      actions: [
        { text: '取消', kind: 'ghost' },
        {
          text: isEdit ? '保存修改' : '创建用户',
          kind: 'primary',
          onClick: async () => {
            errBox.hidden = true;
            const username = qs('#mm-username', body).value.trim();
            const displayName = qs('#mm-name', body).value.trim();
            const phone = qs('#mm-phone', body).value.trim();
            const note = qs('#mm-note', body).value.trim();
            const canFix = !!qs('#mm-fix', body).checked;
            if (isEdit && m.can_fix_prize && !canFix) {
              const ok = await confirmDialog({
                title: '关闭奖品内定',
                message: `确定关闭用户「${m.display_name || m.username}」的奖品内定权限吗？\n关闭后会清除其所有活动奖品已设置的内定中奖人，并释放预留库存。`,
                okText: '确认关闭', danger: true,
              });
              if (!ok) return false;
            }
            if (!isEdit) {
              if (!username) return fail('请填写用户账号', '#mm-username');
              if (!/^[A-Za-z0-9_.@-]{3,32}$/.test(username)) return fail('用户账号需为 3-32 位字母、数字或 _ . @ -', '#mm-username');
            }
            if (!displayName) return fail('请填写用户名称', '#mm-name');
            if (displayName.length > 30) return fail('用户名称最多 30 个字', '#mm-name');
            if (phone && !/^[0-9+\-\s]{5,20}$/.test(phone)) return fail('联系电话格式不正确', '#mm-phone');
            if (note.length > 100) return fail('备注最多 100 个字', '#mm-note');
            let payload;
            if (isEdit) {
              payload = { display_name: displayName, phone, note, can_fix_prize: canFix };
            } else {
              const pw = qs('#mm-password', body).value;
              const pw2 = qs('#mm-password2', body).value;
              if (pw.length < 8 || pw.length > 128) return fail('初始密码长度需为 8-128 位', '#mm-password');
              if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return fail('初始密码需同时包含字母和数字', '#mm-password');
              if (pw !== pw2) return fail('两次输入的密码不一致', '#mm-password2');
              payload = { username, password: pw, display_name: displayName, phone, note, can_fix_prize: canFix };
            }
            try {
              if (isEdit) await api('PUT', `/api/admin/merchants/${m.id}`, payload);
              else await api('POST', '/api/admin/merchants', payload);
              toast(isEdit ? '用户信息已保存' : '用户创建成功', 'ok');
              if (typeof onDone === 'function') onDone();
              return true;
            } catch (err) {
              if (err && err.status === 401) return false;
              errBox.textContent = (err && err.message) || '保存失败，请稍后重试';
              errBox.hidden = false;
              return false;
            }
          },
        },
      ],
    });
  }

  function openResetPwModal(m) {
    const body = el('div');
    body.innerHTML = `
      <div class="form-error" id="rp-error" hidden></div>
      <p class="hint" style="margin-bottom:12px;line-height:1.7">正在为用户 <b>${esc(m.display_name || m.username)}</b>（<span class="mono">@${esc(m.username)}</span>）重置登录密码。重置后该用户所有已登录会话将立即失效，需使用新密码重新登录。</p>
      <div class="field">
        <label class="label" for="rp-new">新密码</label>
        <input class="input" id="rp-new" type="password" maxlength="128" placeholder="8-128 位，需同时包含字母和数字" autocomplete="new-password">
      </div>
      <div class="field">
        <label class="label" for="rp-new2">确认新密码</label>
        <input class="input" id="rp-new2" type="password" maxlength="128" placeholder="请再次输入新密码" autocomplete="new-password">
      </div>
    `;
    const errBox = qs('#rp-error', body);
    const fail = (msg, sel) => {
      errBox.textContent = msg;
      errBox.hidden = false;
      const node = sel ? qs(sel, body) : null;
      if (node) { node.classList.add('is-invalid'); try { node.focus(); } catch (_) {} }
      return false;
    };
    body.addEventListener('input', (e) => { if (e.target && e.target.classList) e.target.classList.remove('is-invalid'); });
    openModal({
      title: '重置用户密码',
      body,
      actions: [
        { text: '取消', kind: 'ghost' },
        {
          text: '重置密码',
          kind: 'primary',
          onClick: async () => {
            errBox.hidden = true;
            const pw = qs('#rp-new', body).value;
            const pw2 = qs('#rp-new2', body).value;
            if (pw.length < 8 || pw.length > 128) return fail('新密码长度需为 8-128 位', '#rp-new');
            if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return fail('新密码需同时包含字母和数字', '#rp-new');
            if (pw !== pw2) return fail('两次输入的新密码不一致', '#rp-new2');
            try {
              await api('POST', `/api/admin/merchants/${m.id}/reset-password`, { password: pw });
              toast('密码已重置，该用户需使用新密码重新登录', 'ok');
              return true;
            } catch (err) {
              if (err && err.status === 401) return false;
              errBox.textContent = (err && err.message) || '重置失败，请稍后重试';
              errBox.hidden = false;
              return false;
            }
          },
        },
      ],
    });
  }

  function promptMerchantToggle(m, onDone) {
    const disable = m.status === 'active';
    const run = async () => {
      try {
        await api('PUT', `/api/admin/merchants/${m.id}`, { status: disable ? 'disabled' : 'active' });
        toast(disable ? '用户已停用，其登录会话已失效' : '用户已启用', 'ok');
        if (typeof onDone === 'function') onDone();
      } catch (err) {
        if (err && (err.status === 401 || err.status === 403)) return;
        toast((err && err.message) || '操作失败', 'err');
      }
    };
    if (!disable) { run(); return; }
    confirmDialog({
      title: '停用用户',
      message: `确定停用用户「${m.display_name || m.username}」吗？\n\n停用后该账号将无法登录活动后台，已登录的会话会立即失效；其名下的活动与数据会保留。`,
      okText: '停用用户',
      danger: true,
    }).then((ok) => { if (ok) run(); });
  }

  function promptMerchantDelete(m, onDone) {
    const count = n(m.event_count);
    if (count > 0) {
      alertDialog({
        title: '暂时无法删除',
        message: `该用户名下还有 ${count} 个活动，暂时不能删除。\n\n请先删除该用户名下的全部活动，或停用用户以禁止其登录。`,
      });
      return;
    }
    confirmDialog({
      title: '删除用户',
      message: `确定删除用户「${m.display_name || m.username}」（@${m.username}）吗？\n\n该用户名下没有任何活动，删除后账号将无法恢复。`,
      okText: '删除用户',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      try {
        await api('DELETE', `/api/admin/merchants/${m.id}`);
        toast('用户已删除', 'ok');
        if (typeof onDone === 'function') onDone();
      } catch (err) {
        if (err && (err.status === 401 || err.status === 403)) return;
        toast((err && err.message) || '删除失败', 'err');
      }
    });
  }

  async function renderMerchants(view, seq, q) {
    const data = await api('GET', '/api/admin/merchants');
    if (seq !== S.seq) return;
    setPageTitle('用户管理');
    let list = data.merchants || [];
    const state = { q: '', status: 'all' };

    view.innerHTML = `
      <div class="page-head">
        <div><p>创建账号并分配给活动负责人；负责人可在活动后台自主创建活动、配置奖品与查看参与结果。</p></div>
        <div class="page-head-actions">
          <button class="btn btn-ghost" type="button" id="btn-merchants-refresh">${U.icon('refresh', 14)}刷新</button>
          <button class="btn btn-primary" type="button" id="btn-merchant-new">${U.icon('plus', 14)}新增用户</button>
        </div>
      </div>
      <div class="table-toolbar">
        <input class="input input-search" id="mf-q" maxlength="40" placeholder="搜索账号 / 用户名称 / 电话 / 备注" autocomplete="off">
        <select class="select" id="mf-status" aria-label="按状态筛选">
          <option value="all">全部状态</option>
          <option value="active">启用中</option>
          <option value="disabled">已停用</option>
        </select>
        <span class="toolbar-count" id="merchants-count"></span>
      </div>
      <div id="merchants-table"></div>
    `;
    const tableWrap = qs('#merchants-table', view);
    const countEl = qs('#merchants-count', view);

    const paint = () => {
      const kw = state.q.trim().toLowerCase();
      let rows = list;
      if (state.status !== 'all') rows = rows.filter((m) => m.status === state.status);
      if (kw) rows = rows.filter((m) => `${m.username || ''} ${m.display_name || ''} ${m.phone || ''} ${m.note || ''}`.toLowerCase().includes(kw));
      countEl.textContent = `共 ${list.length} 个用户${rows.length !== list.length ? `，筛选出 ${rows.length} 个` : ''}`;
      if (!list.length) {
        tableWrap.innerHTML = `<div class="card"><div class="empty">
          <span class="empty-icon">${U.icon('store', 18)}</span>
          <div class="empty-title">还没有用户</div>
          <div class="mb-16">创建第一个用户账号，再把账号和初始密码交给活动负责人。</div>
          <button class="btn btn-primary" type="button" data-act="new">${U.icon('plus', 14)}新增用户</button>
        </div></div>`;
        return;
      }
      if (!rows.length) {
        tableWrap.innerHTML = `<div class="card"><div class="empty">
          <span class="empty-icon">${U.icon('search', 18)}</span>
          <div class="empty-title">没有符合条件的用户</div>
          <div class="mb-16">试试更换关键词或状态筛选。</div>
          <button class="btn btn-ghost" type="button" data-act="clear-filter">清空筛选</button>
        </div></div>`;
        return;
      }
      tableWrap.innerHTML = `<div class="table-wrap"><table class="table tbl-merchants">
        <thead><tr><th>用户</th><th>账号</th><th>联系电话</th><th>活动 / 参与</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
        <tbody>${rows.map((m) => `<tr data-id="${m.id}">
          <td><div class="cell-main">${esc(m.display_name || m.username)}${m.can_fix_prize ? ' <span class="badge badge-info">可内定</span>' : ''}</div>${m.note ? `<div class="cell-sub">${esc(m.note)}</div>` : ''}</td>
          <td><span class="mono">${esc(m.username)}</span><div class="cell-sub">#${m.id}</div></td>
          <td>${m.phone ? esc(m.phone) : '<span class="muted">—</span>'}</td>
          <td><span class="num-strong">${n(m.event_count)}</span> 个活动<div class="cell-sub">参与 ${n(m.participant_count)} 人</div></td>
          <td>${m.status === 'active' ? '<span class="badge badge-ok">启用中</span>' : '<span class="badge badge-muted">已停用</span>'}</td>
          <td class="nowrap">${esc(fmtDateTime(m.created_at))}</td>
          <td class="col-act"><div class="act-group">
            <button class="btn btn-ghost btn-sm" type="button" data-act="edit" data-id="${m.id}">编辑</button>
            <button class="btn btn-ghost btn-sm" type="button" data-act="reset" data-id="${m.id}">改密</button>
            <button class="btn ${m.status === 'active' ? 'btn-ghost' : 'btn-soft'} btn-sm" type="button" data-act="toggle" data-id="${m.id}">${m.status === 'active' ? '停用' : '启用'}</button>
            <button class="btn btn-danger btn-sm" type="button" data-act="delete" data-id="${m.id}">删除</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    };

    const reloadList = async () => {
      if (seq !== S.seq) return;
      try {
        const fresh = await api('GET', '/api/admin/merchants');
        if (seq !== S.seq) return;
        list = fresh.merchants || [];
        paint();
      } catch (err) {
        if (seq !== S.seq || (err && (err.status === 401 || err.status === 403))) return;
        toast((err && err.message) || '刷新用户列表失败', 'err');
      }
    };

    const resetFilters = () => {
      state.q = '';
      state.status = 'all';
      const qi = qs('#mf-q', view); if (qi) qi.value = '';
      const si = qs('#mf-status', view); if (si) si.value = 'all';
    };

    const openNew = () => openMerchantModal(null, () => {
      if (seq !== S.seq) return;
      resetFilters();
      reloadList();
    });
    const afterChange = () => { if (seq === S.seq) reloadList(); };

    qs('#btn-merchant-new', view).addEventListener('click', () => { if (seq === S.seq) openNew(); });
    qs('#btn-merchants-refresh', view).addEventListener('click', () => { if (seq === S.seq) reloadList(); });
    qs('#mf-q', view).addEventListener('input', debounce(() => {
      if (seq !== S.seq) return;
      state.q = qs('#mf-q', view).value;
      paint();
    }, 180));
    qs('#mf-status', view).addEventListener('change', (e) => {
      if (seq !== S.seq) return;
      state.status = e.target.value;
      paint();
    });
    tableWrap.addEventListener('click', (e) => {
      if (seq !== S.seq) return;
      const btn = e.target.closest('button[data-act]');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.act;
      if (act === 'new') { openNew(); return; }
      if (act === 'clear-filter') { resetFilters(); paint(); return; }
      const m = list.find((x) => x.id === Number(btn.dataset.id));
      if (!m) return;
      if (act === 'edit') openMerchantModal(m, afterChange);
      else if (act === 'reset') openResetPwModal(m);
      else if (act === 'toggle') promptMerchantToggle(m, afterChange);
      else if (act === 'delete') promptMerchantDelete(m, afterChange);
    });

    paint();
    if (q && q.new === '1') {
      history.replaceState(null, '', '#/merchants');
      openNew();
    }
  }

  // ---------- 活动总览 ----------
  const EVENT_TYPES = ['wheel', 'scratch', 'shake', 'countdown'];
  const EVENT_STATUSES = ['draft', 'running', 'ended'];

  function changeEventStatus(ev, target, onDone, btn) {
    return (async () => {
      if (btn) setBusy(btn, true, target === 'running' ? '开始中…' : '结束中…');
      try {
        await api('POST', `/api/admin/events/${ev.id}/status`, { status: target });
        if (target === 'running') toast(ev.status === 'ended' ? '活动已重新开始' : '活动已开始', 'ok');
        else toast('活动已结束', 'ok');
        if (typeof onDone === 'function') onDone();
      } catch (err) {
        if (btn) setBusy(btn, false);
        if (err && (err.status === 401 || err.status === 403)) return;
        toast((err && err.message) || '操作失败，请稍后重试', 'err');
      }
    })();
  }

  function promptEndEvent(ev, onDone) {
    confirmDialog({
      title: '结束活动',
      message: `确定结束活动「${ev.title}」吗？\n\n结束后参与者将无法继续加入或抽奖，已产生的参与记录和中奖结果会保留；如需恢复可重新开始（倒计时已开奖活动除外）。`,
      okText: '结束活动',
    }).then((ok) => { if (ok) changeEventStatus(ev, 'ended', onDone); });
  }

  function promptDeleteEvent(ev, onDone) {
    const st = ev.stats || {};
    const extra = [];
    if (n(st.participants)) extra.push(`${n(st.participants)} 条参与记录`);
    if (n(st.winners)) extra.push(`${n(st.winners)} 条中奖记录`);
    if (n(st.prelist)) extra.push(`${n(st.prelist)} 条预录名单`);
    confirmDialog({
      title: '删除活动',
      message: `确定永久删除活动「${ev.title}」（活动码 ${ev.code}）吗？\n\n该活动的奖品、预录名单${extra.length ? '、' + extra.join('、') : '和全部参与记录'}都会一并删除，无法恢复。`,
      okText: '确认删除',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      try {
        await api('DELETE', `/api/admin/events/${ev.id}`);
        toast('活动已删除', 'ok');
        if (typeof onDone === 'function') onDone();
      } catch (err) {
        if (err && (err.status === 401 || err.status === 403)) return;
        toast((err && err.message) || '删除失败，请稍后重试', 'err');
      }
    });
  }

  async function renderEvents(view, seq, routeQ) {
    const rq = routeQ || {};
    const mr = await api('GET', '/api/admin/merchants');
    if (seq !== S.seq) return;
    setPageTitle('活动总览');
    const merchants = mr.merchants || [];
    const state = {
      q: String(rq.q || '').trim().slice(0, 40),
      merchant_id: merchants.some((m) => String(m.id) === String(rq.merchant_id || '')) ? String(rq.merchant_id) : '',
      status: EVENT_STATUSES.includes(rq.status) ? rq.status : '',
      type: EVENT_TYPES.includes(rq.type) ? rq.type : '',
    };
    let list = [];
    let loadSeq = 0;
    S.cleanups.push(() => { loadSeq += 1; });

    const merchantOpts = ['<option value="">全部用户</option>'].concat(merchants.map((m) =>
      `<option value="${m.id}">${esc(m.display_name || m.username)}${m.status === 'disabled' ? '（已停用）' : ''}</option>`
    )).join('');
    const statusOpts = ['<option value="">全部状态</option>'].concat(EVENT_STATUSES.map((s) =>
      `<option value="${s}">${esc(STATUS_LABELS[s] || s)}</option>`
    )).join('');
    const typeOpts = ['<option value="">全部类型</option>'].concat(EVENT_TYPES.map((t) =>
      `<option value="${t}">${esc(TYPE_LABELS[t] || t)}</option>`
    )).join('');

    view.innerHTML = `
      <div class="page-head">
        <div><p>查看所有用户的抽奖活动、参与与中奖情况，并可直接开始、结束或删除活动。</p></div>
        <div class="page-head-actions">
          <button class="btn btn-ghost" type="button" id="btn-events-refresh">${U.icon('refresh', 14)}刷新</button>
        </div>
      </div>
      <div class="card filter-card">
        <div class="filter-row">
          <div class="filter-search"><input class="input" id="ef-q" maxlength="40" placeholder="搜索活动名称 / 活动码 / 用户" autocomplete="off" aria-label="搜索活动" value="${esc(state.q)}"></div>
          <select class="select" id="ef-merchant" aria-label="按用户筛选">${merchantOpts}</select>
          <select class="select" id="ef-status" aria-label="按状态筛选">${statusOpts}</select>
          <select class="select" id="ef-type" aria-label="按类型筛选">${typeOpts}</select>
          <button class="btn btn-ghost btn-sm" type="button" id="ef-reset">清空筛选</button>
        </div>
      </div>
      <div class="winners-summary" id="events-summary"></div>
      <div id="events-list"></div>
    `;

    const qInput = qs('#ef-q', view);
    const merchantSel = qs('#ef-merchant', view);
    const statusSel = qs('#ef-status', view);
    const typeSel = qs('#ef-type', view);
    const summaryEl = qs('#events-summary', view);
    const listWrap = qs('#events-list', view);
    merchantSel.value = state.merchant_id;
    statusSel.value = state.status;
    typeSel.value = state.type;

    const hasFilter = () => !!(state.q.trim() || state.merchant_id || state.status || state.type);

    const buildQuery = () => {
      const p = new URLSearchParams();
      if (state.q.trim()) p.set('q', state.q.trim());
      if (state.merchant_id) p.set('merchant_id', state.merchant_id);
      if (state.status) p.set('status', state.status);
      if (state.type) p.set('type', state.type);
      return p.toString();
    };

    const syncUrl = () => {
      const s = buildQuery();
      try { history.replaceState(null, '', '#/events' + (s ? '?' + s : '')); } catch (_) {}
    };

    const findEvent = (id) => list.find((ev) => Number(ev.id) === Number(id));

    const paintEvents = () => {
      const active = hasFilter();
      summaryEl.innerHTML = `<span>共 <b>${list.length}</b> 个活动</span>${active ? '<span class="sum-chip info">已应用筛选</span>' : ''}<span class="sum-note">按活动 ID 倒序显示</span>`;
      if (!list.length) {
        if (!active) {
          listWrap.innerHTML = `<div class="card"><div class="empty">
            <span class="empty-icon">${U.icon('calendar', 18)}</span>
            <div class="empty-title">还没有活动</div>
            <div class="mb-16">负责人在活动后台创建活动后，会显示在这里。</div>
            <a class="btn btn-primary" href="#/merchants">前往用户管理</a>
          </div></div>`;
        } else {
          listWrap.innerHTML = `<div class="card"><div class="empty">
            <span class="empty-icon">${U.icon('search', 18)}</span>
            <div class="empty-title">没有符合条件的活动</div>
            <div class="mb-16">试试更换关键词或筛选条件。</div>
            <button class="btn btn-ghost" type="button" data-act="reset-filter">清空筛选</button>
          </div></div>`;
        }
        return;
      }
      listWrap.innerHTML = `<div class="table-wrap"><table class="table tbl-events">
        <thead><tr><th>活动</th><th>活动码</th><th>用户</th><th>类型</th><th>状态</th><th>参与情况</th><th>时间</th><th class="col-act">操作</th></tr></thead>
        <tbody>${list.map((ev) => {
          const st = ev.stats || {};
          const settled = ev.type === 'countdown' && !!ev.countdown_settled;
          const canStart = ev.status !== 'running' && !settled;
          return `<tr data-ev-id="${ev.id}">
            <td><div class="cell-main">${U.typeIcon(ev.type, 15)} ${esc(ev.title || '未命名活动')}</div>
              ${ev.subtitle ? `<div class="cell-sub">${esc(ev.subtitle)}</div>` : ''}
              <div class="cell-sub">#${ev.id} · ${esc(THEME_LABELS[themeOf(ev)] || '')}${ev.delivery_mode_label ? ' · ' + esc(ev.delivery_mode_label) : ''}</div></td>
            <td><div class="ev-code-cell"><span class="code-pill mono">${esc(ev.code || '—')}</span><button class="btn btn-ghost btn-sm" type="button" data-copy="${esc(joinUrl(ev))}" data-copy-msg="参与链接已复制">复制链接</button></div></td>
            <td><div class="cell-main">${esc(ev.merchant_name || '—')}</div><div class="cell-sub mono">@${esc(ev.merchant_username || '')}</div></td>
            <td><span class="badge badge-theme" data-theme="${themeOf(ev)}">${esc(TYPE_LABELS[ev.type] || ev.type || '—')}</span></td>
            <td>${statusBadgeHtml(ev)}</td>
            <td><span class="num-strong">${n(st.participants)}</span> 参与<div class="cell-sub">已抽奖 ${n(st.drawn)} · 中奖 ${n(st.winners)}${n(st.prelist) ? ` · 预录 ${n(st.prelist)}` : ''}</div></td>
            <td class="nowrap">${esc(rangeText(ev))}<div class="cell-sub">创建 ${esc(fmtShort(ev.created_at))}</div></td>
            <td class="col-act"><div class="act-group">
              <button class="btn btn-ghost btn-sm" type="button" data-act="detail" data-id="${ev.id}">详情</button>
              ${canStart ? `<button class="btn btn-soft btn-sm" type="button" data-act="start" data-id="${ev.id}">${ev.status === 'ended' ? '重新开始' : '开始'}</button>` : ''}
              ${ev.status === 'running' ? `<button class="btn btn-ghost btn-sm" type="button" data-act="end" data-id="${ev.id}">结束</button>` : ''}
              ${settled && ev.status !== 'running' ? '<button class="btn btn-soft btn-sm" type="button" disabled title="倒计时活动已开奖，不能重新开始">已开奖</button>' : ''}
              <button class="btn btn-ghost btn-sm" type="button" data-act="screen" data-id="${ev.id}">大屏</button>
              <button class="btn btn-danger btn-sm" type="button" data-act="delete" data-id="${ev.id}">删除</button>
            </div></td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`;
    };

    const loadEvents = async (showLoading) => {
      const my = ++loadSeq;
      if (showLoading) listWrap.innerHTML = loadingHtml('正在加载活动…');
      else listWrap.classList.add('is-refreshing');
      try {
        const query = buildQuery();
        const res = await api('GET', '/api/admin/events' + (query ? '?' + query : ''));
        if (seq !== S.seq || my !== loadSeq) return;
        list = res.events || [];
        listWrap.classList.remove('is-refreshing');
        paintEvents();
      } catch (err) {
        if (seq !== S.seq || my !== loadSeq) return;
        listWrap.classList.remove('is-refreshing');
        listWrap.innerHTML = '';
        listWrap.appendChild(errorCard((err && err.message) || '加载活动列表失败', () => loadEvents(true)));
      }
    };

    const refreshList = () => {
      syncUrl();
      loadEvents(false);
    };

    const resetFilters = () => {
      state.q = '';
      state.merchant_id = '';
      state.status = '';
      state.type = '';
      qInput.value = '';
      merchantSel.value = '';
      statusSel.value = '';
      typeSel.value = '';
      refreshList();
    };

    qInput.addEventListener('input', debounce(() => {
      if (seq !== S.seq) return;
      state.q = qInput.value.trim().slice(0, 40);
      refreshList();
    }, 320));
    merchantSel.addEventListener('change', () => {
      if (seq !== S.seq) return;
      state.merchant_id = merchantSel.value;
      refreshList();
    });
    statusSel.addEventListener('change', () => {
      if (seq !== S.seq) return;
      state.status = statusSel.value;
      refreshList();
    });
    typeSel.addEventListener('change', () => {
      if (seq !== S.seq) return;
      state.type = typeSel.value;
      refreshList();
    });
    qs('#ef-reset', view).addEventListener('click', () => { if (seq === S.seq) resetFilters(); });
    qs('#btn-events-refresh', view).addEventListener('click', () => { if (seq === S.seq) loadEvents(false); });

    listWrap.addEventListener('click', (e) => {
      if (seq !== S.seq) return;
      if (onClickCopy(e)) return;
      const btn = e.target.closest('button[data-act]');
      if (btn) {
        if (btn.disabled) return;
        const act = btn.dataset.act;
        if (act === 'reset-filter') { resetFilters(); return; }
        const ev = findEvent(btn.dataset.id);
        if (!ev) return;
        const after = () => { if (seq === S.seq) loadEvents(false); };
        if (act === 'detail') openEventDetailModal(ev.id, after);
        else if (act === 'start') changeEventStatus(ev, 'running', after, btn);
        else if (act === 'end') promptEndEvent(ev, after);
        else if (act === 'screen') openScreen(ev);
        else if (act === 'delete') promptDeleteEvent(ev, after);
        return;
      }
      const tr = e.target.closest('tr[data-ev-id]');
      if (tr) openEventDetailModal(Number(tr.dataset.evId), () => { if (seq === S.seq) loadEvents(false); });
    });

    await loadEvents(true);
  }

  async function openEventDetailModal(id, onChanged) {
    let data;
    try {
      data = await api('GET', `/api/admin/events/${Number(id)}`);
    } catch (err) {
      if (err && (err.status === 401 || err.status === 403)) return;
      toast((err && err.message) || '读取活动详情失败', 'err');
      return;
    }
    if (!data || !data.event) { toast('活动不存在或已被删除', 'err'); return; }
    showEventDetailModal(data.event, data.prizes || [], onChanged);
  }

  function showEventDetailModal(ev, prizes, onChanged) {
    const theme = themeOf(ev);
    const st = ev.stats || {};
    const typeLabel = TYPE_LABELS[ev.type] || ev.type || '抽奖活动';
    const code = ev.code || '';
    const link = joinUrl(ev);
    const slink = screenUrl(ev);
    const qr = qrSvg(link);

    const chips = [
      `用户：${esc(ev.merchant_name || '—')}${ev.merchant_username ? `（@${esc(ev.merchant_username)}）` : ''}`,
      `活动码：${esc(code)}`,
      `主题：${esc(THEME_LABELS[theme] || theme)}`,
      `参与方式：${esc(JOIN_MODE_LABELS[ev.join_mode] || ev.join_mode || '—')}`,
      `短信验证：${ev.require_sms ? '需要' : '不需要'}`,
      `中奖发放方式：${esc(ev.delivery_mode_label || DELIVERY_MODE_LABELS[ev.delivery_mode] || '快递邮寄')}`,
    ].map((t) => `<span class="chip">${t}</span>`).join('');

    const stats = [
      ['参与人数', st.participants],
      ['已抽奖', st.drawn],
      ['中奖人数', st.winners],
      ['已填快递地址', st.addresses],
      ['线下领取', st.onsite],
      ['待选方式', st.pending_method],
      ['待发放', st.unshipped],
      ['已发放', st.shipped],
    ].map(([label, val]) => `<div class="evd-stat"><b>${n(val)}</b><span>${esc(label)}</span></div>`).join('');

    const infoRows = [
      ['开始时间', ev.start_at ? fmtDateTime(ev.start_at) : '未设置'],
      ['结束时间', ev.end_at ? fmtDateTime(ev.end_at) : '未设置'],
      ['开奖时间', ev.type === 'countdown' ? (ev.draw_at ? fmtDateTime(ev.draw_at) : '未设置') : '即时开奖'],
      ['创建时间', fmtDateTime(ev.created_at)],
      ['更新时间', fmtDateTime(ev.updated_at)],
      ['活动 ID', `#${ev.id}`],
    ].map(([k, v]) => `<div class="evd-info-row"><span class="evd-info-key">${esc(k)}：</span><span class="evd-info-val">${esc(v)}</span></div>`).join('');

    const prizeRows = prizes.length ? prizes.map((p) => {
      const thanks = !!p.is_thanks;
      let showText;
      if (thanks) showText = '<span class="badge badge-muted">礼物图标</span>';
      else if (hasPrizeImage(p)) showText = '<span class="mini-tag ok">自定义图片</span>';
      else {
        const info = prizeIconInfo(p.icon);
        if (info.key) showText = `<span class="muted">图标「${esc(info.label)}」</span>`;
        else if (info.text) showText = `<span class="muted">历史标识「${esc(info.text)}」</span>`;
        else showText = '<span class="muted">未选择图标</span>';
      }
      return `<tr>
        <td><div class="evd-prize-name"><span class="evd-prize-ico">${prizeMarkup(p, { cls: 'prize-badge theme', thanks })}</span><span>${esc(p.name)}</span>${p.level ? `<span class="badge badge-gold">${esc(p.level)}</span>` : ''}</div>${p.description ? `<div class="evd-prize-desc">${esc(p.description)}</div>` : ''}</td>
        <td>${thanks ? '<span class="badge badge-muted">谢谢参与</span>' : '<span class="badge badge-theme" data-theme="' + theme + '">奖品</span>'}</td>
        <td class="nowrap">${thanks ? '—' : n(p.remaining)}</td>
        <td class="nowrap">${thanks ? '—' : n(p.total)}</td>
        <td class="nowrap">${n(p.weight)}</td>
        <td>${showText}</td>
      </tr>`;
    }).join('') : '';

    const body = el('div', { class: 'evd', dataset: { theme } });
    body.innerHTML = `
      <div class="evd-head">
        <div class="evd-ico">${U.typeIcon(ev.type, 20)}</div>
        <div class="grow" style="min-width:0">
          <h2>${esc(ev.title || '未命名活动')}</h2>
          <p>${esc(ev.subtitle || typeLabel)}</p>
        </div>
        <div class="evd-head-tags">${statusBadgeHtml(ev)}<span class="badge badge-theme" data-theme="${theme}">${esc(typeLabel)}</span></div>
      </div>
      <div class="evd-tags">${chips}</div>
      <div class="evd-stats">${stats}</div>
      <div class="evd-share">
        <div class="evd-links">
          <div><span class="link-label">参与链接（发给参与者）</span>${copyFieldHtml(link, '参与链接已复制')}</div>
          <div><span class="link-label">大屏链接（现场投影用）</span>${copyFieldHtml(slink, '大屏链接已复制')}</div>
        </div>
        <div class="evd-qr">
          <div class="qr-box">${qr || '<span class="hint">二维码生成失败</span>'}</div>
          <div class="qr-hint">手机扫码参与</div>
        </div>
      </div>
      <div class="evd-info">${infoRows}</div>
      <div class="evd-section-title">活动介绍</div>
      <div class="evd-text">${esc(ev.description || '未填写活动介绍')}</div>
      <div class="evd-section-title">参与规则</div>
      <div class="evd-text">${esc(ev.rules_text || '未填写参与规则')}</div>
      <div class="evd-section-title">奖品设置（${prizes.length}）</div>
      <div class="evd-prizes">${prizes.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>奖品</th><th>类型</th><th>剩余</th><th>总量</th><th>权重</th><th>展示</th></tr></thead>
        <tbody>${prizeRows}</tbody>
      </table></div>` : '<div class="evd-empty">该活动还没有配置奖品。</div>'}</div>
    `;
    body.addEventListener('click', (e) => { onClickCopy(e); });
    openModal({
      title: '活动详情',
      size: 'xl',
      body,
      actions: [{ text: '关闭', kind: 'ghost' }],
      onClose: () => { if (typeof onChanged === 'function') { try { onChanged(); } catch (_) {} } },
    });
  }

  // ---------- 中奖与收货 ----------
  function winnerAddrCopyText(w) {
    const a = w && w.address;
    if (!a) return '';
    return [a.name, a.phone, a.region, a.detail].filter((x) => x !== undefined && x !== null && String(x).trim() !== '').join(' ');
  }

  function openShipModal(w, onDone) {
    const method = w.receive_method || '';
    const isExpress = method === 'express';
    const isOnsite = method === 'onsite';
    const addr = isExpress ? (w.address || null) : null;
    const blocked = !(isOnsite || (isExpress && addr)) && !w.shipped;
    const body = el('div');
    const prizeText = `${w.prize_name || '奖品'}${w.prize_level ? `（${w.prize_level}）` : ''}`;
    const prizeHtml = `<span class="prize-inline">${prizeMarkup(
      { icon: w.prize_icon, image: w.prize_image, name: w.prize_name },
      { cls: 'prize-badge theme' }
    )}<span>${esc(prizeText)}</span></span>`;
    let methodRow;
    if (isExpress) {
      methodRow = addr
        ? `<div class="ship-row"><span class="ship-key">收货地址</span><span class="ship-val"><b>${esc(addr.name || '')}</b> <span class="mono">${esc(addr.phone || '')}</span><br>${esc(addr.region || '')}<br>${esc(addr.detail || '')}</span></div>`
        : '<div class="ship-row"><span class="ship-key">收货地址</span><span class="ship-val"><span class="badge badge-warn">中奖者尚未填写收货地址</span><div class="hint">待中奖者在中奖结果页填写地址后才能标记发货。</div></span></div>';
    } else if (isOnsite) {
      methodRow = '<div class="ship-row"><span class="ship-key">领取说明</span><span class="ship-val"><span class="muted">中奖者已选择线下当面领取，无需收货地址；线下交付奖品后勾选「已线下发放」即可。</span></span></div>';
    } else {
      methodRow = '<div class="ship-row"><span class="ship-key">领取方式</span><span class="ship-val"><span class="badge badge-warn">中奖者尚未选择领取方式</span><div class="hint">请中奖者先在中奖结果页选择快递邮寄或线下当面领取，再确认发放。</div></span></div>';
    }
    const switchText = isOnsite ? '已线下发放（中奖者已领取）' : '已发货 / 已发放';
    body.innerHTML = `
      <div class="ship-info">
        <div class="ship-row"><span class="ship-key">中奖人</span><span class="ship-val"><b>${esc(w.name || '—')}</b> <span class="mono">${esc(w.phone || '')}</span></span></div>
        <div class="ship-row"><span class="ship-key">奖品</span><span class="ship-val">${prizeHtml}</span></div>
        <div class="ship-row"><span class="ship-key">活动</span><span class="ship-val">${esc(w.event_title || '—')}<span class="muted"> · ${esc(w.merchant_name || '—')}</span> · 发放方式：${esc(w.delivery_mode_label || '')}</span></div>
        <div class="ship-row"><span class="ship-key">领取方式</span><span class="ship-val">${esc(RECEIVE_METHOD_LABELS[method] || '未选择')}</span></div>
        ${methodRow}
      </div>
      <div class="field" style="margin-top:14px">
        <label class="switch">
          <input type="checkbox" id="asm-shipped"${w.shipped ? ' checked' : ''}${blocked ? ' disabled' : ''}>
          <span class="switch-track"></span>
          <span class="switch-text">${switchText}</span>
        </label>
      </div>
      <div class="field" id="asm-tracking-field"${isExpress ? '' : ' hidden'}>
        <label class="label" for="asm-tracking">快递单号（可选）</label>
        <input class="input" id="asm-tracking" maxlength="60" placeholder="例如：SF1234567890" value="${esc(isExpress ? (w.tracking_no || '') : '')}" autocomplete="off"${blocked ? ' disabled' : ''}>
        <div class="hint">填写快递单号会自动勾选「已发货」；中奖者可在自己的中奖结果页查看单号。线下领取不记录单号。</div>
      </div>
      <div class="form-error" id="asm-error" hidden></div>
    `;
    const checkBox = qs('#asm-shipped', body);
    const trackingInput = qs('#asm-tracking', body);
    const errBox = qs('#asm-error', body);
    if (isExpress && trackingInput) {
      trackingInput.addEventListener('input', () => {
        if (blocked) return;
        if (trackingInput.value.trim()) checkBox.checked = true;
      });
    }
    openModal({
      title: isOnsite ? '线下发放登记' : '发货登记',
      body,
      actions: [
        { text: '取消', kind: 'ghost' },
        {
          text: '保存', kind: 'primary',
          onClick: async () => {
            errBox.hidden = true;
            const shipped = checkBox.checked;
            const tracking = isExpress ? trackingInput.value.trim() : '';
            try {
              await api('POST', `/api/admin/participants/${w.id}/ship`, { shipped, tracking_no: shipped && isExpress ? tracking : '' });
              toast(isOnsite ? (shipped ? '已标记为线下发放' : '已取消发放标记') : (shipped ? '发货信息已保存' : '已取消发货标记'), 'ok');
              if (typeof onDone === 'function') onDone();
              return true;
            } catch (err) {
              if (err && err.status === 401) return false;
              errBox.textContent = (err && err.message) || '保存失败，请稍后重试';
              errBox.hidden = false;
              return false;
            }
          },
        },
      ],
    });
  }

  async function renderWinners(view, seq, routeQ) {
    const q = routeQ || {};
    let initMethod = '';
    if (q.method === 'express' || q.method === 'onsite') initMethod = q.method;
    else if (q.pending_method === '1') initMethod = 'pending_method';
    else if (q.address_only === '1') initMethod = 'address_only';
    else if (q.need_address === '1') initMethod = 'express';
    const state = {
      q: String(q.q || '').trim().slice(0, 40),
      event_id: /^\d+$/.test(String(q.event_id || '')) ? String(q.event_id) : '',
      method: initMethod,
      unfilled: q.unfilled === '1',
      unshipped: q.unshipped === '1',
    };
    const buildParams = () => {
      const p = new URLSearchParams();
      if (state.q.trim()) p.set('q', state.q.trim());
      if (state.event_id) p.set('event_id', state.event_id);
      if (state.method === 'express') p.set('method', 'express');
      else if (state.method === 'onsite') p.set('method', 'onsite');
      else if (state.method === 'pending_method') p.set('pending_method', '1');
      else if (state.method === 'address_only') { p.set('method', 'express'); p.set('address_only', '1'); }
      if (state.unfilled) p.set('unfilled', '1');
      if (state.unshipped) p.set('unshipped', '1');
      return p;
    };
    const initQuery = buildParams().toString();

    const [evRes, winRes] = await Promise.all([
      api('GET', '/api/admin/events'),
      api('GET', '/api/admin/winners' + (initQuery ? '?' + initQuery : '')),
    ]);
    if (seq !== S.seq) return;
    setPageTitle('中奖与收货');
    const events = evRes.events || [];
    let items = winRes.items || [];
    let loadSeq = 0;
    S.cleanups.push(() => { loadSeq += 1; });

    let invalidEvent = false;
    if (state.event_id && !events.some((ev) => String(ev.id) === state.event_id)) {
      state.event_id = '';
      invalidEvent = true;
    }

    const eventOpts = ['<option value="">全部活动</option>'].concat(events.map((ev) =>
      `<option value="${ev.id}">${esc(ev.title || '未命名活动')}（${esc(ev.code || '')}）</option>`
    )).join('');

    const methodOpts = [
      ['', '全部领取方式'],
      ['express', '快递邮寄'],
      ['onsite', '线下当面领取'],
      ['pending_method', '待选领取方式'],
      ['address_only', '已填快递地址'],
    ].map(([v, label]) => `<option value="${v}">${esc(label)}</option>`).join('');

    view.innerHTML = `
      <div class="page-head">
        <div><p>全局发货台：集中查看全部活动的中奖结果，跟进领取方式、收货地址与奖品发放；单个活动内的发货登记可在活动后台「中奖与发货」完成。</p></div>
        <div class="page-head-actions">
          <button class="btn btn-ghost" type="button" id="btn-winners-refresh">${U.icon('refresh', 14)}刷新</button>
          <button class="btn btn-primary" type="button" id="btn-winners-export">${U.icon('download', 14)}导出 CSV</button>
        </div>
      </div>
      <div class="card filter-card">
        <div class="filter-row">
          <div class="filter-search"><input class="input" id="wf-q" maxlength="40" placeholder="搜索中奖人 / 手机号 / 地址 / 活动" autocomplete="off" aria-label="搜索中奖记录" value="${esc(state.q)}"></div>
          <select class="select" id="wf-event" aria-label="按活动筛选">${eventOpts}</select>
          <select class="select" id="wf-method" aria-label="按领取方式筛选">${methodOpts}</select>
        </div>
        <div class="filter-row filter-checks">
          <label class="check-pill"><input type="checkbox" id="wf-unfilled"${state.unfilled ? ' checked' : ''}><span>待填地址 / 待选方式</span></label>
          <label class="check-pill"><input type="checkbox" id="wf-unshipped"${state.unshipped ? ' checked' : ''}><span>待发放（可发放未发放）</span></label>
          <button class="btn btn-ghost btn-sm" type="button" id="wf-reset">清空筛选</button>
          <span class="filter-tip">列表最多显示 300 条，导出最多 2000 条</span>
        </div>
      </div>
      <div class="winners-summary" id="winners-summary"></div>
      <div id="winners-list"></div>
    `;

    const qInput = qs('#wf-q', view);
    const eventSel = qs('#wf-event', view);
    const methodSel = qs('#wf-method', view);
    const unfilledChk = qs('#wf-unfilled', view);
    const unshippedChk = qs('#wf-unshipped', view);
    const summaryEl = qs('#winners-summary', view);
    const listWrap = qs('#winners-list', view);
    const exportBtn = qs('#btn-winners-export', view);
    eventSel.value = state.event_id;
    methodSel.value = state.method;

    const hasFilter = () => !!(state.q.trim() || state.event_id || state.method || state.unfilled || state.unshipped);

    const syncUrl = () => {
      const s = buildParams().toString();
      try { history.replaceState(null, '', '#/winners' + (s ? '?' + s : '')); } catch (_) {}
    };

    const findWinner = (id) => items.find((w) => Number(w.id) === Number(id));

    const winnerRowHtml = (w) => {
      const method = w.receive_method || '';
      const isExpress = method === 'express';
      const isOnsite = method === 'onsite';
      const a = isExpress ? (w.address || null) : null;
      const blocked = !w.shipped && !(isOnsite || (isExpress && a));
      let methodHtml;
      if (isExpress) methodHtml = '<span class="badge badge-info">快递邮寄</span>';
      else if (isOnsite) methodHtml = '<span class="badge badge-theme">线下当面领取</span>';
      else methodHtml = '<span class="badge badge-warn">待选择</span>';

      let addrHtml;
      if (isExpress && !a) {
        addrHtml = '<span class="badge badge-warn">待填写地址</span><div class="cell-sub">中奖者尚未填写收货信息</div>';
      } else if (isExpress) {
        addrHtml = `<div class="addr-line"><b>${esc(a.name || '—')}</b><span class="mono">${esc(a.phone || '')}</span></div>
          <div class="cell-sub">${esc(a.region || '')}</div>
          <div class="addr-detail">${esc(a.detail || '')}</div>
          ${w.address_at ? `<div class="cell-sub">填写于 ${esc(fmtDateTime(w.address_at))}</div>` : ''}`;
      } else if (isOnsite) {
        addrHtml = '<div class="cell-sub">无需收货地址，中奖者凭中奖记录线下当面领取</div>';
      } else {
        addrHtml = '<span class="badge badge-warn">待选择领取方式</span><div class="cell-sub">等待中奖者选择快递邮寄或线下领取</div>';
      }

      let shipHtml;
      if (w.shipped) {
        if (isOnsite) shipHtml = '<span class="badge badge-ok">已领取</span>';
        else shipHtml = `<span class="badge badge-ok">已发货</span>${isExpress && w.tracking_no ? `<div class="mono">${esc(w.tracking_no)}</div>` : ''}`;
      } else if (isExpress && !a) {
        shipHtml = '<span class="badge badge-warn">待填地址</span>';
      } else if (isExpress) {
        shipHtml = '<span class="badge badge-muted">待发货</span>';
      } else if (isOnsite) {
        shipHtml = '<span class="badge badge-muted">待线下发放</span>';
      } else {
        shipHtml = '<span class="badge badge-warn">待选领取方式</span>';
      }

      const copyText = winnerAddrCopyText(w);
      let shipText;
      if (w.shipped) shipText = isOnsite ? '编辑发放' : '修改物流';
      else shipText = isOnsite ? '确认发放' : '发货';
      const blockedTip = method === 'express' ? '中奖者尚未填写收货地址' : '中奖者尚未选择领取方式，请先让其在中奖结果页选择';
      return `<tr data-win-id="${w.id}">
        <td><div class="cell-main">${esc(w.name || '—')}</div><div class="cell-sub mono">${esc(w.phone || '')}</div></td>
        <td><div class="cell-main prize-cell-main">${prizeMarkup({ icon: w.prize_icon, image: w.prize_image, name: w.prize_name }, { cls: 'prize-badge theme' })}<span class="prize-name">${esc(w.prize_name || '奖品')}</span></div>${w.prize_level ? `<div class="cell-sub"><span class="badge badge-gold">${esc(w.prize_level)}</span></div>` : ''}</td>
        <td><a class="winner-event-link" href="#/events?q=${encodeURIComponent(w.event_code || '')}" title="在活动总览中查看该活动">${esc(w.event_title || '—')}</a>
          <div class="cell-sub">${esc(w.merchant_name || '—')} · 活动码 <span class="mono">${esc(w.event_code || '—')}</span></div></td>
        <td class="nowrap">${esc(fmtDateTime(w.drawn_at))}</td>
        <td>${methodHtml}${w.delivery_mode === 'both' && w.delivery_mode_label ? `<div class="cell-sub">活动支持：${esc(w.delivery_mode_label)}</div>` : ''}</td>
        <td><div class="winner-addr">${addrHtml}</div></td>
        <td><div class="ship-note">${shipHtml}</div></td>
        <td class="col-act"><div class="act-group">
          <button class="btn btn-ghost btn-sm" type="button" data-act="ship" data-id="${w.id}"${blocked ? ` disabled title="${esc(blockedTip)}"` : ''}>${shipText}</button>
          ${copyText ? `<button class="btn btn-ghost btn-sm" type="button" data-copy="${esc(copyText)}" data-copy-msg="收货地址已复制">复制地址</button>` : ''}
        </div></td>
      </tr>`;
    };

    const paint = () => {
      const active = hasFilter();
      const pendingMethodCnt = items.filter((w) => w.claim_status === 'pending_method').length;
      const pendingAddrCnt = items.filter((w) => w.claim_status === 'pending_address').length;
      const unshippedCnt = items.filter((w) => !w.shipped && (w.claim_status === 'pending_ship' || w.claim_status === 'pending_claim')).length;
      summaryEl.innerHTML = `<span>共 <b>${items.length}</b> 条中奖记录</span>
        ${pendingMethodCnt > 0 ? `<span class="sum-chip warn">待选方式 ${pendingMethodCnt}</span>` : ''}
        ${pendingAddrCnt > 0 ? `<span class="sum-chip warn">待填地址 ${pendingAddrCnt}</span>` : ''}
        ${unshippedCnt > 0 ? `<span class="sum-chip info">待发放 ${unshippedCnt}</span>` : ''}
        ${items.length >= 300
          ? '<span class="sum-note">仅显示最新 300 条，统计为列表内数量；可缩小筛选范围或导出查看全部</span>'
          : '<span class="sum-note">统计基于当前筛选结果</span>'}`;
      if (!items.length) {
        if (!active) {
          listWrap.innerHTML = `<div class="card"><div class="empty">
            <span class="empty-icon">${U.icon('trophy', 18)}</span>
            <div class="empty-title">还没有中奖记录</div>
            <div class="mb-16">活动开始并有人中奖后，中奖与收货信息会显示在这里。</div>
            <a class="btn btn-primary" href="#/events">查看活动总览</a>
          </div></div>`;
        } else {
          listWrap.innerHTML = `<div class="card"><div class="empty">
            <span class="empty-icon">${U.icon('search', 18)}</span>
            <div class="empty-title">没有符合条件的中奖记录</div>
            <div class="mb-16">试试更换关键词或调整筛选条件。</div>
            <button class="btn btn-ghost" type="button" data-act="reset-filters">清空筛选</button>
          </div></div>`;
        }
        return;
      }
      listWrap.innerHTML = `<div class="table-wrap"><table class="table tbl-winners">
        <thead><tr><th>中奖人</th><th>奖品</th><th>活动 / 用户</th><th>中奖时间</th><th>领取方式</th><th>收货信息 / 领取凭证</th><th>发放状态</th><th class="col-act">操作</th></tr></thead>
        <tbody>${items.map(winnerRowHtml).join('')}</tbody>
      </table></div>`;
    };

    const loadWinners = async (showLoading) => {
      const my = ++loadSeq;
      if (showLoading) listWrap.innerHTML = loadingHtml('正在加载中奖记录…');
      else listWrap.classList.add('is-refreshing');
      try {
        const s = buildParams().toString();
        const res = await api('GET', '/api/admin/winners' + (s ? '?' + s : ''));
        if (seq !== S.seq || my !== loadSeq) return;
        items = res.items || [];
        listWrap.classList.remove('is-refreshing');
        paint();
      } catch (err) {
        if (seq !== S.seq || my !== loadSeq) return;
        listWrap.classList.remove('is-refreshing');
        listWrap.innerHTML = '';
        listWrap.appendChild(errorCard((err && err.message) || '加载中奖记录失败', () => loadWinners(true)));
      }
    };

    const refreshList = () => {
      syncUrl();
      loadWinners(false);
    };

    const resetFilters = () => {
      state.q = '';
      state.event_id = '';
      state.method = '';
      state.unfilled = false;
      state.unshipped = false;
      qInput.value = '';
      eventSel.value = '';
      methodSel.value = '';
      unfilledChk.checked = false;
      unshippedChk.checked = false;
      syncUrl();
      loadWinners(true);
    };

    qInput.addEventListener('input', debounce(() => {
      if (seq !== S.seq) return;
      state.q = qInput.value.trim().slice(0, 40);
      refreshList();
    }, 320));
    eventSel.addEventListener('change', () => {
      if (seq !== S.seq) return;
      state.event_id = eventSel.value;
      refreshList();
    });
    methodSel.addEventListener('change', () => {
      if (seq !== S.seq) return;
      state.method = methodSel.value;
      refreshList();
    });
    unfilledChk.addEventListener('change', () => {
      if (seq !== S.seq) return;
      state.unfilled = unfilledChk.checked;
      if (state.unfilled && state.unshipped) {
        state.unshipped = false;
        unshippedChk.checked = false;
      }
      refreshList();
    });
    unshippedChk.addEventListener('change', () => {
      if (seq !== S.seq) return;
      state.unshipped = unshippedChk.checked;
      if (state.unshipped && state.unfilled) {
        state.unfilled = false;
        unfilledChk.checked = false;
      }
      refreshList();
    });
    qs('#wf-reset', view).addEventListener('click', () => { if (seq === S.seq) resetFilters(); });
    qs('#btn-winners-refresh', view).addEventListener('click', () => { if (seq === S.seq) loadWinners(false); });

    listWrap.addEventListener('click', (e) => {
      if (seq !== S.seq) return;
      if (onClickCopy(e)) return;
      const btn = e.target.closest('button[data-act]');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.act;
      if (act === 'reset-filters') { resetFilters(); return; }
      if (act === 'ship') {
        const w = findWinner(btn.dataset.id);
        if (!w) return;
        openShipModal(w, () => { if (seq === S.seq) loadWinners(false); });
      }
    });

    exportBtn.addEventListener('click', async () => {
      if (exportBtn.classList.contains('is-loading')) return;
      setBusy(exportBtn, true, '导出中…');
      try {
        const s = buildParams().toString();
        const now = new Date();
        const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
        await download(P + '/api/admin/export/winners' + (s ? '?' + s : ''), `抽奖活动-中奖与收货汇总-${stamp}.csv`);
        toast('CSV 已开始下载', 'ok');
      } catch (err) {
        if (S.me) toast((err && err.message) || '导出失败，请稍后重试', 'err');
      } finally {
        setBusy(exportBtn, false);
      }
    });

    if (invalidEvent) {
      syncUrl();
      await loadWinners(true);
    } else {
      paint();
    }
  }

  // ---------- 系统设置 ----------
  function sysInfoHtml(sys) {
    const s = sys || {};
    const mode = s.is_fnos ? '飞牛 fnOS' : '独立运行 / 开发环境';
    const modeText = `${mode}${s.dev_mode ? ' · 开发模式' : ''}${s.pid ? ` · PID ${s.pid}` : ''}`;
    const gwUser = s.gateway_user
      ? `${s.gateway_user.username || s.gateway_user.uid || '—'}${s.gateway_user.isAdmin ? '（管理员）' : ''}${s.gateway_user.uid ? ` · UID ${s.gateway_user.uid}` : ''}`
      : '—';
    const sms = s.sms_ready ? (s.sms_debug ? '调试模式可用（不真实发送）' : '已就绪') : '未就绪 / 未配置';
    const front = s.site_url ? s.site_url : `${publicBase()}（自动）`;
    const proxyOn = !!s.proxy_enabled;
    const proxyText = proxyOn
      ? `已启用（HTTPS ${s.proxy_port || s.proxy_port_default || '—'}，证书 ${s.proxy_cert_domain || '未选择'}）`
      : '未启用（仅主服务 HTTP）';
    const kv = (label, value, cls) => `<div class="kv-item${cls ? ' ' + cls : ''}"><div class="kv-label">${esc(label)}</div><div class="kv-value">${value}</div></div>`;
    return `<div class="kv-grid">
      ${kv('应用版本', esc('v' + (s.version || '—')))}
      ${kv('运行模式', esc(modeText))}
      ${kv('Node 版本', esc(s.node || '—'))}
      ${kv('运行平台', esc(s.platform || '—'))}
      ${kv('运行时长', esc(formatUptime(s.uptime_sec)))}
      ${kv('网关管理员', esc(gwUser))}
      ${kv('主服务 HTTP 端口', esc(String(s.http_port || '—')))}
      ${kv('默认反向代理 HTTPS 端口', esc(String(s.proxy_port_default || '—')))}
      ${kv('内置反向代理', esc(proxyText), 'span-2')}
      ${kv('主服务监听地址', esc(`${s.listen_host || '0.0.0.0'}:${s.http_port || '—'}`), 'span-2')}
      ${kv('网关前缀', `<span class="mono">${esc(s.gateway_prefix || '—')}</span>`)}
      ${kv('短信服务', esc(sms))}
      ${kv('前台访问地址', esc(front), 'span-2')}
      ${kv('服务器时间', esc(fmtDateTimeSec(s.server_time)))}
      ${kv('网关 Socket', `<span class="mono">${esc(s.gateway_socket || '—')}</span>`, 'span-2')}
      ${kv('数据目录', `<span class="mono">${esc(s.data_dir || '—')}</span>`, 'span-2')}
      ${kv('数据库文件', `<span class="mono">${esc(s.db_path || '—')}</span>`, 'span-2')}
      ${kv('飞牛证书登记文件', `<span class="mono">${esc(s.fnos_cert_index || '—')}</span>`, 'span-2')}
      ${kv('飞牛证书目录', `<span class="mono">${esc(s.fnos_ssl_dir || '—')}</span>`, 'span-2')}
    </div>`;
  }

  // ---------- 反向代理 ----------
  function proxyAddress(domain, port) {
    const host = String(domain || '').trim().replace(/^\*\./, '');
    if (!host) return '';
    const p = Number(port) || 0;
    if (!p || p === 443) return `https://${host}`;
    return `https://${host}:${p}`;
  }

  function proxyEventRow(e) {
    const level = e && e.level === 'err' ? 'err' : (e && e.level === 'warn' ? 'warn' : 'ok');
    const label = level === 'err' ? '故障' : (level === 'warn' ? '警告' : '正常');
    const badge = level === 'err' ? 'badge-danger' : (level === 'warn' ? 'badge-warn' : 'badge-ok');
    const at = (e && e.time) || '';
    return `<div class="proxy-event">
      <span class="proxy-event-dot ${level}" aria-hidden="true"></span>
      <div class="proxy-event-main">
        <div class="proxy-event-title">
          <b>${esc((e && e.message) || '')}</b>
          <span class="badge ${badge}">${label}</span>
          <span class="tiny proxy-event-ago" title="${esc(fmtDateTimeSec(at))}">${esc(fmtAgo(at))}</span>
        </div>
        ${e && e.detail ? `<div class="proxy-event-detail mono">${esc(e.detail)}</div>` : ''}
      </div>
    </div>`;
  }

  function proxyEventsBody(items) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) {
      return `<div class="empty https-empty">
        <span class="empty-icon">${U.icon('info', 18)}</span>
        <div class="empty-title">暂无运行事件</div>
        <p class="hint">内置反向代理启用后，启动、证书加载与热重载、监听中断等事件会记录在这里。</p>
      </div>`;
    }
    return `<div class="proxy-events">${list.map(proxyEventRow).join('')}</div>`;
  }

  function proxyHelpModal(defaultPort, mainPort) {
    const m = S.meta || {};
    const certIndex = m.fnos_cert_index || '/usr/trim/etc/network_cert_all.conf';
    const sslDir = m.fnos_ssl_dir || '/usr/trim/var/trim_connect/ssls';
    const nginxConf = [
      'server {',
      '    listen 443 ssl;',
      '    server_name nas.example.com;',
      '    ssl_certificate /path/to/fullchain.crt;',
      '    ssl_certificate_key /path/to/private.key;',
      '',
      '    location / {',
      `        proxy_pass http://127.0.0.1:${mainPort};`,
      '        proxy_set_header Host $host;',
      '        proxy_set_header Upgrade $http_upgrade;',
      '        proxy_set_header Connection "upgrade";',
      '    }',
      '}',
    ].join('\n');
    const body = el('div');
    body.innerHTML = `<div class="docs-stack">
      <p class="docs-lead">抽奖活动的主服务默认直接监听 HTTP 端口 ${mainPort} 并提供页面与 API；需要 HTTPS 时，可在本页启用内置反向代理（使用飞牛系统证书），或交给已有的 Nginx / Lucky。</p>
      <section class="docs-section">
        <h4>方式一：直接访问主服务 HTTP</h4>
        <p>适合内网使用。放行主服务端口后，浏览器直接访问以下地址即可，页面不会跳转到 HTTPS。</p>
        <div class="code-block">
          <div class="code-head"><span>主服务地址</span></div>
          <pre>http://NAS地址:${mainPort}/</pre>
        </div>
      </section>
      <section class="docs-section">
        <h4>方式二：启用内置反向代理</h4>
        <p>勾选「启用内置反向代理」，在飞牛证书中选择一张由飞牛系统设置「证书管理」登记且可读的证书，设置 HTTPS 端口（默认 ${defaultPort}，不能与主服务端口 ${mainPort} 相同），保存后点击「使设置生效」。</p>
        <ul class="docs-list">
          <li>启用后公网访问地址自动使用证书域名与 HTTPS 端口生成；端口为 443 时省略端口号，通配证书 <span class="mono">*.example.com</span> 使用裸域名。</li>
          <li>要从外网访问，还得在路由器把公网端口映射到 NAS 的 HTTPS 端口（默认 ${defaultPort}），并在飞牛防火墙放行该端口；本页的保存和「使设置生效」不会自动改路由器设置。</li>
          <li>应用每 30 秒检查一次证书文件，续期或替换后自动热重载，无需重启。</li>
          <li>通过内置 HTTPS 入口访问时，响应会附带 <span class="mono">X-Debug-Host</span> 响应头（值为实际请求的 Host），可用来确认流量是否经过内置入口。</li>
          <li>证书读取自飞牛证书登记文件 <span class="mono">${esc(certIndex)}</span> 与证书目录 <span class="mono">${esc(sslDir)}</span>。若提示无权读取私钥，请确认安装包的 config/privilege 包含 join-groups 的 www-data，重新安装或重启应用后生效。</li>
        </ul>
      </section>
      <section class="docs-section">
        <h4>方式三：使用外部反向代理（Nginx / Lucky）</h4>
        <p>将外部 HTTPS 流量转发到本机主服务 <span class="mono">http://127.0.0.1:${mainPort}</span>，保留 Host 与 WebSocket 升级头；然后在「外部反向代理（可选）」中填写公网访问地址并保存。</p>
        <div class="code-block">
          <div class="code-head"><span>Nginx 示例（将 nas.example.com 替换为实际域名）</span><button class="btn btn-ghost btn-sm" type="button" data-copy-code>${U.icon('copy', 13)}复制</button></div>
          <pre>${esc(nginxConf)}</pre>
        </div>
        <div class="callout warn">总后台仅通过飞牛统一网关访问，请勿将 <span class="mono">/app/com-haozi-lottery/admin/</span> 直接暴露到公网，并建议在外部代理层限制访问来源。</div>
      </section>
    </div>`;
    body.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-copy-code]') : null;
      if (!btn) return;
      const block = btn.closest('.code-block');
      const pre = block ? block.querySelector('pre') : null;
      copyWithToast(pre ? pre.textContent : '', '已复制');
    });
    openModal({
      title: '反向代理配置',
      size: 'xl',
      body,
      actions: [{ text: '关闭', kind: 'ghost' }],
    });
  }

  async function renderProxy(view, seq) {
    setPageTitle('反向代理');
    const [st, certData, logData, sys] = await Promise.all([
      api('GET', '/api/admin/settings'),
      api('GET', '/api/admin/certificates').catch((err) => ({ source: '', certs: [], error: (err && err.message) || '读取飞牛证书失败' })),
      api('GET', '/api/admin/proxy-events?limit=50').catch(() => ({ items: [] })),
      api('GET', '/api/admin/system'),
    ]);
    if (seq !== S.seq) return;

    S.meta = Object.assign({}, S.meta || {}, sys || {});
    const settings = (st && st.settings) || {};
    // 兼容未刷新的旧后端：内置反向代理关闭时，不把历史自动生成的代理地址当作外部公网地址回显
    if (!settings.proxyEnabled) {
      const legacyUrl = proxyAddress(settings.proxyCertDomain || '', settings.proxyPort);
      if (legacyUrl && String(settings.publicEndpoint || '').trim().replace(/\/+$/, '') === legacyUrl) settings.publicEndpoint = '';
    }
    const network = (st && st.network) || {};
    const certs = Array.isArray(certData && certData.certs) ? certData.certs : [];
    const logs = Array.isArray(logData && logData.items) ? logData.items : [];
    const usable = certs.filter((c) => c && c.readable && !c.expired);
    const defaultPort = Number(network.proxyDefaultPort || S.meta.proxy_port_default) || 16688;
    const mainPort = Number(network.port || S.meta.http_port) || 16689;
    // 内网访问使用 NAS 的局域网 IPv4 地址与该应用端口；取不到时不回退 127.0.0.1 / localhost
    const loopbackHost = (h) => /^(localhost|127(?:\.\d+){3}|::1|\[::1\])$/i.test(String(h || '').trim());
    const lanIps = Array.isArray(S.meta.lan_ips) ? S.meta.lan_ips : [];
    const lanRaw = String(S.meta.lan_ip || '').trim() || String(lanIps.find((ip) => ip && !loopbackHost(ip)) || '').trim();
    const pageHost = String(location.hostname || '');
    const lanHostRaw = lanRaw || (loopbackHost(pageHost) ? '' : pageHost);
    const lanHost = lanHostRaw.includes(':') && !lanHostRaw.startsWith('[') ? `[${lanHostRaw}]` : lanHostRaw;
    const lanBase = lanHostRaw ? `http://${lanHost}:${mainPort}/` : '';
    const savedDomain = String(settings.proxyCertDomain || '').trim();
    const fallback = usable.find((c) => c.used) || usable[0] || null;
    const draft = {
      enabled: !!settings.proxyEnabled,
      port: Number(settings.proxyPort) || defaultPort,
      certDomain: savedDomain || (fallback && fallback.domain) || '',
    };
    S.settings = settings;
    S.proxy = draft;
    S.proxyUsable = new Set(usable.map((c) => c.domain));

    const certOptionHtml = (c) => {
      const canUse = !!(c && c.readable && !c.expired);
      const on = c.domain === draft.certDomain;
      const tags = [
        c.used ? '<span class="badge badge-ok">系统正在使用</span>' : '',
        c.expired ? '<span class="badge badge-danger">已过期</span>' : '',
        !c.readable ? '<span class="badge badge-danger">不可读</span>' : '',
      ].filter(Boolean).join('');
      const sans = Array.isArray(c.sans) && c.sans.length ? c.sans.join(', ') : '—';
      const due = c.expiresAt ? fmtDateTime(c.expiresAt) : '未知';
      const errText = c.error || (!canUse ? (c.expired ? '证书已过期' : '证书文件不可读') : '');
      return `<button type="button" class="cert-option${on ? ' selected' : ''}${canUse ? '' : ' disabled'}" data-domain="${esc(c.domain)}" role="radio" aria-checked="${on ? 'true' : 'false'}"${canUse ? '' : ' disabled'}>
        <span class="cert-radio" aria-hidden="true"></span>
        <span class="cert-main">
          <span class="cert-title"><b>${esc(c.domain)}</b>${tags}</span>
          <span class="cert-meta">SAN ${esc(sans)} · 到期 ${esc(due)}</span>
          ${errText ? `<span class="cert-error">${esc(errText)}</span>` : ''}
        </span>
      </button>`;
    };

    const certCountBadge = usable.length
      ? `<span class="badge badge-info" id="proxy-cert-count">可选择 ${usable.length} 张</span>`
      : '<span class="badge badge-warn" id="proxy-cert-count">无可用证书</span>';

    let certBody;
    if (!certs.length) {
      certBody = `<div class="empty https-empty">
        <span class="empty-icon">${U.icon('lock', 18)}</span>
        <div class="empty-title">还没有可用的飞牛证书</div>
        <p class="hint">${certData && certData.error ? esc(certData.error) : '请先在飞牛系统设置「证书管理」中添加并应用证书，应用会自动读取并每 30 秒检测续期。'}</p>
      </div>`;
    } else {
      const warnNoUsable = usable.length
        ? ''
        : '<div class="callout warn">当前没有可读且未过期的飞牛证书，请在飞牛系统设置「证书管理」中重新应用证书后刷新本页。</div>';
      certBody = `${warnNoUsable}<div class="cert-list" role="radiogroup" aria-label="飞牛证书">${certs.map(certOptionHtml).join('')}</div>`;
    }

    const certFoot = `<div class="https-list-foot">
      ${certs.length ? '<div class="hint">灰色卡片表示证书已过期或当前运行账号无法读取私钥；修复后在飞牛系统设置「证书管理」中重新应用，刷新本页即可选择。</div>' : ''}
      ${certData && certData.error && certs.length ? `<div class="hint">读取提示：${esc(certData.error)}</div>` : ''}
      <div class="hint">证书来自飞牛系统设置「证书管理」，应用每 30 秒自动检测续期并热重载，无需重启应用。</div>
    </div>`;

    const eventCountText = logs.length ? `最近 ${logs.length} 条` : '暂无事件';
    const preview = proxyAddress(draft.certDomain, draft.port) || '请选择证书后自动生成';

    view.innerHTML = `
      <div class="page-head">
        <div><p>使用飞牛系统证书提供 HTTPS 入口，客户端可直接连接，无需额外的 Lucky / Nginx。</p></div>
        <div class="page-head-actions">
          <button class="btn btn-ghost" type="button" id="btn-proxy-help">${U.icon('book', 14)}查看配置教程</button>
          <button class="btn btn-primary" type="button" id="btn-save-proxy-head">${U.icon('check', 14)}保存设置</button>
        </div>
      </div>
      <div class="https-stack">
        <section class="card https-card" id="proxy-entry-card">
          <div class="card-head">
            <div class="card-title">HTTPS 入口</div>
            <div class="https-card-tools"><span class="badge ${draft.enabled ? 'badge-ok' : 'badge-muted'}" id="proxy-state-badge">${draft.enabled ? '已启用' : '未启用'}</span></div>
          </div>
          <div class="card-body">
            <div class="https-grid2">
              <div class="field">
                <span class="label">内置反向代理</span>
                <label class="switch">
                  <input type="checkbox" id="proxy-enabled"${draft.enabled ? ' checked' : ''}>
                  <span class="switch-track"></span>
                  <span class="switch-text">启用内置反向代理</span>
                </label>
                <div class="hint">启用后使用下方选择的飞牛证书监听 HTTPS 端口；关闭时仅保留主服务 HTTP 访问。</div>
              </div>
              <div class="field">
                <label class="label" for="proxy-port">HTTPS 端口</label>
                <input class="input" id="proxy-port" type="number" min="1" max="65535" step="1" inputmode="numeric" value="${esc(String(draft.port))}" placeholder="默认 ${defaultPort}">
                <div class="hint" id="proxy-port-hint">默认使用 ${defaultPort}；不能与主服务 HTTP 端口 ${mainPort} 相同，也不能与其他程序占用端口冲突。</div>
              </div>
            </div>
            <div class="callout warn" id="proxy-port-map-tip"><b>公网访问前先做端口映射：</b>在路由器把公网端口映射到 NAS 的 HTTPS 端口 <span class="mono" id="proxy-map-port">${esc(String(draft.port))}</span>，并在飞牛防火墙放行该端口。本页只管应用内监听，不会自动打通路由器；没有公网 IP 时请改用内网穿透或外部反向代理。</div>
            <div class="field">
              <span class="label">HTTPS 访问地址</span>
              <div class="auto-address">
                <span class="mono" id="proxy-endpoint-preview">${esc(preview)}</span>
                <span class="badge ${draft.enabled ? 'badge-info' : 'badge-muted'}" id="proxy-takeover-badge">${draft.enabled ? '已自动接管公网地址' : '启用后生效'}</span>
              </div>
              <div class="hint">选择飞牛证书后，使用证书域名与生效端口自动生成公网访问地址；端口为 443 时省略端口号。</div>
            </div>
            <div class="field">
              <span class="label">打开入口</span>
              <div class="set-actions">
                <button class="btn btn-ghost" type="button" id="btn-open-lan"${lanBase ? '' : ' disabled'} title="${lanBase ? esc('打开内网访问地址 ' + lanBase) : '未获取到 NAS 的局域网 IPv4 地址，请改用 NAS 的局域网 IP 访问'}">内网访问</button>
                <button class="btn btn-primary" type="button" id="btn-open-proxy-public">反向代理后的公网访问</button>
              </div>
              <div class="hint">${lanBase ? `内网访问走主服务 HTTP 端口 ${mainPort}（<span class="mono">${esc(lanBase)}</span>）` : `未获取到 NAS 的局域网 IPv4 地址，请改用 NAS 的局域网 IP 访问主服务 HTTP 端口 ${mainPort}`}；公网访问需先保存并点击「使设置生效」，再按上方提示完成路由器端口映射，从外网才能打开。</div>
            </div>
            <div class="callout" id="proxy-restart-tip">保存设置后点击「使设置生效」，内置反向代理会立即按新配置监听或停止，无需重启应用；证书续期后每 30 秒自动检测并热重载。</div>
          </div>
        </section>

        <section class="card https-card" data-proxy-panel="cert"${draft.enabled ? '' : ' hidden'}>
          <div class="card-head">
            <div class="card-title">飞牛证书</div>
            <div class="https-card-tools">${certCountBadge}</div>
          </div>
          <div class="card-body">
            <p class="https-desc">证书来自飞牛系统设置中的「证书管理」。应用每 30 秒自动读取最新证书，续期后无需重新配置；可选择系统正在使用或任一可用的证书。</p>
            ${certBody}
            ${certFoot}
          </div>
        </section>

        <section class="card https-card" data-proxy-panel="events"${draft.enabled ? '' : ' hidden'}>
          <div class="card-head">
            <div class="card-title">运行事件</div>
            <div class="https-card-tools">
              <span class="badge" id="proxy-events-count">${esc(eventCountText)}</span>
              <button class="btn btn-sm" type="button" id="btn-refresh-proxy-events">${U.icon('refresh', 14)}刷新</button>
            </div>
          </div>
          <div class="card-body">
            <p class="https-desc">记录内置反向代理启动、证书加载与热重载、监听中断等事件，不记录逐条访问请求；最多保留 200 条，重启应用后清空。</p>
            <div id="proxy-events-body">${proxyEventsBody(logs)}</div>
          </div>
        </section>

        <section class="card https-card" data-proxy-panel="external"${draft.enabled ? ' hidden' : ''}>
          <div class="card-head">
            <div class="card-title">外部反向代理（可选）</div>
          </div>
          <div class="card-body">
            <p class="https-desc">不使用内置反向代理时，可在 Nginx / Lucky 等外部代理做好 HTTPS 后转发到主服务 HTTP 端口 ${mainPort}。填写公网访问地址用于生成参与链接和二维码。</p>
            <div class="field">
              <label class="label" for="public-endpoint">前台访问地址</label>
              <input class="input" id="public-endpoint" maxlength="200" value="${esc(settings.publicEndpoint || '')}" placeholder="例如：https://nas.example.com:${defaultPort}" autocomplete="off" spellcheck="false">
              <div class="hint">留空将自动使用 ${esc(autoPublicBase())}（主服务 HTTP 端口 ${mainPort}）。如外部代理使用其他域名或端口，请填写完整地址（不含路径和结尾斜杠）。</div>
            </div>
            <div class="form-error" id="proxy-endpoint-error" hidden></div>
            <div class="set-actions">
              <button class="btn btn-primary" type="button" id="btn-save-public">${U.icon('check', 14)}保存公网地址</button>
              <button class="btn btn-ghost" type="button" id="btn-proxy-help-external">${U.icon('book', 14)}查看配置教程</button>
            </div>
            <div class="callout">通过内置 HTTPS 入口访问时，响应会附带 <span class="mono">X-Debug-Host</span> 响应头（值为实际请求的 Host）；可在排查外部代理转发时对照确认请求指向。</div>
          </div>
        </section>

        <div class="https-actions">
          <button class="btn btn-primary" type="button" id="btn-save-proxy-foot">${U.icon('check', 14)}保存设置</button>
          <button class="btn" type="button" id="btn-restart-proxy">${U.icon('refresh', 14)}使设置生效</button>
        </div>
      </div>
    `;

    const busyBtn = (btn, label) => {
      if (!btn) return;
      if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
      setBusy(btn, true, label);
    };
    const restoreBtn = (btn) => {
      if (!btn) return;
      setBusy(btn, false);
      if (btn.dataset.origHtml) {
        btn.innerHTML = btn.dataset.origHtml;
        delete btn.dataset.origHtml;
      }
    };

    const enabledInput = qs('#proxy-enabled', view);
    const portInput = qs('#proxy-port', view);
    const stateBadge = qs('#proxy-state-badge', view);
    const previewEl = qs('#proxy-endpoint-preview', view);
    const takeoverBadge = qs('#proxy-takeover-badge', view);
    const certPanel = qs('[data-proxy-panel="cert"]', view);
    const eventsPanel = qs('[data-proxy-panel="events"]', view);
    const externalPanel = qs('[data-proxy-panel="external"]', view);
    const mapPortEl = qs('#proxy-map-port', view);
    const btnOpenLan = qs('#btn-open-lan', view);
    const btnOpenPublic = qs('#btn-open-proxy-public', view);

    const updateProxyPreview = () => {
      const enabled = !!(enabledInput && enabledInput.checked);
      const raw = portInput ? String(portInput.value || '').trim() : '';
      const port = Number(raw);
      const validPort = raw !== '' && Number.isInteger(port) && port >= 1 && port <= 65535;
      const domain = S.proxy ? S.proxy.certDomain : '';
      if (S.proxy) {
        S.proxy.enabled = enabled;
        S.proxy.port = validPort ? port : raw;
      }
      if (stateBadge) {
        stateBadge.textContent = enabled ? '已启用' : '未启用';
        stateBadge.className = 'badge ' + (enabled ? 'badge-ok' : 'badge-muted');
      }
      if (previewEl) {
        if (!domain) previewEl.textContent = '请选择证书后自动生成';
        else if (!validPort) previewEl.textContent = 'HTTPS 端口无效';
        else previewEl.textContent = proxyAddress(domain, port);
      }
      if (takeoverBadge) {
        takeoverBadge.textContent = enabled ? '已自动接管公网地址' : '启用后生效';
        takeoverBadge.className = 'badge ' + (enabled ? 'badge-info' : 'badge-muted');
      }
      if (mapPortEl) mapPortEl.textContent = validPort ? String(port) : String(draft.port);
      if (btnOpenPublic) {
        const ready = (enabled && !!domain && validPort) || !!String(settings.publicEndpoint || '').trim();
        btnOpenPublic.disabled = !ready;
        btnOpenPublic.title = ready ? '打开反向代理后的公网访问地址' : '启用内置反向代理并选择证书，或填写外部反向代理的公网地址后可用';
      }
      if (certPanel) certPanel.hidden = !enabled;
      if (eventsPanel) eventsPanel.hidden = !enabled;
      if (externalPanel) externalPanel.hidden = enabled;
    };
    updateProxyPreview();

    if (enabledInput) enabledInput.addEventListener('change', updateProxyPreview);
    if (portInput) portInput.addEventListener('input', updateProxyPreview);

    qsa('.cert-option', view).forEach((btn) => {
      btn.addEventListener('click', () => {
        if (seq !== S.seq || btn.disabled || btn.classList.contains('disabled')) return;
        const domain = btn.getAttribute('data-domain') || '';
        if (S.proxy) S.proxy.certDomain = domain;
        qsa('.cert-option', view).forEach((b) => {
          const on = b === btn;
          b.classList.toggle('selected', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        updateProxyPreview();
      });
    });

    const saveBtns = [qs('#btn-save-proxy-head', view), qs('#btn-save-proxy-foot', view)].filter(Boolean);
    const saveProxy = async () => {
      if (seq !== S.seq) return;
      const enabled = !!(enabledInput && enabledInput.checked);
      const rawPort = portInput ? String(portInput.value || '').trim() : '';
      const port = Number(rawPort);
      if (!rawPort || !Number.isInteger(port) || port < 1 || port > 65535) {
        toast('HTTPS 端口需在 1-65535 之间', 'err');
        if (portInput) { try { portInput.focus(); } catch (_) {} }
        return;
      }
      if (port === mainPort) {
        toast('HTTPS 端口不能与主服务端口相同', 'err');
        if (portInput) { try { portInput.focus(); } catch (_) {} }
        return;
      }
      const domain = (S.proxy && S.proxy.certDomain) || '';
      if (enabled && !domain) {
        toast('请先选择一张可用的飞牛证书', 'err');
        return;
      }
      if (enabled && !(S.proxyUsable && S.proxyUsable.has(domain))) {
        toast('所选证书当前不可用，请重新选择', 'err');
        return;
      }
      const changed = enabled !== !!settings.proxyEnabled
        || port !== Number(settings.proxyPort)
        || domain !== String(settings.proxyCertDomain || '');
      const body = { proxyEnabled: enabled, proxyPort: port, proxyCertDomain: domain };
      const pubInput = qs('#public-endpoint', view);
      if (pubInput && !enabled) {
        let pubVal = String(pubInput.value || '').trim().replace(/\/+$/, '');
        // 刚关闭内置反向代理时，不把自动回填的历史代理地址当作外部代理地址保存
        const legacyUrl = proxyAddress(settings.proxyCertDomain || '', settings.proxyPort);
        if (legacyUrl && pubVal === legacyUrl) pubVal = '';
        body.publicEndpoint = pubVal;
      }
      saveBtns.forEach((b) => busyBtn(b, '保存中…'));
      try {
        await api('PATCH', '/api/admin/settings', body);
        toast(changed ? '反向代理设置已保存，点击「使设置生效」立即应用' : '设置已保存', 'ok');
        S.settings = null;
        rerenderKeepScroll();
      } catch (err) {
        saveBtns.forEach((b) => restoreBtn(b));
        if (err && (err.status === 401 || err.status === 403)) return;
        toast((err && err.message) || '保存失败，请稍后重试', 'err');
      }
    };
    saveBtns.forEach((b) => b.addEventListener('click', () => { saveProxy(); }));

    const btnRefreshEvents = qs('#btn-refresh-proxy-events', view);
    if (btnRefreshEvents) {
      btnRefreshEvents.addEventListener('click', async () => {
        if (seq !== S.seq) return;
        busyBtn(btnRefreshEvents, '刷新中…');
        try {
          const data = await api('GET', '/api/admin/proxy-events?limit=50');
          if (seq !== S.seq) return;
          const items = (data && Array.isArray(data.items) ? data.items : []);
          const bodyEl = qs('#proxy-events-body', view);
          if (bodyEl) bodyEl.innerHTML = proxyEventsBody(items);
          const countEl = qs('#proxy-events-count', view);
          if (countEl) countEl.textContent = items.length ? `最近 ${items.length} 条` : '暂无事件';
          restoreBtn(btnRefreshEvents);
        } catch (err) {
          restoreBtn(btnRefreshEvents);
          if (err && (err.status === 401 || err.status === 403)) return;
          toast((err && err.message) || '刷新运行事件失败', 'err');
        }
      });
    }

    const pubInput = qs('#public-endpoint', view);
    const btnSavePublic = qs('#btn-save-public', view);
    const pubError = qs('#proxy-endpoint-error', view);
    if (pubInput && btnSavePublic) {
      const failPub = (msg) => {
        if (pubError) { pubError.textContent = msg; pubError.hidden = false; }
        pubInput.classList.add('is-invalid');
        try { pubInput.focus(); } catch (_) {}
      };
      pubInput.addEventListener('input', () => {
        pubInput.classList.remove('is-invalid');
        if (pubError) pubError.hidden = true;
      });
      btnSavePublic.addEventListener('click', async () => {
        if (seq !== S.seq) return;
        if (pubError) pubError.hidden = true;
        pubInput.classList.remove('is-invalid');
        const url = String(pubInput.value || '').trim().replace(/\/+$/, '');
        if (url && !/^https?:\/\/[^\s/?#]+$/i.test(url)) {
          failPub(`公网地址格式不正确，示例：https://nas.example.com:${defaultPort}`);
          return;
        }
        busyBtn(btnSavePublic, '保存中…');
        try {
          const res = await api('PATCH', '/api/admin/settings', { publicEndpoint: url });
          const saved = (res && res.settings) || {};
          S.meta = Object.assign({}, S.meta || {}, { site_url: saved.publicEndpoint !== undefined ? saved.publicEndpoint : url });
          toast('公网访问地址已保存', 'ok');
          rerenderKeepScroll();
        } catch (err) {
          restoreBtn(btnSavePublic);
          if (err && (err.status === 401 || err.status === 403)) return;
          failPub((err && err.message) || '保存失败，请稍后重试');
        }
      });
    }

    const btnRestart = qs('#btn-restart-proxy', view);
    if (btnRestart) {
      btnRestart.addEventListener('click', async () => {
        if (seq !== S.seq) return;
        const ok = await confirmDialog({
          title: '使设置生效？',
          message: '内置反向代理会按当前设置立即监听或停止，无需重启应用，服务不会中断。',
          okText: '立即生效',
          danger: false,
        });
        if (!ok || seq !== S.seq) return;
        busyBtn(btnRestart, '正在应用…');
        try {
          const res = await api('POST', '/api/admin/restart');
          restoreBtn(btnRestart);
          toast(res && res.enabled ? '设置已生效，内置反向代理已按新配置启动' : '设置已生效，内置反向代理已关闭', 'ok');
          S.settings = null;
          rerenderKeepScroll();
        } catch (err) {
          restoreBtn(btnRestart);
          if (err && (err.status === 401 || err.status === 403)) return;
          toast((err && err.message) || '应用设置失败，请检查端口与证书后重试。', 'err');
        }
      });
    }

    if (btnOpenLan) btnOpenLan.addEventListener('click', () => {
      if (!lanBase) { toast('未获取到 NAS 的局域网地址，请改用 NAS 的局域网 IP 访问', 'err'); return; }
      window.open(lanBase, '_blank', 'noopener');
    });
    if (btnOpenPublic) {
      btnOpenPublic.addEventListener('click', () => {
        const p = Number(S.proxy && S.proxy.port);
        const enabled = !!(enabledInput && enabledInput.checked);
        const url = (enabled ? proxyAddress(S.proxy ? S.proxy.certDomain : '', p) : '')
          || String(settings.publicEndpoint || '').trim().replace(/\/+$/, '');
        if (!url) { toast('请先启用内置反向代理并选择证书，或填写公网地址', 'err'); return; }
        window.open(url + '/', '_blank', 'noopener');
      });
    }

    const helpButtons = [qs('#btn-proxy-help', view), qs('#btn-proxy-help-external', view)].filter(Boolean);
    helpButtons.forEach((b) => b.addEventListener('click', () => proxyHelpModal(defaultPort, mainPort)));
  }

  async function renderSettings(view, seq) {
    const [st, sys] = await Promise.all([
      api('GET', '/api/admin/settings'),
      api('GET', '/api/admin/system'),
    ]);
    if (seq !== S.seq) return;
    setPageTitle('系统设置');
    S.meta = Object.assign({}, S.meta || {}, sys || {});

    const conf = st.config || {};
    const smsCfg = conf.sms || {};
    const secretConfigured = !!smsCfg.accessKeySecret;
    const smsDebug = !!st.sms_debug;
    const smsReady = !!(conf.sms && conf.sms.enabled && conf.sms.accessKeyId && conf.sms.accessKeySecret && conf.sms.signName && conf.sms.templateCode);

    let smsBadge;
    let smsNotice;
    if (smsDebug) {
      smsBadge = '<span class="badge badge-info">开发调试模式</span>';
      smsNotice = '<div class="notice notice-info">当前为开发调试模式：不会真实发送短信，测试短信的验证码会直接显示在页面上，便于本地联调。</div>';
    } else if (smsReady) {
      smsBadge = '<span class="badge badge-ok">短信已就绪</span>';
      smsNotice = '<div class="notice notice-ok">短信服务已配置完成并启用，需要短信验证的活动会真实发送验证码。</div>';
    } else {
      smsBadge = '<span class="badge badge-muted">短信未就绪</span>';
      smsNotice = '<div class="notice notice-warn">短信服务尚未就绪：请填写 AccessKey、短信签名和模板 CODE，并打开「启用短信验证码」后保存。</div>';
    }

    view.innerHTML = `
      <div class="page-head">
        <div><p>管理品牌与前台地址、阿里云短信，以及查看系统运行信息；反向代理与 HTTPS 请前往「反向代理」。</p></div>
        <div class="page-head-actions">
          <button class="btn btn-ghost" type="button" id="btn-settings-refresh">${U.icon('refresh', 14)}刷新</button>
        </div>
      </div>
      <div class="settings-stack">
        <section class="card set-card">
          <div class="card-head">
            <div><div class="card-title">基础设置</div><div class="card-sub">设置品牌名称与前台访问地址，用于生成参与链接、大屏链接和二维码。</div></div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label class="label" for="set-title">品牌名称<span class="req">*</span></label>
              <input class="input" id="set-title" maxlength="20" value="${esc(conf.site_title || '')}" placeholder="例如：抽奖活动" autocomplete="off">
              <div class="hint">显示在首页、参与页标题等位置，最多 20 个字。</div>
            </div>
            <div class="field">
              <label class="label" for="set-url">前台访问地址</label>
              <input class="input" id="set-url" maxlength="200" value="${esc(conf.site_url || '')}" placeholder="例如：${esc(autoPublicBase())}" autocomplete="off" spellcheck="false"${conf.proxy_enabled ? ' readonly' : ''}>
              <div class="hint">${conf.proxy_enabled
                ? `当前已启用内置反向代理，前台访问地址会按证书域名自动生成（${esc(autoPublicBase())}）；如需修改请前往「反向代理」。`
                : `留空将自动使用 ${esc(autoPublicBase())}。如果通过外部反向代理访问，请填写外部可访问的完整地址（不含路径和结尾斜杠）。`}</div>
            </div>
          </div>
          <div class="form-error" id="base-error" hidden></div>
          <div class="set-actions"><button class="btn btn-primary" type="button" id="btn-save-base">保存基础设置</button></div>
        </section>

        <section class="card set-card" id="register-card">
          <div class="card-head">
            <div><div class="card-title">活动后台注册</div><div class="card-sub">控制用户能否在活动后台自助注册账号；默认关闭，避免被恶意批量注册。</div></div>
            <span class="badge ${smsReady ? 'badge-ok' : 'badge-info'}">${smsReady ? '短信验证' : '邀请码验证'}</span>
          </div>
          <div class="field">
            <label class="switch">
              <input type="checkbox" id="reg-enabled"${conf.allow_register ? ' checked' : ''}>
              <span class="switch-track"></span>
              <span class="switch-text">允许活动后台自助注册</span>
            </label>
            <div class="hint">开启后 /m 登录页显示「注册账号」入口；关闭后注册页面与接口均不可用。</div>
          </div>
          <div class="notice ${smsReady ? 'notice-info' : 'notice-warn'}">${smsReady
            ? '当前已配置阿里云短信服务，注册需使用手机号 + 短信验证码验证，并受同手机号与同 IP 限流保护。'
            : '当前未配置阿里云短信服务，注册需填写管理员设置的邀请码；请定期更换邀请码，开启注册后请妥善保管，不要公开给无关人员。'}</div>
          <div class="form-grid">
            <div class="field">
              <label class="label" for="reg-invite">注册邀请码${smsReady ? '（未配置短信时生效）' : '<span class="req">*</span>'}</label>
              <input class="input mono" id="reg-invite" maxlength="32" value="${esc(conf.register_invite_code || '')}" placeholder="4-32 位字母、数字、下划线或连字符" autocomplete="off" spellcheck="false"${smsReady ? ' disabled' : ''}>
              <div class="hint">${smsReady
                ? '已启用短信验证，无需填写邀请码；若停用短信服务，将自动改为邀请码验证。'
                : '未配置短信 API 时的唯一注册凭证，管理员可随时修改或清空以立即作废旧邀请码。'}</div>
            </div>
            <div class="field">
              <span class="label">邀请码操作</span>
              <div class="set-actions">
                <button class="btn btn-soft" type="button" id="btn-reg-gen"${smsReady ? ' disabled' : ''}>${U.icon('refresh', 13)}生成新邀请码</button>
                <button class="btn btn-ghost" type="button" id="btn-reg-clear"${smsReady ? ' disabled' : ''}>清空邀请码</button>
              </div>
            </div>
          </div>
          <div class="form-error" id="reg-error" hidden></div>
          <div class="set-actions"><button class="btn btn-primary" type="button" id="btn-save-register">保存注册设置</button></div>
        </section>

        <section class="card set-card" id="sms-card">
          <div class="card-head">
            <div><div class="card-title">阿里云短信</div><div class="card-sub">需要短信验证的活动，在参与者加入时校验手机号验证码。</div></div>
            ${smsBadge}
          </div>
          ${smsNotice}
          <div class="field">
            <label class="switch">
              <input type="checkbox" id="sms-enabled"${smsCfg.enabled ? ' checked' : ''}>
              <span class="switch-track"></span>
              <span class="switch-text">启用短信验证码</span>
            </label>
            <div class="hint">关闭后，所有活动都不会发送短信验证码（已设置为需要短信验证的活动将无法加入新参与者）。</div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label class="label" for="sms-key-id">AccessKey ID</label>
              <input class="input" id="sms-key-id" maxlength="100" value="${esc(smsCfg.accessKeyId || '')}" placeholder="阿里云 RAM 用户的 AccessKey ID" autocomplete="off" spellcheck="false">
            </div>
            <div class="field">
              <label class="label" for="sms-secret">AccessKey Secret</label>
              <input class="input" id="sms-secret" type="password" maxlength="200" value="" placeholder="${secretConfigured ? '已配置，留空表示不修改' : '尚未配置，请输入 AccessKey Secret'}" autocomplete="new-password">
              <div class="hint">${secretConfigured ? `已配置访问密钥（掩码 ${esc(st.secret_mask || '********')}）；留空保存将保持原密钥不变，填写新值则覆盖。` : '尚未配置 AccessKey Secret，请填写阿里云 RAM 用户的 AccessKey Secret。'}</div>
            </div>
            <div class="field">
              <label class="label" for="sms-sign">短信签名</label>
              <input class="input" id="sms-sign" maxlength="50" value="${esc(smsCfg.signName || '')}" placeholder="例如：抽奖活动" autocomplete="off">
            </div>
            <div class="field">
              <label class="label" for="sms-tpl">短信模板 CODE</label>
              <input class="input" id="sms-tpl" maxlength="50" value="${esc(smsCfg.templateCode || '')}" placeholder="例如：SMS_123456789" autocomplete="off" spellcheck="false">
              <div class="hint">模板内容需包含验证码变量，例如：您的验证码为 \${code}，5 分钟内有效。</div>
            </div>
          </div>
          <div class="form-error" id="sms-error" hidden></div>
          <div class="set-actions"><button class="btn btn-primary" type="button" id="btn-save-sms">保存短信配置</button></div>
          <div class="sub-title" style="margin-top:20px">发送测试短信</div>
          <div class="test-sms-row">
            <input class="input" id="sms-test-phone" maxlength="20" inputmode="tel" placeholder="输入 11 位手机号，例如：13800138000" autocomplete="off">
            <button class="btn btn-soft" type="button" id="btn-sms-test">发送测试</button>
          </div>
          <div class="test-result" id="sms-test-result" hidden></div>
        </section>

        <section class="card set-card">
          <div class="card-head">
            <div><div class="card-title">系统信息</div><div class="card-sub">应用、运行环境与服务端配置概览，便于排查部署问题。</div></div>
            <button class="btn btn-ghost btn-sm" type="button" id="btn-reload-sys">${U.icon('refresh', 13)}刷新系统信息</button>
          </div>
          <div id="sys-info">${sysInfoHtml(sys)}</div>
        </section>
      </div>
    `;

    qs('#btn-settings-refresh', view).addEventListener('click', () => { if (seq === S.seq) rerenderKeepScroll(); });

    // ---- 基础设置 ----
    const baseErr = qs('#base-error', view);
    const titleInput = qs('#set-title', view);
    const urlInput = qs('#set-url', view);
    const btnSaveBase = qs('#btn-save-base', view);
    const failBase = (msg, node) => {
      baseErr.textContent = msg;
      baseErr.hidden = false;
      if (node) {
        node.classList.add('is-invalid');
        try { node.focus(); } catch (_) {}
      }
    };
    [titleInput, urlInput].forEach((inp) => inp.addEventListener('input', () => {
      inp.classList.remove('is-invalid');
      baseErr.hidden = true;
    }));
    urlInput.addEventListener('input', () => {
      const v = urlInput.value;
      if (/^https?:\/\/[^\s/?#]+\/+$/i.test(v)) urlInput.value = v.replace(/\/+$/, '');
    });
    urlInput.addEventListener('blur', () => {
      const v = urlInput.value.trim();
      if (/^https?:\/\/[^\s/?#]+\/+$/i.test(v)) urlInput.value = v.replace(/\/+$/, '');
    });
    btnSaveBase.addEventListener('click', async () => {
      if (seq !== S.seq) return;
      baseErr.hidden = true;
      titleInput.classList.remove('is-invalid');
      urlInput.classList.remove('is-invalid');
      const title = titleInput.value.trim();
      const url = urlInput.value.trim().replace(/\/+$/, '');
      if (!title) return failBase('请填写品牌名称', titleInput);
      if (title.length > 20) return failBase('品牌名称最多 20 个字', titleInput);
      if (url && !/^https?:\/\/[^\s/?#]+$/i.test(url)) return failBase('前台访问地址格式不正确，示例：https://nas.example.com:16688', urlInput);
      setBusy(btnSaveBase, true, '保存中…');
      try {
        const res = await api('PUT', '/api/admin/settings', { site_title: title, site_url: url });
        const saved = (res && res.config) || {};
        S.meta = Object.assign({}, S.meta || {}, { site_url: saved.site_url !== undefined ? saved.site_url : url });
        if (S.me) S.me.site_title = saved.site_title || title;
        toast('基础设置已保存', 'ok');
        rerenderKeepScroll();
      } catch (err) {
        setBusy(btnSaveBase, false);
        if (err && (err.status === 401 || err.status === 403)) return;
        failBase((err && err.message) || '保存失败，请稍后重试', null);
      }
    });

    // ---- 活动后台自助注册 ----
    const regErr = qs('#reg-error', view);
    const regEnabled = qs('#reg-enabled', view);
    const regInvite = qs('#reg-invite', view);
    const failReg = (msg, node) => {
      regErr.textContent = msg;
      regErr.hidden = false;
      if (node) { node.classList.add('is-invalid'); try { node.focus(); } catch (_) {} }
    };
    regInvite.addEventListener('input', () => { regInvite.classList.remove('is-invalid'); regErr.hidden = true; });
    const genInvite = () => {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      regInvite.value = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
      regInvite.classList.remove('is-invalid');
      regErr.hidden = true;
    };
    if (qs('#btn-reg-gen', view)) qs('#btn-reg-gen', view).addEventListener('click', genInvite);
    if (qs('#btn-reg-clear', view)) qs('#btn-reg-clear', view).addEventListener('click', () => {
      regInvite.value = '';
      regInvite.classList.remove('is-invalid');
      regErr.hidden = true;
    });
    qs('#btn-save-register', view).addEventListener('click', async () => {
      if (seq !== S.seq) return;
      regErr.hidden = true;
      regInvite.classList.remove('is-invalid');
      const code = regInvite.value.trim();
      const enabled = regEnabled.checked;
      if (!smsReady && enabled && !code) return failReg('开启自助注册前请填写或生成注册邀请码', regInvite);
      if (code && !/^[A-Za-z0-9_-]{4,32}$/.test(code)) return failReg('注册邀请码需为 4-32 位字母、数字、下划线或连字符', regInvite);
      const btn = qs('#btn-save-register', view);
      setBusy(btn, true, '保存中…');
      try {
        await api('PUT', '/api/admin/settings', { allow_register: enabled, register_invite_code: code });
        toast('注册设置已保存', 'ok');
        rerenderKeepScroll();
      } catch (err) {
        setBusy(btn, false);
        if (err && (err.status === 401 || err.status === 403)) return;
        failReg((err && err.message) || '保存失败，请稍后重试', null);
      }
    });

    // ---- 阿里云短信 ----
    const smsCard = qs('#sms-card', view);
    const smsErr = qs('#sms-error', view);
    const smsEnabled = qs('#sms-enabled', view);
    const smsKeyId = qs('#sms-key-id', view);
    const smsSecret = qs('#sms-secret', view);
    const smsSign = qs('#sms-sign', view);
    const smsTpl = qs('#sms-tpl', view);
    const btnSaveSms = qs('#btn-save-sms', view);
    const failSms = (msg, node) => {
      smsErr.textContent = msg;
      smsErr.hidden = false;
      if (node) {
        node.classList.add('is-invalid');
        try { node.focus(); } catch (_) {}
        try { node.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
      }
      return null;
    };
    [smsKeyId, smsSecret, smsSign, smsTpl].forEach((inp) => inp.addEventListener('input', () => {
      inp.classList.remove('is-invalid');
      if (smsErr) smsErr.hidden = true;
    }));
    btnSaveSms.addEventListener('click', async () => {
      if (seq !== S.seq) return;
      smsErr.hidden = true;
      [smsKeyId, smsSecret, smsSign, smsTpl].forEach((inp) => inp.classList.remove('is-invalid'));
      const enabled = smsEnabled.checked;
      const keyId = smsKeyId.value.trim();
      const rawSecret = smsSecret.value.trim();
      const signName = smsSign.value.trim();
      const templateCode = smsTpl.value.trim();
      if (enabled) {
        if (!keyId) { failSms('启用短信验证前请填写 AccessKey ID', smsKeyId); return; }
        if (!rawSecret && !secretConfigured) { failSms('启用短信验证前请填写 AccessKey Secret', smsSecret); return; }
        if (!signName) { failSms('启用短信验证前请填写短信签名', smsSign); return; }
        if (!templateCode) { failSms('启用短信验证前请填写短信模板 CODE', smsTpl); return; }
      }
      let accessKeySecret;
      if (rawSecret) accessKeySecret = rawSecret;
      else if (secretConfigured) accessKeySecret = st.secret_mask || '********';
      else accessKeySecret = '';
      setBusy(btnSaveSms, true, '保存中…');
      try {
        await api('PUT', '/api/admin/settings', {
          sms: { enabled, accessKeyId: keyId, accessKeySecret, signName, templateCode },
        });
        toast('短信配置已保存', 'ok');
        rerenderKeepScroll();
      } catch (err) {
        setBusy(btnSaveSms, false);
        if (err && (err.status === 401 || err.status === 403)) return;
        failSms((err && err.message) || '保存失败，请稍后重试', null);
      }
    });

    const testResult = qs('#sms-test-result', view);
    const testPhone = qs('#sms-test-phone', view);
    const btnSmsTest = qs('#btn-sms-test', view);
    testPhone.addEventListener('input', () => {
      testPhone.classList.remove('is-invalid');
      if (testResult.classList.contains('err')) testResult.hidden = true;
    });
    btnSmsTest.addEventListener('click', async () => {
      if (seq !== S.seq) return;
      testResult.hidden = true;
      testResult.className = 'test-result';
      testResult.textContent = '';
      testPhone.classList.remove('is-invalid');
      const phone = frontPhone(testPhone.value);
      if (!/^1[3-9]\d{9}$/.test(phone)) {
        testPhone.classList.add('is-invalid');
        testResult.className = 'test-result err';
        testResult.textContent = '请填写正确的 11 位手机号';
        testResult.hidden = false;
        try { testPhone.focus(); } catch (_) {}
        return;
      }
      setBusy(btnSmsTest, true, '发送中…');
      try {
        const res = await api('POST', '/api/admin/sms/test', { phone });
        let html = esc((res && res.message) || '测试短信已发送');
        if (res && res.debug && res.debug_code) {
          html += `<div class="debug-code">调试模式验证码：<b class="mono">${esc(String(res.debug_code))}</b></div>`;
        }
        testResult.className = 'test-result ok';
        testResult.innerHTML = html;
        testResult.hidden = false;
      } catch (err) {
        if (err && (err.status === 401 || err.status === 403)) return;
        const msg = (err && err.message) || '测试短信发送失败';
        testResult.className = 'test-result err';
        testResult.textContent = msg;
        testResult.hidden = false;
        toast(msg, 'err');
      } finally {
        setBusy(btnSmsTest, false);
      }
    });

    // ---- 系统信息刷新 ----
    const btnReloadSys = qs('#btn-reload-sys', view);
    btnReloadSys.addEventListener('click', async () => {
      if (seq !== S.seq) return;
      setBusy(btnReloadSys, true, '刷新中…');
      try {
        const fresh = await api('GET', '/api/admin/system');
        if (seq !== S.seq) return;
        S.meta = Object.assign({}, S.meta || {}, fresh || {});
        const box = qs('#sys-info', view);
        if (box) box.innerHTML = sysInfoHtml(fresh);
        toast('系统信息已刷新', 'ok');
      } catch (err) {
        if (err && (err.status === 401 || err.status === 403)) return;
        toast((err && err.message) || '刷新系统信息失败', 'err');
      } finally {
        setBusy(btnReloadSys, false);
      }
    });
  }


  // ---------- 首访浮窗 ----------
  function welcomeSeen() {
    try { return localStorage.getItem(WELCOME_KEY) === '1'; } catch (_) { return false; }
  }
  function markWelcomeSeen() {
    try { localStorage.setItem(WELCOME_KEY, '1'); } catch (_) {}
  }

  function welcomeModal() {
    const body = el('div');
    body.innerHTML = `
      <div class="welcome">
        <div class="welcome-hero">
          <span class="welcome-mark">${U.icon('gift', 26)}</span>
          <div class="welcome-hero-text">
            <h3>欢迎使用「抽奖活动」</h3>
            <p>按「三步上手」走一遍就能跑通一场活动，用户、活动、中奖收货与反向代理设置都在这一个后台里。</p>
          </div>
          <span class="badge badge-theme">v${esc((S.meta && S.meta.version) || '1.0.5')}</span>
        </div>
        <div class="welcome-list">
          <div class="welcome-item">
            <span class="welcome-ico">${U.icon('send', 16)}</span>
            <div>
              <b>发现 bug 或有新功能建议？</b>
              <p>都可以在左侧「反馈建议」里提交，豪子会在第一时间修复 bug、安排新功能。</p>
            </div>
          </div>
          <div class="welcome-item">
            <span class="welcome-ico">${U.icon('users', 16)}</span>
            <div>
              <b>加入豪子的粉丝群</b>
              <p>微信搜索 <span class="mono welcome-wx">${esc(WECHAT_ID)}</span>（点下方复制），添加后拉你进群。当前群成员为 0 哈哈哈，欢迎来当第一个。</p>
            </div>
          </div>
        </div>
        <div class="welcome-copy">
          <span>微信号</span>
          <code class="mono">${esc(WECHAT_ID)}</code>
          <button class="btn btn-primary btn-sm" type="button" data-copy="${esc(WECHAT_ID)}" data-copy-msg="微信号已复制，去微信搜一搜吧">${U.icon('copy', 13)}复制微信号</button>
        </div>
        <div class="welcome-foot">
          <a class="btn btn-ghost" href="#/feedback">${U.icon('send', 14)}反馈建议</a>
          <a class="btn btn-ghost" href="#/guide">${U.icon('book', 14)}完整说明</a>
          <button class="btn btn-ghost" type="button" data-welcome-close>稍后再说</button>
          <a class="btn btn-primary" href="#/overview" data-onboard-start>${U.icon('check', 14)}开始三步上手</a>
        </div>
      </div>`;
    body.addEventListener('click', (e) => { onClickCopy(e); });
    const ref = openModal({
      title: '初次见面 · 一点说明',
      size: 'wide',
      body,
      onClose: () => markWelcomeSeen(),
    });
    qsa('[data-welcome-close]', body).forEach((btn) => {
      btn.addEventListener('click', () => { markWelcomeSeen(); if (ref && ref.close) ref.close(); });
    });
    qsa('a[href^="#/"]', body).forEach((a) => {
      a.addEventListener('click', () => {
        markWelcomeSeen();
        if (a.hasAttribute('data-onboard-start')) {
          const state = onboardState();
          saveOnboardState({ hidden: false, autoCollapsed: state.autoCollapsed });
          const route = parseRoute();
          if (route.path === '/' || route.path === '/overview') {
            setTimeout(() => { if (S.me) render(); }, 0);
          }
        }
        if (ref && ref.close) ref.close();
      });
    });
  }

  function maybeWelcome() {
    if (welcomeSeen()) return;
    markWelcomeSeen();
    setTimeout(() => { if (S.me && !S.gateVisible) welcomeModal(); }, 260);
  }

  // ---------- 使用说明 ----------
  async function renderGuide(view, seq) {
    setPageTitle('使用说明');
    let stats = null;
    try {
      const ov = await api('GET', '/api/admin/overview');
      stats = (ov && ov.stats) || {};
    } catch (err) {
      if (seq !== S.seq) return;
      if (err && (err.status === 401 || err.status === 403)) throw err;
    }
    if (seq !== S.seq) return;
    const onboardHtml = stats ? onboardCardHtml(onboardModel(stats), {}) : '';
    const m = S.meta || {};
    const mainPort = Number(m.http_port) || 16689;
    const defaultPort = Number(m.proxy_port_default) || 16688;
    const gatewayPrefix = P;
    const version = m.version || '1.0.5';
    const nginxConf = [
      'server {',
      '    listen 443 ssl;',
      '    server_name lottery.example.com;',
      '    ssl_certificate /path/to/fullchain.crt;',
      '    ssl_certificate_key /path/to/private.key;',
      '',
      '    location / {',
      `        proxy_pass http://127.0.0.1:${mainPort};`,
      '        proxy_set_header Host $host;',
      '        proxy_set_header X-Real-IP $remote_addr;',
      '        proxy_set_header Upgrade $http_upgrade;',
      '        proxy_set_header Connection "upgrade";',
      '    }',
      '}',
    ].join('\n');
    const codeBlock = (title, text) => `<div class="code-block">
      <div class="code-head"><span>${esc(title)}</span><button class="btn btn-ghost btn-sm" type="button" data-copy-code>${U.icon('copy', 13)}复制</button></div>
      <pre>${esc(text)}</pre>
    </div>`;

    view.innerHTML = `
      <div class="page-head">
        <div><p>这个项目是做什么的、怎么快速上手，以及如何配置内置反向代理或 Lucky / Nginx 等外部反向代理。</p></div>
        <div class="page-head-actions">
          <a class="btn btn-ghost" href="#/https">${U.icon('link', 14)}反向代理设置</a>
          <a class="btn btn-soft" href="#/feedback">${U.icon('send', 14)}反馈建议</a>
        </div>
      </div>
      <div class="guide-stack">
        ${onboardHtml}
        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">这个项目是干嘛的</div><div class="card-sub">面向飞牛 fnOS 的抽奖与活动运营工具 · 当前版本 v${esc(version)}</div></div>
            <span class="badge badge-info">先看这里</span>
          </div>
          <div class="card-body">
            <p class="docs-lead">在 NAS 上自建一套抽奖活动系统：用户创建活动、配置奖品与参与名单，参与者用手机打开链接即可抽奖，中奖结果可统一登记物流或线下发放，还能用大屏实时展示。全程数据留在自己的飞牛 NAS，不依赖第三方平台。</p>
            <div class="kv-grid">
              <div class="kv-item"><div class="kv-label">四种玩法</div><div class="kv-value">大转盘、刮刮奖、摇一摇、倒计时开奖</div></div>
              <div class="kv-item"><div class="kv-label">参与方式</div><div class="kv-value">游客自助、预录名单、名单与游客兼容</div></div>
              <div class="kv-item"><div class="kv-label">奖品与发放</div><div class="kv-value">库存权重、图片图标、快递邮寄 / 线下领取 / 中奖者自选</div></div>
              <div class="kv-item"><div class="kv-label">辅助能力</div><div class="kv-value">活动大屏、六套主题、可选阿里云短信验证码、CSV 导出</div></div>
            </div>
            <h4 class="guide-sub">两套后台，各自管什么</h4>
            <ul class="docs-list">
              <li><b>总后台</b>（当前页面）：由飞牛 fnOS 管理员通过统一网关进入，管理用户、查看全部活动与「中奖与收货」全局发货台、配置域名与 HTTPS、短信与系统信息。</li>
              <li><b>活动后台</b>（<span class="mono">/m/</span>）：负责人用账号登录，管理自己的活动、奖品、预录名单、参与结果、活动内「中奖与发货」与分享链接。</li>
              <li><b>参与页与大屏</b>：参与者打开 <span class="mono">/j/活动码</span> 抽奖，大屏 <span class="mono">/screen/活动码?key=...</span> 公开展示。</li>
            </ul>
            <div class="callout warn"><b>总后台不要暴露到公网。</b>总后台只接受飞牛统一网关的管理员身份，地址 <span class="mono">${esc(gatewayPrefix)}/admin/</span> 仅能从飞牛桌面进入，切勿在 Lucky / Nginx 中转发这个路径。</div>
          </div>
        </section>

        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">5 分钟快速上手</div><div class="card-sub">第一次使用，按这个顺序走一遍即可</div></div>
            <span class="badge badge-theme">第一次使用</span>
          </div>
          <div class="card-body">
            <ol class="docs-steps">
              <li><b>确认应用在运行。</b>在飞牛应用中心启动「抽奖活动」，然后从飞牛桌面打开本总后台。</li>
              <li><b>新增用户。</b>左侧「用户管理」「新增用户」，填写账号与密码，这就是活动后台的登录账号。</li>
              <li><b>用负责人身份创建活动。</b>打开 <span class="mono">/m/</span> 登录活动后台，新建活动，选玩法、参与方式、时间，再添加奖品与库存。</li>
              <li><b>分享参与链接。</b>在活动详情复制参与链接或二维码发给参与者，需要现场展示时打开活动大屏。</li>
              <li><b>登记中奖发放。</b>在活动后台该活动的「中奖与发货」标签内按快递或线下方式登记发货与核销；需要跨活动统一处理或汇总时，再到总后台「中奖与收货」（全局发货台）筛选并导出 CSV。</li>
              <li><b>需要外网访问时</b>，再看下面「选哪种公网方案」，内置反向代理最省事。</li>
            </ol>
          </div>
        </section>

        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">选哪种公网方案</div><div class="card-sub">内网用不上公网，外网访问按条件三选一，不要同时开多个入口</div></div>
            <span class="badge badge-warn">公网必读</span>
          </div>
          <div class="card-body">
            <div class="table-wrap"><table class="table">
              <thead><tr><th>方案</th><th>适合的情况</th><th>需要准备</th><th>最终访问地址</th></tr></thead>
              <tbody>
                <tr><td><b>内置反向代理</b><br><span class="tiny muted">最推荐</span></td><td>有公网 IP，或路由器能做端口映射；不想额外装软件</td><td>飞牛证书 + 域名 + 放行 HTTPS 端口</td><td><code class="mono">https://域名:端口</code></td></tr>
                <tr><td><b>外部反向代理</b><br><span class="tiny muted">Lucky / Nginx</span></td><td>已有反代设备，或要和其他网站共用 443</td><td>反代软件 + 证书</td><td><code class="mono">https://域名</code></td></tr>
                <tr><td><b>仅内网直连</b></td><td>只在家里 / 公司局域网使用</td><td>放行主服务端口 ${mainPort}</td><td><code class="mono">http://NAS地址:${mainPort}</code></td></tr>
              </tbody>
            </table></div>
            <ul class="docs-list" style="margin-top:12px">
              <li>能登录路由器做端口映射，用 <b>内置反向代理</b>，证书由飞牛自动读取并续期，最省事。</li>
              <li>家里已有一台跑 Lucky / Nginx / 宝塔 / 1Panel 的设备，用 <b>外部反向代理</b>，把主服务端口接进去。</li>
              <li>只在局域网玩，直接访问 <span class="mono">http://NAS地址:${mainPort}/</span>，无需证书。</li>
            </ul>
          </div>
        </section>

        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">方式一：启用内置反向代理（推荐）</div><div class="card-sub">应用自己监听 HTTPS，直接读取飞牛系统证书，无需 Lucky / Nginx</div></div>
            <span class="badge badge-ok">推荐</span>
          </div>
          <div class="card-body">
            <ol class="docs-steps">
              <li>先在飞牛系统设置「证书管理」中添加并应用证书，确认证书包含要访问的域名。</li>
              <li>打开左侧「反向代理」页，勾选「启用内置反向代理」。</li>
              <li>选择一张可读且未过期的飞牛证书，设置 HTTPS 端口（默认 ${defaultPort}，不能与主服务端口 ${mainPort} 相同）。</li>
              <li>点击「保存设置」，再点「使设置生效」。</li>
              <li>公网访问地址会自动生成为证书域名加 HTTPS 端口，分享链接也会跟着使用这个地址，无需手填。</li>
            </ol>
            <div class="callout"><b>证书自动续期：</b>应用每 30 秒检测一次飞牛证书文件，续期或替换后自动热重载，不需要重启。若提示无权读取私钥，请确认安装包的 <span class="mono">config/privilege</span> 已加入 <span class="mono">www-data</span> 组。</div>
            <div class="callout warn" style="margin-top:10px"><b>端口放行：</b>在路由器把公网端口映射到 NAS 的 HTTPS 端口（默认 ${defaultPort}），并在飞牛防火墙放行该端口；不要把主服务端口 ${mainPort} 直接暴露公网。</div>
            <div style="margin-top:14px"><a class="btn btn-primary btn-sm" href="#/https">${U.icon('link', 14)}前往反向代理设置</a></div>
          </div>
        </section>

        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">方式二：使用外部反向代理（Lucky / Nginx / 第三方）</div><div class="card-sub">已有反代设备时，让它们负责 HTTPS，应用只保留主服务端口</div></div>
            <span class="badge badge-muted">可选</span>
          </div>
          <div class="card-body">
            <div class="callout warn"><b>先关闭内置反向代理。</b>在「反向代理」页确认「启用内置反向代理」处于关闭状态，否则公网地址会被内置入口自动接管，与外部配置冲突。</div>
            <h4 class="guide-sub">反代软件怎么填</h4>
            <ul class="docs-list">
              <li><b>后端地址：</b><span class="mono">http://127.0.0.1:${mainPort}</span>（反代软件与 NAS 在同一台机器时；若在不同设备，填 NAS 的局域网 IP 与端口 ${mainPort}）。</li>
              <li><b>保留 Host 头：</b>务必原样透传客户端请求的 Host，并开启 WebSocket 升级头，否则页面资源或实时刷新可能异常。</li>
              <li><b>HTTPS 证书：</b>在 Lucky / Nginx / 宝塔 / 1Panel 中按常规申请并配置证书，把公网域名反代到上面的后端地址。</li>
              <li><b>回填公网地址：</b>配置好后，在总后台「反向代理」页的「外部反向代理（可选）」中填写公网访问地址（如 <span class="mono">https://lottery.example.com</span>），保存后分享链接就会使用这个地址。</li>
            </ul>
            <h4 class="guide-sub">Nginx 配置示例</h4>
            ${codeBlock('将 lottery.example.com 与证书路径替换为实际值', nginxConf)}
            <div class="callout" style="margin-top:12px"><b>Lucky / 宝塔 / 1Panel：</b>新建反向代理，目标地址填 <span class="mono">http://127.0.0.1:${mainPort}</span>，发送域名 / Host 保持 <span class="mono">$host</span> 原样透传，关闭缓存；证书与 HTTP 跳转 HTTPS 按软件默认流程配置即可。</div>
            <div class="callout warn" style="margin-top:10px"><b>只转发前台端口。</b>外部反向代理只应转发主服务端口 ${mainPort} 对应的前台与参与页；总后台 <span class="mono">${esc(gatewayPrefix)}/admin/</span> 与 <span class="mono">${esc(gatewayPrefix)}/api/admin/*</span> 不要经外部公网暴露。</div>
          </div>
        </section>

        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">常见问题与入口</div><div class="card-sub">配置不对时先对照这里排查</div></div>
            <span class="badge badge-muted">排错</span>
          </div>
          <div class="card-body">
            <ul class="docs-list">
              <li><b>分享链接还是局域网地址：</b>既没启用内置反代，也没在「外部反向代理」填写公网地址，二选一配置后刷新页面。</li>
              <li><b>启用内置反代后公网地址不能编辑：</b>正常现象，地址由证书域名与 HTTPS 端口自动生成；要手填请先关闭内置反代。</li>
              <li><b>页面打开但样式或接口异常：</b>检查反代是否透传了原始 Host、是否漏配 WebSocket 升级头，以及后端端口是否为 ${mainPort}。</li>
              <li><b>总后台打不开 / 提示需要飞牛管理员：</b>总后台只接受飞牛统一网关身份，请从飞牛桌面图标进入，不要通过公网域名访问。</li>
              <li><b>还有疑问或发现 bug：</b>前往「反馈建议」，或微信 <span class="mono">${esc(WECHAT_ID)}</span> 联系豪子。</li>
            </ul>
            <div class="guide-foot">
              <a class="btn btn-ghost btn-sm" href="#/https">${U.icon('link', 14)}反向代理</a>
              <a class="btn btn-ghost btn-sm" href="#/settings">${U.icon('settings', 14)}系统设置</a>
              <a class="btn btn-primary btn-sm" href="#/feedback">${U.icon('send', 14)}反馈建议</a>
            </div>
          </div>
        </section>
      </div>`;
    if (seq !== S.seq) return;
    view.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-copy-code]') : null;
      if (!btn) { onClickCopy(e); return; }
      const pre = btn.closest('.code-block');
      const code = pre ? pre.querySelector('pre') : null;
      copyWithToast(code ? code.textContent : '', '配置已复制');
    });
  }

  // ---------- 反馈建议 ----------
  function renderFeedback(view, seq) {
    setPageTitle('反馈建议');
    const m = S.meta || {};
    const gatewayPrefix = P;
    const info = [
      `应用版本：v${m.version || '1.0.5'}（当前版本）`,
      `运行模式：${m.is_fnos ? '飞牛 fnOS' : '独立运行 / 开发环境'}`,
      `主服务端口：${m.http_port || '—'}`,
      `网关前缀：${gatewayPrefix}`,
      `数据目录：${m.data_dir || '—'}`,
      `浏览器：${navigator.userAgent || '—'}`,
    ].join('\n');

    view.innerHTML = `
      <div class="page-head">
        <div><p>发现 bug 或有新功能想法都欢迎告诉我，豪子会在第一时间修复。</p></div>
        <div class="page-head-actions">
          <a class="btn btn-ghost" href="#/guide">${U.icon('book', 14)}使用说明</a>
        </div>
      </div>
      <div class="guide-stack">
        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">微信反馈与粉丝群</div><div class="card-sub">最直接的方式，bug 与新功能建议都可以在这里说</div></div>
            <span class="badge badge-brand">豪子</span>
          </div>
          <div class="card-body">
            <p class="docs-lead">添加豪子微信后，会拉你进「豪子」粉丝群。<b>当前群成员为 0 哈哈哈</b>，欢迎来当第一个，一起把应用打磨好。</p>
            <div class="feedback-wx">
              <div class="feedback-wx-meta">
                <span class="feedback-wx-label">微信号（VX）</span>
                <code class="mono feedback-wx-id">${esc(WECHAT_ID)}</code>
              </div>
              <button class="btn btn-primary" type="button" data-copy="${esc(WECHAT_ID)}" data-copy-msg="微信号已复制，去微信搜一搜吧">${U.icon('copy', 14)}复制微信号</button>
            </div>
            <div class="callout feedback-promise" style="margin-top:14px">
              <div class="feedback-promise-title">${U.icon('shield', 15)}<b>bug 第一时间修</b></div>
              <ul class="feedback-promise-list">
                <li><b>故障反馈</b><span>抽奖异常、页面报错、配置不通，直接把现象发过来，豪子会第一时间定位并修复。</span></li>
                <li><b>功能建议</b><span>新玩法、新奖品图标、新导出能力，也尽管提。</span></li>
              </ul>
            </div>
          </div>
        </section>

        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">怎样反馈更容易被定位</div><div class="card-sub">写清这几点，能省去来回确认的时间</div></div>
            <span class="badge badge-muted">建议</span>
          </div>
          <div class="card-body">
            <ul class="docs-list">
              <li><b>做了什么：</b>在哪个页面、点了什么、大致的操作步骤。</li>
              <li><b>预期与实际：</b>本来希望出现什么，实际出现了什么，有无报错文字或截图。</li>
              <li><b>运行环境：</b>飞牛 fnOS 版本、是否启用内置反向代理或用的 Lucky / Nginx、手机或电脑浏览器。</li>
              <li><b>新功能建议：</b>想解决什么问题、希望怎么用，描述场景比描述实现更有帮助。</li>
            </ul>
            <div class="callout warn feedback-warn" style="margin-top:12px">
              <div class="feedback-warn-title">${U.icon('shield', 14)}<b>请勿发送敏感信息</b></div>
              <p>反馈时不要粘贴用户密码、短信 AccessKey / SecretKey、访问令牌或公网地址；需要排查时可复制下方环境信息，确认不含隐私内容后再发送。</p>
            </div>
          </div>
        </section>

        <section class="card guide-card">
          <div class="card-head">
            <div><div class="card-title">环境信息</div><div class="card-sub">反馈问题时可一键复制，便于快速定位版本与端口配置</div></div>
            <button class="btn btn-ghost btn-sm" type="button" id="btn-copy-feedback-info">${U.icon('copy', 13)}复制</button>
          </div>
          <div class="card-body">
            <div class="code-block"><pre>${esc(info)}</pre></div>
          </div>
        </section>
      </div>`;
    if (seq !== S.seq) return;
    view.addEventListener('click', (e) => {
      if (onClickCopy(e)) return;
      const btn = e.target && e.target.closest ? e.target.closest('#btn-copy-feedback-info') : null;
      if (btn) copyWithToast(info, '环境信息已复制');
    });
  }

  // ---------- 初始化 ----------
  // 窄屏导航为左侧抽屉；弹窗毛玻璃层只在桌面排除左侧 224px 侧栏
  function setNavOpen(open) {
    const app = qs('#app-view');
    if (!app) return;
    const on = !!open;
    app.classList.toggle('nav-open', on);
    const toggle = qs('#btn-nav-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', on ? 'true' : 'false');
    document.body.classList.toggle('nav-lock', on);
  }

  function syncFrostInset() {
    const side = qs('.ad-side');
    if (!side || !qs('#app-view') || qs('#app-view').hidden) return;
    const r = side.getBoundingClientRect();
    const wide = window.innerWidth > 980;
    const inset = wide
      ? `0px 0px 0px ${Math.round(r.width)}px`
      : '0px 0px 0px 0px';
    document.body.style.setProperty('--ad-frost-inset', inset);
  }

  function init() {
    qs('#gate-reload').addEventListener('click', () => { try { location.reload(); } catch (_) {} });
    qs('#btn-refresh').addEventListener('click', () => { if (S.me) { resetScroll(); render(); } });
    window.addEventListener('hashchange', () => { if (S.me) { resetScroll(); render(); } });
    const navToggle = qs('#btn-nav-toggle');
    const navClose = qs('#btn-nav-close');
    const navScrim = qs('#ad-nav-scrim');
    if (navToggle) navToggle.addEventListener('click', () => {
      const app = qs('#app-view');
      setNavOpen(!(app && app.classList.contains('nav-open')));
    });
    if (navClose) navClose.addEventListener('click', () => setNavOpen(false));
    if (navScrim) navScrim.addEventListener('click', () => setNavOpen(false));
    qsa('.ad-nav a').forEach((a) => a.addEventListener('click', () => setNavOpen(false)));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const app = qs('#app-view');
      if (app && app.classList.contains('nav-open')) {
        e.preventDefault();
        setNavOpen(false);
      }
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 980) setNavOpen(false);
      syncFrostInset();
    });
    syncFrostInset();
    boot();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
