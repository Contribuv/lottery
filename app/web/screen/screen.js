/* 抽奖活动 - 活动大屏（/screen/:code?key=...，依赖 shared/ui.js 与二维码库） */
(function () {
  'use strict';

  const U = window.NiuUI;
  const {
    esc, qs, icon, typeIcon, prizeMarkup, qrSvg, copyWithToast, toast,
    countdownParts, fmtCountdown, pad2, fmtDateTime,
    THEMES, DELIVERY_MODE_LABELS, DELIVERY_MODE_DESCS,
  } = U;

  const POLL_MS = 5000;
  const MAX_WINNERS = 12;
  const STATUS_TEXT = { running: '进行中', ended: '已结束', draft: '草稿' };

  let code = '';
  const key = (function () {
    try { return new URLSearchParams(location.search).get('key') || ''; } catch (_) { return ''; }
  })();

  // ---------- 状态 ----------
  const S = {
    screen: null,
    sig: '',
    rendered: false,
    fetching: false,
    stopped: false,
    timer: null,
    tickTimer: null,
    offset: 0,      // 服务端时间 - 本地时间（毫秒）
    lastCd: '',
    zeroAt: '',     // 已处理到点的倒计时目标，避免重复重渲染
  };

  // ---------- 小工具 ----------
  function serverNow() { return Date.now() + S.offset; }

  function num(v) {
    const x = Number(v);
    return Number.isFinite(x) ? x : 0;
  }

  // 中奖时间：当天只显示时分，跨天显示月-日 时:分
  function fmtWinTime(v) {
    const ms = Date.parse(v);
    if (Number.isNaN(ms)) return '';
    const d = new Date(ms);
    const now = new Date(serverNow());
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) return hm;
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
  }

  // ---------- 顶栏状态 ----------
  // 活动状态结合开始/结束时间展示：未开始、进行中、已结束
  function setStatusBadge(status, sc) {
    const node = qs('#sc-status');
    if (!node) return;
    let text = '连接中';
    let cls = 'badge-muted';
    if (status === 'offline') { text = '连接中断，重试中'; cls = 'badge-warn'; }
    else if (status === 'error') { text = '无法访问'; cls = 'badge-danger'; }
    else if (status === 'ended') { text = sc && sc.countdown_settled ? '已开奖' : '已结束'; cls = 'badge-warn'; }
    else if (status === 'draft') { text = '草稿'; cls = 'badge-muted'; }
    else if (status === 'running') {
      const now = serverNow();
      const startMs = sc && sc.start_at ? Date.parse(sc.start_at) : NaN;
      const endMs = sc && sc.end_at ? Date.parse(sc.end_at) : NaN;
      if (!Number.isNaN(startMs) && now < startMs) { text = '未开始'; cls = 'badge-muted'; }
      else if (!Number.isNaN(endMs) && now >= endMs) { text = '已结束'; cls = 'badge-warn'; }
      else { text = '进行中'; cls = 'badge-ok'; }
    }
    node.className = `badge sc-status ${cls}`;
    node.innerHTML = `<span class="dot"></span>${esc(text)}`;
  }

  // ---------- 错误 / 加载视图 ----------
  function showError(kind, message) {
    const loading = qs('#sc-loading');
    const board = qs('#sc-board');
    const box = qs('#sc-error');
    if (loading) loading.hidden = true;
    if (board) board.hidden = true;
    if (!box) return;
    box.hidden = false;
    const ico = qs('#sc-err-ico');
    const title = qs('#sc-err-title');
    const msg = qs('#sc-err-msg');
    const retry = qs('#btn-retry');
    if (kind === 'key') {
      setStatusBadge('error');
      if (ico) ico.innerHTML = icon('lock', 24);
      if (title) title.textContent = '大屏访问密钥无效';
      if (msg) msg.textContent = '请从主办方获取完整的大屏链接，链接中需包含访问密钥（key）。';
      if (retry) retry.hidden = true;
    } else if (kind === 'notfound') {
      setStatusBadge('error');
      if (ico) ico.innerHTML = icon('screen', 24);
      if (title) title.textContent = '活动不存在或链接已失效';
      if (msg) msg.textContent = message || '请核对大屏链接中的活动码，或联系主办方重新获取大屏链接。';
      if (retry) retry.hidden = true;
    } else {
      setStatusBadge('offline');
      if (ico) ico.innerHTML = icon('alert', 24);
      if (title) title.textContent = '大屏暂时无法访问';
      if (msg) msg.textContent = message || '网络连接异常，正在自动重试…';
      if (retry) retry.hidden = false;
    }
  }

  function stopPolling() {
    S.stopped = true;
    if (S.timer) { clearInterval(S.timer); S.timer = null; }
    if (S.tickTimer) { clearInterval(S.tickTimer); S.tickTimer = null; }
  }

  // ---------- 渲染：活动头 ----------
  // 倒计时阶段：倒计时玩法显示距开奖，其他玩法按时间显示距开始 / 距结束
  function heroCountdown(sc) {
    const now = serverNow();
    const startMs = sc.start_at ? Date.parse(sc.start_at) : NaN;
    const endMs = sc.end_at ? Date.parse(sc.end_at) : NaN;
    const drawMs = sc.draw_at ? Date.parse(sc.draw_at) : NaN;
    if (sc.type === 'countdown') {
      if (sc.countdown_settled) return { label: '倒计时开奖', state: 'done', text: '已开奖' };
      if (Number.isNaN(drawMs)) return { label: '倒计时开奖', state: 'pending', text: '开奖时间待定' };
      return { label: '距开奖', state: 'count', at: sc.draw_at, doneText: '即将开奖' };
    }
    if (sc.status === 'ended') return { label: '活动时间', state: 'done', text: '活动已结束' };
    if (!Number.isNaN(startMs) && now < startMs) return { label: '距开始', state: 'count', at: sc.start_at, doneText: '活动已开始' };
    if (!Number.isNaN(endMs) && now < endMs) return { label: '距结束', state: 'count', at: sc.end_at, doneText: '活动已结束' };
    if (!Number.isNaN(endMs)) return { label: '活动时间', state: 'done', text: '活动已结束' };
    return { label: '活动时间', state: 'pending', text: '活动进行中' };
  }

  function countdownHtml(cd) {
    const label = `<div class="sc-cd-label">${icon('clock', 15)}${cd.label}</div>`;
    if (cd.state === 'done') {
      return `<div class="sc-countdown is-done">${label}<div class="sc-cd-done">${icon('check', 22)}<span>${cd.text}</span></div></div>`;
    }
    if (cd.state === 'pending') {
      return `<div class="sc-countdown">${label}<div class="sc-cd-pending">${cd.text}</div></div>`;
    }
    return `<div class="sc-countdown" id="sc-countdown" data-count-at="${esc(cd.at)}" data-count-done="${esc(cd.doneText)}">${label}<div class="sc-cd-body" id="sc-cd-body"></div></div>`;
  }

  function renderHero(sc) {
    const hero = qs('#sc-hero');
    if (!hero) return;
    const mode = sc.delivery_mode || 'express';
    const chips = [
      `<span class="sc-chip is-theme">${typeIcon(sc.type, 15)}${esc(sc.type_label || '')}</span>`,
      `<span class="sc-chip">${icon(mode === 'onsite' ? 'store' : 'truck', 15)}${esc(sc.delivery_mode_label || DELIVERY_MODE_LABELS[mode] || '')}</span>`,
      sc.merchant_name ? `<span class="sc-chip">${icon('user', 15)}${esc(sc.merchant_name)}</span>` : '',
      `<span class="sc-chip mono">活动码 ${esc(sc.code || code)}</span>`,
    ].join('');

    const startText = sc.start_at ? fmtDateTime(sc.start_at) : '待定';
    const endText = sc.end_at ? fmtDateTime(sc.end_at) : '长期有效';
    const whenHtml = `<div class="sc-when">
      <span class="sc-when-item">${icon('calendar', 15)}<span>开始 <b>${esc(startText)}</b></span></span>
      <span class="sc-when-sep" aria-hidden="true"></span>
      <span class="sc-when-item">${icon('clock', 15)}<span>结束 <b>${esc(endText)}</b></span></span>
    </div>`;

    const st = sc.stats || {};
    const statsHtml = `<div class="sc-stats">
      <div class="sc-stat"><b>${num(st.joined)}</b><span>已参与</span></div>
      <div class="sc-stat"><b>${num(st.drawn)}</b><span>已抽奖</span></div>
      <div class="sc-stat is-theme"><b>${num(st.winners)}</b><span>已中奖</span></div>
    </div>`;

    const desc = DELIVERY_MODE_DESCS[mode] || '';
    hero.innerHTML = `
      <div class="sc-hero-chips">${chips}</div>
      <h1 class="sc-title">${esc(sc.title || '活动抽奖')}</h1>
      ${sc.subtitle ? `<p class="sc-sub">${esc(sc.subtitle)}</p>` : ''}
      ${whenHtml}
      ${desc ? `<p class="sc-desc">${icon('info', 14)}<span>${esc(desc)}</span></p>` : ''}
      <div class="sc-hero-foot">${countdownHtml(heroCountdown(sc))}${statsHtml}</div>
    `;
  }

  // ---------- 渲染：奖品 ----------
  function renderPrizes(sc) {
    const grid = qs('#sc-prize-grid');
    const sub = qs('#sc-prizes-sub');
    if (!grid) return;
    const prizes = Array.isArray(sc.prizes) ? sc.prizes : [];
    if (!prizes.length) {
      if (sub) sub.textContent = '主办方尚未配置奖品';
      grid.innerHTML = '<div class="sc-prize-empty">暂无奖品信息，开奖结果以现场公布为准。</div>';
      return;
    }
    const realCount = prizes.filter((p) => !p.is_thanks).length;
    if (sub) sub.textContent = `共 ${prizes.length} 个奖项${realCount ? `（含 ${realCount} 个实物 / 虚拟奖品）` : ''}，剩余数量实时更新`;
    grid.innerHTML = prizes.map((p) => {
      const thanks = !!p.is_thanks;
      const total = Math.max(0, num(p.total));
      const remain = Math.max(0, num(p.remaining));
      const out = !thanks && total > 0 && remain <= 0;
      const pct = thanks || total <= 0 ? 0 : Math.max(0, Math.min(100, Math.round((remain / total) * 100)));
      const badge = thanks
        ? '<span class="badge badge-muted">谢谢参与</span>'
        : out
          ? '<span class="badge badge-warn">已抽完</span>'
          : `<span class="badge badge-theme">剩余 ${remain} / ${total}</span>`;
      return `<div class="sc-prize${thanks ? ' is-thanks' : ''}${out ? ' is-out' : ''}">
        <span class="sc-prize-ico">${prizeMarkup(p, { cls: 'prize-badge theme', thanks, iconSize: 34 })}</span>
        <div class="sc-prize-info">
          <div class="sc-prize-name">${esc(p.name || (thanks ? '谢谢参与' : '奖品'))}${!thanks && p.level ? `<span class="badge badge-gold">${esc(p.level)}</span>` : ''}</div>
          <div class="sc-prize-meta">${badge}${thanks ? '' : out ? '<span>已全部抽出</span>' : ''}</div>
          ${thanks ? '' : `<div class="sc-prize-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>`}
        </div>
      </div>`;
    }).join('');
  }

  // ---------- 渲染：参与二维码 ----------
  function renderQr(sc) {
    const card = qs('#sc-qr-card');
    if (!card) return;
    const c = sc.code || code;
    const url = `${location.origin}/j/${c}`;
    const svg = qrSvg(url);
    const ended = sc.status === 'ended';
    card.innerHTML = `
      <div class="sc-qr-inner">
        <div class="sc-qr-box">${svg || `<span class="sc-qr-fallback">${icon('qr', 40)}</span>`}</div>
        <div class="sc-qr-info">
          <div class="sc-qr-label">${ended ? '活动已结束' : '扫码参与活动'}</div>
          <div class="sc-qr-code mono" title="活动码 ${esc(c)}">${esc(c)}</div>
          <div class="sc-qr-hint">${ended ? '活动已结束，中奖名单已确定，可在本页查看中奖进度与名单。' : '打开手机相机或微信扫一扫，填写姓名和手机号即可参与抽奖。'}</div>
          <div class="sc-qr-actions"><button class="btn btn-ghost btn-sm" type="button" id="btn-copy-link">${icon('copy', 13)}复制参与链接</button></div>
        </div>
      </div>`;
    const btn = qs('#btn-copy-link');
    if (btn) btn.addEventListener('click', () => copyWithToast(url, '参与链接已复制'));
  }

  // ---------- 渲染：最近中奖 ----------
  function renderWinners(sc) {
    const body = qs('#sc-winners-body');
    const sub = qs('#sc-winners-sub');
    if (!body) return;
    const list = Array.isArray(sc.recent_winners) ? sc.recent_winners : [];
    const totalWinners = num(sc.stats && sc.stats.winners);
    if (sub) sub.textContent = list.length ? `已中奖 ${totalWinners} 人，展示最近 ${Math.min(list.length, MAX_WINNERS)} 位` : '中奖名单实时更新';
    if (!list.length) {
      body.innerHTML = `<div class="sc-win-empty"><span class="sc-win-empty-ico">${icon('gift', 26)}</span><span>暂无中奖记录，开奖后将在这里实时展示。</span></div>`;
      return;
    }
    const rows = list.slice(0, MAX_WINNERS).map((w) => {
      const prize = { icon: w.prize_icon, image: w.prize_image, name: w.prize_name };
      const prizeText = `${w.prize_level ? `${w.prize_level} · ` : ''}${w.prize_name || '奖品'}`;
      return `<li class="sc-win">
        <span class="sc-win-ico">${prizeMarkup(prize, { cls: 'prize-badge theme', iconSize: 19 })}</span>
        <div class="sc-win-main">
          <div class="sc-win-top">
            <span class="sc-win-name">${esc(w.name || '中奖者')}</span>
            <span class="sc-win-time mono">${esc(fmtWinTime(w.drawn_at))}</span>
          </div>
          <div class="sc-win-prize">${esc(prizeText)}</div>
        </div>
      </li>`;
    }).join('');
    body.innerHTML = `<ul class="sc-win-list">${rows}</ul>${list.length > MAX_WINNERS ? `<div class="sc-win-more">仅展示最近 ${MAX_WINNERS} 位中奖者，共 ${totalWinners} 人中奖</div>` : ''}`;
  }

  // ---------- 渲染：整体 ----------
  function render(sc) {
    const theme = THEMES.includes(sc.theme) ? sc.theme : 'red';
    document.body.dataset.theme = theme;
    if (window.NiuTheme && typeof window.NiuTheme.syncMeta === 'function') window.NiuTheme.syncMeta();
    document.title = `${sc.title || '活动大屏'} · 抽奖活动大屏`;
    setStatusBadge(sc.status, sc);

    S.lastCd = '';
    renderHero(sc);
    renderPrizes(sc);
    renderQr(sc);
    renderWinners(sc);

    const loading = qs('#sc-loading');
    const errBox = qs('#sc-error');
    const board = qs('#sc-board');
    if (loading) loading.hidden = true;
    if (errBox) errBox.hidden = true;
    if (board && board.hidden) {
      board.hidden = false;
      board.classList.remove('is-enter');
      void board.offsetWidth;
      board.classList.add('is-enter');
    }
    updateCountdown();
  }

  // ---------- 时钟与倒计时 ----------
  function tick() {
    if (S.stopped) return;
    const now = new Date(serverNow());
    const clock = qs('#sc-clock');
    if (clock) {
      const weeks = ['日', '一', '二', '三', '四', '五', '六'];
      clock.textContent = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} 周${weeks[now.getDay()]} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    }
    updateCountdown();
  }

  function updateCountdown() {
    const box = qs('#sc-countdown');
    if (!box) return;
    const at = box.getAttribute('data-count-at') || '';
    const doneText = box.getAttribute('data-count-done') || '已到时间';
    const body = qs('#sc-cd-body');
    if (!body) return;
    const targetMs = Date.parse(at);
    if (Number.isNaN(targetMs)) return;
    const left = targetMs - serverNow();
    let html;
    let sig;
    if (left <= 0) {
      sig = 'done|' + doneText;
      html = `<div class="sc-cd-done">${icon('check', 22)}<span>${esc(doneText)}</span></div>`;
      if (sig !== S.lastCd) {
        S.lastCd = sig;
        body.innerHTML = html;
        // 到点后重新渲染一次，切换到下一阶段（距结束 / 已结束 / 已开奖）
        if (S.zeroAt !== at) {
          S.zeroAt = at;
          setTimeout(() => {
            if (S.stopped || !S.screen) return;
            S.lastCd = '';
            render(S.screen);
          }, 1500);
        }
      }
      return;
    }
    const p = countdownParts(left);
    if (p.days > 0) {
      sig = `${p.days}|${p.hours}|${p.minutes}|${p.seconds}`;
      html = `<div class="sc-cd-grid">
          <div class="sc-cd-cell"><b>${p.days}</b><span>天</span></div>
          <div class="sc-cd-cell"><b>${pad2(p.hours)}</b><span>时</span></div>
          <div class="sc-cd-cell"><b>${pad2(p.minutes)}</b><span>分</span></div>
          <div class="sc-cd-cell"><b>${pad2(p.seconds)}</b><span>秒</span></div>
        </div>`;
    } else {
      sig = fmtCountdown(left);
      html = `<div class="sc-cd-digits">${sig}</div>`;
    }
    if (sig !== S.lastCd) {
      S.lastCd = sig;
      body.innerHTML = html;
    }
  }

  // ---------- 数据拉取 ----------
  function handleFetchError(err) {
    const status = err && err.status;
    if (status === 403) {
      stopPolling();
      showError('key');
      return;
    }
    if (status === 404) {
      stopPolling();
      showError('notfound');
      return;
    }
    if (!S.screen) {
      const msg = status ? ((err && err.message) || '服务暂时不可用，正在自动重试…') : '网络连接异常，正在自动重试…';
      showError('retry', msg);
    } else {
      // 已展示过大屏内容时保留当前画面，仅把状态改为重试中
      setStatusBadge('offline');
    }
  }

  async function fetchScreen() {
    if (S.fetching || S.stopped) return;
    S.fetching = true;
    try {
      const json = await U.api(
        'GET',
        `/api/public/screen/${encodeURIComponent(code)}?key=${encodeURIComponent(key)}`,
        null,
        {}
      );
      const sc = json && json.screen;
      if (!sc) throw new Error('大屏数据格式异常');
      const st = Date.parse(json.server_time || sc.server_time || '');
      if (!Number.isNaN(st)) S.offset = st - Date.now();
      S.screen = sc;
      const sig = JSON.stringify(sc);
      if (sig !== S.sig || !S.rendered) {
        S.sig = sig;
        S.rendered = true;
        render(sc);
      } else {
        setStatusBadge(sc.status, sc);
      }
    } catch (err) {
      handleFetchError(err);
    } finally {
      S.fetching = false;
    }
  }

  // ---------- 全屏 ----------
  function updateFsBtn() {
    const btn = qs('#btn-fullscreen');
    if (!btn) return;
    const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
    btn.innerHTML = `${icon(on ? 'close' : 'screen', 14)}<span>${on ? '退出全屏' : '全屏展示'}</span>`;
  }

  function setupFullscreen() {
    const btn = qs('#btn-fullscreen');
    if (btn) {
      btn.addEventListener('click', async () => {
        try {
          const root = document.documentElement;
          if (document.fullscreenElement) {
            await document.exitFullscreen();
          } else if (root.requestFullscreen) {
            await root.requestFullscreen();
          } else {
            toast('当前浏览器不支持全屏，可按 F11 切换全屏', 'warn');
          }
        } catch (_) {
          toast('无法进入全屏，请按 F11 手动切换', 'warn');
        }
      });
    }
    document.addEventListener('fullscreenchange', updateFsBtn);
    updateFsBtn();
  }

  // ---------- 启动 ----------
  function start() {
    const m = location.pathname.match(/^\/screen\/([A-Za-z0-9]{4,16})\/?$/);
    code = m ? m[1].toUpperCase() : '';
    setupFullscreen();

    const retry = qs('#btn-retry');
    if (retry) {
      retry.addEventListener('click', () => {
        if (S.stopped) return;
        fetchScreen();
      });
    }

    if (!code) {
      stopPolling();
      showError('notfound', '大屏链接格式不正确，请核对活动码后重试。');
      return;
    }

    tick();
    S.tickTimer = setInterval(tick, 1000);
    fetchScreen();
    S.timer = setInterval(fetchScreen, POLL_MS);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
