/* 抽奖活动 - 活动后台单页应用（无依赖，依赖 shared/ui.js） */
(function () {
  'use strict';

  const U = window.NiuUI;
  const {
    esc, el, qs, qsa, toast, openModal, confirmDialog, setBusy, download, qrSvg, copyWithToast,
    fmtDateTime, fmtShort, fromLocalInput, toLocalInput, datetimeInputBounds, validDateTimeInput, dateTimeField,
    TYPE_LABELS, TYPE_DESCS, JOIN_MODE_LABELS, THEMES, THEME_LABELS, THEME_COLORS,
    PRIZE_ICON_OPTIONS, SOURCE_LABELS, STATUS_LABELS, STATUS_BADGES, eventState,
    DELIVERY_MODE_LABELS, DELIVERY_MODE_DESCS, RECEIVE_METHOD_LABELS, CLAIM_STATUS_LABELS,
    assetUrl, hasPrizeImage, prizeMarkup,
    icon, typeIcon, prizeIconInfo,
  } = U;
  const rawApi = U.api;
  const AVATAR_RX = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  const AVATAR_MAX_LEN = 160000;

  function avatarHtml(value) {
    const v = String(value || '');
    if (!AVATAR_RX.test(v) || v.length > AVATAR_MAX_LEN) return icon('user', 20);
    return `<img class="ms-avatar-img" src="${esc(v)}" alt="">`;
  }
  function showAvatar(node, value) {
    if (!node) return;
    const v = String(value || '');
    const ok = AVATAR_RX.test(v) && v.length <= AVATAR_MAX_LEN;
    node.innerHTML = avatarHtml(v);
    node.classList.toggle('is-empty', !ok);
  }
  async function saveAvatar(value) {
    const res = await api('POST', '/api/merchant-auth/avatar', { avatar: value || '' });
    if (S.me) S.me.merchant = Object.assign({}, S.me.merchant, (res && res.merchant) || { avatar: value || '' });
    updateSideUser();
    showAvatar(qs('#avatar-preview'), S.me && S.me.merchant ? S.me.merchant.avatar : '');
  }
  function readAvatarFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('图片读取失败'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('图片格式不支持'));
        img.onload = () => {
          const size = 160;
          const canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext('2d');
          const side = Math.min(img.width, img.height);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
          let data = canvas.toDataURL('image/jpeg', 0.86);
          if (data.length > AVATAR_MAX_LEN) data = canvas.toDataURL('image/jpeg', 0.7);
          if (!AVATAR_RX.test(data) || data.length > AVATAR_MAX_LEN) { reject(new Error('图片过大，请换一张小一点的')); return; }
          resolve(data);
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  // ---------- 全局状态 ----------
  const S = {
    me: null,          // { merchant, site }
    seq: 0,            // 页面渲染序号（防止过期响应覆盖）
    timers: [],        // 当前页面定时器
    cleanups: [],      // 当前页面清理函数
    authHandling: false,
  };

  async function api(method, url, body) {
    return rawApi(method, url, body, { on401: () => handleUnauthorized() });
  }

  function resetPage() {
    S.cleanups.forEach((fn) => { try { fn(); } catch (_) {} });
    S.cleanups = [];
    S.timers.forEach((t) => clearInterval(t));
    S.timers = [];
  }

  function pageTimer(fn, ms) {
    const t = setInterval(fn, ms);
    S.timers.push(t);
    return t;
  }

  // 会话过期：清除页面与弹窗，回到登录页
  function handleUnauthorized() {
    if (!S.me || S.authHandling) return;
    S.authHandling = true;
    setTimeout(() => { S.authHandling = false; }, 400);
    S.me = null;
    S.seq += 1;
    qsa('.modal-mask').forEach((m) => m.remove());
    document.body.style.overflow = '';
    showLogin('登录已过期，请重新登录');
  }

  // ---------- 登录 / 账号 ----------
  function showLogin(message) {
    resetPage();
    setNavOpen(false);
    qs('#app-view').hidden = true;
    qs('#login-view').hidden = false;
    setAuthMode('login');
    document.title = '登录活动后台 · 抽奖活动';
    qs('#page-title').textContent = '工作台';
    const err = qs('#login-error');
    if (message) { err.textContent = message; err.hidden = false; } else { err.hidden = true; err.textContent = ''; }
    setTimeout(() => {
      const u = qs('#login-username');
      const p = qs('#login-password');
      if (u && !u.value) u.focus(); else if (p) p.focus();
    }, 30);
  }

  function setAuthMode(mode) {
    const isReg = mode === 'register';
    qs('#login-form').hidden = isReg;
    qs('#register-form').hidden = !isReg;
    qs('#auth-title').textContent = isReg ? '注册活动后台账号' : '登录活动后台';
    qs('#auth-desc').textContent = isReg
      ? '注册后即可创建抽奖活动、配置奖品与参与方式、导入参与名单并处理中奖发放。'
      : '登录后可创建抽奖活动、配置奖品与参与方式、导入参与名单并处理中奖发放。';
    qs('#auth-switch-text').textContent = isReg ? '已有账号？返回登录。' : '还没有账号？请联系总后台管理员创建。';
    const sw = qs('#btn-auth-switch');
    sw.textContent = isReg ? '返回登录' : '注册账号';
    sw.hidden = !isReg && !(S.regConfig && S.regConfig.enabled);
    document.title = isReg ? '注册活动后台 · 抽奖活动' : '登录活动后台 · 抽奖活动';
    const err = qs('#login-error');
    err.hidden = true;
    err.textContent = '';
    if (isReg) {
      setTimeout(() => { try { qs('#reg-username').focus(); } catch (_) {} }, 30);
    }
  }

  async function loadRegConfig() {
    try {
      const conf = await rawApi('GET', '/api/registration/config');
      S.regConfig = conf || { enabled: false, mode: 'invite' };
      qs('#reg-sms-field').hidden = conf.mode !== 'sms';
      qs('#reg-invite-field').hidden = conf.mode === 'sms';
      const sw = qs('#btn-auth-switch');
      if (sw) sw.hidden = !conf.enabled;
      return conf;
    } catch (_) {
      S.regConfig = { enabled: false, mode: 'invite' };
      return S.regConfig;
    }
  }

  async function loadMe() {
    try {
      const data = await rawApi('GET', '/api/merchant-auth/me');
      S.me = data;
      if (data && data.date_bounds) U.setDateBounds(data.date_bounds);
      updateSideUser();
      return true;
    } catch (_) {
      S.me = null;
      return false;
    }
  }

  function updateSideUser() {
    if (!S.me || !S.me.merchant) return;
    const m = S.me.merchant;
    const name = m.display_name || m.username;
    qs('#side-name').textContent = name;
    qs('#side-account').textContent = '@' + m.username;
    showAvatar(qs('#side-avatar'), m.avatar);
  }

  function enterApp() {
    qs('#login-view').hidden = true;
    qs('#app-view').hidden = false;
    if (!location.hash || location.hash === '#') history.replaceState(null, '', '#/');
    render();
  }

  function bindLogin() {
    qs('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = qs('#login-error');
      errBox.hidden = true;
      const username = qs('#login-username').value.trim();
      const password = qs('#login-password').value;
      if (!username || !password) { errBox.textContent = '请输入账号和密码'; errBox.hidden = false; return; }
      const btn = qs('#login-submit');
      if (btn.classList.contains('is-loading')) return;
      setBusy(btn, true, '登录中…');
      try {
        await rawApi('POST', '/api/merchant-auth/login', { username, password });
        const ok = await loadMe();
        if (!ok) { errBox.textContent = '登录成功但读取账号信息失败，请重试'; errBox.hidden = false; return; }
        qs('#login-password').value = '';
        enterApp();
      } catch (err) {
        errBox.textContent = (err && err.message) || '登录失败';
        errBox.hidden = false;
      } finally {
        setBusy(btn, false);
      }
    });

    qs('#btn-auth-switch').addEventListener('click', () => {
      const isReg = !qs('#register-form').hidden;
      setAuthMode(isReg ? 'login' : 'register');
    });

    const btnRegSms = qs('#btn-reg-sms');
    btnRegSms.addEventListener('click', async () => {
      const phone = qs('#reg-phone').value.replace(/\s|-/g, '');
      const errBox = qs('#login-error');
      errBox.hidden = true;
      if (!/^1[3-9]\d{9}$/.test(phone)) { errBox.textContent = '请填写正确的 11 位手机号'; errBox.hidden = false; qs('#reg-phone').focus(); return; }
      if (btnRegSms.classList.contains('is-loading')) return;
      setBusy(btnRegSms, true, '发送中…');
      try {
        const res = await rawApi('POST', '/api/registration/sms', { phone });
        const hint = qs('#reg-sms-hint');
        hint.textContent = res && res.debug_code ? `调试模式验证码：${res.debug_code}（5 分钟内有效）` : '验证码已发送，5 分钟内有效';
        qs('#reg-code').focus();
      } catch (err) {
        errBox.textContent = (err && err.message) || '验证码发送失败';
        errBox.hidden = false;
      } finally {
        setBusy(btnRegSms, false);
      }
    });

    qs('#register-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = qs('#login-error');
      errBox.hidden = true;
      const username = qs('#reg-username').value.trim();
      const displayName = qs('#reg-display-name').value.trim();
      const phone = qs('#reg-phone').value.replace(/\s|-/g, '');
      const password = qs('#reg-password').value;
      const password2 = qs('#reg-password2').value;
      const code = qs('#reg-code').value.trim();
      const inviteCode = qs('#reg-invite-code').value.trim();
      if (!/^[A-Za-z0-9_.@-]{3,32}$/.test(username)) { errBox.textContent = '用户账号需为 3-32 位字母、数字或 _ . @ -'; errBox.hidden = false; return; }
      if (!/^1[3-9]\d{9}$/.test(phone)) { errBox.textContent = '请填写正确的 11 位手机号'; errBox.hidden = false; return; }
      if (password.length < 8 || password.length > 128 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        errBox.textContent = '密码需为 8-128 位，且同时包含字母和数字';
        errBox.hidden = false;
        return;
      }
      if (password !== password2) { errBox.textContent = '两次输入的密码不一致'; errBox.hidden = false; return; }
      const payload = { username, display_name: displayName, phone, password };
      if (S.regConfig && S.regConfig.mode === 'sms') payload.code = code;
      else payload.invite_code = inviteCode;
      const btn = qs('#reg-submit');
      if (btn.classList.contains('is-loading')) return;
      setBusy(btn, true, '注册中…');
      try {
        await rawApi('POST', '/api/registration/register', payload);
        const ok = await loadMe();
        if (!ok) { errBox.textContent = '注册成功但读取账号信息失败，请刷新页面重试'; errBox.hidden = false; return; }
        qs('#register-form').reset();
        enterApp();
      } catch (err) {
        errBox.textContent = (err && err.message) || '注册失败';
        errBox.hidden = false;
      } finally {
        setBusy(btn, false);
      }
    });

    qs('#btn-logout').addEventListener('click', async () => {
      try { await rawApi('POST', '/api/merchant-auth/logout'); } catch (_) {}
      S.me = null;
      showLogin('已退出登录');
      loadRegConfig();
    });

    qs('#btn-chpw').addEventListener('click', openChangePwModal);
  }

  function openChangePwModal() {
    const body = el('div');
    body.innerHTML = `
      <div class="account-avatar">
        <div class="account-avatar-preview" id="avatar-preview"></div>
        <div class="account-avatar-main">
          <span class="label">头像</span>
          <div class="account-avatar-btns">
            <button class="btn btn-sm" type="button" id="avatar-pick">上传头像</button>
            <button class="btn btn-ghost btn-sm" type="button" id="avatar-clear">恢复默认</button>
          </div>
          <div class="hint">支持 JPG / PNG / WebP，自动裁成方形并压缩；不设置时显示默认空头像。</div>
        </div>
      </div>
      <input type="file" id="avatar-file" accept="image/png,image/jpeg,image/webp" hidden>
      <div class="form-error" id="avatar-error" hidden></div>
      <div class="form-divider"></div>
      <div class="form-error" id="cpw-error" hidden></div>
      <div class="field">
        <label class="label" for="cpw-old">原密码</label>
        <input class="input" id="cpw-old" type="password" maxlength="128" autocomplete="current-password" placeholder="请输入当前密码">
      </div>
      <div class="field">
        <label class="label" for="cpw-new">新密码</label>
        <input class="input" id="cpw-new" type="password" maxlength="128" autocomplete="new-password" placeholder="8-128 位，需同时包含字母和数字">
      </div>
      <div class="field">
        <label class="label" for="cpw-new2">确认新密码</label>
        <input class="input" id="cpw-new2" type="password" maxlength="128" autocomplete="new-password" placeholder="请再次输入新密码">
      </div>
      <div class="hint">修改密码后，其他设备上的登录会话将全部失效。</div>
    `;
    showAvatar(qs('#avatar-preview', body), S.me && S.me.merchant ? S.me.merchant.avatar : '');
    openModal({
      title: '账号设置',
      body,
      actions: [
        { text: '取消', kind: 'ghost' },
        {
          text: '保存新密码', kind: 'primary', onClick: async () => {
            const errBox = qs('#cpw-error', body); errBox.hidden = true;
            const oldPw = qs('#cpw-old', body).value;
            const newPw = qs('#cpw-new', body).value;
            const newPw2 = qs('#cpw-new2', body).value;
            const fail = (m, sel) => { errBox.textContent = m; errBox.hidden = false; const n = qs(sel, body); if (n) n.focus(); return false; };
            if (!oldPw) return fail('请输入原密码', '#cpw-old');
            if (newPw.length < 8 || newPw.length > 128) return fail('新密码长度需为 8-128 位', '#cpw-new');
            if (!/[A-Za-z]/.test(newPw) || !/\d/.test(newPw)) return fail('新密码需同时包含字母和数字', '#cpw-new');
            if (newPw !== newPw2) return fail('两次输入的新密码不一致', '#cpw-new2');
            if (newPw === oldPw) return fail('新密码不能与原密码相同', '#cpw-new');
            try {
              await rawApi('POST', '/api/merchant-auth/change-password', { old_password: oldPw, new_password: newPw });
              toast('密码已修改，请妥善保管', 'ok');
              return true;
            } catch (err) {
              if (err.status === 401) { handleUnauthorized(); return false; }
              errBox.textContent = err.message || '修改失败';
              errBox.hidden = false;
              return false;
            }
          },
        },
      ],
    });

    const fileInput = qs('#avatar-file', body);
    const btnPick = qs('#avatar-pick', body);
    const btnClear = qs('#avatar-clear', body);
    const avatarErr = qs('#avatar-error', body);
    const failAvatar = (msg) => { avatarErr.textContent = msg; avatarErr.hidden = false; };
    btnPick.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      avatarErr.hidden = true;
      if (file.size > 8 * 1024 * 1024) return failAvatar('图片不能超过 8MB');
      setBusy(btnPick, true, '处理中…');
      try {
        const data = await readAvatarFile(file);
        await saveAvatar(data);
        toast('头像已更新', 'ok');
      } catch (err) {
        if (err && err.status === 401) return;
        failAvatar((err && err.message) || '头像保存失败');
      } finally {
        setBusy(btnPick, false);
      }
    });
    btnClear.addEventListener('click', async () => {
      avatarErr.hidden = true;
      setBusy(btnClear, true, '处理中…');
      try {
        await saveAvatar('');
        toast('已恢复默认头像', 'ok');
      } catch (err) {
        if (err && err.status === 401) return;
        failAvatar((err && err.message) || '操作失败');
      } finally {
        setBusy(btnClear, false);
      }
    });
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
    if (path === '/events') return { name: 'events' };
    if (path === '/events/new') return { name: 'event-new' };
    const m = path.match(/^\/events\/(\d+)$/);
    if (m) return { name: 'event-detail', id: Number(m[1]) };
    return { name: 'notfound' };
  }

  function setPageTitle(title) {
    qs('#page-title').textContent = title || '工作台';
    document.title = (title ? title + ' · ' : '') + '活动后台 · 抽奖活动';
  }

  function setNavOpen(open) {
    const app = qs('#app-view');
    if (!app) return;
    const on = !!open;
    app.classList.toggle('nav-open', on);
    const toggle = qs('#btn-nav-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', on ? 'true' : 'false');
    document.body.classList.toggle('nav-lock', on);
  }

  function setNav(route) {
    let active = 'overview';
    if (route.name === 'events' || route.name === 'event-detail') active = 'events';
    if (route.name === 'event-new') active = 'new';
    qsa('.ms-nav a').forEach((a) => {
      const on = a.dataset.nav === active;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }

  async function render() {
    if (!S.me) return;
    setNavOpen(false);
    resetPage();
    const seq = ++S.seq;
    const route = parseRoute();
    const m = matchRoute(route.path);
    setNav(m);
    const view = qs('#view');
    view.innerHTML = '<div class="loading-box"><span class="spinner spinner-lg"></span><span>加载中…</span></div>';
    try {
      if (m.name === 'overview') await renderOverview(view, seq);
      else if (m.name === 'events') await renderEvents(view, seq);
      else if (m.name === 'event-new') await renderEventNew(view, seq);
      else if (m.name === 'event-detail') await renderEventDetail(view, seq, m.id, route.q);
      else {
        setPageTitle('页面不存在');
        view.innerHTML = '';
        view.appendChild(el('div', { class: 'card' }, el('div', { class: 'empty' },
          el('span', { class: 'empty-icon', html: icon('search', 18) }),
          el('div', { class: 'mb-16' }, '你访问的页面不存在或已被移动。'),
          el('a', { class: 'btn btn-primary', href: '#/' }, '返回工作台')
        )));
      }
    } catch (err) {
      if (seq !== S.seq) return;
      if (err && err.status === 401) return; // 已跳转登录页
      view.innerHTML = '';
      const is404 = err && err.status === 404;
      setPageTitle(is404 ? '活动不存在' : '加载失败');
      view.appendChild(el('div', { class: 'card' }, el('div', { class: 'empty' },
        el('span', { class: 'empty-icon', html: icon(is404 ? 'search' : 'alert', 18) }),
        el('div', { class: 'mb-16' }, is404 ? '该活动不存在，或不属于当前登录账号。' : ((err && err.message) || '网络异常，请稍后重试')),
        el('div', { class: 'row', style: { justifyContent: 'center' } },
          el('a', { class: 'btn btn-ghost', href: '#/events' }, '返回活动列表'),
          el('button', { class: 'btn btn-primary', type: 'button', onclick: () => render() }, '重试')
        )
      )));
    }
  }

  // ---------- 通用小部件 ----------
  function greeting() {
    const h = new Date().getHours();
    if (h < 5) return '夜深了';
    if (h < 9) return '早上好';
    if (h < 12) return '上午好';
    if (h < 14) return '中午好';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  function siteBase() {
    const u = S.me && S.me.site && S.me.site.site_url ? String(S.me.site.site_url).trim().replace(/\/+$/, '') : '';
    return u || location.origin;
  }

  function shareMessage(ev, joinUrl) {
    const lead = ev.status === 'running' ? '开始啦！' : ev.status === 'ended' ? '已结束' : '即将开始！';
    const lines = [`${ev.title} ${lead}`];
    if (ev.subtitle) lines.push(ev.subtitle);
    lines.push(`活动码：${ev.code}（${ev.type_label}）`);
    lines.push(`点击进入参与：${joinUrl}`);
    return lines.join('\n');
  }

  function rangeText(ev) {
    if (ev.start_at && ev.end_at) return `${fmtShort(ev.start_at)} ~ ${fmtShort(ev.end_at)}`;
    if (ev.start_at) return `${fmtShort(ev.start_at)} 开始`;
    if (ev.end_at) return `${fmtShort(ev.end_at)} 截止`;
    return '长期有效';
  }

  function emptyBox(ico, title, desc, action) {
    return el('div', { class: 'card' }, el('div', { class: 'empty' },
      el('span', { class: 'empty-icon', html: icon(ico || 'info', 18) }),
      el('div', { class: 'empty-title' }, title),
      el('div', { class: 'mb-16' }, desc),
      action || null
    ));
  }

  // 工作台无活动时的轻量新手引导：把「创建活动、配奖品、开始并分享」串成可照着做的顺序
  function merchantOnboardCard() {
    const steps = [
      ['创建活动', '点击「创建活动」，填写活动名称，选择玩法、参与方式和活动时间。'],
      ['配置奖品', '创建后会自动进入奖品设置，添加奖品名称、库存与中奖概率。'],
      ['开始并分享', '开始活动后，在活动详情复制参与链接或二维码发给参与者。'],
    ];
    return el('div', { class: 'card ms-onboard' },
      el('div', { class: 'ms-onboard-head' },
        el('div', {},
          el('div', { class: 'card-title' }, '三步创建你的第一场活动'),
          el('div', { class: 'card-sub' }, '按顺序操作，几分钟就能开始抽奖。')
        ),
        el('span', { class: 'badge badge-theme' }, '新手引导')
      ),
      el('ol', { class: 'ms-onboard-steps' },
        steps.map(([title, desc], i) => el('li', { class: 'ms-onboard-step' },
          el('span', { class: 'ms-onboard-mark', 'aria-hidden': 'true' }, String(i + 1)),
          el('div', { class: 'ms-onboard-text' },
            el('div', { class: 'ms-onboard-title' }, title),
            el('p', { class: 'ms-onboard-desc' }, desc)
          )
        ))
      ),
      el('div', { class: 'ms-onboard-foot' },
        el('a', { class: 'btn btn-primary', href: '#/events/new', html: icon('plus', 14) + '创建第一个活动' })
      )
    );
  }

  function errorBox(message, retry) {
    return el('div', { class: 'card' }, el('div', { class: 'empty' },
      el('span', { class: 'empty-icon', html: icon('alert', 18) }),
      el('div', { class: 'empty-title' }, '加载失败'),
      el('div', { class: 'mb-16' }, message || '请稍后重试'),
      el('button', { class: 'btn btn-primary', type: 'button', onclick: () => { if (typeof retry === 'function') retry(); } }, '重试')
    ));
  }

  function copyField(text, opts) {
    const o = opts || {};
    const wrap = el('div', { class: 'copy-field' + (o.multiline ? ' copy-msg' : '') });
    wrap.appendChild(el('span', {}, text));
    wrap.appendChild(el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button',
      onclick: () => copyWithToast(text, o.copied || '已复制'),
    }, '复制'));
    if (o.open) {
      wrap.appendChild(el('a', { class: 'btn btn-ghost btn-sm', href: text, target: '_blank', rel: 'noopener' }, o.openLabel || '打开'));
    }
    return wrap;
  }

  // ---------- 工作台 ----------
  async function renderOverview(view, seq) {
    const data = await api('GET', '/api/merchant/overview');
    if (seq !== S.seq) return;
    if (data.merchant) { S.me.merchant = data.merchant; updateSideUser(); }
    setPageTitle('工作台');
    const stats = data.stats || {};
    const events = data.recent_events || [];
    const name = S.me.merchant.display_name || S.me.merchant.username;

    view.innerHTML = '';
    // 顶部概览
    view.appendChild(el('div', { class: 'ms-hero' },
      el('div', {},
        el('h2', {}, `${greeting()}，${name}`),
        el('p', {}, stats.running > 0
          ? `当前有 ${stats.running} 个活动正在进行中${stats.unshipped > 0 ? `，${stats.unshipped} 位中奖者等待发放。` : '，暂无待发放记录。'}`
          : '当前没有进行中的活动，可创建新活动或查看历史活动。')
      ),
      el('div', { class: 'ms-hero-actions' },
        el('a', { class: 'btn btn-primary', href: '#/events/new', html: icon('plus', 14) + '创建活动' }),
        el('a', { class: 'btn btn-ghost', href: '#/events', html: icon('calendar', 14) + '我的活动' })
      )
    ));

    // 数据卡片
    const statItems = [
      { label: '活动总数', num: stats.events, ico: 'calendar', sub: '全部已创建活动', cls: '' },
      { label: '进行中', num: stats.running, ico: 'play', sub: '正在接受参与', cls: 'ok' },
      { label: '参与人次', num: stats.participants, ico: 'users', sub: '所有活动参与记录', cls: '' },
      { label: '中奖人数', num: stats.winners, ico: 'trophy', sub: '所有活动中奖记录', cls: 'accent' },
      { label: '已填快递地址', num: stats.addresses, ico: 'pin', sub: '选择快递且已填地址', cls: '' },
      { label: '待发放', num: stats.unshipped, ico: 'truck', sub: stats.unshipped > 0 ? '待发货或待线下发放' : '暂无待发放', cls: stats.unshipped > 0 ? 'warn' : '' },
    ];
    const grid = el('div', { class: 'stat-grid' });
    statItems.forEach((it) => {
      grid.appendChild(el('div', { class: 'stat-card ' + it.cls },
        el('div', { class: 'stat-card-top' },
          el('span', { class: 'stat-label' }, it.label),
          el('span', { class: 'stat-ico', html: icon(it.ico, 16) })
        ),
        el('div', { class: 'stat-num' }, String(it.num || 0)),
        el('div', { class: 'stat-sub' }, it.sub)
      ));
    });
    view.appendChild(grid);

    // 最近活动
    view.appendChild(el('div', { class: 'sec-bar' },
      el('h3', {}, '最近活动'),
      events.length ? el('a', { href: '#/events' }, '全部活动') : null
    ));
    if (!events.length) {
      view.appendChild(merchantOnboardCard());
    } else {
      const evGrid = el('div', { class: 'ev-grid' });
      events.forEach((ev) => evGrid.appendChild(makeEventCard(ev)));
      view.appendChild(evGrid);
    }
  }

  // ---------- 活动卡片 ----------
  function openScreen(ev) {
    const url = `${siteBase()}/screen/${ev.code}?key=${encodeURIComponent(ev.screen_key)}`;
    window.open(url, '_blank', 'noopener');
  }

  function makeEventCard(ev) {
    const card = el('div', { class: 'ev-card', 'data-theme': ev.theme || 'red', role: 'link', tabindex: '0', 'aria-label': `${ev.title}，${eventState(ev).label}` });
    const openDetail = () => { location.hash = `#/events/${ev.id}`; };
    card.addEventListener('click', (e) => { if (e.target.closest('button, a')) return; openDetail(); });
    card.addEventListener('keydown', (e) => { if (e.target === card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDetail(); } });

    card.appendChild(el('div', { class: 'ev-card-top' },
      el('div', { class: 'ev-ico', html: typeIcon(ev.type, 18) }),
      el('div', { class: 'grow' },
        el('div', { class: 'ev-title' }, ev.title),
        el('div', { class: 'ev-sub' }, ev.subtitle || ev.type_label)
      ),
      el('span', { class: 'badge ' + eventState(ev).badge }, eventState(ev).label)
    ));

    const meta = el('div', { class: 'ev-meta' });
    meta.appendChild(el('span', { class: 'chip' }, ev.type_label));
    meta.appendChild(el('span', { class: 'chip' }, ev.join_mode_label));
    meta.appendChild(el('span', { class: 'chip' }, ev.delivery_mode_label || DELIVERY_MODE_LABELS[ev.delivery_mode] || ''));
    if (ev.type === 'countdown' && ev.draw_at) {
      meta.appendChild(el('span', { class: 'chip' }, `${ev.countdown_settled ? '已开奖 ' : '开奖 '}${fmtShort(ev.draw_at)}`));
    }
    meta.appendChild(el('span', { class: 'chip' }, rangeText(ev)));
    card.appendChild(meta);

    const st = ev.stats || {};
    card.appendChild(el('div', { class: 'ev-stats' },
      el('span', {}, '参与 ', el('b', {}, String(st.participants || 0))),
      el('span', {}, '中奖 ', el('b', {}, String(st.winners || 0))),
      el('span', {}, '预录名单 ', el('b', {}, String(st.prelist || 0))),
      st.unshipped > 0 ? el('span', {}, '待发放 ', el('b', {}, String(st.unshipped || 0))) : null
    ));

    const joinUrl = `${siteBase()}/j/${ev.code}`;
    const foot = el('div', { class: 'ev-foot' });
    const btns = el('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } });
    btns.appendChild(el('button', {
      class: 'btn btn-ghost', type: 'button', title: '复制参与链接', html: icon('link', 13) + '复制链接',
      onclick: (e) => { e.stopPropagation(); copyWithToast(joinUrl, '参与链接已复制'); },
    }));
    if (eventState(ev).key === 'running') {
      btns.appendChild(el('button', {
        class: 'btn btn-soft', type: 'button', title: '打开大屏', html: icon('screen', 13) + '大屏',
        onclick: (e) => { e.stopPropagation(); openScreen(ev); },
      }));
    }
    foot.append(btns, el('span', { class: 'ev-foot-go' }, '管理'));
    card.appendChild(foot);
    return card;
  }

  // ---------- 活动列表 ----------
  async function renderEvents(view, seq) {
    const data = await api('GET', '/api/merchant/events');
    if (seq !== S.seq) return;
    setPageTitle('我的活动');
    const events = data.events || [];
    view.innerHTML = '';
    view.appendChild(el('div', { class: 'page-head' },
      el('div', {},
        el('p', {}, `共 ${events.length} 个活动${events.length ? '，点击活动卡片进入管理' : ''}`)
      ),
      el('a', { class: 'btn btn-primary', href: '#/events/new', html: icon('plus', 14) + '创建活动' })
    ));
    if (!events.length) {
      view.appendChild(emptyBox('calendar', '还没有活动', '创建第一个抽奖活动，配置奖品后即可分享参与链接。',
        el('a', { class: 'btn btn-primary', href: '#/events/new', html: icon('plus', 14) + '创建第一个活动' })));
      return;
    }
    const grid = el('div', { class: 'ev-grid' });
    events.forEach((ev) => grid.appendChild(makeEventCard(ev)));
    view.appendChild(grid);
  }

  // ---------- 活动表单（新建 / 设置复用） ----------
  function buildEventForm(opts) {
    const ev = opts.event || null;
    const isEdit = !!ev;
    const participantCount = Number(opts.participantCount || 0);
    const settled = !!(ev && ev.type === 'countdown' && ev.countdown_settled);
    const lockedType = isEdit && (participantCount > 0 || settled);
    const dt = datetimeInputBounds();
    const dtRange = `可选范围 ${dt.minText} 至 ${dt.maxText}`;

    const form = el('form', { class: 'event-form', novalidate: true, autocomplete: 'off' });

    const typeCards = ['wheel', 'scratch', 'shake', 'countdown'].map((t) => {
      const checked = ev && ev.type ? ev.type === t : t === 'wheel';
      const disabled = lockedType && !checked;
      return `<label class="type-opt">
        <input type="radio" name="type" value="${t}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}>
        <span class="type-card">
          <span class="t-ico">${typeIcon(t, 20)}</span>
          <span class="t-name">${esc(TYPE_LABELS[t])}</span>
          <span class="t-desc">${esc(TYPE_DESCS[t])}</span>
        </span>
      </label>`;
    }).join('');

    const modeList = [
      { v: 'open', t: '游客自助加入', d: '任何人扫码或打开链接，填写姓名手机号即可加入' },
      { v: 'list', t: '仅预录名单', d: '只有提前导入名单里的姓名 + 手机号才能加入' },
      { v: 'both', t: '名单 + 游客', d: '名单内成员可直接加入，也允许游客自助加入' },
    ];
    const modeCards = modeList.map((m) => {
      const checked = ev && ev.join_mode ? ev.join_mode === m.v : m.v === 'open';
      return `<label class="mode-opt">
        <input type="radio" name="join_mode" value="${m.v}"${checked ? ' checked' : ''}>
        <span class="mode-card"><span class="m-name">${esc(m.t)}</span><span class="m-desc">${esc(m.d)}</span></span>
      </label>`;
    }).join('');

    const curTheme = ev && THEMES.includes(ev.theme) ? ev.theme : 'red';
    const themeOpts = THEMES.map((t) => `<label class="theme-opt">
        <input type="radio" name="theme" value="${t}"${t === curTheme ? ' checked' : ''}>
        <span class="theme-swatch"><span class="sw-dot" style="background:${THEME_COLORS[t].main}"></span>${esc(THEME_LABELS[t])}</span>
      </label>`).join('');

    const smsDisabled = !opts.smsReady;
    const smsChecked = !!(ev && ev.require_sms) && !smsDisabled;
    const curDelivery = ev && DELIVERY_MODE_LABELS[ev.delivery_mode] ? ev.delivery_mode : 'express';
    const dmCards = ['express', 'onsite', 'both'].map((m) => {
      const checked = curDelivery === m;
      return `<label class="mode-opt dm-opt">
        <input type="radio" name="delivery_mode" value="${m}"${checked ? ' checked' : ''}>
        <span class="mode-card"><span class="m-name">${esc(DELIVERY_MODE_LABELS[m])}</span><span class="m-desc">${esc(DELIVERY_MODE_DESCS[m])}</span></span>
      </label>`;
    }).join('');
    const isCountdown = !isEdit || ev.type === 'countdown';
    const canFixPrize = !!(S.me && S.me.merchant && S.me.merchant.can_fix_prize);

    form.innerHTML = `
      <div class="form-error" id="ev-form-error" hidden></div>
      <div class="card form-card">
        <div class="form-sec-title">基本信息</div>
        <div class="field">
          <label class="label" for="ev-title">活动名称<span class="req">*</span></label>
          <input class="input" id="ev-title" name="title" maxlength="40" placeholder="例如：2026 年会抽奖" value="${esc(ev ? ev.title : '')}" required>
          <div class="hint">显示在参与页面顶部和大屏上，最多 40 字。</div>
        </div>
        <div class="field">
          <label class="label" for="ev-subtitle">副标题</label>
          <input class="input" id="ev-subtitle" name="subtitle" maxlength="80" placeholder="例如：感谢一路同行，好运等你来拿" value="${esc(ev ? ev.subtitle || '' : '')}">
        </div>
        <div class="form-grid">
          <div class="field">
            <label class="label" for="ev-desc">活动介绍</label>
            <textarea class="textarea" id="ev-desc" name="description" maxlength="2000" placeholder="向参与者介绍活动背景、奖品等信息（可选）">${esc(ev ? ev.description || '' : '')}</textarea>
          </div>
          <div class="field">
            <label class="label" for="ev-rules">活动规则</label>
            <textarea class="textarea" id="ev-rules" name="rules_text" maxlength="2000" placeholder="例如：每人一次抽奖机会，中奖后请按结果页提示领取奖品。">${esc(ev ? ev.rules_text || '' : '')}</textarea>
          </div>
        </div>
      </div>

      <div class="card form-card">
        <div class="form-sec-title">玩法与参与方式</div>
        <div class="field">
          <span class="label">活动类型<span class="req">*</span></span>
          <div class="type-grid" role="radiogroup" aria-label="活动类型">${typeCards}</div>
          ${lockedType
            ? '<div class="hint warn">该活动已有参与者或已开奖，不能更换活动类型。</div>'
            : '<div class="hint">倒计时开奖会在设定的时间自动为所有参与者统一开奖；其余类型由参与者现场点击 / 刮开 / 摇动实时抽奖。</div>'}
        </div>
        <div class="field">
          <span class="label">参与方式<span class="req">*</span></span>
          <div class="mode-grid" role="radiogroup" aria-label="参与方式">${modeCards}</div>
        </div>
        <div class="field">
          <span class="label">主题配色</span>
          <div class="theme-grid" role="radiogroup" aria-label="主题配色">${themeOpts}</div>
        </div>
      </div>

      <div class="card form-card">
        <div class="form-sec-title">时间与选项</div>
        <div class="form-grid">
          <div class="field">
            <label class="label" for="ev-start">开始时间</label>
            ${dateTimeField({ id: 'ev-start', name: 'start_at', value: ev && ev.start_at ? toLocalInput(ev.start_at) : '' })}
            <div class="hint">留空表示开始后即可参与。${dtRange}。</div>
          </div>
          <div class="field">
            <label class="label" for="ev-end">结束时间</label>
            ${dateTimeField({ id: 'ev-end', name: 'end_at', value: ev && ev.end_at ? toLocalInput(ev.end_at) : '' })}
            <div class="hint">留空表示长期有效，可随时手动结束。${dtRange}。</div>
          </div>
        </div>
        <div class="field" id="draw-at-field"${isCountdown ? '' : ' hidden'}>
          <label class="label" for="ev-draw">统一开奖时间<span class="req">*</span></label>
          ${dateTimeField({ id: 'ev-draw', name: 'draw_at', value: ev && ev.draw_at ? toLocalInput(ev.draw_at) : '', disabled: settled })}
          <div class="hint">${settled
            ? '活动已开奖，开奖时间不可再修改。'
            : `倒计时结束时，系统会自动为所有已加入的参与者随机开奖；开奖后不再接受新参与者，请确保开奖时间晚于当前时间。${dtRange}。`}</div>
        </div>
        <div class="field">
          <span class="label">中奖发放方式<span class="req">*</span></span>
          <div class="mode-grid" role="radiogroup" aria-label="中奖发放方式">${dmCards}</div>
          <div class="hint">加入活动时只需填写姓名和手机号；中奖后才按这里设置的方式填写收货地址或线下领取。选择“两者均可”时，由中奖者在中奖结果页自行选择。</div>
        </div>
        <div class="field">
          <span class="label">参与选项</span>
          <div class="choice-list">
            <div class="choice-row">
              <label class="switch">
                <input type="checkbox" id="ev-sms"${smsChecked ? ' checked' : ''}${smsDisabled ? ' disabled' : ''}>
                <span class="switch-track"></span>
                <span class="switch-text">需要短信验证码</span>
              </label>
              <div class="hint${smsDisabled ? ' warn' : ''}">${smsDisabled
                ? '尚未配置阿里云短信服务，暂不可开启。可先在总后台的「系统设置」中配置，或直接不开启。'
                : '开启后参与者加入时需填写短信验证码，防止刷奖；测试环境会直接显示验证码。'}</div>
            </div>
            ${canFixPrize ? '<div class="choice-row"><div class="hint">已开通「奖品内定」：活动创建后，在「奖品」页添加或编辑奖品时可填写内定中奖人手机号。</div></div>' : ''}
          </div>
        </div>
      </div>

      <div class="form-actions">
        ${isEdit ? '' : '<a class="btn btn-ghost" href="#/events">取消</a>'}
        <button class="btn btn-primary" type="submit" id="ev-submit">${isEdit ? '保存设置' : '创建活动'}</button>
      </div>
    `;

    const errBox = qs('#ev-form-error', form);
    const showErr = (msg, sel) => {
      errBox.textContent = msg;
      errBox.hidden = false;
      if (sel) { const n = qs(sel, form); if (n) { n.classList.add('is-invalid'); try { n.focus(); } catch (_) {} } }
      try { errBox.scrollIntoView({ block: 'nearest' }); } catch (_) {}
    };
    form.addEventListener('input', (e) => { if (e.target && e.target.classList) e.target.classList.remove('is-invalid'); });
    form.addEventListener('change', (e) => { if (e.target && e.target.classList) e.target.classList.remove('is-invalid'); });

    const drawField = qs('#draw-at-field', form);
    const drawInput = qs('#ev-draw', form);
    const syncDraw = () => {
      const type = form.querySelector('input[name="type"]:checked').value;
      if (!settled) drawField.hidden = type !== 'countdown';
    };
    qsa('input[name="type"]', form).forEach((r) => r.addEventListener('change', syncDraw));
    syncDraw();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.hidden = true;
      const submitBtn = qs('#ev-submit', form);
      if (submitBtn.classList.contains('is-loading')) return;

      const type = form.querySelector('input[name="type"]:checked').value;
      const joinMode = form.querySelector('input[name="join_mode"]:checked').value;
      const theme = form.querySelector('input[name="theme"]:checked').value;
      const title = qs('#ev-title', form).value.trim();
      const subtitle = qs('#ev-subtitle', form).value.trim();
      const description = qs('#ev-desc', form).value.trim();
      const rulesText = qs('#ev-rules', form).value.trim();
      const dtVal = (sel) => {
        const n = qs(sel, form);
        return n ? (n.dataset.dtValue || n.value) : '';
      };
      const startVal = dtVal('#ev-start');
      const endVal = dtVal('#ev-end');
      const drawVal = drawInput.disabled ? '' : dtVal('#ev-draw');
      const requireSms = qs('#ev-sms', form).checked;
      const deliveryMode = form.querySelector('input[name="delivery_mode"]:checked').value;

      if (!title) return showErr('请填写活动名称', '#ev-title');
      for (const [val, label, sel] of [[startVal, '开始时间', '#ev-start'], [endVal, '结束时间', '#ev-end'], [drawVal, '开奖时间', '#ev-draw']]) {
        if (val && !validDateTimeInput(val)) return showErr(`${label}超出可选范围（${dtRange.replace('可选范围 ', '')}）`, sel);
      }
      if (type === 'countdown' && !settled && !drawVal) return showErr('请设置倒计时开奖的统一开奖时间', '#ev-draw');
      if (startVal && endVal && new Date(endVal).getTime() <= new Date(startVal).getTime()) return showErr('结束时间必须晚于开始时间', '#ev-end');
      if (type === 'countdown' && endVal && drawVal && new Date(endVal).getTime() < new Date(drawVal).getTime()) return showErr('结束时间不能早于开奖时间', '#ev-end');
      if (type === 'countdown' && !settled && drawVal && new Date(drawVal).getTime() <= Date.now()) {
        return showErr('开奖时间需要晚于当前时间，否则加入后立即开奖', '#ev-draw');
      }
      if (requireSms && smsDisabled) return showErr('尚未配置阿里云短信服务，无法开启短信验证码');

      const payload = {
        title, subtitle, description, rules_text: rulesText,
        type, join_mode: joinMode, theme,
        start_at: startVal ? fromLocalInput(startVal) : '',
        end_at: endVal ? fromLocalInput(endVal) : '',
        draw_at: type === 'countdown'
          ? (settled ? (ev && ev.draw_at ? ev.draw_at : '') : (drawVal ? fromLocalInput(drawVal) : ''))
          : '',
        require_sms: requireSms,
        delivery_mode: deliveryMode,
      };

      setBusy(submitBtn, true, isEdit ? '保存中…' : '创建中…');
      try {
        const res = isEdit
          ? await api('PUT', `/api/merchant/events/${ev.id}`, payload)
          : await api('POST', '/api/merchant/events', payload);
        setBusy(submitBtn, false);
        if (typeof opts.onSaved === 'function') opts.onSaved(res.event || null);
      } catch (err) {
        setBusy(submitBtn, false);
        if (err && err.status === 401) return;
        showErr((err && err.message) || '保存失败，请稍后重试');
      }
    });

    return form;
  }

  // ---------- 新建活动 ----------
  async function renderEventNew(view, seq) {
    setPageTitle('创建活动');
    const smsReady = !!(S.me.site && S.me.site.sms_ready);
    view.innerHTML = '';
    view.appendChild(el('div', { class: 'page-head' },
      el('div', {},
        el('p', {}, '填写活动信息并创建，配置奖品，开始活动，然后分享参与链接或二维码。')
      ),
      el('a', { class: 'btn btn-ghost', href: '#/events', html: icon('arrowLeft', 14) + '返回列表' })
    ));
    const form = buildEventForm({
      smsReady,
      onSaved: (created) => {
        toast('活动已创建，接下来配置奖品吧', 'ok');
        if (created && created.id) location.hash = `#/events/${created.id}?tab=prizes`;
        else { location.hash = '#/events'; }
      },
    });
    view.appendChild(form);
  }

  // ---------- 活动详情 ----------
  async function renderEventDetail(view, seq, id, q) {
    const data = await api('GET', `/api/merchant/events/${id}`);
    if (seq !== S.seq) return;
    const ev = data.event;
    setPageTitle('活动详情');

    view.innerHTML = '';
    const head = el('div', { class: 'detail-head' });
    const left = el('div', { class: 'grow' },
      el('a', { class: 'back-link', href: '#/events', html: icon('arrowLeft', 13) + '全部活动' }),
      el('div', { class: 'detail-title' },
        el('span', { class: 'ev-ico ev-ico-lg', 'data-theme': ev.theme || 'red', html: typeIcon(ev.type, 18) }),
        el('span', {}, ev.title),
        el('span', { class: 'badge ' + eventState(ev).badge }, eventState(ev).label)
      ),
      el('div', { class: 'detail-sub' },
        el('span', {}, `${ev.type_label} · ${ev.join_mode_label} · 活动码 `),
        el('span', { class: 'code-pill' }, ev.code)
      )
    );
    const actions = el('div', { class: 'row row-wrap' });
    if (ev.status === 'running') {
      actions.appendChild(el('button', {
        class: 'btn btn-danger btn-sm', type: 'button', html: icon('stop', 13) + '结束活动',
        onclick: (e) => setEventStatus(ev, 'ended', e.currentTarget),
      }));
    } else if (!(ev.type === 'countdown' && ev.countdown_settled)) {
      actions.appendChild(el('button', {
        class: 'btn btn-primary btn-sm', type: 'button',
        html: icon('play', 13) + (ev.status === 'draft' ? '开始活动' : '重新开始'),
        onclick: (e) => setEventStatus(ev, 'running', e.currentTarget),
      }));
    }
    actions.appendChild(el('a', { class: 'btn btn-ghost btn-sm', href: `#/events/${ev.id}?tab=settings`, html: icon('edit', 13) + '编辑' }));
    head.append(left, actions);
    view.appendChild(head);

    // 标签栏
    const TABS = [
      { key: 'overview', label: '概览' },
      { key: 'prizes', label: '奖品', count: (data.prizes || []).length },
      { key: 'prelist', label: '预录名单', count: ev.stats.prelist },
      { key: 'results', label: '参与结果', count: ev.stats.participants },
      { key: 'winners', label: '中奖与发货', count: ev.stats.winners },
      { key: 'settings', label: '设置' },
    ];
    const initialTab = ['overview', 'prizes', 'prelist', 'results', 'winners', 'settings'].includes(q.tab) ? q.tab : 'overview';
    const tabBar = el('div', { class: 'tabs ms-tabs', role: 'tablist', 'aria-label': '活动管理标签' });
    const tabBtns = {};
    TABS.forEach((t) => {
      const b = el('button', { class: 'tab', type: 'button', role: 'tab', 'data-tab': t.key, 'aria-selected': 'false' },
        t.label,
        t.count !== undefined ? el('span', { class: 'tab-count', 'data-count': t.key }, String(t.count)) : null
      );
      b.addEventListener('click', () => openTab(t.key, true, null));
      tabBtns[t.key] = b;
      tabBar.appendChild(b);
    });
    view.appendChild(tabBar);
    const tabView = el('div', { class: 'tab-view' });
    view.appendChild(tabView);

    function setCount(key, n) {
      const node = tabBar.querySelector(`[data-count="${key}"]`);
      if (node) node.textContent = String(n);
    }
    function setCounts(obj) {
      if (!obj) return;
      Object.keys(obj).forEach((k) => { if (obj[k] !== undefined && obj[k] !== null) setCount(k, obj[k]); });
    }

    let tabSeq = 0;
    let currentName = initialTab;

    async function openTab(name, updateHash, flash) {
      currentName = name;
      // 切换标签时清理上一个标签页的定时器
      S.timers.forEach((t) => clearInterval(t));
      S.timers = [];
      Object.keys(tabBtns).forEach((k) => {
        const on = k === name;
        tabBtns[k].classList.toggle('active', on);
        tabBtns[k].setAttribute('aria-selected', on ? 'true' : 'false');
      });
      // 窄屏标签栏可横向滑动：切换或深链进入时把激活标签滚入可视区域
      if (tabBtns[name] && tabBar.scrollWidth > tabBar.clientWidth) {
        const br = tabBtns[name].getBoundingClientRect();
        const tr = tabBar.getBoundingClientRect();
        if (br.left < tr.left) tabBar.scrollLeft -= (tr.left - br.left) + 8;
        else if (br.right > tr.right) tabBar.scrollLeft += (br.right - tr.right) + 8;
      }
      if (updateHash) {
        const h = `#/events/${ev.id}${name === 'overview' ? '' : '?tab=' + name}`;
        if (location.hash !== h) history.replaceState(null, '', h);
      }
      tabView.innerHTML = '<div class="loading-box"><span class="spinner spinner-lg"></span><span>加载中…</span></div>';
      const my = ++tabSeq;
      const ctx = {
        flash: flash || null,
        reload: (fl) => openTab(name, false, fl || null),
        goTab: (t) => openTab(t, true, null),
        setCounts,
      };
      try {
        let res;
        if (name === 'overview') res = buildOverviewTab(ev, data, ctx);
        else if (name === 'prizes') res = await buildPrizesTab(ev, ctx);
        else if (name === 'prelist') res = await buildPrelistTab(ev, ctx);
        else if (name === 'results') res = await buildResultsTab(ev, ctx);
        else if (name === 'winners') res = await buildWinnersTab(ev, ctx);
        else res = await buildSettingsTab(ev, ctx);
        if (my !== tabSeq || seq !== S.seq) return;
        const node = res && res.node ? res.node : res;
        if (res && res.counts) setCounts(res.counts);
        tabView.innerHTML = '';
        tabView.appendChild(node);
      } catch (err) {
        if (my !== tabSeq || seq !== S.seq) return;
        if (err && err.status === 401) return;
        const is404 = err && err.status === 404;
        tabView.innerHTML = '';
        tabView.appendChild(el('div', { class: 'card' }, el('div', { class: 'empty' },
          el('span', { class: 'empty-icon', html: icon(is404 ? 'search' : 'alert', 18) }),
          el('div', { class: 'empty-title' }, is404 ? '活动不存在' : '加载失败'),
          el('div', { class: 'mb-16' }, (err && err.message) || '请稍后重试'),
          el('button', { class: 'btn btn-primary', type: 'button', onclick: () => openTab(currentName, false, null) }, '重试')
        )));
      }
    }

    await openTab(initialTab, false, null);
  }

  async function setEventStatus(ev, status, btn) {
    if (status === 'ended') {
      const ok = await confirmDialog({
        title: '结束活动',
        message: `确定要结束「${ev.title}」吗？\n结束后参与者将无法继续加入或抽奖，已产生的结果不受影响。`,
        okText: '结束活动', danger: true,
      });
      if (!ok) return;
    }
    setBusy(btn, true, status === 'running' ? '开始中…' : '结束中…');
    try {
      await api('POST', `/api/merchant/events/${ev.id}/status`, { status });
      toast(status === 'running' ? '活动已开始' : '活动已结束', 'ok');
      render();
    } catch (err) {
      setBusy(btn, false);
      if (err && err.status !== 401) toast((err && err.message) || '操作失败', 'err');
    }
  }

  function downloadQrSvg(ev, joinUrl) {
    const svg = qrSvg(joinUrl);
    if (!svg) { toast('二维码生成失败，请刷新页面重试', 'err'); return; }
    try {
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `抽奖活动-${ev.code}-二维码.svg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      toast('二维码已开始下载（SVG，可无损放大印刷）', 'ok');
    } catch (_) {
      toast('下载失败，请使用浏览器另存为', 'err');
    }
  }

  // ---------- 概览标签 ----------
  function buildOverviewTab(ev, data, ctx) {
    const root = el('div', { class: 'tab-stack' });
    const base = siteBase();
    const joinUrl = `${base}/j/${ev.code}`;
    const screenUrl = `${base}/screen/${ev.code}?key=${encodeURIComponent(ev.screen_key)}`;
    const msg = shareMessage(ev, joinUrl);

    // 分享卡
    const share = el('div', { class: 'card share-card' });
    const main = el('div', { class: 'share-main' });
    main.appendChild(el('div', { class: 'sec-heading' }, '分享与推广'));
    main.appendChild(el('div', { class: 'share-label' }, '参与链接（发给参与者，手机扫码或直接打开）'));
    main.appendChild(copyField(joinUrl, { open: true, openLabel: '打开', copied: '参与链接已复制' }));
    main.appendChild(el('div', { class: 'share-label' }, '邀请文案（可直接粘贴到微信群或朋友圈）'));
    main.appendChild(copyField(msg, { multiline: true, copied: '邀请文案已复制' }));
    main.appendChild(el('div', { class: 'share-label' }, '大屏链接（含密钥，请勿公开分享，用于投影展示实时结果）'));
    main.appendChild(copyField(screenUrl, { open: true, openLabel: '打开大屏', copied: '大屏链接已复制' }));
    main.appendChild(el('div', { class: 'row row-wrap mt-8' },
      el('button', {
        class: 'btn btn-soft btn-sm', type: 'button',
        onclick: () => copyWithToast(ev.code, '活动码已复制'),
      }, `复制活动码 ${ev.code}`),
      el('span', { class: 'hint' }, `扫码或打开链接后会自动带上活动码 ${ev.code}，参与者无需手动输入。`)
    ));

    const qrWrap = el('div', { class: 'share-qr' });
    const qrBox = el('div', { class: 'qr-box' });
    const svg = qrSvg(joinUrl);
    if (svg) qrBox.innerHTML = svg;
    else qrBox.appendChild(el('span', { class: 'muted small' }, '二维码生成失败'));
    qrWrap.append(
      qrBox,
      el('div', { class: 'qr-caption' }, '微信 / 相机扫码参与'),
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => downloadQrSvg(ev, joinUrl), html: icon('download', 13) + '下载二维码' })
    );
    share.append(main, qrWrap);
    root.appendChild(share);

    // 倒计时卡
    if (ev.type === 'countdown') {
      const card = el('div', { class: 'card cd-card' + (ev.countdown_settled ? ' is-settled' : '') });
      const info = el('div', { class: 'cd-info' });
      if (ev.countdown_settled) {
        info.append(
          el('div', { class: 'cd-label' }, '倒计时开奖 · 已开奖'),
          el('div', { class: 'cd-time' }, '已开奖'),
          el('div', { class: 'cd-sub' }, `开奖时间：${fmtDateTime(ev.draw_at)}；已停止接受新参与者，可前往“参与结果”查看开奖名单。`)
        );
      } else if (!ev.draw_at) {
        info.append(
          el('div', { class: 'cd-label' }, '倒计时开奖'),
          el('div', { class: 'cd-time' }, '未设置开奖时间'),
          el('div', { class: 'cd-sub' }, '请前往“设置”填写统一开奖时间。')
        );
      } else if (ev.status !== 'running') {
        info.append(
          el('div', { class: 'cd-label' }, '倒计时开奖 · 开奖时间'),
          el('div', { class: 'cd-time' }, fmtDateTime(ev.draw_at)),
          el('div', { class: 'cd-sub' }, ev.status === 'draft' ? '活动开始后，到点自动为所有已加入的参与者统一开奖。' : '活动已结束，未开奖的参与者不会自动开奖。')
        );
      } else {
        const timeEl = el('div', { class: 'cd-time' }, '—');
        info.append(
          el('div', { class: 'cd-label' }, '距离开奖还有'),
          timeEl,
          el('div', { class: 'cd-sub' }, `开奖时间：${fmtDateTime(ev.draw_at)}（到点系统自动开奖）`)
        );
        const update = () => {
          const left = new Date(ev.draw_at).getTime() - Date.now();
          timeEl.textContent = left > 0 ? U.fmtCountdownLong(left) : '即将开奖，结果马上揭晓…';
        };
        update();
        pageTimer(update, 1000);
      }
      card.append(el('div', { class: 'cd-ico', html: typeIcon('countdown', 18) }), info);
      root.appendChild(card);
    }

    // 数据卡
    const st = ev.stats || {};
    const dataCard = el('div', { class: 'card' });
    dataCard.appendChild(el('div', { class: 'row-between row-wrap mb-12' },
      el('div', { class: 'sec-heading', style: { marginBottom: '0' } }, '活动数据'),
      el('div', { class: 'row row-wrap' },
        el('button', { class: 'btn btn-soft btn-sm', type: 'button', onclick: () => ctx.goTab('winners'), html: icon('truck', 13) + '中奖与发货' }),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => ctx.goTab('results') }, '查看参与结果')
      )
    ));
    const mini = el('div', { class: 'mini-stats' });
    [
      ['参与人数', st.participants, '', 'participants'],
      [ev.type === 'countdown' ? '已开奖人数' : '已抽奖人数', st.drawn, '', 'results'],
      ['中奖人数', st.winners, 'ok', 'winners'],
      ['已填快递地址', st.addresses, '', 'winners'],
      ['线下当面领取', st.onsite, '', 'winners'],
      ['待选领取方式', st.pending_method, st.pending_method > 0 ? 'warn' : '', 'winners'],
      ['待发放', st.unshipped, st.unshipped > 0 ? 'warn' : '', 'winners'],
      ['已发放', st.shipped, '', 'winners'],
      ['预录名单', st.prelist, '', 'prelist'],
    ].forEach(([label, num, cls, go]) => {
      const cell = el('button', { class: 'mini-stat ' + cls, type: 'button', style: { textAlign: 'left', cursor: 'pointer', font: 'inherit' }, title: '点击查看', onclick: () => ctx.goTab(go) },
        el('b', {}, String(num || 0)), el('span', {}, label));
      mini.appendChild(cell);
    });
    dataCard.appendChild(mini);
    root.appendChild(dataCard);

    // 信息卡
    const infoCard = el('div', { class: 'card' });
    infoCard.appendChild(el('div', { class: 'sec-heading mb-12' }, '活动信息'));
    const infoGrid = el('div', { class: 'info-grid' });
    const addInfo = (k, v, mono) => infoGrid.appendChild(el('div', { class: 'info-item' },
      el('div', { class: 'k' }, k),
      el('div', { class: 'v' + (mono ? ' mono' : '') }, v)
    ));
    addInfo('活动类型', ev.type_label);
    addInfo('参与方式', ev.join_mode_label);
    addInfo('短信验证码', ev.require_sms ? '已开启' : '未开启');
    addInfo('中奖发放方式', ev.delivery_mode_label || DELIVERY_MODE_LABELS[ev.delivery_mode] || '快递邮寄');
    if (ev.stats && Number(ev.stats.fixed) > 0) addInfo('内定奖品', `${Number(ev.stats.fixed)} 个`);
    addInfo('开始时间', ev.start_at ? fmtDateTime(ev.start_at) : '未设置（开始后即可参与）');
    addInfo('结束时间', ev.end_at ? fmtDateTime(ev.end_at) : '未设置（长期有效）');
    if (ev.type === 'countdown') addInfo('开奖时间', ev.draw_at ? fmtDateTime(ev.draw_at) : '未设置');
    addInfo('主题配色', THEME_LABELS[ev.theme] || ev.theme || '喜庆红');
    addInfo('活动码', ev.code, true);
    addInfo('创建时间', fmtDateTime(ev.created_at));
    addInfo('最近更新', fmtDateTime(ev.updated_at));
    infoCard.appendChild(infoGrid);
    root.appendChild(infoCard);

    return root;
  }

  // ---------- 奖品标签 ----------
  async function buildPrizesTab(ev, ctx) {
    const d = await api('GET', `/api/merchant/events/${ev.id}`);
    const prizes = d.prizes || [];
    const root = el('div', { class: 'tab-stack' });

    const head = el('div', { class: 'row-between row-wrap' },
      el('div', {},
        el('div', { class: 'sec-heading' }, '奖品设置'),
        el('div', { class: 'hint', style: { maxWidth: '720px' } }, '参与者按权重随机抽取；实物奖品库存抽完即止，“谢谢参与”不消耗库存。权重越高越容易被抽中，修改库存时剩余数量会按差额自动调整。' + (S.me && S.me.merchant && S.me.merchant.can_fix_prize ? ' 已开通奖品内定：可在添加或编辑奖品时为奖品指定内定中奖人手机号，系统会为该手机号预留 1 份库存。' : ''))
      ),
      el('button', {
        class: 'btn btn-primary', type: 'button', html: icon('plus', 14) + '添加奖品',
        onclick: () => openPrizeModal(ev, null, null, () => ctx.reload(null)),
      })
    );
    root.appendChild(head);

    if (!prizes.length) {
      root.appendChild(emptyBox('gift', '还没有配置奖品', '至少添加一个实物或虚拟奖品后才能开始活动；建议同时添加一个“谢谢参与”来控制中奖概率。',
        el('button', {
          class: 'btn btn-primary', type: 'button', html: icon('plus', 14) + '添加第一个奖品',
          onclick: () => openPrizeModal(ev, null, null, () => ctx.reload(null)),
        })));
      return { node: root, counts: { prizes: 0, prelist: d.event.stats.prelist, participants: d.event.stats.participants } };
    }

    const totalWeight = prizes.reduce((a, p) => a + (Number(p.weight) || 0), 0);
    const list = el('div', { class: 'prize-list' });
    prizes.forEach((p) => {
      const item = el('div', { class: 'prize-item' + (p.is_thanks ? ' is-thanks' : '') });
      const nameRow = el('div', { class: 'p-name' },
        el('span', {}, p.name),
        p.is_thanks ? (String(p.name || '').includes('谢谢参与') ? null : el('span', { class: 'badge badge-muted' }, '谢谢参与'))
          : (p.level ? el('span', { class: 'badge badge-gold' }, p.level) : null),
        p.fixed_phone ? el('span', { class: 'badge badge-info' }, p.fixed_claimed ? '内定已中奖' : '内定') : null,
        !p.is_thanks && hasPrizeImage(p) ? el('span', { class: 'badge badge-info' }, '自定义图片') : null
      );
      const meta = el('div', { class: 'p-meta' });
      if (p.is_thanks) {
        meta.appendChild(el('span', {}, '不占库存 · 抽中即未中奖'));
      } else {
        const stock = el('span', {}, '库存 ', el('b', {}, `${p.remaining} / ${p.total}`));
        if (p.remaining <= 0) stock.appendChild(el('span', { class: 'badge badge-danger', style: { marginLeft: '6px' } }, '已抽完'));
        meta.appendChild(stock);
      }
      const pct = totalWeight > 0 ? ((Number(p.weight) || 0) / totalWeight * 100).toFixed(1) : '0.0';
      meta.appendChild(el('span', {}, '权重 ', el('b', {}, String(p.weight)), `（初始概率约 ${pct}%）`));
      if (p.fixed_phone) {
        meta.appendChild(el('span', { class: 'p-fixed' },
          '内定中奖人 ', el('b', {}, (p.fixed_name ? p.fixed_name + ' · ' : '') + p.fixed_phone),
          p.fixed_claimed ? '（已中奖）' : (p.fixed_reserved ? '（已预留 1 份库存）' : '')
        ));
      }
      item.append(
        el('div', { class: 'p-ico', html: prizeMarkup(p, { cls: 'prize-badge' + (p.is_thanks ? '' : ' theme'), thanks: !!p.is_thanks }) }),
        el('div', { class: 'p-main' }, nameRow, p.description ? el('div', { class: 'p-desc' }, p.description) : null, meta),
        el('div', { class: 'p-actions' },
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => openPrizeModal(ev, p, null, () => ctx.reload(null)) }, '编辑'),
          el('button', { class: 'btn btn-danger btn-sm', type: 'button', onclick: () => removePrize(ev, p, () => ctx.reload(null)) }, '删除')
        )
      );
      list.appendChild(item);
    });
    root.appendChild(list);
    root.appendChild(el('div', { class: 'hint' }, `共 ${prizes.length} 个奖品；概率为按当前权重估算的参考值，“谢谢参与”不消耗库存，实际中奖概率会随库存变化。`));
    return { node: root, counts: { prizes: prizes.length, prelist: d.event.stats.prelist, participants: d.event.stats.participants } };
  }

  async function removePrize(ev, p, done) {
    const ok = await confirmDialog({
      title: '删除奖品',
      message: `确定删除奖品「${p.name}」吗？\n已抽中该奖品的记录不受影响；活动至少需要保留一个库存大于 0 的奖品才能开始。`,
      okText: '删除', danger: true,
    });
    if (!ok) return;
    try {
      await api('DELETE', `/api/merchant/prizes/${p.id}`);
      toast('奖品已删除', 'ok');
      if (typeof done === 'function') done();
    } catch (err) {
      if (err && err.status !== 401) toast((err && err.message) || '删除失败', 'err');
    }
  }

  // 将用户选择的图片居中裁切为正方形并缩放为 512×512，再以 JPEG 上传（避免超大原图）
  function cropPrizeImage(file) {
    return new Promise((resolve, reject) => {
      if (!file) return reject(new Error('未选择图片文件'));
      if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type || '')) return reject(new Error('仅支持 PNG / JPG / WebP 格式的图片'));
      if (file.size > 20 * 1024 * 1024) return reject(new Error('原图不能超过 20 MB，请压缩后重试'));
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const size = 512;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
          if (!side) throw new Error('无法读取图片尺寸');
          const sx = ((img.naturalWidth || img.width) - side) / 2;
          const sy = ((img.naturalHeight || img.height) - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          canvas.toBlob((blob) => {
            URL.revokeObjectURL(url);
            if (!blob) { reject(new Error('图片处理失败，请更换图片重试')); return; }
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('读取图片失败，请重试'));
            reader.readAsDataURL(blob);
          }, 'image/jpeg', 0.9);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片无法打开，请确认文件未损坏')); };
      img.src = url;
    });
  }

  function openPrizeModal(ev, prize, defaults, done) {
    const isEdit = !!prize;
    const canFixPrize = !!(S.me && S.me.merchant && S.me.merchant.can_fix_prize);
    const p = prize || Object.assign({
      name: '', level: '', description: '', icon: '', image: '', is_thanks: false, total: 1, weight: 1, remaining: 0,
    }, defaults || {});
    let imageUrl = p.image || '';
    let uploading = false;
    const body = el('div', { class: 'prize-form' });
    // 当前图标：内置图标键、历史单字标识或空（无图标）
    const initIcon = prizeIconInfo(p.icon);
    let iconValue = initIcon.key || initIcon.text || '';
    let selectedKey = initIcon.key || (initIcon.text ? null : '');
    const iconBtnHtml = PRIZE_ICON_OPTIONS.map((o) => {
      const isNone = !o.key;
      const label = isNone ? '无图标' : o.label;
      const on = selectedKey === o.key;
      return `<button type="button" class="icon-btn${isNone ? ' is-none' : ''}${on ? ' active' : ''}" data-icon-key="${esc(o.key)}" aria-label="${esc(label)}" aria-pressed="${on ? 'true' : 'false'}" title="${esc(label)}">${isNone ? icon('imageOff', 19) : icon(o.key, 20)}</button>`;
    }).join('');
    body.innerHTML = `
      <div class="form-error" id="pf-error" hidden></div>
      <div class="field">
        <span class="label">奖品图片（可选）</span>
        <div class="prize-img-row">
          <div class="prize-img-preview" id="pf-img-preview" aria-label="奖品图片预览"></div>
          <div class="prize-img-side">
            <div class="row row-wrap">
              <input type="file" id="pf-img-file" accept="image/png,image/jpeg,image/webp" hidden>
              <button class="btn btn-soft btn-sm" type="button" id="pf-img-pick">${icon('upload', 13)}选择图片</button>
              <button class="btn btn-ghost btn-sm" type="button" id="pf-img-clear">移除图片</button>
            </div>
            <div class="hint">规格：1:1 正方形，建议 512×512 px 以上（上传后自动裁切为 512×512），支持 PNG / JPG / WebP，单张不超过 2 MB；不上传时按下方图标展示，未选择图标时显示占位。</div>
          </div>
        </div>
      </div>
      <div class="field" id="pf-icon-field">
        <div class="label-row">
          <span class="label">奖品图标（未上传图片时显示）</span>
          <span class="hint icon-picked" id="pf-icon-picked" aria-live="polite"></span>
        </div>
        <div class="icon-grid" id="pf-icons" role="group" aria-label="选择奖品图标">${iconBtnHtml}</div>
        <div class="hint">图标用于奖品列表、参与页和大屏；选择“无图标”且未上传图片时显示占位图标，历史单字标识会保留展示。</div>
      </div>
      <div class="form-grid">
        <div class="field">
          <label class="label" for="pf-name">奖品名称<span class="req">*</span></label>
          <input class="input" id="pf-name" maxlength="30" placeholder="例如：iPhone 16" value="${esc(p.name)}">
        </div>
        <div class="field">
          <label class="label" for="pf-level">奖品等级</label>
          <input class="input" id="pf-level" maxlength="20" placeholder="例如：一等奖 / 特等奖" value="${esc(p.level || '')}">
        </div>
      </div>
      <div class="field">
        <label class="label" for="pf-desc">奖品说明</label>
        <input class="input" id="pf-desc" maxlength="100" placeholder="例如：颜色随机，以实物为准" value="${esc(p.description || '')}">
      </div>
      <div class="field">
        <label class="switch">
          <input type="checkbox" id="pf-thanks"${p.is_thanks ? ' checked' : ''}>
          <span class="switch-track"></span>
          <span class="switch-text">这是“谢谢参与”（未中奖）</span>
        </label>
        <div class="hint">开启后不占库存、不影响中奖概率；抽中时统一显示礼物图标，不使用图片和单字标识。</div>
      </div>
      ${canFixPrize ? `<div class="field" id="pf-fixed-field">
        <div class="label-row">
          <span class="label">奖品内定（可选）</span>
          <span class="hint">已开通内定权限</span>
        </div>
        <div class="form-grid">
          <div class="field">
            <label class="label" for="pf-fixed-phone">内定中奖人手机号</label>
            <input class="input" id="pf-fixed-phone" maxlength="11" inputmode="numeric" placeholder="11 位手机号" value="${esc(p.fixed_phone || '')}" autocomplete="off">
          </div>
          <div class="field">
            <label class="label" for="pf-fixed-name">姓名 / 备注</label>
            <input class="input" id="pf-fixed-name" maxlength="20" placeholder="选填，方便核对" value="${esc(p.fixed_name || '')}" autocomplete="off">
          </div>
        </div>
        <div class="hint">填写后，该手机号参与并抽此奖品时必中，系统会为其预留 1 份库存，其他参与者不能抽走预留的这 1 份；同一手机号在一个活动中只能内定一个奖品，且不能是已参与并抽奖的手机号。留空表示不内定。</div>
      </div>` : ''}
      <div class="form-grid">
        <div class="field" id="pf-total-field">
          <label class="label" for="pf-total">奖品总数<span class="req">*</span></label>
          <input class="input" id="pf-total" type="number" min="1" max="1000000" step="1" inputmode="numeric" value="${Number(p.total) > 0 ? Number(p.total) : 1}">
          <div class="hint" id="pf-total-hint">${isEdit && !p.is_thanks
            ? `当前剩余 ${p.remaining} / ${p.total}，修改总数将按差额调整剩余库存。`
            : '库存即最多可中出的数量，抽完即止。'}</div>
        </div>
        <div class="field">
          <label class="label" for="pf-weight">抽取权重<span class="req">*</span></label>
          <input class="input" id="pf-weight" type="number" min="0" max="1000000" step="1" inputmode="numeric" value="${Number(p.weight) || 1}">
          <div class="hint">权重越大越容易抽中（例如权重 1 和 9 的概率约为 1 : 9）。</div>
        </div>
      </div>
    `;

    const q = (sel) => qs(sel, body);
    const errBox = q('#pf-error');
    const iconBtns = qsa('.icon-btn', body);
    const iconPicked = q('#pf-icon-picked');
    const iconField = q('#pf-icon-field');
    const thanksInput = q('#pf-thanks');
    const fixedField = q('#pf-fixed-field');
    const fixedPhoneInput = q('#pf-fixed-phone');
    const fixedNameInput = q('#pf-fixed-name');
    const totalField = q('#pf-total-field');
    const totalInput = q('#pf-total');
    const imgPreview = q('#pf-img-preview');
    const imgFile = q('#pf-img-file');
    const pickBtn = q('#pf-img-pick');
    const clearBtn = q('#pf-img-clear');

    const showErr = (msg) => { errBox.textContent = msg; errBox.hidden = false; };
    const thanksOn = () => thanksInput.checked;

    const syncPicked = () => {
      const info = prizeIconInfo(iconValue);
      if (info.key) iconPicked.textContent = `当前：${info.label}`;
      else if (info.text) iconPicked.textContent = `历史标识「${info.text}」`;
      else iconPicked.textContent = '当前：无图标（显示占位）';
    };
    const markIcon = () => {
      iconBtns.forEach((b) => {
        const on = selectedKey !== null && b.dataset.iconKey === selectedKey;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    };
    iconBtns.forEach((b) => b.addEventListener('click', () => {
      selectedKey = b.dataset.iconKey;
      iconValue = selectedKey;
      markIcon();
      syncPicked();
      renderPreview();
    }));
    syncPicked();

    function renderPreview() {
      // 预览容器直接复用徽标样式与图标，不再嵌套内层徽标
      let cls = 'prize-img-preview';
      let html = '';
      let label = '奖品图片预览';
      if (thanksOn()) {
        cls += ' prize-badge is-thanks-ico';
        html = icon('gift', 44);
        label = '谢谢参与';
      } else if (imageUrl) {
        html = `<img class="pk-img" src="${esc(assetUrl(imageUrl))}" alt="奖品图片预览">`;
      } else {
        const info = prizeIconInfo(iconValue);
        if (info.key) {
          cls += ' prize-badge theme has-ico';
          html = icon(info.key, 48);
          label = `奖品图标：${info.label}`;
        } else if (info.text) {
          cls += ' prize-badge theme';
          html = esc(info.text);
          label = `历史标识「${info.text}」`;
        } else {
          cls += ' prize-badge theme is-empty-ico';
          html = icon('imageOff', 42);
          label = '未选择图标';
        }
      }
      imgPreview.className = cls;
      imgPreview.innerHTML = html;
      imgPreview.setAttribute('aria-label', label);
      if (html.startsWith('<img')) imgPreview.removeAttribute('role');
      else imgPreview.setAttribute('role', 'img');
      clearBtn.disabled = thanksOn() || uploading || !imageUrl;
      pickBtn.disabled = thanksOn() || uploading;
    }

    function syncThanks() {
      const on = thanksOn();
      totalField.hidden = on;
      iconField.hidden = on;
      iconField.classList.toggle('is-disabled', on);
      if (fixedField) {
        fixedField.hidden = on;
        fixedField.classList.toggle('is-disabled', on);
      }
      pickBtn.disabled = on || uploading;
      clearBtn.disabled = on || uploading || !imageUrl;
      renderPreview();
    }
    thanksInput.addEventListener('change', syncThanks);

    pickBtn.addEventListener('click', () => { errBox.hidden = true; imgFile.click(); });
    imgFile.addEventListener('change', async () => {
      const file = imgFile.files && imgFile.files[0];
      imgFile.value = '';
      if (!file || thanksOn()) return;
      errBox.hidden = true;
      uploading = true;
      pickBtn.disabled = true;
      clearBtn.disabled = true;
      pickBtn.textContent = '上传中…';
      try {
        const dataUrl = await cropPrizeImage(file);
        const res = await api('POST', '/api/merchant/prizes/image', { data: dataUrl });
        imageUrl = res.url || '';
        toast('奖品图片已上传', 'ok');
      } catch (err) {
        if (err && err.status === 401) return;
        showErr((err && err.message) || '图片上传失败，请重试');
      } finally {
        uploading = false;
        pickBtn.innerHTML = icon('upload', 13) + '选择图片';
        syncThanks();
      }
    });
    clearBtn.addEventListener('click', () => {
      if (thanksOn()) return;
      imageUrl = '';
      renderPreview();
    });

    syncThanks();

    openModal({
      title: isEdit ? '编辑奖品' : '添加奖品',
      size: 'wide',
      body,
      actions: [
        { text: '取消', kind: 'ghost' },
        {
          text: isEdit ? '保存修改' : '添加奖品', kind: 'primary', onClick: async () => {
            errBox.hidden = true;
            const fail = (m, sel) => { errBox.textContent = m; errBox.hidden = false; const n = sel ? q(sel) : null; if (n) { try { n.focus(); } catch (_) {} } return false; };
            if (uploading) return fail('图片正在上传，请稍候');
            const name = q('#pf-name').value.trim();
            const isThanks = thanksInput.checked;
            const saveIcon = prizeIconInfo(iconValue);
            const icon = isThanks ? '' : (saveIcon.key || saveIcon.text || '');
            const weightRaw = q('#pf-weight').value.trim();
            const weight = Number(weightRaw);
            const totalRaw = totalInput.value.trim();
            const total = Number(totalRaw);
            if (!name) return fail('请填写奖品名称', '#pf-name');
            if (weightRaw === '' || !Number.isInteger(weight) || weight < 0 || weight > 1000000) return fail('抽取权重需为 0 ~ 1000000 的整数', '#pf-weight');
            if (isThanks && weight <= 0) return fail('“谢谢参与”的权重需大于 0', '#pf-weight');
            if (!isThanks && (totalRaw === '' || !Number.isInteger(total) || total < 1 || total > 1000000)) return fail('奖品总数需为 1 ~ 1000000 的整数', '#pf-total');
            const fixedPhone = (!isThanks && canFixPrize && fixedPhoneInput) ? fixedPhoneInput.value.trim().replace(/[\s-]/g, '') : '';
            const fixedName = (fixedPhone && fixedNameInput) ? fixedNameInput.value.trim() : '';
            if (fixedPhone && !/^1[3-9]\d{9}$/.test(fixedPhone)) return fail('内定中奖人手机号需为 11 位手机号', '#pf-fixed-phone');
            const payload = {
              name,
              level: q('#pf-level').value.trim(),
              description: q('#pf-desc').value.trim(),
              icon, image: isThanks ? '' : imageUrl,
              is_thanks: isThanks, weight,
              total: isThanks ? 0 : total,
              fixed_phone: fixedPhone,
              fixed_name: fixedName,
            };
            try {
              const res = isEdit
                ? await api('PUT', `/api/merchant/prizes/${p.id}`, payload)
                : await api('POST', `/api/merchant/events/${ev.id}/prizes`, payload);
              toast(isEdit ? '奖品已更新' : '奖品已添加', 'ok');
              if (typeof done === 'function') done(res);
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

  // ---------- 预录名单标签 ----------
  async function buildPrelistTab(ev, ctx) {
    const d = await api('GET', `/api/merchant/events/${ev.id}/prelist?limit=500`);
    const root = el('div', { class: 'tab-stack' });
    const used = Number(d.used || 0);
    const total = Number(d.total || 0);

    // 统计说明
    const summary = el('div', { class: 'card' });
    summary.innerHTML = `
      <div class="row-between row-wrap">
        <div class="grow">
          <div class="sec-heading">预录名单</div>
          <div class="hint">每行一位参与者：<span class="mono">姓名 手机号</span>（也支持逗号、制表符分隔或直接从 Excel 复制两列粘贴；重复手机会自动跳过）。${ev.join_mode === 'open'
            ? ' <b class="warn-text">当前参与方式为“游客自助加入”，预录名单不会限制游客加入。</b>'
            : ev.join_mode === 'both' ? ' 当前参与方式为“名单 + 游客”，名单内成员与游客都可以加入。' : ' 当前参与方式为“仅预录名单”，只有名单内的姓名 + 手机号才能加入。'}</div>
        </div>
        <div class="row row-wrap">
          <span class="badge badge-muted">共 ${total} 人</span>
          <span class="badge badge-ok">已参与 ${used} 人</span>
          <span class="badge badge-gold">未参与 ${Math.max(0, total - used)} 人</span>
        </div>
      </div>
    `;
    root.appendChild(summary);

    // 导入区
    const imp = el('div', { class: 'card import-card' });
    imp.innerHTML = `
      <label class="label" for="pl-text" style="display:block;margin-bottom:6px">批量导入名单</label>
      <textarea class="textarea mono" id="pl-text" maxlength="200000" spellcheck="false" placeholder="张三 13800000001&#10;李四,13900000002&#10;王五	13700000003"></textarea>
      <div class="row row-wrap mt-12">
        <button class="btn btn-primary" type="button" id="pl-import">${icon('upload', 14)}导入名单</button>
        <button class="btn btn-danger" type="button" id="pl-clear"${total ? '' : ' disabled'}>${icon('trash', 14)}清空名单</button>
        <span class="hint">单次最多约 500KB；手机号须为 11 位大陆手机号；支持第一行为“姓名,手机号”表头。</span>
      </div>
    `;
    const flash = ctx.flash;
    if (flash && flash.importResult) {
      const r = flash.importResult;
      const box = el('div', { class: 'import-result' });
      box.appendChild(el('div', { class: 'ir-row' },
        el('b', {}, '导入结果：'),
        el('span', { class: 'badge badge-ok' }, `新增 ${r.added} 人`),
        el('span', { class: 'badge badge-muted' }, `重复跳过 ${r.duplicated} 人`),
        el('span', { class: r.skipped ? 'badge badge-warn' : 'badge badge-muted' }, `格式有误 ${r.skipped} 行`)
      ));
      if (r.errors && r.errors.length) {
        const ul = el('ul');
        r.errors.forEach((er) => {
          ul.appendChild(el('li', {}, `第 ${er.line} 行：${er.reason}${er.text ? `（${er.text}）` : ''}`));
        });
        if (r.skipped > r.errors.length) ul.appendChild(el('li', {}, `……其余 ${r.skipped - r.errors.length} 行格式有误，未逐条列出`));
        box.appendChild(ul);
      } else if (!r.added && !r.duplicated) {
        box.appendChild(el('div', { class: 'hint' }, '没有导入任何新成员。'));
      }
      imp.appendChild(box);
    }
    root.appendChild(imp);

    const ta = qs('#pl-text', imp);
    const impBtn = qs('#pl-import', imp);
    const clearBtn = qs('#pl-clear', imp);

    impBtn.addEventListener('click', async () => {
      if (impBtn.classList.contains('is-loading')) return;
      const text = ta.value;
      if (!text.trim()) { toast('请先粘贴或输入名单内容', 'warn'); ta.focus(); return; }
      setBusy(impBtn, true, '导入中…');
      try {
        const res = await api('POST', `/api/merchant/events/${ev.id}/prelist/import`, { text });
        toast(`导入完成：新增 ${res.added} 人${res.duplicated ? `，重复跳过 ${res.duplicated} 人` : ''}${res.skipped ? `，${res.skipped} 行格式有误` : ''}`, res.added ? 'ok' : 'warn');
        ctx.reload({ importResult: res });
      } catch (err) {
        setBusy(impBtn, false);
        if (err && err.status !== 401) toast((err && err.message) || '导入失败', 'err');
      }
    });

    if (total > 0) {
      clearBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: '清空预录名单',
          message: `确定清空全部 ${total} 条预录名单吗？\n已参与的记录不受影响，但未参与的名单成员将无法再通过名单方式加入。`,
          okText: '清空名单', danger: true,
        });
        if (!ok) return;
        setBusy(clearBtn, true);
        try {
          const r = await api('DELETE', `/api/merchant/events/${ev.id}/prelist`);
          toast(`已清空 ${r.deleted} 条名单`, 'ok');
          ctx.reload(null);
        } catch (err) {
          setBusy(clearBtn, false);
          if (err && err.status !== 401) toast((err && err.message) || '清空失败', 'err');
        }
      });
    }

    // 名单表
    const items = d.items || [];
    if (!items.length) {
      root.appendChild(emptyBox('list', '名单为空', '把参与者的姓名和手机号粘贴到上方，点击“导入名单”即可。名单内成员加入时只需选择自己的名字并核对手机号。'));
    } else {
      const card = el('div', { class: 'card' });
      const rows = items.map((r) => el('tr', {},
        el('td', { class: 'cell-main' }, r.name),
        el('td', { class: 'mono' }, r.phone),
        el('td', {}, el('span', { class: 'badge ' + (r.used ? 'badge-ok' : 'badge-muted') }, r.used ? '已参与' : '未参与')),
        el('td', { class: 'nowrap muted' }, fmtDateTime(r.created_at)),
        el('td', { class: 'actions' }, el('button', {
          class: 'btn btn-danger btn-sm', type: 'button',
          onclick: () => removePrelistRow(ev, r, ctx),
        }, '移除'))
      ));
      const table = el('table', { class: 'table tbl-prelist' },
        el('thead', {}, el('tr', {}, el('th', {}, '姓名'), el('th', {}, '手机号'), el('th', {}, '状态'), el('th', {}, '导入时间'), el('th', { class: 'actions' }, '操作'))),
        el('tbody', {}, rows)
      );
      card.appendChild(el('div', { class: 'table-wrap' }, table));
      if (total > items.length) {
        card.appendChild(el('div', { class: 'result-foot' }, `共 ${total} 人，当前仅显示最近导入的 ${items.length} 人。`));
      }
      root.appendChild(card);
    }

    return { node: root, counts: { prelist: total } };
  }

  async function removePrelistRow(ev, row, ctx) {
    const ok = await confirmDialog({
      title: '移除名单成员',
      message: `确定将「${row.name} ${row.phone}」从预录名单中移除吗？${row.used ? '\n该成员已参与过活动，移除后不影响已有的参与记录。' : ''}`,
      okText: '移除', danger: true,
    });
    if (!ok) return;
    try {
      await api('DELETE', `/api/merchant/prelist/${row.id}`);
      toast('已移除', 'ok');
      ctx.reload(null);
    } catch (err) {
      if (err && err.status !== 401) toast((err && err.message) || '移除失败', 'err');
    }
  }

  // ---------- 参与结果标签 ----------
  async function buildResultsTab(ev, ctx) {
    const root = el('div', { class: 'tab-stack' });
    const ff = (ctx.flash && ctx.flash.filters) || null;
    const current = {
      filter: ff && ff.filter ? ff.filter : 'all',
      q: ff && ff.q ? String(ff.q) : '',
    };
    const FILTERS = [
      { v: 'all', label: '全部参与记录' },
      { v: 'win', label: '仅中奖' },
      { v: 'express', label: '领取方式：快递邮寄' },
      { v: 'onsite', label: '领取方式：线下当面领取' },
      { v: 'pending_method', label: '待选择领取方式' },
      { v: 'unfilled', label: '待填地址 / 待选方式' },
      { v: 'unshipped', label: '待发放（可发放未发放）' },
      { v: 'shipped', label: '已发放' },
    ];

    const card = el('div', { class: 'card' });
    const statsRow = el('div', { class: 'mini-stats mb-16' });
    card.appendChild(statsRow);

    const toolbar = el('div', { class: 'result-toolbar' });
    const sel = el('select', { class: 'select', 'aria-label': '筛选参与记录' });
    sel.innerHTML = FILTERS.map((f) => `<option value="${f.v}"${f.v === current.filter ? ' selected' : ''}>${esc(f.label)}</option>`).join('');
    const qInput = el('input', { class: 'input', type: 'search', maxlength: '40', placeholder: '搜索姓名 / 手机号 / 地址', 'aria-label': '搜索参与记录' });
    qInput.value = current.q;
    const refreshBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => load(), html: icon('refresh', 13) + '刷新' });
    toolbar.append(sel, qInput, refreshBtn);
    const exportBtn = el('button', { class: 'btn btn-soft btn-sm', type: 'button', html: icon('download', 13) + '导出 CSV' });
    card.appendChild(el('div', { class: 'row-between row-wrap mb-12' }, toolbar, exportBtn));

    const tableWrap = el('div');
    card.appendChild(tableWrap);
    const foot = el('div', { class: 'result-foot', hidden: true });
    card.appendChild(foot);
    root.appendChild(card);

    let loadSeq = 0;
    S.cleanups.push(() => { loadSeq += 1; });

    function renderStats(st) {
      st = st || ev.stats || {};
      statsRow.innerHTML = '';
      [
        ['参与人数', st.participants, ''],
        [ev.type === 'countdown' ? '已开奖人数' : '已抽奖人数', st.drawn, ''],
        ['中奖人数', st.winners, 'ok'],
        ['已填快递地址', st.addresses, ''],
        ['线下领取', st.onsite, ''],
        ['待选方式', st.pending_method, st.pending_method > 0 ? 'warn' : ''],
        ['待补全', st.unfilled, st.unfilled > 0 ? 'warn' : ''],
        ['待发放', st.unshipped, st.unshipped > 0 ? 'warn' : ''],
        ['已发放', st.shipped, ''],
        ['预录名单', st.prelist, ''],
      ].forEach(([label, num, cls]) => {
        statsRow.appendChild(el('div', { class: 'mini-stat ' + cls }, el('b', {}, String(num || 0)), el('span', {}, label)));
      });
      if (ctx.setCounts) ctx.setCounts({ participants: st.participants, prelist: st.prelist, winners: st.winners });
    }

    function buildQuery() {
      const p = new URLSearchParams();
      p.set('limit', '300');
      if (current.filter === 'win') p.set('win', '1');
      else if (current.filter === 'express' || current.filter === 'onsite') p.set('method', current.filter);
      else if (current.filter === 'pending_method') p.set('pending_method', '1');
      else if (current.filter === 'unfilled') p.set('unfilled', '1');
      else if (current.filter === 'unshipped') p.set('unshipped', '1');
      else if (current.filter === 'shipped') p.set('shipped', '1');
      if (current.q.trim()) p.set('q', current.q.trim());
      return `/api/merchant/events/${ev.id}/participants?${p.toString()}`;
    }

    async function load(opts) {
      const o = opts || {};
      const my = ++loadSeq;
      if (!o.silent) tableWrap.innerHTML = '<div class="loading-box"><span class="spinner"></span><span>加载中…</span></div>';
      try {
        const res = await api('GET', buildQuery());
        if (my !== loadSeq) return;
        renderStats(res.stats);
        renderTable(res.items || []);
      } catch (err) {
        if (my !== loadSeq || (err && err.status === 401)) return;
        tableWrap.innerHTML = '';
        tableWrap.appendChild(errorBox((err && err.message) || '加载失败', () => load()));
      }
    }

    function openShip(p) {
      openShipModal(p, () => ctx.reload({ filters: { filter: sel.value, q: qInput.value } }));
    }

    function canShip(p) {
      return p.receive_method === 'express' ? !!p.address : p.receive_method === 'onsite';
    }

    function buildRow(p) {
      const tr = el('tr');

      // 参与者
      tr.appendChild(el('td', {},
        el('div', { class: 'cell-main' }, p.name),
        el('div', { class: 'cell-sub mono' }, p.phone)
      ));

      // 来源
      tr.appendChild(el('td', {},
        el('span', { class: 'badge ' + (p.source === 'list' ? 'badge-theme' : 'badge-muted') }, SOURCE_LABELS[p.source] || p.source),
        el('div', { class: 'cell-sub' }, fmtDateTime(p.joined_at))
      ));

      // 抽奖结果
      const tdRes = el('td', { class: 'prize-cell' });
      if (!p.drawn) {
        tdRes.appendChild(el('span', { class: 'badge badge-muted' }, ev.type === 'countdown' ? '待开奖' : '未抽奖'));
      } else if (p.is_win && p.prize) {
        tdRes.appendChild(el('div', { class: 'cell-main' },
          el('span', { class: 'prize-ico-inline', html: prizeMarkup(p.prize, { cls: 'prize-badge theme', thanks: false }) }),
          el('span', {}, p.prize.name)));
        tdRes.appendChild(el('div', { class: 'cell-sub' },
          p.prize.level ? el('span', { class: 'badge badge-gold' }, p.prize.level) : null,
          el('span', {}, (p.prize.level ? ' ' : '') + fmtShort(p.drawn_at))
        ));
      } else {
        tdRes.appendChild(el('span', { class: 'badge badge-muted', html: icon('gift', 13) + '<span>谢谢参与</span>' }));
        tdRes.appendChild(el('div', { class: 'cell-sub' }, fmtShort(p.drawn_at)));
      }
      tr.appendChild(tdRes);

      // 领取方式
      const tdMethod = el('td', { class: 'nowrap' });
      if (!p.is_win) {
        tdMethod.appendChild(el('span', { class: 'muted' }, '—'));
      } else if (p.receive_method === 'express') {
        tdMethod.appendChild(el('span', { class: 'badge badge-info' }, '快递邮寄'));
      } else if (p.receive_method === 'onsite') {
        tdMethod.appendChild(el('span', { class: 'badge badge-theme' }, '线下当面领取'));
      } else {
        tdMethod.appendChild(el('span', { class: 'badge badge-warn' }, '待选择'));
      }
      tr.appendChild(tdMethod);

      // 收货地址 / 线下领取信息
      const tdAddr = el('td');
      if (!p.is_win) {
        tdAddr.appendChild(el('span', { class: 'muted' }, '—'));
      } else if (p.receive_method === 'express') {
        if (!p.address) {
          tdAddr.appendChild(el('span', { class: 'badge badge-warn' }, '未填写'));
          tdAddr.appendChild(el('div', { class: 'cell-sub' }, '等待中奖者填写地址'));
        } else {
          const a = p.address;
          tdAddr.innerHTML = `<div class="addr-cell"><b>${esc(a.name)}</b> <span class="mono">${esc(a.phone)}</span><br>${esc(a.region)}<br>${esc(a.detail)}${p.address_at ? `<div class="addr-meta">填写于 ${esc(fmtShort(p.address_at))}</div>` : ''}</div>`;
        }
      } else if (p.receive_method === 'onsite') {
        tdAddr.appendChild(el('div', { class: 'cell-sub' }, '无需收货地址，中奖者凭中奖记录线下当面领取'));
      } else {
        tdAddr.appendChild(el('span', { class: 'badge badge-warn' }, '未选择领取方式'));
        tdAddr.appendChild(el('div', { class: 'cell-sub' }, '等待中奖者选择快递邮寄或线下领取'));
      }
      tr.appendChild(tdAddr);

      // 发放状态
      const tdShip = el('td', { class: 'nowrap' });
      if (!p.is_win) {
        tdShip.appendChild(el('span', { class: 'muted' }, '—'));
      } else if (p.shipped) {
        if (p.receive_method === 'onsite') {
          tdShip.appendChild(el('span', { class: 'badge badge-ok' }, '已领取'));
        } else {
          tdShip.appendChild(el('span', { class: 'badge badge-ok' }, '已发货'));
          if (p.tracking_no) tdShip.appendChild(el('div', { class: 'tracking-no' }, p.tracking_no));
        }
      } else if (p.claim_status === 'pending_ship') {
        tdShip.appendChild(el('span', { class: 'badge badge-muted' }, '待发货'));
      } else if (p.claim_status === 'pending_claim') {
        tdShip.appendChild(el('span', { class: 'badge badge-muted' }, '待线下发放'));
      } else if (p.claim_status === 'pending_address') {
        tdShip.appendChild(el('span', { class: 'badge badge-warn' }, '待填写地址'));
      } else {
        tdShip.appendChild(el('span', { class: 'badge badge-warn' }, '待选择领取方式'));
      }
      tr.appendChild(tdShip);

      // 操作
      const tdAct = el('td', { class: 'actions' });
      if (p.is_win) {
        const ok = p.shipped || canShip(p);
        let tip = '';
        if (!ok) tip = p.receive_method === 'express' ? '中奖者尚未填写收货地址，暂不能发货' : '中奖者尚未选择领取方式，请先让其在中奖结果页选择';
        const onsite = p.receive_method === 'onsite';
        const btn = el('button', {
          class: 'btn btn-ghost btn-sm', type: 'button',
          disabled: !ok,
          title: tip,
          html: onsite
            ? (p.shipped ? '编辑发放' : icon('check', 13) + '确认发放')
            : (p.shipped ? '编辑物流' : icon('truck', 13) + '发货'),
        });
        if (ok) btn.addEventListener('click', () => openShip(p));
        tdAct.appendChild(btn);
      } else {
        tdAct.appendChild(el('span', { class: 'muted' }, '—'));
      }
      tr.appendChild(tdAct);
      return tr;
    }

    function renderTable(items) {
      tableWrap.innerHTML = '';
      foot.hidden = true;
      if (!items.length) {
        const base = current.filter === 'all' && !current.q.trim();
        tableWrap.appendChild(el('div', { class: 'empty' },
          el('span', { class: 'empty-icon', html: icon('list', 18) }),
          el('div', { class: 'empty-title' }, base ? '还没有参与记录' : '没有符合条件的记录'),
          el('div', {}, base ? '分享活动链接或导入预录名单后，参与情况会显示在这里。' : '试试更换筛选条件或清空搜索关键词。')
        ));
        return;
      }
      const table = el('table', { class: 'table tbl-results' });
      table.innerHTML = '<thead><tr><th>参与者</th><th>来源 / 加入时间</th><th>抽奖结果</th><th>领取方式</th><th>收货地址 / 领取信息</th><th>发放状态</th><th class="actions">操作</th></tr></thead>';
      const tb = el('tbody');
      items.forEach((p) => tb.appendChild(buildRow(p)));
      table.appendChild(tb);
      tableWrap.appendChild(el('div', { class: 'table-wrap' }, table));
      if (items.length >= 300) {
        foot.hidden = false;
        foot.textContent = `当前显示最新 ${items.length} 条（单次最多 300 条），可搜索或导出 CSV 查看全部记录。`;
      }
    }

    const onSearch = U.debounce(() => { current.q = qInput.value; load(); }, 350);
    qInput.addEventListener('input', onSearch);
    sel.addEventListener('change', () => { current.filter = sel.value; load(); });
    refreshBtn.addEventListener('click', () => load());

    exportBtn.addEventListener('click', async () => {
      if (exportBtn.classList.contains('is-loading')) return;
      setBusy(exportBtn, true, '导出中…');
      try {
        await download(`/api/merchant/events/${ev.id}/export`, `${ev.title}-参与名单.csv`);
        toast('CSV 已开始下载', 'ok');
      } catch (err) {
        toast((err && err.message) || '导出失败', 'err');
      } finally {
        setBusy(exportBtn, false);
      }
    });

    await load();
    return { node: root, counts: { participants: ev.stats.participants, prelist: ev.stats.prelist, winners: ev.stats.winners } };
  }

  // ---------- 活动中奖与发货标签 ----------
  // 仅展示本活动中奖记录，用于活动内发货登记与导出；总后台「中奖与收货」仍作为全局发货台保留
  async function buildWinnersTab(ev, ctx) {
    const root = el('div', { class: 'tab-stack' });
    const ff = (ctx.flash && ctx.flash.filters) || null;
    const current = {
      filter: ff && ff.filter ? String(ff.filter) : 'all',
      q: ff && ff.q ? String(ff.q) : '',
    };
    const FILTERS = [
      { v: 'all', label: '全部中奖记录' },
      { v: 'express', label: '领取方式：快递邮寄' },
      { v: 'onsite', label: '领取方式：线下当面领取' },
      { v: 'pending_method', label: '待选择领取方式' },
      { v: 'unfilled', label: '待填地址 / 待选方式' },
      { v: 'unshipped', label: '待发放（可发放未发放）' },
      { v: 'shipped', label: '已发放' },
    ];
    if (!FILTERS.some((f) => f.v === current.filter)) current.filter = 'all';

    root.appendChild(el('div', { class: 'tab-note' },
      el('span', { class: 'tab-note-ico', html: icon('truck', 15) }),
      el('span', {}, '本页只列出本活动的中奖记录，可在此筛选、发货登记与导出中奖 CSV；如需跨活动统一查看与导出，请到总后台「中奖与收货」（全局发货台）。')
    ));

    const card = el('div', { class: 'card' });
    const statsRow = el('div', { class: 'mini-stats mb-16' });
    card.appendChild(statsRow);

    const toolbar = el('div', { class: 'result-toolbar' });
    const sel = el('select', { class: 'select', 'aria-label': '筛选中奖记录' });
    sel.innerHTML = FILTERS.map((f) => `<option value="${f.v}"${f.v === current.filter ? ' selected' : ''}>${esc(f.label)}</option>`).join('');
    const qInput = el('input', { class: 'input', type: 'search', maxlength: '40', placeholder: '搜索姓名 / 手机号 / 地址', 'aria-label': '搜索中奖记录' });
    qInput.value = current.q;
    const refreshBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', html: icon('refresh', 13) + '刷新' });
    toolbar.append(sel, qInput, refreshBtn);
    const exportBtn = el('button', { class: 'btn btn-soft btn-sm', type: 'button', html: icon('download', 13) + '导出中奖 CSV' });
    card.appendChild(el('div', { class: 'row-between row-wrap mb-12' }, toolbar, exportBtn));

    const tableWrap = el('div');
    card.appendChild(tableWrap);
    const foot = el('div', { class: 'result-foot', hidden: true });
    card.appendChild(foot);
    root.appendChild(card);

    let loadSeq = 0;
    S.cleanups.push(() => { loadSeq += 1; });

    function renderStats(st) {
      st = st || ev.stats || {};
      statsRow.innerHTML = '';
      [
        ['中奖人数', st.winners, 'ok'],
        ['已填快递地址', st.addresses, ''],
        ['线下当面领取', st.onsite, ''],
        ['待选领取方式', st.pending_method, st.pending_method > 0 ? 'warn' : ''],
        ['待补全', st.unfilled, st.unfilled > 0 ? 'warn' : ''],
        ['待发放', st.unshipped, st.unshipped > 0 ? 'warn' : ''],
        ['已发放', st.shipped, ''],
      ].forEach(([label, num, cls]) => {
        statsRow.appendChild(el('div', { class: 'mini-stat ' + cls }, el('b', {}, String(num || 0)), el('span', {}, label)));
      });
      if (ctx.setCounts) ctx.setCounts({ participants: st.participants, prelist: st.prelist, winners: st.winners });
    }

    // 与列表、导出共用的筛选参数（不含 win / limit）
    function filterParams() {
      const p = new URLSearchParams();
      if (current.filter === 'express' || current.filter === 'onsite') p.set('method', current.filter);
      else if (current.filter === 'pending_method') p.set('pending_method', '1');
      else if (current.filter === 'unfilled') p.set('unfilled', '1');
      else if (current.filter === 'unshipped') p.set('unshipped', '1');
      else if (current.filter === 'shipped') p.set('shipped', '1');
      if (current.q.trim()) p.set('q', current.q.trim());
      return p;
    }

    function buildQuery() {
      const p = filterParams();
      p.set('win', '1');
      p.set('limit', '300');
      return `/api/merchant/events/${ev.id}/participants?${p.toString()}`;
    }

    async function load(opts) {
      const o = opts || {};
      const my = ++loadSeq;
      if (!o.silent) tableWrap.innerHTML = '<div class="loading-box"><span class="spinner"></span><span>加载中…</span></div>';
      try {
        const res = await api('GET', buildQuery());
        if (my !== loadSeq) return;
        renderStats(res.stats);
        renderTable(res.items || []);
      } catch (err) {
        if (my !== loadSeq || (err && err.status === 401)) return;
        tableWrap.innerHTML = '';
        tableWrap.appendChild(errorBox((err && err.message) || '加载失败', () => load()));
      }
    }

    function openShip(p) {
      openShipModal(p, () => ctx.reload({ filters: { filter: sel.value, q: qInput.value } }));
    }

    function canShip(p) {
      return p.receive_method === 'express' ? !!p.address : p.receive_method === 'onsite';
    }

    function addrText(a) {
      if (!a) return '';
      return [a.name, a.phone, a.region, a.detail].filter((x) => x !== undefined && x !== null && String(x).trim() !== '').join(' ');
    }

    function buildRow(p) {
      const tr = el('tr');

      // 中奖者
      tr.appendChild(el('td', {},
        el('div', { class: 'cell-main' }, p.name),
        el('div', { class: 'cell-sub mono' }, p.phone)
      ));

      // 奖品 / 中奖时间
      const tdPrize = el('td', { class: 'prize-cell' });
      if (p.prize) {
        tdPrize.appendChild(el('div', { class: 'cell-main' },
          el('span', { class: 'prize-ico-inline', html: prizeMarkup(p.prize, { cls: 'prize-badge theme', thanks: false }) }),
          el('span', {}, p.prize.name)));
        tdPrize.appendChild(el('div', { class: 'cell-sub' },
          p.prize.level ? el('span', { class: 'badge badge-gold' }, p.prize.level) : null,
          el('span', {}, (p.prize.level ? ' ' : '') + fmtShort(p.drawn_at))
        ));
      } else {
        tdPrize.appendChild(el('span', { class: 'badge badge-muted' }, '中奖记录'));
        tdPrize.appendChild(el('div', { class: 'cell-sub' }, fmtShort(p.drawn_at)));
      }
      tr.appendChild(tdPrize);

      // 领取方式
      const tdMethod = el('td', { class: 'nowrap' });
      if (p.receive_method === 'express') tdMethod.appendChild(el('span', { class: 'badge badge-info' }, '快递邮寄'));
      else if (p.receive_method === 'onsite') tdMethod.appendChild(el('span', { class: 'badge badge-theme' }, '线下当面领取'));
      else tdMethod.appendChild(el('span', { class: 'badge badge-warn' }, '待选择'));
      tr.appendChild(tdMethod);

      // 收货地址 / 领取信息
      const tdAddr = el('td');
      if (p.receive_method === 'express') {
        if (!p.address) {
          tdAddr.appendChild(el('span', { class: 'badge badge-warn' }, '未填写'));
          tdAddr.appendChild(el('div', { class: 'cell-sub' }, '等待中奖者填写地址'));
        } else {
          const a = p.address;
          tdAddr.innerHTML = `<div class="addr-cell"><b>${esc(a.name)}</b> <span class="mono">${esc(a.phone)}</span><br>${esc(a.region)}<br>${esc(a.detail)}${p.address_at ? `<div class="addr-meta">填写于 ${esc(fmtShort(p.address_at))}</div>` : ''}</div>`;
        }
      } else if (p.receive_method === 'onsite') {
        tdAddr.appendChild(el('div', { class: 'cell-sub' }, '无需收货地址，中奖者凭中奖记录线下当面领取'));
      } else {
        tdAddr.appendChild(el('span', { class: 'badge badge-warn' }, '未选择领取方式'));
        tdAddr.appendChild(el('div', { class: 'cell-sub' }, '等待中奖者选择快递邮寄或线下领取'));
      }
      tr.appendChild(tdAddr);

      // 发放状态
      const tdShip = el('td', { class: 'nowrap' });
      if (p.shipped) {
        if (p.receive_method === 'onsite') {
          tdShip.appendChild(el('span', { class: 'badge badge-ok' }, '已领取'));
        } else {
          tdShip.appendChild(el('span', { class: 'badge badge-ok' }, '已发货'));
          if (p.tracking_no) tdShip.appendChild(el('div', { class: 'tracking-no' }, p.tracking_no));
        }
      } else if (p.claim_status === 'pending_ship') {
        tdShip.appendChild(el('span', { class: 'badge badge-muted' }, '待发货'));
      } else if (p.claim_status === 'pending_claim') {
        tdShip.appendChild(el('span', { class: 'badge badge-muted' }, '待线下发放'));
      } else if (p.claim_status === 'pending_address') {
        tdShip.appendChild(el('span', { class: 'badge badge-warn' }, '待填写地址'));
      } else {
        tdShip.appendChild(el('span', { class: 'badge badge-warn' }, '待选择领取方式'));
      }
      tr.appendChild(tdShip);

      // 操作：发货登记 + 复制地址
      const tdAct = el('td', { class: 'actions' });
      const ok = p.shipped || canShip(p);
      let tip = '';
      if (!ok) tip = p.receive_method === 'express' ? '中奖者尚未填写收货地址，暂不能发货' : '中奖者尚未选择领取方式，请先让其在中奖结果页选择';
      const onsite = p.receive_method === 'onsite';
      const shipBtn = el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button',
        disabled: !ok,
        title: tip,
        html: onsite
          ? (p.shipped ? '编辑发放' : icon('check', 13) + '确认发放')
          : (p.shipped ? '编辑物流' : icon('truck', 13) + '发货'),
      });
      if (ok) shipBtn.addEventListener('click', () => openShip(p));
      tdAct.appendChild(shipBtn);
      if (p.receive_method === 'express' && p.address) {
        const copyBtn = el('button', {
          class: 'btn btn-ghost btn-sm', type: 'button',
          html: icon('copy', 13) + '复制地址',
          title: '复制收货人、手机号与详细地址',
        });
        copyBtn.addEventListener('click', () => copyWithToast(addrText(p.address), '收货地址已复制'));
        tdAct.appendChild(copyBtn);
      }
      tr.appendChild(tdAct);
      return tr;
    }

    function renderTable(items) {
      tableWrap.innerHTML = '';
      foot.hidden = true;
      if (!items.length) {
        const base = current.filter === 'all' && !current.q.trim();
        tableWrap.appendChild(el('div', { class: 'empty' },
          el('span', { class: 'empty-icon', html: icon('gift', 18) }),
          el('div', { class: 'empty-title' }, base ? '还没有中奖记录' : '没有符合条件的中奖记录'),
          el('div', {}, base ? '活动开奖后，中奖者会显示在这里，可在此确认发货并登记快递单号。' : '试试更换筛选条件或清空搜索关键词，也可以导出中奖 CSV 查看全部中奖记录。')
        ));
        return;
      }
      const table = el('table', { class: 'table tbl-results' });
      table.innerHTML = '<thead><tr><th>中奖者</th><th>奖品 / 中奖时间</th><th>领取方式</th><th>收货地址 / 领取信息</th><th>发放状态</th><th class="actions">操作</th></tr></thead>';
      const tb = el('tbody');
      items.forEach((p) => tb.appendChild(buildRow(p)));
      table.appendChild(tb);
      tableWrap.appendChild(el('div', { class: 'table-wrap' }, table));
      if (items.length >= 300) {
        foot.hidden = false;
        foot.textContent = `当前显示最新 ${items.length} 条（单次最多 300 条），可搜索或导出中奖 CSV 查看全部中奖记录。`;
      }
    }

    const onSearch = U.debounce(() => { current.q = qInput.value; load(); }, 350);
    qInput.addEventListener('input', onSearch);
    sel.addEventListener('change', () => { current.filter = sel.value; load(); });
    refreshBtn.addEventListener('click', () => load());

    exportBtn.addEventListener('click', async () => {
      if (exportBtn.classList.contains('is-loading')) return;
      setBusy(exportBtn, true, '导出中…');
      try {
        const qsStr = filterParams().toString();
        const url = `/api/merchant/events/${ev.id}/winners/export${qsStr ? '?' + qsStr : ''}`;
        await download(url, `${ev.title}-中奖与发货.csv`);
        toast('CSV 已开始下载', 'ok');
      } catch (err) {
        toast((err && err.message) || '导出失败', 'err');
      } finally {
        setBusy(exportBtn, false);
      }
    });

    await load();
    return { node: root, counts: { participants: ev.stats.participants, prelist: ev.stats.prelist, winners: ev.stats.winners } };
  }

  function openShipModal(p, onDone) {
    const method = p.receive_method || '';
    const isExpress = method === 'express';
    const isOnsite = method === 'onsite';
    const hasAddr = !!(p.address && p.address.region);
    const addr = p.address || {};
    const canShip = p.shipped || (isExpress ? hasAddr : isOnsite);
    const body = el('div');
    const prizeHtml = p.prize
      ? `<span class="prize-inline">${prizeMarkup(p.prize, { cls: 'prize-badge theme', thanks: !p.is_win })}<span>${esc(p.prize.name)}${p.prize.level ? `（${esc(p.prize.level)}）` : ''}</span></span>`
      : '—';
    body.innerHTML = `
      <div class="ship-info">
        <div><span class="muted">中奖者：</span><b>${esc(p.name)}</b> <span class="mono">${esc(p.phone)}</span></div>
        <div><span class="muted">奖品：</span>${prizeHtml}</div>
        <div><span class="muted">发放方式：</span>${esc(p.delivery_mode_label || '')} · ${esc(RECEIVE_METHOD_LABELS[method] || '未选择')}</div>
        ${isExpress
          ? (hasAddr
            ? `<div class="ship-addr"><span class="muted">收货地址：</span><b>${esc(addr.name || '')}</b> <span class="mono">${esc(addr.phone || '')}</span><br>${esc(addr.region || '')}<br>${esc(addr.detail || '')}</div>`
            : '<div><span class="badge badge-warn">中奖者尚未填写收货地址</span></div>')
          : isOnsite
            ? '<div class="hint">中奖者已选择线下当面领取，无需收货地址；线下交付奖品后勾选下方“已发放”即可。</div>'
            : '<div><span class="badge badge-warn">中奖者尚未选择领取方式</span><div class="hint" style="margin-top:6px">请中奖者先在中奖结果页选择快递邮寄或线下当面领取，再确认发放。</div></div>'}
      </div>
      <div class="field" style="margin-top:14px">
        <label class="switch">
          <input type="checkbox" id="ship-checked"${p.shipped ? ' checked' : ''}${canShip ? '' : ' disabled'}>
          <span class="switch-track"></span>
          <span class="switch-text">${isOnsite ? '已线下发放（中奖者已领取）' : '已发货'}</span>
        </label>
      </div>
      <div class="field" id="ship-tracking-field"${isExpress ? '' : ' hidden'}>
        <label class="label" for="ship-tracking">快递单号（可选）</label>
        <input class="input" id="ship-tracking" maxlength="60" placeholder="例如：SF1234567890" value="${esc(isExpress ? (p.tracking_no || '') : '')}">
        <div class="hint">填写后中奖者可在自己的中奖结果页看到快递单号。线下领取不记录单号。</div>
      </div>
      <div class="form-error" id="ship-error" hidden></div>
    `;
    openModal({
      title: isOnsite ? '线下发放登记' : '发货登记',
      body,
      actions: [
        { text: '取消', kind: 'ghost' },
        {
          text: '保存', kind: 'primary', onClick: async () => {
            const errBox = qs('#ship-error', body); errBox.hidden = true;
            const shipped = qs('#ship-checked', body).checked;
            const tracking = isExpress ? qs('#ship-tracking', body).value.trim() : '';
            try {
              await api('POST', `/api/merchant/participants/${p.id}/ship`, { shipped, tracking_no: tracking });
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

  // ---------- 设置标签 ----------
  async function buildSettingsTab(ev, ctx) {
    const d = await api('GET', `/api/merchant/events/${ev.id}`);
    const fresh = d.event;
    const root = el('div', { class: 'tab-stack' });
    const form = buildEventForm({
      event: fresh,
      smsReady: d.sms_ready,
      participantCount: fresh.stats.participants,
      onSaved: () => {
        toast('活动设置已保存', 'ok');
        render();
      },
    });
    root.appendChild(form);

    const dz = el('div', { class: 'danger-zone' },
      el('div', { class: 'grow' },
        el('h4', {}, '删除活动'),
        el('div', { class: 'hint' }, `删除后将同时清除该活动的奖品、预录名单和全部参与记录${fresh.stats.participants ? `（含 ${fresh.stats.participants} 条参与记录）` : ''}，且无法恢复。`)
      ),
      el('button', { class: 'btn btn-danger', type: 'button', onclick: () => deleteEvent(fresh), html: icon('trash', 14) + '删除活动' })
    );
    root.appendChild(dz);

    return {
      node: root,
      counts: { participants: fresh.stats.participants, prelist: fresh.stats.prelist, prizes: (d.prizes || []).length },
    };
  }

  async function deleteEvent(ev) {
    const ok = await confirmDialog({
      title: '删除活动',
      message: `确定要永久删除活动「${ev.title}」吗？\n活动的奖品、预录名单和参与记录会一并删除，无法恢复。`,
      okText: '确认删除', danger: true,
    });
    if (!ok) return;
    try {
      await api('DELETE', `/api/merchant/events/${ev.id}`);
      toast('活动已删除', 'ok');
      location.hash = '#/events';
    } catch (err) {
      if (err && err.status !== 401) toast((err && err.message) || '删除失败', 'err');
    }
  }

  // ---------- 启动 ----------
  async function boot() {
    bindLogin();
    window.addEventListener('hashchange', () => { if (S.me) render(); });
    const navToggle = qs('#btn-nav-toggle');
    const navClose = qs('#btn-nav-close');
    const navScrim = qs('#ms-nav-scrim');
    if (navToggle) navToggle.addEventListener('click', () => {
      const app = qs('#app-view');
      setNavOpen(!(app && app.classList.contains('nav-open')));
    });
    if (navClose) navClose.addEventListener('click', () => setNavOpen(false));
    if (navScrim) navScrim.addEventListener('click', () => setNavOpen(false));
    qsa('.ms-nav a').forEach((a) => a.addEventListener('click', () => setNavOpen(false)));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const app = qs('#app-view');
      if (app && app.classList.contains('nav-open')) {
        e.preventDefault();
        setNavOpen(false);
      }
    });
    window.addEventListener('resize', () => { if (window.innerWidth > 980) setNavOpen(false); });
    const ok = await loadMe();
    await loadRegConfig();
    if (ok) enterApp();
    else showLogin();
  }

  boot();
})();
