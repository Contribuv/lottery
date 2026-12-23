/* 抽奖活动 - 共享前端工具（无依赖，挂在 window.NiuUI） */
(function () {
  'use strict';

  // ---------- 主题与常量 ----------
  const THEMES = ['red', 'purple', 'gold', 'blue', 'pink', 'teal'];
  const THEME_LABELS = { red: '喜庆红', purple: '梦幻紫', gold: '鎏金', blue: '星空蓝', pink: '蜜桃粉', teal: '青碧' };
  const THEME_COLORS = {
    red: { main: '#d7262e', deep: '#9e161d', light: '#ff7a5c', accent: '#ffd166', wheel: ['#e23a2e', '#ffd166', '#c81e2a', '#ffe3a3', '#ef6b4d', '#ffcf5c'] },
    purple: { main: '#7b3fe4', deep: '#5123a6', light: '#b58cff', accent: '#ffcf5c', wheel: ['#7b3fe4', '#ffcf5c', '#5a2bbd', '#ffe3a3', '#9b6bf0', '#ffd97a'] },
    gold: { main: '#c98a12', deep: '#8f5d04', light: '#f7c85a', accent: '#fff1c9', wheel: ['#e0a121', '#b3740a', '#ffd970', '#9c6205', '#f5c451', '#c98a12'] },
    blue: { main: '#2168d8', deep: '#124399', light: '#63a4ff', accent: '#ffd166', wheel: ['#2168d8', '#ffd166', '#1549a8', '#ffe3a3', '#4a8cf0', '#ffcf5c'] },
    pink: { main: '#df3f7d', deep: '#a32054', light: '#ff8fb6', accent: '#ffd9a0', wheel: ['#df3f7d', '#ffd9a0', '#b92862', '#fff0d6', '#f56a9c', '#ffcf9c'] },
    teal: { main: '#0f9b8e', deep: '#086b62', light: '#5ed6c9', accent: '#ffe08a', wheel: ['#0f9b8e', '#ffe08a', '#0a7a70', '#fff0c2', '#38b8ab', '#ffd970'] },
  };
  const TYPE_LABELS = { wheel: '大转盘', scratch: '刮刮奖', shake: '摇一摇抽奖', countdown: '倒计时开奖' };
  const TYPE_ICONS = { wheel: 'wheel', scratch: 'ticket', shake: 'shake', countdown: 'clock' };
  const TYPE_DESCS = {
    wheel: '点击抽奖，转盘转动揭晓奖品',
    scratch: '手指刮开涂层，看看中了什么',
    shake: '摇动手机（或点击按钮）参与抽奖',
    countdown: '到点统一开奖，敬请期待',
  };
  const JOIN_MODE_LABELS = { open: '游客自助加入', list: '仅预录名单', both: '名单 + 游客' };
  const STATUS_LABELS = { draft: '草稿', running: '进行中', ended: '已结束' };
  const STATUS_BADGES = { draft: 'badge-muted', running: 'badge-ok', ended: 'badge-warn' };
  const SOURCE_LABELS = { self: '游客加入', list: '预录名单' };
  const DELIVERY_MODE_LABELS = { express: '快递邮寄', onsite: '线下当面领取', both: '快递邮寄 / 线下当面领取' };
  const DELIVERY_MODE_DESCS = {
    express: '中奖者在结果页填写收货地址，由主办方快递寄出',
    onsite: '中奖者无需填写地址，凭中奖记录线下当面领取',
    both: '中奖者可自行选择快递邮寄（填写地址）或线下当面领取',
  };
  const RECEIVE_METHOD_LABELS = { express: '快递邮寄', onsite: '线下当面领取', '': '未选择' };
  const CLAIM_STATUS_LABELS = {
    none: '',
    pending_method: '待选择领取方式',
    pending_address: '待填写地址',
    pending_ship: '待发货',
    pending_claim: '待线下发放',
    shipped: '已发放',
  };
  const APP_PREFIX = '/app/com-haozi-lottery';
  const PRIZE_IMAGE_RX = /^\/uploads\/prizes\/[A-Za-z0-9_-]{8,80}\.(png|jpg|jpeg|webp)$/;

  // 奖品图片地址：总后台通过统一网关访问时需带应用前缀，其余页面使用根路径
  function assetUrl(url) {
    const s = String(url || '');
    if (!s) return '';
    if (s.startsWith('/uploads/') && location.pathname.startsWith(APP_PREFIX + '/')) return APP_PREFIX + s;
    return s;
  }
  function hasPrizeImage(p) {
    return !!(p && typeof p.image === 'string' && PRIZE_IMAGE_RX.test(p.image));
  }
  // 生成奖品视觉元素：图片优先；否则按内置线性图标或历史单字展示；都未选择时显示“无图标”占位
  function prizeMarkup(p, opts = {}) {
    const tag = opts.tag || 'span';
    const cls = opts.cls || 'prize-badge';
    const size = opts.iconSize || 20;
    const thanks = opts.thanks !== undefined ? !!opts.thanks : !!(p && p.is_thanks);
    if (thanks) {
      return `<${tag} class="${cls} is-thanks-ico" aria-label="谢谢参与">${icon(opts.thanksIcon || 'gift', size)}</${tag}>`;
    }
    if (hasPrizeImage(p)) {
      return `<${tag} class="${cls} has-img"><img class="pk-img" src="${esc(assetUrl(p.image))}" alt="${esc((p && p.name) || '奖品图片')}" loading="lazy" decoding="async"></${tag}>`;
    }
    const info = prizeIconInfo(p && p.icon);
    if (info.key) {
      return `<${tag} class="${cls} has-ico" role="img" aria-label="${esc(info.label)}">${icon(info.key, size)}</${tag}>`;
    }
    if (info.text) {
      return `<${tag} class="${cls}">${esc(info.text)}</${tag}>`;
    }
    return `<${tag} class="${cls} is-empty-ico" role="img" aria-label="未选择图标">${icon('imageOff', size)}</${tag}>`;
  }
  // 奖品图标库：内置线性 SVG 图标；历史单字与表情符号继续兼容展示
  const PRIZE_ICON_OPTIONS = [
    { key: '', label: '无图标', glyph: '' },
    { key: 'gift', label: '礼物', glyph: '礼' },
    { key: 'trophy', label: '奖杯', glyph: '冠' },
    { key: 'medal', label: '奖牌', glyph: '牌' },
    { key: 'ticket', label: '奖券', glyph: '券' },
    { key: 'cash', label: '红包', glyph: '红' },
    { key: 'coin', label: '金币', glyph: '金' },
    { key: 'phone', label: '手机', glyph: '机' },
    { key: 'iphone', label: 'iPhone', glyph: '果' },
    { key: 'ipad', label: 'iPad', glyph: '板' },
    { key: 'macbook', label: 'MacBook', glyph: '本' },
    { key: 'keyboard', label: '机械键盘', glyph: '键' },
    { key: 'headphone', label: '头戴耳机', glyph: '耳' },
    { key: 'earbuds', label: '真无线耳机', glyph: '豆' },
    { key: 'mic', label: '领夹麦克风', glyph: '麦' },
    { key: 'watch', label: '手表', glyph: '表' },
    { key: 'camera', label: '相机', glyph: '拍' },
    { key: 'cup', label: '保温杯', glyph: '杯' },
    { key: 'coffee', label: '咖啡', glyph: '咖' },
    { key: 'drink', label: '饮料', glyph: '饮' },
    { key: 'tea', label: '茶叶', glyph: '茶' },
    { key: 'snack', label: '零食礼包', glyph: '零' },
    { key: 'cake', label: '蛋糕', glyph: '糕' },
    { key: 'bear', label: '玩偶', glyph: '熊' },
    { key: 'car', label: '汽车', glyph: '车' },
    { key: 'flight', label: '机票', glyph: '行' },
    { key: 'hotel', label: '酒店住宿', glyph: '住' },
    { key: 'meal', label: '餐饮', glyph: '餐' },
    { key: 'key', label: '钥匙', glyph: '钥' },
    { key: 'book', label: '笔记本', glyph: '册' },
    { key: 'game', label: '游戏机', glyph: '玩' },
    { key: 'lamp', label: '台灯', glyph: '灯' },
    { key: 'flower', label: '鲜花', glyph: '花' },
    { key: 'speaker', label: '音箱', glyph: '音' },
    { key: 'powerbank', label: '充电宝', glyph: '电' },
    { key: 'bag', label: '背包', glyph: '包' },
    { key: 'perfume', label: '香水', glyph: '香' },
    { key: 'pen', label: '钢笔', glyph: '笔' },
    { key: 'umbrella', label: '雨伞', glyph: '伞' },
    { key: 'mystery', label: '盲盒', glyph: '盒' },
  ];
  const PRIZE_ICON_BY_KEY = new Map(PRIZE_ICON_OPTIONS.filter((o) => o.key).map((o) => [o.key, o]));
  const PRIZE_ICONS = PRIZE_ICON_OPTIONS.filter((o) => o.key).map((o) => o.key);
  // 历史单字标识到内置图标的映射；未收录的单字继续按原字展示
  const LEGACY_GLYPH_TO_ICON = {
    '礼': 'gift', '杯': 'cup', '一': 'medal', '二': 'medal', '三': 'medal', '券': 'ticket',
    '红': 'cash', '金': 'coin', '币': 'coin', '机': 'phone', '本': 'macbook', '耳': 'headphone',
    '表': 'watch', '拍': 'camera', '饮': 'drink', '茶': 'tea', '谢': 'gift', '庆': 'cake',
    '糕': 'cake', '熊': 'bear', '车': 'car', '行': 'flight', '住': 'hotel', '餐': 'meal',
    '钥': 'key', '册': 'book', '玩': 'game', '灯': 'lamp', '花': 'flower', '冠': 'trophy',
    '牌': 'medal', '键': 'keyboard', '零': 'snack', '手': 'phone', '板': 'ipad', '麦': 'mic',
    '克': 'mic', '咖': 'coffee', '伞': 'umbrella', '箱': 'speaker', '电': 'powerbank', '包': 'bag',
    '香': 'perfume', '笔': 'pen', '盒': 'mystery',
  };
  // 兼容早期用表情符号保存的奖品图标数据
  const LEGACY_PRIZE_ICONS = {
    '🎁': '礼', '🏆': '冠', '🥇': '一', '🥈': '二', '🥉': '三', '🎫': '券', '🧧': '红', '💰': '金',
    '📱': '机', '💻': '本', '⌨️': '键', '⌨': '键', '🎧': '耳', '⌚': '表', '📷': '拍', '🥤': '饮',
    '☕': '咖', '🍀': '谢', '🎉': '庆', '🎂': '糕', '🧸': '熊', '🚲': '车', '✈️': '行', '✈': '行',
    '🏨': '住', '🍽️': '餐', '🍽': '餐', '🔑': '钥', '📒': '册', '🎮': '玩', '💡': '灯', '🪙': '币', '🌹': '花',
  };
  const CONFETTI_COLORS = ['#e7b04b', '#c22a22', '#2f8f6b', '#2c6bb3', '#d9793f', '#b989c9', '#f0c987', '#912018'];

  // ---------- 内联 SVG 图标（线性、16px、继承文字颜色） ----------
  const ICON_PATHS = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    store: '<path d="M4 10v10h16V10"/><path d="M3 10l2-6h14l2 6"/><path d="M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0V4z"/><path d="M8 6H5v2a3 3 0 0 0 3 3M16 6h3v2a3 3 0 0 1-3 3"/><path d="M12 13v4M8 21h8M10 17h4"/>',
    settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2L5.5 5.5"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    package: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7L12 12l8.7-5M12 22V12M7.5 4.3l9 5.2"/>',
    truck: '<path d="M1 4h14v12H1z"/><path d="M15 8h4l3 3v5h-7V8z"/><circle cx="5.5" cy="18.5" r="2.2"/><circle cx="17.5" cy="18.5" r="2.2"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 7l-10 6L2 7"/>',
    pin: '<path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
    gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
    wheel: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.2"/><path d="M12 3v6.8M12 14.2V21M3 12h6.8M14.2 12H21M5.6 5.6l4.8 4.8M13.6 13.6l4.8 4.8M18.4 5.6l-4.8 4.8M10.4 13.6l-4.8 4.8"/>',
    ticket: '<path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V8z"/><path d="M14 6v3M14 11v2M14 15v3"/>',
    shake: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2M4 7L2 9l2 2M20 7l2 2-2 2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
    download: '<path d="M12 3v12M7 11l5 5 5-5M4 21h16"/>',
    upload: '<path d="M12 21V9M7 13l5-5 5 5M4 3h16"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2M17 6l3 3M14 9l2.5 2.5"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    screen: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    alert: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    close: '<path d="M18 6L6 18M6 6l12 12"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>',
    external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6M10 14L21 3"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>',
    play: '<path d="M6 4l14 8-14 8z"/>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>',
    chevronRight: '<path d="M9 6l6 6-6 6"/>',
    arrowLeft: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v.01M14 20v.01M20 20v.01M17 20h.01M20 17h.01"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
    home: '<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18h1.6a2.4 2.4 0 0 0 2-3.7 2.4 2.4 0 0 1 2-3.7H19a2 2 0 0 0 2-2A8.9 8.9 0 0 0 12 3z"/><circle cx="7.6" cy="11" r=".9" fill="currentColor" stroke="none"/><circle cx="10.4" cy="7.5" r=".9" fill="currentColor" stroke="none"/><circle cx="14.6" cy="7.7" r=".9" fill="currentColor" stroke="none"/><circle cx="17.2" cy="11" r=".9" fill="currentColor" stroke="none"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    // 奖品线性图标（与 PRIZE_ICON_OPTIONS 对应）
    imageOff: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9" r="1.4"/><path d="M4 17l4.6-4.6 3.4 3.4 2.2-2.2L20 18.4"/><path d="M3 3l18 18"/>',
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.2"/><path d="M10.5 5.2h3"/><circle cx="12" cy="18.2" r=".9"/>',
    iphone: '<rect x="7" y="2.5" width="10" height="19" rx="2.6"/><rect x="10" y="4.6" width="4" height="1.6" rx=".8"/><path d="M10.5 18.4h3"/>',
    ipad: '<rect x="4" y="2.5" width="16" height="19" rx="2.4"/><path d="M10.5 18.4h3"/>',
    macbook: '<path d="M4 5h16a1 1 0 0 1 1 1v8.5H3V6a1 1 0 0 1 1-1z"/><path d="M1.5 18.5h21l-2-4H3.5z"/>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    headphone: '<path d="M4 13v-1a8 8 0 0 1 16 0v1"/><rect x="3" y="13" width="4" height="7" rx="1.6"/><rect x="17" y="13" width="4" height="7" rx="1.6"/>',
    earbuds: '<path d="M7.5 4a3 3 0 0 0-3 3c0 1.5.9 2.9 2.2 3.6V18a1.5 1.5 0 0 0 3 0v-7.4A4.2 4.2 0 0 0 10.5 7a3 3 0 0 0-3-3z"/><path d="M16.5 4a3 3 0 0 1 3 3c0 1.5-.9 2.9-2.2 3.6V18a1.5 1.5 0 0 1-3 0v-7.4A4.2 4.2 0 0 1 13.5 7a3 3 0 0 1 3-3z"/>',
    mic: '<rect x="8.5" y="2.5" width="7" height="9" rx="2.2"/><path d="M10.8 5.5h2.4M10.8 8h2.4"/><path d="M12 11.5v3"/><path d="M9.5 17.5h5l.8 3h-6.6z"/>',
    watch: '<circle cx="12" cy="12" r="4.8"/><path d="M9.3 7.5L8.5 3h7l-.8 4.5M9.3 16.5L8.5 21h7l-.8-4.5"/><path d="M12 9.8V12l1.6 1"/>',
    camera: '<path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.2l1.1-2h8.4l1.1 2h2.2A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/><circle cx="12" cy="13" r="3.6"/><path d="M17.6 9.8h.01"/>',
    cup: '<path d="M7 6h10l-.8 12.5a2 2 0 0 1-2 1.8h-4.4a2 2 0 0 1-2-1.8z"/><path d="M8.4 6V3.5h7.2V6"/><path d="M7.7 11h8.6"/>',
    coffee: '<path d="M4 9h13v5.5a4.5 4.5 0 0 1-4.5 4.5h-4A4.5 4.5 0 0 1 4 14.5z"/><path d="M17 10.5h1.4a2.5 2.5 0 0 1 0 5H17"/><path d="M8 3.5v2M12 3.5v2"/>',
    drink: '<path d="M6 8h12l-1.2 11.2a2 2 0 0 1-2 1.8H9.2a2 2 0 0 1-2-1.8z"/><path d="M5 8h14"/><path d="M13.5 8l2-4.5h2"/><path d="M8.2 12h7.6"/>',
    tea: '<path d="M4.5 19.5c0-8.5 5-13.5 15-14 0 9.5-5.2 14-15 14z"/><path d="M4.5 19.5c3.2-4.3 7-7 11.5-8.8"/>',
    snack: '<path d="M5.5 8h13l1.5 11.2a1.6 1.6 0 0 1-1.6 1.8H5.6A1.6 1.6 0 0 1 4 19.2z"/><path d="M8.5 8l1.2-4h4.6L15.5 8"/><path d="M9.5 12.5h.01M12 13.8h.01M14.5 12.5h.01M10.8 16.8h.01M13.2 16.8h.01"/>',
    cake: '<path d="M4 20h16M5.5 20v-7a1.5 1.5 0 0 1 1.5-1.5h10a1.5 1.5 0 0 1 1.5 1.5v7"/><path d="M5.5 15c1.8 0 1.9-1.4 3.25-1.4S10.2 15 12 15s1.9-1.4 3.25-1.4S16.7 15 18.5 15"/><path d="M9 11.5V8M15 11.5V8"/><circle cx="9" cy="6.2" r=".7"/><circle cx="15" cy="6.2" r=".7"/>',
    bear: '<circle cx="12" cy="13.8" r="5.8"/><circle cx="6.4" cy="7.2" r="2.2"/><circle cx="17.6" cy="7.2" r="2.2"/><circle cx="9.8" cy="12.8" r=".7" fill="currentColor" stroke="none"/><circle cx="14.2" cy="12.8" r=".7" fill="currentColor" stroke="none"/><path d="M10.8 16c.7.8 1.7.8 2.4 0"/>',
    car: '<path d="M5.2 11L6.8 7.4A2 2 0 0 1 8.6 6.2h6.8a2 2 0 0 1 1.8 1.2L18.8 11"/><rect x="3" y="11" width="18" height="6" rx="1.8"/><circle cx="7.3" cy="17" r="1.8"/><circle cx="16.7" cy="17" r="1.8"/><path d="M6 14h.01M18 14h.01"/>',
    flight: '<path d="M21.5 2.5L2.8 9.7l6.6 3.1 3.1 6.6z"/><path d="M21.5 2.5L9.4 12.8"/>',
    hotel: '<path d="M3 20V5M3 20h18M21 20v-8.5a2 2 0 0 0-2-2H9V20"/><path d="M6 8v.01M6 12v.01M6 16v.01"/>',
    meal: '<path d="M6 3v5.5a2 2 0 0 0 4 0V3M8 3v18"/><path d="M16 3c-1.8 0-3 2.2-3 5.5 0 2.2 1.2 3.5 3 3.5s3-1.3 3-3.5C19 5.2 17.8 3 16 3zM16 12v9"/>',
    book: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v18"/><path d="M12.5 8h3.5M12.5 12h3.5"/>',
    game: '<path d="M7 8h10a5 5 0 0 1 4.8 6.4l-.7 2.6a2.4 2.4 0 0 1-4.3.7L15.5 16h-7l-1.3 1.7a2.4 2.4 0 0 1-4.3-.7l-.7-2.6A5 5 0 0 1 7 8z"/><path d="M8.5 11v3M7 12.5h3M15.5 11.5h.01M17.5 13.5h.01"/>',
    lamp: '<path d="M9 3h6l4 8H5z"/><path d="M12 11v7M8 21h8M9 18h6"/>',
    flower: '<path d="M12 12.8c-3.2 0-5.5-2-5.5-4.9V4.2L9.6 6 12 3l2.4 3 3.1-1.8v3.7c0 2.9-2.3 4.9-5.5 4.9z"/><path d="M12 12.8V21M12 17.2c1.5-1.9 3.8-2.4 6-1.9-.3 2.5-2.4 4.3-6 3.5"/>',
    speaker: '<rect x="5.5" y="2.5" width="13" height="19" rx="2.2"/><circle cx="12" cy="14.2" r="3.5"/><circle cx="12" cy="14.2" r=".9"/><path d="M12 6.2v.01"/>',
    powerbank: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.2"/><path d="M12.9 7l-2.8 5h3.8l-2.8 5"/><path d="M9.3 5.5h1.4"/>',
    bag: '<path d="M5 8.5h14l1 11.4a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 19.9z"/><path d="M9 8.5V7a3 3 0 0 1 6 0v1.5"/>',
    perfume: '<rect x="7.5" y="8.5" width="9" height="12" rx="2"/><path d="M10 8.5V5.5h4v3M11 3.5h2v2h-2z"/><path d="M10.2 13h3.6"/>',
    pen: '<path d="M4 20l4.2-1.1L18.8 8.3a2.1 2.1 0 0 0-3-3L5.2 15.9z"/><path d="M14.6 6.5l3 3M4 20l1-4.1"/>',
    umbrella: '<path d="M3 12a9 9 0 0 1 18 0z"/><path d="M12 12v6.5a2 2 0 0 0 4 0M12 3v2"/>',
    mystery: '<path d="M4 9.5l8-3.8 8 3.8v9.2l-8 3.3-8-3.3z"/><path d="M4 9.5l8 3.4 8-3.4M12 12.9v9.9"/><path d="M9.6 6.7L12 3l2.4 3.7"/>',
  };

  function icon(name, size) {
    const p = ICON_PATHS[name] || ICON_PATHS.info;
    const s = Number(size) || 16;
    return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${p}</svg>`;
  }

  // 把静态 HTML 中的 <span class="ico" data-icon="xxx"></span> 填充为 SVG
  function hydrateIcons(root) {
    qsa('[data-icon]', root || document).forEach((node) => {
      if (!node || node.dataset.iconReady === '1') return;
      const name = node.getAttribute('data-icon');
      const size = Number(node.getAttribute('data-size')) || 16;
      node.classList.add('ico');
      node.innerHTML = icon(name, size);
      node.dataset.iconReady = '1';
    });
  }

  function typeIcon(type, size) {
    return icon(TYPE_ICONS[type] || 'gift', size || 16);
  }

  // 解析奖品图标：内置键返回 key，历史单字/表情符号映射为内置键，未收录汉字按历史文本保留
  function prizeIconInfo(value) {
    const raw = String(value === undefined || value === null ? '' : value).trim();
    if (!raw) return { key: '', text: '', label: '无图标' };
    if (PRIZE_ICON_BY_KEY.has(raw)) {
      const def = PRIZE_ICON_BY_KEY.get(raw);
      return { key: raw, text: '', label: def.label };
    }
    // 未收录的英文键统一按无图标处理，避免把截断后的英文串直接显示出来
    if (/^[a-z][a-z0-9-]*$/.test(raw)) return { key: '', text: '', label: '无图标' };
    const chars = Array.from(raw);
    const glyph = LEGACY_PRIZE_ICONS[raw] || LEGACY_PRIZE_ICONS[chars[0]] || chars[0];
    if (LEGACY_GLYPH_TO_ICON[glyph]) {
      const key = LEGACY_GLYPH_TO_ICON[glyph];
      return { key, text: '', label: PRIZE_ICON_BY_KEY.get(key).label };
    }
    if (/[\p{L}\p{N}]/u.test(glyph)) return { key: '', text: glyph, label: '自定义标识「' + glyph + '」' };
    return { key: '', text: '', label: '无图标' };
  }

  function prizeIconId(value) {
    const info = prizeIconInfo(value);
    if (info.key) return info.key;
    return info.text ? 'text:' + info.text : '';
  }

  // 奖品图标单字：用于抽奖转盘扇区与短文本；新数据为内置图标键，旧数据为单字或表情符号
  function prizeGlyph(value, fallback) {
    const info = prizeIconInfo(value);
    if (info.key) return PRIZE_ICON_BY_KEY.get(info.key).glyph;
    if (info.text) return info.text;
    return fallback === undefined ? '礼' : String(fallback);
  }

  function prizeBadge(value, cls) {
    return prizeMarkup({ icon: value }, { cls: 'prize-badge' + (cls ? ' ' + cls : '') });
  }

  // ---------- 基础工具 ----------
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function qs(sel, root) { return (root || document).querySelector(sel); }
  function qsa(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) node.setAttribute(k, '');
        else node.setAttribute(k, String(v));
      }
    }
    const add = (c) => {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) { c.forEach(add); return; }
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    };
    children.forEach(add);
    return node;
  }

  function debounce(fn, ms) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  // ---------- 时间格式 ----------
  function toDate(v) {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  function fmtDateTime(v) {
    const d = toDate(v);
    if (!d) return '—';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function fmtShort(v) {
    const d = toDate(v);
    if (!d) return '—';
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function fmtTime(v) {
    const d = toDate(v);
    if (!d) return '—';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }
  function fmtDate(v) {
    const d = toDate(v);
    if (!d) return '—';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  function renderDateTimeValue(v) {
    const s = String(v || '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(s);
    return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : s;
  }
  function toLocalInput(v) {
    const d = toDate(v);
    if (!d) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function fromLocalInput(v) {
    if (!v) return '';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  // 活动时间允许范围：从应用安装时间起最长 100 年，由服务端 /api/merchant-auth/me 的 date_bounds 下发
  // 未获取到服务端范围时以当前时刻向下取整到分钟作为临时下限，上限为之后 100 年
  let dtBounds = null;
  function dtFormatLocal(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function dtBoundsFromMs(minMs, maxMs) {
    const min = dtFormatLocal(minMs);
    const max = dtFormatLocal(maxMs);
    return { min, max, minMs, maxMs, minText: min.replace('T', ' '), maxText: max.replace('T', ' ') };
  }
  function setDateBounds(bounds) {
    if (!bounds) return false;
    const minMs = Number(bounds.min_ms !== undefined ? bounds.min_ms : bounds.minMs);
    const maxMs = Number(bounds.max_ms !== undefined ? bounds.max_ms : bounds.maxMs);
    if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || maxMs <= minMs) return false;
    dtBounds = dtBoundsFromMs(Math.floor(minMs / 60000) * 60000, Math.floor(maxMs / 60000) * 60000);
    // 已渲染的日期输入框同步更新范围提示
    qsa('input[data-dt-input]').forEach((input) => {
      input.dataset.dtMin = dtBounds.min;
      input.dataset.dtMax = dtBounds.max;
    });
    if (dtActive) dtRender(dtActive);
    return true;
  }
  function datetimeInputBounds() {
    if (dtBounds) return dtBounds;
    const now = Date.now();
    const minMs = Math.floor(now / 60000) * 60000;
    const end = new Date(minMs);
    end.setFullYear(end.getFullYear() + 100);
    return dtBoundsFromMs(minMs, Math.floor(end.getTime() / 60000) * 60000);
  }
  function validDateTimeInput(v) {
    if (!v) return true;
    const b = datetimeInputBounds();
    const t = new Date(v).getTime();
    return Number.isFinite(t) && t >= b.minMs && t <= b.maxMs;
  }

  // ---------- 自定义下拉（不用原生 select 弹层，保留真实 select 负责取值与 change 事件） ----------
  const csRecords = new WeakMap();
  const csState = { select: null, wrap: null, valueEl: null, menu: null, optionEls: [], active: -1 };
  let csUid = 0;

  function csClose(restoreFocus) {
    const st = csState;
    if (!st.menu) return;
    const wrap = st.wrap;
    const menu = st.menu;
    st.select = null; st.wrap = null; st.valueEl = null; st.menu = null; st.optionEls = []; st.active = -1;
    if (wrap) {
      wrap.setAttribute('aria-expanded', 'false');
      wrap.removeAttribute('aria-controls');
      wrap.removeAttribute('aria-activedescendant');
    }
    if (menu && menu.parentNode) menu.parentNode.removeChild(menu);
    if (restoreFocus && wrap && wrap.isConnected && typeof wrap.focus === 'function') {
      try { wrap.focus({ preventScroll: true }); } catch (_) { try { wrap.focus(); } catch (_) {} }
    }
  }

  function csSync(select) {
    const rec = csRecords.get(select);
    if (!rec) return;
    const opt = select.selectedIndex >= 0 ? select.options[select.selectedIndex] : null;
    const text = opt ? opt.textContent : '';
    if (rec.valueEl.textContent !== text) rec.valueEl.textContent = text;
    if (text) rec.valueEl.title = text; else rec.valueEl.removeAttribute('title');
    const disabled = !!select.disabled;
    rec.wrap.classList.toggle('is-disabled', disabled);
    rec.wrap.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    rec.wrap.tabIndex = disabled ? -1 : 0;
    if (disabled && csState.select === select) csClose(false);
  }

  function csSetActive(idx, scroll) {
    const st = csState;
    const opts = st.optionEls;
    if (!st.menu || idx < 0 || idx >= opts.length || idx === st.active) return;
    if (st.active >= 0 && opts[st.active]) opts[st.active].classList.remove('is-active');
    st.active = idx;
    const el = opts[idx];
    if (!el) return;
    el.classList.add('is-active');
    if (st.wrap) st.wrap.setAttribute('aria-activedescendant', el.id);
    if (scroll) {
      const mr = st.menu.getBoundingClientRect();
      const or = el.getBoundingClientRect();
      if (or.top < mr.top) st.menu.scrollTop -= (mr.top - or.top) + 4;
      else if (or.bottom > mr.bottom) st.menu.scrollTop += (or.bottom - mr.bottom) + 4;
    }
  }

  function csMove(delta) {
    const st = csState;
    const opts = st.optionEls;
    const n = opts.length;
    if (!n) return;
    if (st.active < 0) {
      for (let i = 0; i < n; i++) {
        const idx = delta >= 0 ? i : n - 1 - i;
        if (!opts[idx].disabled) { csSetActive(idx, true); return; }
      }
      return;
    }
    let i = st.active;
    for (let k = 0; k < n; k++) {
      i = (i + delta + n) % n;
      if (!opts[i].disabled) { csSetActive(i, true); return; }
    }
  }

  function csEdge(last) {
    const opts = csState.optionEls;
    const n = opts.length;
    for (let k = 0; k < n; k++) {
      const idx = last ? n - 1 - k : k;
      if (!opts[idx].disabled) { csSetActive(idx, true); return; }
    }
  }

  function csChoose(index, restoreFocus) {
    const select = csState.select;
    if (!select || !csState.menu) return;
    const opt = select.options[index];
    if (!opt || opt.disabled) return;
    const prevIndex = select.selectedIndex;
    const prevValue = select.value;
    csClose(false);
    try { select.selectedIndex = index; } catch (_) { return; }
    csSync(select);
    if (prevIndex !== index || select.value !== prevValue) {
      try { select.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
    }
    if (restoreFocus) {
      const rec = csRecords.get(select);
      if (rec && rec.wrap && rec.wrap.isConnected) {
        try { rec.wrap.focus({ preventScroll: true }); } catch (_) {}
      }
    }
  }

  function csOpen(select, wrap) {
    if (!select || select.disabled) return;
    csClose(false);
    const opts = Array.from(select.options);
    const menu = document.createElement('div');
    menu.className = 'cs-menu';
    menu.id = 'cs-menu-' + (++csUid);
    menu.setAttribute('role', 'listbox');
    if (wrap.closest('.dt-panel')) menu.dataset.csInDt = '1';
    const label = wrap.getAttribute('aria-label');
    if (label) menu.setAttribute('aria-label', label);
    const optionEls = [];
    opts.forEach((opt, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cs-option';
      b.id = menu.id + '-opt-' + idx;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', idx === select.selectedIndex ? 'true' : 'false');
      if (opt.disabled) { b.disabled = true; b.setAttribute('aria-disabled', 'true'); }
      const text = opt.textContent || '';
      b.textContent = text;
      b.title = text;
      b.addEventListener('mousedown', (ev) => ev.preventDefault());
      b.addEventListener('mouseenter', () => { if (!b.disabled) { const i = optionEls.indexOf(b); if (i >= 0) csSetActive(i, false); } });
      b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); csChoose(idx, true); });
      optionEls.push(b);
      menu.appendChild(b);
    });
    if (!opts.length) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = '暂无可选项';
      menu.appendChild(empty);
    }
    document.body.appendChild(menu);
    csState.select = select;
    csState.wrap = wrap;
    csState.menu = menu;
    csState.optionEls = optionEls;
    csState.active = -1;
    wrap.setAttribute('aria-expanded', 'true');
    wrap.setAttribute('aria-controls', menu.id);
    wrap.removeAttribute('aria-activedescendant');

    // 定位：优先向下展开，底部空间不足且上方更大时向上展开
    const rect = wrap.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const maxW = Math.max(rect.width, Math.min(vw - 16, 360));
    menu.style.minWidth = Math.round(rect.width) + 'px';
    menu.style.maxWidth = Math.round(maxW) + 'px';
    const mw = menu.getBoundingClientRect().width;
    let left = rect.left;
    if (left + mw > vw - 8) left = vw - 8 - mw;
    if (left < 8) left = 8;
    menu.style.left = Math.round(left) + 'px';

    const below = vh - rect.bottom - 8;
    const above = rect.top - 8;
    const naturalH = menu.getBoundingClientRect().height;
    let top;
    if (naturalH > below && above > below) {
      const maxH = Math.max(96, Math.min(above, vh - 16));
      menu.style.maxHeight = Math.floor(maxH) + 'px';
      const mh = menu.getBoundingClientRect().height;
      top = Math.max(8, Math.min(rect.top - 4 - mh, vh - 8 - mh));
    } else {
      const maxH = Math.max(96, Math.min(below, vh - 16));
      menu.style.maxHeight = Math.floor(maxH) + 'px';
      const mh = menu.getBoundingClientRect().height;
      top = Math.max(8, Math.min(rect.bottom + 4, vh - 8 - mh));
    }
    menu.style.top = Math.round(top) + 'px';

    let active = select.selectedIndex;
    if (active < 0 || active >= optionEls.length || optionEls[active].disabled) {
      active = optionEls.findIndex((el) => !el.disabled);
    }
    if (active >= 0) csSetActive(active, true);
  }

  function csOnPointerDown(e) {
    const st = csState;
    if (!st.menu) return;
    const t = e.target;
    if (t && st.menu.contains(t)) return;
    if (t && st.wrap && st.wrap.contains(t)) return;
    csClose(false);
  }
  function csOnScroll(e) {
    const st = csState;
    if (!st.menu) return;
    const t = e.target;
    if (t && t.nodeType && t.isConnected && (t === st.menu || st.menu.contains(t))) return;
    csClose(false);
  }
  function csOnKey(e) {
    if (!csState.menu) return;
    const k = e.key;
    if (k === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); csMove(1); }
    else if (k === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); csMove(-1); }
    else if (k === 'Home') { e.preventDefault(); e.stopPropagation(); csEdge(false); }
    else if (k === 'End') { e.preventDefault(); e.stopPropagation(); csEdge(true); }
    else if (k === 'Enter' || k === ' ') {
      e.preventDefault(); e.stopPropagation();
      if (csState.active >= 0) csChoose(csState.active, true);
    } else if (k === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation(); csClose(true);
    } else if (k === 'Tab') {
      csClose(false);
    }
  }
  document.addEventListener(window.PointerEvent ? 'pointerdown' : 'mousedown', csOnPointerDown, true);
  document.addEventListener('scroll', csOnScroll, true);
  window.addEventListener('resize', () => csClose(false), true);
  document.addEventListener('keydown', csOnKey, true);

  function enhanceSelect(select) {
    if (!select || select.dataset.csReady === '1' || select.closest('.cs-menu')) return;
    if (!select.parentNode) return;
    select.dataset.csReady = '1';
    const wrap = document.createElement('div');
    wrap.className = 'cs ' + select.className;
    wrap.setAttribute('role', 'combobox');
    wrap.setAttribute('aria-haspopup', 'listbox');
    wrap.setAttribute('aria-expanded', 'false');
    wrap.tabIndex = 0;
    const aria = select.getAttribute('aria-label');
    if (aria) wrap.setAttribute('aria-label', aria);
    if (select.title) wrap.title = select.title;
    const valueEl = document.createElement('span');
    valueEl.className = 'cs-value';
    const arrowEl = document.createElement('span');
    arrowEl.className = 'cs-arrow';
    arrowEl.setAttribute('aria-hidden', 'true');
    arrowEl.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(valueEl);
    wrap.appendChild(arrowEl);
    wrap.appendChild(select);
    select.classList.add('cs-native');
    select.setAttribute('aria-hidden', 'true');
    select.tabIndex = -1;
    csRecords.set(select, { wrap, valueEl, select });
    // 拦截实例上的 value 赋值，让代码设置筛选项时同步更新显示文本
    try {
      const proto = window.HTMLSelectElement && HTMLSelectElement.prototype;
      const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
      if (desc && desc.get && desc.set) {
        Object.defineProperty(select, 'value', {
          configurable: true,
          enumerable: false,
          get() { return desc.get.call(this); },
          set(v) { desc.set.call(this, v); csSync(select); },
        });
      }
    } catch (_) {}
    select.addEventListener('change', () => csSync(select));
    wrap.addEventListener('click', (e) => {
      if (select.disabled) return;
      e.preventDefault();
      if (csState.wrap === wrap) csClose(false);
      else { csSync(select); csOpen(select, wrap); }
    });
    wrap.addEventListener('keydown', (e) => {
      if (select.disabled || csState.menu) return;
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        csSync(select);
        csOpen(select, wrap);
        if (e.key === 'ArrowDown') csMove(1);
        else if (e.key === 'ArrowUp') csMove(-1);
      }
    });
    csSync(select);
  }

  function enhanceSelects(root) {
    const scope = root || document;
    if (scope.nodeType === 1 && scope.matches && scope.matches('select.select')) enhanceSelect(scope);
    if (scope.querySelectorAll) scope.querySelectorAll('select.select').forEach((s) => enhanceSelect(s));
  }

  let csObserver = null;
  function initSelects() {
    enhanceSelects(document);
    if (csObserver || typeof MutationObserver !== 'function') return;
    const host = document.body || document.documentElement;
    if (!host) return;
    csObserver = new MutationObserver((muts) => {
      if (csState.menu && (!csState.wrap || !csState.wrap.isConnected)) csClose(false);
      for (let i = 0; i < muts.length; i++) {
        const added = muts[i].addedNodes || [];
        for (let j = 0; j < added.length; j++) {
          const n = added[j];
          if (!n || n.nodeType !== 1) continue;
          if (n.matches && n.matches('select.select')) enhanceSelect(n);
          else if (n.querySelectorAll) n.querySelectorAll('select.select').forEach((s) => enhanceSelect(s));
        }
      }
    });
    csObserver.observe(host, { childList: true, subtree: true });
  }

  // ---------- 自定义日期时间选择 ----------
  // 原生 datetime-local 在部分浏览器可选到 275760 年，这里改为只读输入框 + 限定年份的日历面板
  const DT_WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  const dtStates = new WeakMap();
  let dtActive = null;

  function dateTimeField(opts = {}) {
    const b = datetimeInputBounds();
    const value = validDateTimeInput(opts.value) ? String(opts.value || '') : '';
    return `<div class="dt-field" data-dt-field>
      <input class="input dt-input"${opts.id ? ` id="${esc(opts.id)}"` : ''}${opts.name ? ` name="${esc(opts.name)}"` : ''} type="text" value="${esc(renderDateTimeValue(value))}" placeholder="${esc(opts.placeholder || '点击选择日期和时间')}" readonly autocomplete="off" inputmode="none" data-dt-input data-dt-value="${esc(value)}" data-dt-min="${b.min}" data-dt-max="${b.max}"${opts.disabled ? ' disabled' : ''}>
      <span class="dt-cal" aria-hidden="true">${icon('calendar', 15)}</span>
      <div class="dt-panel" hidden></div>
    </div>`;
  }

  function dtParts(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(v || ''));
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    const dt = new Date(y, mo - 1, d, h, mi);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return { y, mo, d, h, mi };
  }
  function dtString(y, mo, d, h, mi) {
    return `${y}-${pad2(mo)}-${pad2(d)}T${pad2(h)}:${pad2(mi)}`;
  }
  function dtYears() {
    const b = datetimeInputBounds();
    return {
      minY: Number(b.min.slice(0, 4)), maxY: Number(b.max.slice(0, 4)),
      minMs: b.minMs, maxMs: b.maxMs, minText: b.minText, maxText: b.maxText,
    };
  }
  function dtState(input) {
    let st = dtStates.get(input);
    if (st) return st;
    const wrap = input.closest('[data-dt-field]');
    const panel = wrap ? wrap.querySelector('.dt-panel') : null;
    if (!wrap || !panel) return null;
    st = { input, wrap, panel, viewY: 0, viewM: 0, hour: 0, minute: 0 };
    dtStates.set(input, st);
    panel.addEventListener('click', onDtPanelClick);
    panel.addEventListener('change', onDtPanelChange);
    return st;
  }
  function dtSetValue(st, value) {
    st.input.value = renderDateTimeValue(value);
    st.input.dataset.dtValue = value || '';
    st.input.dispatchEvent(new Event('input', { bubbles: true }));
    st.input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function dtClose(blur) {
    if (!dtActive) return;
    const st = dtActive;
    dtActive = null;
    st.panel.hidden = true;
    st.input.classList.remove('dt-open');
    if (blur) { try { st.input.blur(); } catch (_) {} }
  }
  function dtOpen(input) {
    if (input.disabled) return;
    if (dtActive && dtActive.input === input) return;
    dtClose(false);
    const st = dtState(input);
    if (!st) return;
    const now = new Date();
    const p = dtParts(st.input.dataset.dtValue || st.input.value) || { y: now.getFullYear(), mo: now.getMonth() + 1, h: now.getHours(), mi: now.getMinutes() };
    st.viewY = p.y; st.viewM = p.mo; st.hour = p.h; st.minute = p.mi;
    dtActive = st;
    dtRender(st);
    const rect = st.input.getBoundingClientRect();
    st.panel.classList.toggle('is-above', window.innerHeight - rect.bottom < 380 && rect.top > 380);
    st.panel.hidden = false;
    st.input.classList.add('dt-open');
  }
  function dtRender(st) {
    const yr = dtYears();
    const sel = dtParts(st.input.dataset.dtValue || st.input.value);
    const now = new Date();
    let yearOpts = '', monthOpts = '', hourOpts = '', minuteOpts = '';
    for (let y = yr.minY; y <= yr.maxY; y++) yearOpts += `<option value="${y}"${y === st.viewY ? ' selected' : ''}>${y}</option>`;
    for (let m = 1; m <= 12; m++) monthOpts += `<option value="${m}"${m === st.viewM ? ' selected' : ''}>${pad2(m)}</option>`;
    for (let h = 0; h < 24; h++) hourOpts += `<option value="${h}"${h === st.hour ? ' selected' : ''}>${pad2(h)}</option>`;
    for (let m = 0; m < 60; m++) minuteOpts += `<option value="${m}"${m === st.minute ? ' selected' : ''}>${pad2(m)}</option>`;
    const lead = new Date(st.viewY, st.viewM - 1, 1).getDay();
    const days = new Date(st.viewY, st.viewM, 0).getDate();
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span class="dt-day is-blank"></span>';
    for (let d = 1; d <= days; d++) {
      const t = new Date(st.viewY, st.viewM - 1, d).getTime();
      const off = t < yr.minMs || t > yr.maxMs;
      const picked = sel && sel.y === st.viewY && sel.mo === st.viewM && sel.d === d;
      const today = now.getFullYear() === st.viewY && now.getMonth() + 1 === st.viewM && now.getDate() === d;
      cells += `<button type="button" class="dt-day${picked ? ' is-picked' : ''}${today ? ' is-today' : ''}" data-dt-day="${d}"${off ? ' disabled' : ''}>${d}</button>`;
    }
    const canPrev = st.viewY > yr.minY || (st.viewY === yr.minY && st.viewM > 1);
    const canNext = st.viewY < yr.maxY || (st.viewY === yr.maxY && st.viewM < 12);
    st.panel.innerHTML = `
      <div class="dt-bar">
        <button type="button" class="dt-nav" data-dt-act="prev"${canPrev ? '' : ' disabled'}>上月</button>
        <span class="dt-selects"><select class="select dt-sel" data-dt-part="year" aria-label="年份">${yearOpts}</select><span>年</span><select class="select dt-sel" data-dt-part="month" aria-label="月份">${monthOpts}</select><span>月</span></span>
        <button type="button" class="dt-nav" data-dt-act="next"${canNext ? '' : ' disabled'}>下月</button>
      </div>
      <div class="dt-week">${DT_WEEK.map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="dt-grid">${cells}</div>
      <div class="dt-time">
        <span class="dt-time-label">时间</span>
        <select class="select dt-sel" data-dt-part="hour" aria-label="小时">${hourOpts}</select><span>:</span><select class="select dt-sel" data-dt-part="minute" aria-label="分钟">${minuteOpts}</select>
        <button type="button" class="dt-now" data-dt-act="now">现在</button>
      </div>
      <div class="dt-foot">
        <span class="dt-range">可选范围：${yr.minText} 至 ${yr.maxText}</span>
        <div class="dt-foot-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-dt-act="clear">清空</button>
          <button type="button" class="btn btn-primary btn-sm" data-dt-act="done">完成</button>
        </div>
      </div>`;
    enhanceSelects(st.panel);
  }
  function onDtPanelClick(e) {
    const st = dtActive;
    if (!st || !st.panel.contains(e.target)) return;
    const dayBtn = e.target.closest('[data-dt-day]');
    if (dayBtn && !dayBtn.disabled) {
      dtSetValue(st, dtString(st.viewY, st.viewM, Number(dayBtn.dataset.dtDay), st.hour, st.minute));
      dtRender(st);
      return;
    }
    const act = e.target.closest('[data-dt-act]');
    if (!act || act.disabled) return;
    const a = act.dataset.dtAct;
    if (a === 'prev' || a === 'next') {
      const yr = dtYears();
      let y = st.viewY, m = st.viewM + (a === 'next' ? 1 : -1);
      if (m < 1) { m = 12; y -= 1; }
      if (m > 12) { m = 1; y += 1; }
      if (y < yr.minY || y > yr.maxY) return;
      st.viewY = y; st.viewM = m;
      dtRender(st);
    } else if (a === 'now') {
      const yr = dtYears();
      const d = new Date(Math.min(Math.max(Date.now(), yr.minMs), yr.maxMs));
      dtSetValue(st, dtString(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()));
      dtClose(true);
    } else if (a === 'clear') {
      dtSetValue(st, '');
      dtClose(true);
    } else if (a === 'done') {
      dtClose(true);
    }
  }
  function onDtPanelChange(e) {
    const st = dtActive;
    const part = e.target && e.target.dataset ? e.target.dataset.dtPart : '';
    if (!st || !part) return;
    const yr = dtYears();
    const v = Number(e.target.value);
    if (part === 'year') st.viewY = Math.min(Math.max(v, yr.minY), yr.maxY);
    else if (part === 'month') st.viewM = Math.min(Math.max(v, 1), 12);
    else if (part === 'hour') st.hour = Math.min(Math.max(v, 0), 23);
    else if (part === 'minute') st.minute = Math.min(Math.max(v, 0), 59);
    else return;
    if (part === 'year' || part === 'month') dtRender(st);
    else {
      const cur = dtParts(st.input.dataset.dtValue || st.input.value);
      if (cur) dtSetValue(st, dtString(cur.y, cur.mo, cur.d, st.hour, st.minute));
    }
  }
  document.addEventListener('focusin', (e) => {
    const t = e.target;
    if (t && t.matches && t.matches('input[data-dt-input]')) dtOpen(t);
  });
  // 部分环境（含自动化点击）不会派发 focusin，click 兜底保证点输入框或标签都能打开
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const input = t.closest('input[data-dt-input]');
    if (input) { dtOpen(input); return; }
    const label = t.closest('label[for]');
    if (label) {
      const target = document.getElementById(label.getAttribute('for'));
      if (target && target.matches && target.matches('input[data-dt-input]')) dtOpen(target);
    }
  });
  document.addEventListener('mousedown', (e) => {
    if (!dtActive) return;
    const t = e.target;
    if (dtActive.wrap.contains(t)) return;
    if (t && t.closest && t.closest('.cs-menu[data-cs-in-dt="1"]')) return;
    dtClose(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dtActive) { e.stopImmediatePropagation(); dtClose(true); }
  });

  function countdownParts(ms) {
    const left = Math.max(0, Math.floor(ms / 1000));
    return {
      total: left,
      days: Math.floor(left / 86400),
      hours: Math.floor((left % 86400) / 3600),
      minutes: Math.floor((left % 3600) / 60),
      seconds: left % 60,
    };
  }
  function fmtCountdown(ms) {
    const p = countdownParts(ms);
    if (p.total <= 0) return '00:00:00';
    const hh = p.days * 24 + p.hours;
    return `${pad2(hh)}:${pad2(p.minutes)}:${pad2(p.seconds)}`;
  }
  function fmtCountdownLong(ms) {
    const p = countdownParts(ms);
    if (p.total <= 0) return '已到时间';
    if (p.days > 0) return `${p.days} 天 ${p.hours} 小时 ${p.minutes} 分`;
    if (p.hours > 0) return `${p.hours} 小时 ${p.minutes} 分`;
    return `${p.minutes} 分 ${p.seconds} 秒`;
  }

  // ---------- 参与者令牌（localStorage，同时服务端也会下发 HttpOnly Cookie） ----------
  function tokenKey(code) { return 'niu_pt_' + String(code || '').toUpperCase(); }
  function getToken(code) {
    try { return localStorage.getItem(tokenKey(code)) || ''; } catch (_) { return ''; }
  }
  function saveToken(code, token) {
    try { localStorage.setItem(tokenKey(code), token); } catch (_) {}
  }
  function clearToken(code) {
    try { localStorage.removeItem(tokenKey(code)); } catch (_) {}
  }

  // ---------- HTTP 请求 ----------
  async function api(method, url, body, opts = {}) {
    const headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    if (opts.token) headers['X-Participant-Token'] = opts.token;
    let payload;
    if (body !== undefined && body !== null) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', cache: 'no-store' });
    } catch (_) {
      const err = new Error('网络连接失败，请检查网络后重试');
      err.status = 0;
      throw err;
    }
    let data = null;
    const ct = res.headers.get('content-type') || '';
    if (ct.indexOf('application/json') >= 0) {
      try { data = await res.json(); } catch (_) { data = null; }
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `请求失败（${res.status}）`);
      err.status = res.status;
      err.data = data;
      if (typeof opts.on401 === 'function' && res.status === 401) {
        try { opts.on401(err); } catch (_) {}
      }
      throw err;
    }
    return data;
  }

  // 下载需要登录态的文件（CSV 等）
  async function download(url, fallbackName) {
    let res;
    try {
      res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    } catch (_) {
      throw new Error('网络连接失败，无法下载');
    }
    if (!res.ok) {
      let msg = `下载失败（${res.status}）`;
      try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (_) {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    let name = fallbackName || 'export.csv';
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/i);
    if (m) {
      try { name = decodeURIComponent(m[1]); } catch (_) {}
    }
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 3000);
  }

  // ---------- 复制 ----------
  async function copyText(text) {
    const s = String(text === undefined || text === null ? '' : text);
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(s);
        return true;
      }
    } catch (_) { /* 降级 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = s;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, s.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (_) {
      return false;
    }
  }
  async function copyWithToast(text, okMsg) {
    const ok = await copyText(text);
    toast(ok ? (okMsg || '已复制') : '复制失败，请手动选择复制', ok ? 'ok' : 'err');
    return ok;
  }

  // ---------- Toast ----------
  function toast(msg, type, ms) {
    let wrap = qs('.toast-wrap');
    if (!wrap) {
      wrap = el('div', { class: 'toast-wrap', role: 'status', 'aria-live': 'polite' });
      document.body.appendChild(wrap);
    }
    const item = el('div', { class: 'toast' + (type && type !== 'info' ? ' ' + type : '') }, String(msg));
    wrap.appendChild(item);
    setTimeout(() => {
      item.classList.add('out');
      setTimeout(() => item.remove(), 300);
    }, ms || (type === 'err' ? 3600 : 2600));
  }

  // ---------- 弹窗 ----------
  function openModal(opts = {}) {
    const mask = el('div', { class: 'modal-mask', role: 'dialog', 'aria-modal': 'true' });
    const modal = el('div', { class: 'modal' + (opts.size ? ' modal-' + opts.size : '') });
    if (opts.width) modal.style.width = `min(${opts.width}px, 100%)`;
    const titleId = 'modal-title-' + Math.random().toString(36).slice(2, 8);
    let closed = false;
    let lastFocus = document.activeElement;

    function close(result) {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      mask.remove();
      if (!qs('.modal-mask')) document.body.style.overflow = '';
      try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (_) {}
      if (typeof opts.onClose === 'function') { try { opts.onClose(result); } catch (_) {} }
    }
    function onKey(e) {
      if (e.key === 'Escape' && opts.dismissible !== false) { e.stopPropagation(); close(null); }
    }

    const head = el('div', { class: 'modal-head' });
    head.appendChild(el('h3', { id: titleId }, opts.title || ''));
    const closeBtn = el('button', { type: 'button', class: 'modal-close', 'aria-label': '关闭', onclick: () => close(null) });
    closeBtn.innerHTML = icon('close', 16);
    if (opts.dismissible === false) closeBtn.style.visibility = 'hidden';
    head.appendChild(closeBtn);
    modal.appendChild(head);

    const body = el('div', { class: 'modal-body' });
    if (opts.body instanceof Node) body.appendChild(opts.body);
    else if (typeof opts.body === 'string') body.innerHTML = opts.body;
    else if (typeof opts.html === 'string') body.innerHTML = opts.html;
    modal.appendChild(body);

    const foot = el('div', { class: 'modal-foot' });
    const actions = Array.isArray(opts.actions) ? opts.actions : [];
    actions.forEach((act) => {
      const btn = el('button', { type: 'button', class: 'btn ' + (act.kind === 'primary' ? 'btn-primary' : act.kind === 'danger' ? 'btn-danger-solid' : act.kind === 'theme' ? 'btn-theme' : 'btn-ghost') + (act.small ? ' btn-sm' : '') }, act.text || '确定');
      btn.addEventListener('click', async () => {
        if (btn.classList.contains('is-loading')) return;
        let ret;
        try {
          if (typeof act.onClick === 'function') ret = act.onClick({ close, btn, body });
          else ret = true;
        } catch (err) {
          toast(err.message || '操作失败', 'err');
          return;
        }
        if (ret && typeof ret.then === 'function') {
          btn.classList.add('is-loading');
          btn.disabled = true;
          try { ret = await ret; }
          catch (err) {
            btn.classList.remove('is-loading');
            btn.disabled = false;
            if (err && err.__shown) return;
            toast((err && err.message) || '操作失败', 'err');
            return;
          }
          btn.classList.remove('is-loading');
          btn.disabled = false;
        }
        if (ret === false) return; // 阻止关闭
        close(ret === undefined ? true : ret);
      });
      if (act.id) btn.id = act.id;
      if (act.danger && act.kind === undefined) btn.className = 'btn btn-danger';
      foot.appendChild(btn);
    });
    if (actions.length) modal.appendChild(foot);

    mask.appendChild(modal);
    if (opts.dismissible !== false) {
      mask.addEventListener('mousedown', (e) => { if (e.target === mask) close(null); });
    }
    document.addEventListener('keydown', onKey);
    document.body.appendChild(mask);
    document.body.style.overflow = 'hidden';
    // 聚焦第一个输入框或按钮
    setTimeout(() => {
      const first = modal.querySelector('input:not([type=hidden]), select, textarea, .modal-foot .btn-primary, .modal-foot .btn');
      if (first && opts.autoFocus !== false) { try { first.focus(); } catch (_) {} }
    }, 40);
    return { root: mask, modal, body, close };
  }

  function confirmDialog(opts) {
    const o = typeof opts === 'string' ? { message: opts } : (opts || {});
    return new Promise((resolve) => {
      let result = false;
      openModal({
        title: o.title || '请确认',
        body: el('div', { class: 'confirm-msg', style: { fontSize: '14.5px', lineHeight: '1.7', color: 'var(--ink-2)', whiteSpace: 'pre-wrap' } }, o.message || ''),
        actions: [
          { text: o.cancelText || '取消', kind: 'ghost', onClick: () => { result = false; return true; } },
          { text: o.okText || '确定', kind: o.danger ? 'danger' : 'primary', onClick: () => { result = true; return true; } },
        ],
        onClose: () => resolve(result),
      });
    });
  }

  function alertDialog(opts) {
    const o = typeof opts === 'string' ? { message: opts } : (opts || {});
    return new Promise((resolve) => {
      openModal({
        title: o.title || '提示',
        body: el('div', { style: { fontSize: '14.5px', lineHeight: '1.7', color: 'var(--ink-2)', whiteSpace: 'pre-wrap' } }, o.message || ''),
        actions: [{ text: o.okText || '知道了', kind: 'primary', onClick: () => true }],
        onClose: () => resolve(),
      });
    });
  }

  // ---------- 二维码 ----------
  function qrSvg(text) {
    if (typeof qrcode !== 'function') return '';
    try {
      const qr = qrcode(0, 'M');
      qr.addData(String(text || ''));
      qr.make();
      return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    } catch (_) {
      return '';
    }
  }

  // ---------- 撒花 ----------
  let confettiRunning = false;
  function confetti(duration) {
    const ms = duration || 3200;
    if (confettiRunning) return;
    confettiRunning = true;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:900';
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const N = Math.min(180, Math.max(90, Math.floor(W / 7)));
    const pieces = [];
    for (let i = 0; i < N; i++) {
      pieces.push({
        x: Math.random() * W,
        y: -20 - Math.random() * H * 0.5,
        w: 6 + Math.random() * 7,
        h: 9 + Math.random() * 9,
        vx: (Math.random() - 0.5) * 2.2,
        vy: 2.2 + Math.random() * 3.8,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 0.22,
        color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
        wobble: Math.random() * Math.PI * 2,
        round: Math.random() < 0.22,
      });
    }
    const start = performance.now();
    function frame(now) {
      const t = now - start;
      ctx.clearRect(0, 0, W, H);
      const fade = t > ms - 700 ? Math.max(0, (ms - t) / 700) : 1;
      ctx.globalAlpha = fade;
      for (const p of pieces) {
        p.wobble += 0.06;
        p.x += p.vx + Math.sin(p.wobble) * 1.1;
        p.y += p.vy;
        p.rot += p.vr;
        if (p.y > H + 30) { p.y = -30; p.x = Math.random() * W; }
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.round) {
          ctx.beginPath(); ctx.arc(0, 0, p.w * 0.55, 0, Math.PI * 2); ctx.fill();
        } else {
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * (0.5 + 0.5 * Math.abs(Math.cos(p.wobble))));
        }
        ctx.restore();
      }
      if (t < ms) requestAnimationFrame(frame);
      else { canvas.remove(); confettiRunning = false; }
    }
    requestAnimationFrame(frame);
  }

  // ---------- 杂项 ----------
  function switchEl(opts) {
    // 返回一个 label.switch 元素
    const input = el('input', { type: 'checkbox', checked: !!opts.checked, id: opts.id });
    if (opts.name) input.name = opts.name;
    if (opts.onchange) input.addEventListener('change', () => opts.onchange(input.checked));
    const label = el('label', { class: 'switch' }, input, el('span', { class: 'switch-track' }), opts.label ? el('span', { class: 'switch-text' }, opts.label) : null);
    if (opts.hint) label.appendChild(el('span', { class: 'hint', style: { marginLeft: '4px' } }, opts.hint));
    return { label, input };
  }
  function statusBadge(status) {
    return `<span class="badge ${STATUS_BADGES[status] || 'badge-muted'}">${esc(STATUS_LABELS[status] || status)}</span>`;
  }

  // 活动实际展示状态：倒计时已开奖优先，其次结合状态与开始/结束时间，避免过期活动仍显示“进行中”
  function eventState(ev) {
    if (!ev) return { key: 'draft', label: STATUS_LABELS.draft, badge: STATUS_BADGES.draft };
    if (ev.type === 'countdown' && ev.countdown_settled) return { key: 'settled', label: '已开奖', badge: 'badge-ok' };
    if (ev.status === 'ended') return { key: 'ended', label: STATUS_LABELS.ended, badge: STATUS_BADGES.ended };
    if (ev.status === 'draft') return { key: 'draft', label: STATUS_LABELS.draft, badge: STATUS_BADGES.draft };
    const now = Date.now();
    if (ev.start_at && now < new Date(ev.start_at).getTime()) return { key: 'upcoming', label: '未开始', badge: 'badge-info' };
    if (ev.end_at && now >= new Date(ev.end_at).getTime()) return { key: 'ended', label: STATUS_LABELS.ended, badge: STATUS_BADGES.ended };
    return { key: 'running', label: STATUS_LABELS.running, badge: STATUS_BADGES.running };
  }
  function setBusy(btn, busy, busyText) {
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.origText) btn.dataset.origText = btn.textContent;
      btn.classList.add('is-loading');
      btn.disabled = true;
      if (busyText) btn.textContent = busyText;
    } else {
      btn.classList.remove('is-loading');
      btn.disabled = false;
      if (btn.dataset.origText) { btn.textContent = btn.dataset.origText; delete btn.dataset.origText; }
    }
  }

  window.NiuUI = {
    THEMES, THEME_LABELS, THEME_COLORS, TYPE_LABELS, TYPE_ICONS, TYPE_DESCS,
    JOIN_MODE_LABELS, STATUS_LABELS, STATUS_BADGES, SOURCE_LABELS, PRIZE_ICONS, PRIZE_ICON_OPTIONS, CONFETTI_COLORS,
    DELIVERY_MODE_LABELS, DELIVERY_MODE_DESCS, RECEIVE_METHOD_LABELS, CLAIM_STATUS_LABELS,
    assetUrl, hasPrizeImage, prizeMarkup, prizeIconInfo, prizeIconId,
    icon, hydrateIcons, typeIcon, prizeGlyph, prizeBadge,
    esc, qs, qsa, el, debounce, pad2,
    fmtDateTime, fmtShort, fmtTime, fmtDate, toLocalInput, fromLocalInput, setDateBounds, datetimeInputBounds, validDateTimeInput, dateTimeField,
    countdownParts, fmtCountdown, fmtCountdownLong,
    getToken, saveToken, clearToken,
    api, download, copyText, copyWithToast, toast,
    openModal, confirmDialog, alertDialog, qrSvg, confetti, switchEl, statusBadge, eventState, setBusy, enhanceSelects,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { hydrateIcons(document); initSelects(); });
  } else {
    hydrateIcons(document);
    initSelects();
  }
})();
