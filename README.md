# 抽奖活动

飞牛 fnOS 上的抽奖与活动运营工具，应用标识 `com.haozi.lottery`。后端只用 Node.js 内置模块和 SQLite，前端是原生 HTML / CSS / JS，没有 npm 依赖，装了 `nodejs_v22` 就能跑。

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.4-blue" alt="version">
  <img src="https://img.shields.io/badge/Node.js-22-green" alt="nodejs">
  <img src="https://img.shields.io/badge/JavaScript-ES2022-yellow" alt="javascript">
  <img src="https://img.shields.io/badge/database-SQLite-003B57" alt="sqlite">
  <img src="https://img.shields.io/badge/npm%20deps-0-brightgreen" alt="no deps">
  <img src="https://img.shields.io/badge/platform-fnOS_|_x86_|_ARM-orange" alt="platform">
</p>

## 能做什么

- 四种玩法：大转盘、刮刮奖、摇一摇、倒计时开奖。
- 参与方式分游客自助、预录名单、两者兼容，手机号作为凭证，可选接阿里云短信验证码。
- 奖品支持名称、等级、库存、权重、内置图标和上传图片，可设「谢谢参与」，过期图片自动清理。
- 中奖发放支持快递邮寄、线下当面领取、中奖者自选，可导出中奖与收货汇总 CSV（带公式注入防护）。
- 总后台管用户、活动、中奖与收货（全局发货台）、反向代理和系统设置；活动后台管自己的活动、奖品、名单、参与结果、中奖与发货和分享。总后台按飞牛 fnOS 官方应用样式重构（透明侧栏与圆角内容面板、官方浅/深色令牌、默认映射飞牛蓝并支持自定义强调色），账号信息只在侧栏底部展示一处（移动端在抽屉内可见）；首访浮窗与说明文案不再出现「第一版」。
- 活动开始与结束时间可选范围从应用安装时间起最长 100 年，超出范围时拒绝并提示可选起止时间。
- 参与页移动端为 App 风格（状态胶囊、底部四项导航、可展开抽屉），仅触屏窄屏（`≤560px` 且非精确指针）使用全屏外壳；PC 等鼠标精确设备任意窗口宽度都使用通栏网页版式，窄于 960px 为 720px 居中单列，960px 及以上为左列活动头图与抽奖主面板、右列奖品/介绍/规则吸顶抽屉的双栏布局（默认展开、可折叠，悬停只高亮箭头按钮）；顶栏品牌使用与飞牛应用一致的应用图标。
- 活动大屏 `/screen/:code?key=...` 自动切换倒计时阶段，实时展示参与人数与结果。
- 六套活动主题色，全站跟随 fnOS 深浅主题，也能手动切和自定义强调色。
- 可选内置 HTTPS 反向代理，直接读 fnOS「证书管理」里的证书，续期后每 30 秒检测并热重载，默认关闭；取消内置代理后自动忽略历史生成的代理地址并回退当前访问地址，分享链接与大屏二维码不再指向旧代理域名（显式填写的外部代理地址仍保留）。
- 主服务 HTTP 端口直接访问、不强制跳转；安装向导只让填这一个端口（默认 `16689`），其它都装完再设。
- 后台响应式支持移动端左侧抽屉导航；「内网访问」按 NAS 局域网 IPv4 与主服务端口自动生成地址。

## 目录

```text
com.haozi.lottery/
├─ manifest                  应用清单
├─ ICON.PNG / ICON_256.PNG   图标
├─ config/
│  ├─ privilege              运行用户与权限
│  └─ resource               数据共享 huodong
├─ wizard/                   安装 / 升级 / 卸载 / 配置向导
├─ cmd/                      生命周期脚本（main 为主）
└─ app/
   ├─ server/                Node 后端
   ├─ web/                   前端页面与静态资源
   └─ ui/                    桌面入口配置与图标
```

## 统一网关

遵循[飞牛官方网关文档](https://developer.fnnas.com/docs/core-concepts/gateway-registration)：

- `gatewayPrefix` 为 `/app/com-haozi-lottery`，入口 `/app/com-haozi-lottery/admin/`。公开路径不能带点号，所以不用 `appname` 直接拼。
- `gatewaySocket` 只写文件名 `app.sock`，服务监听 `${TRIM_APPDEST}/app.sock`（网关固定转发到 `/var/apps/com.haozi.lottery/target/app.sock`），属组 `www-data`、权限 `0660`。
- 总后台只走网关，非网关访问 `/api/admin/*` 返回 404；管理员身份看网关注入的 `X-Trim-Userid`、`X-Trim-Isadmin`、`X-Trim-Username`。

## 安装

依赖 `nodejs_v22`，要求 fnOS `1.2.1200` 以上。安装时只填主服务 HTTP 端口（`16689`，范围 `1024–65535`），安装前和启动前都会查端口占用。数据放在共享目录或 `TRIM_PKGVAR/data`，卸载保留数据。`cmd/main` 支持 `start / stop / restart / status / uninstall / upgrade`，`status` 返回 `0` 为运行中、`3` 为未运行。

## 打包

在本目录（应用包根目录）下执行，把 `fnpack` 加入 PATH，证书路径换成自己的（私钥不入库、不进安装包）：

```powershell
$key  = '<开发者私钥 developer.key 路径>'
$cert = '<开发者证书 developer.crt 路径>'
$src  = (Get-Location).Path
$stage = Join-Path $env:TEMP 'fpk-sign-build'
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path $stage | Out-Null
Copy-Item -Recurse -Force $src (Join-Path $stage 'com.haozi.lottery')
Push-Location $stage
fnpack build --key $key --cert $cert -d .\com.haozi.lottery
Pop-Location
Copy-Item -Force (Join-Path $stage 'com.haozi.lottery.fpk') (Join-Path $src 'com.haozi.lottery.fpk')
```

打包前过一遍语法：

```powershell
Get-ChildItem app\server,app\web -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }
bash -n cmd/*
```

源码和签名包发在 https://github.com/Contribuv/lottery（`main` 分支与 `v1.0.4` Release；`v1.0.3`、`v1.0.2`、`v1.0.1` Release 保留历史包）。

## 本地开发

```powershell
cd app\server
node index.js
```

未设置 `TRIM_APPDEST` / `TRIM_PKGVAR` 时是开发模式：HTTP `http://127.0.0.1:16689`、HTTPS `https://127.0.0.1:16688`，总后台 `http://127.0.0.1:16689/app/com-haozi-lottery/admin/`，默认开启网关管理员模拟与短信调试；装到 fnOS 后这些开关全部关闭。

回归测试脚本在工作区上一级的 `scripts/` 目录：

```powershell
node ..\..\scripts\test-e2e.js
node ..\..\scripts\test-proxy-security.js
node ..\..\scripts\test-proxy.js
```


## 更新日志

### v1.0.4（2026-12-26）

- 总后台数据表：粘性首列改为实色背景，横向滚动时不再透出下一列文字造成叠字；移动端表格规则扩展到 980px 及以下，修复 768px 竖屏下中奖列表奖品列被挤压成竖排折字的问题；顶栏图标按钮、卡片「更多」链接、系统条链接与筛选胶囊补齐触控高度，筛选与工具栏输入控件统一 16px。
- 活动后台：切换标签后激活项自动滚入可见范围；登录页链接、返回链接与次级栏链接补齐触控高度，筛选、工具栏与导入文本域输入统一 16px；导航抽屉品牌行补齐触控高度。
- 参与页与结果页：窄屏顶栏品牌与活动码单行显示并隐藏重复状态胶囊；抽奖与地址表单输入统一 16px；矮横屏（高度 560px 及以下）自动切换通栏网页版式，页面可滚动，底部导航与结果页保存按钮可达。
- 外观设置弹窗：320px 极窄屏下三段模式按钮紧凑排布，单行显示不折行。
- 首页、活动大屏与共享样式：首页活动码输入框 16px、文字链接补齐触控高度；大屏品牌链接 40px；900px 及以下输入控件统一 16px。
- 版本号升级至 1.0.4；`v1.0.3` 及更早 Release 与历史包保留不变。

<details>
<summary><b>历史日志（点击展开）</b></summary>

### v1.0.3（2026-12-24）

- 修复大转盘扇区未配置图片时把奖品名称首字绘制进扇区的问题：移除单字绘制与旧版礼物绘制，改为白底圆形徽章，按产品图（圆形裁切）、内置线性 SVG、谢谢参与礼物图标、无图占位图标四级渲染。
- 转盘视觉升级：暖白外盘与刻度圈、主题色与浅色扇区交替、中心「抽奖」圆徽与顶部主题色简洁倒三角指针，去掉光晕与椭圆阴影并改用轻投影；奖品名称按视觉宽度均衡折行，并按扇区数量自适应字号。
- 参与页顶栏的状态胶囊、活动码胶囊与外观按钮统一高度与胶囊圆角，外观按钮改为正圆。
- 中奖结果卡信息区由零散胶囊标签改为两列信息格：中奖人（未中奖为参与人）、手机号、开奖时间通栏、领取方式、领取状态，左对齐小标签配加粗值。
- 版本号升级至 1.0.3，保留 v1.0.2 与 v1.0.1 Release 历史包。

### v1.0.2（2026-12-24）

- 总后台按飞牛 fnOS 官方应用样式重构：桌面端固定透明侧栏与 12px 圆角内容面板（内部滚动）、浅色工作区 `#f2f3f4` / 深色 `#0c0c0d`、主色 `#0066ff`，默认与「不覆盖」强调色映射飞牛蓝，选择其他强调色仍按全局外观生效；按钮、输入与下拉、卡片、表格、弹窗与 Toast 按官方实测尺寸与圆角统一，≤720px 放大触控尺寸，≤980px 退出窗口模式并使用整页滚动与抽屉。
- 首访浮窗、使用说明与反馈建议文案更新：去除「第一版」旧称并统一称「用户」。
- 合并重复的账号信息：移除顶栏管理员标识，账号信息只在侧栏底部展示一处（头像、用户名、UID 与「飞牛 fnOS 管理员」），移动端在抽屉内可见，顶栏只保留「外观」「刷新」。
- 版本号升级至 1.0.2，保留 v1.0.1 Release 历史包。

### v1.0.1（2026-12-23）

- 新增奖品内定（总后台按用户授权，默认关闭）与内定库存预留规则，修复倒计时/库存/状态流转边界。
- 总后台管理页旧称呼全面改称「用户管理」，页面、弹窗、提示与文档统一用户口径。
- 反向代理页内网访问地址改用 NAS 局域网 IPv4，取不到时不回退 127.0.0.1 / localhost。
- 顶栏身份与移动端系统状态条排版修复；活动状态徽标同步显示已开奖。
- 全部下拉框改为自定义下拉组件；默认限流按 1000 人同出口 IP 调整。
- 总后台「系统设置」新增活动后台自助注册开关：默认关闭，开启后 /m 显示注册入口；配置阿里云短信时使用短信验证码验证，未配置时使用管理员邀请码验证（可生成/清空/轮换），并有限流与账号、手机号唯一性校验。
- 活动开始/结束时间可选范围改为从应用安装时间起最长 100 年；日期时间面板加宽至 304px，纵向显示起止范围与快捷操作，超出范围时拒绝保存。
- 活动后台新增「中奖与发货」标签，仅查看与导出本活动中奖记录（按已发放/待发放/待补全筛选）；总后台「中奖与收货」明确为全局发货台，并在使用说明中说明两套后台分工。
- 参与页仅触屏窄屏使用全屏 App 模式；PC 任意窗口宽度改为通栏网页版式（无手机外壳与底部导航，窄于 960px 为 720px 居中单列，960px 及以上为双栏与吸顶右栏，网页模式默认展开抽屉、悬停仅高亮箭头按钮），顶栏品牌改用应用图标；取消内置反向代理后不再下发或保存历史自动生成的旧代理地址。

### v1.0.0 界面与移动端修正（2026-12-23）

- 总后台与活动后台在 ≤980px 改为左侧抽屉导航（顶栏菜单按钮、关闭按钮、遮罩、背景滚动锁定，桌面宽度自动复位），首访浮窗在窄屏收紧排版。
- 总后台「内网访问」改用 `/api/admin/system`、`/api/admin/overview` 返回的 `lan_ip`/`lan_ips`（NAS 局域网 IPv4）与主服务 HTTP 端口拼接地址。
- 「反馈建议」粉丝群文案改为「豪子」粉丝群，敏感信息提示改为标题 + 正文两行；「HTTPS 访问地址」提示框与字段间距统一为 14px。

### v1.0.0（2026-12-22）

- 修复「使设置生效」导致应用停止且不自动启动：内置反向代理改为进程内热重载，不再重启整个应用进程，避免飞牛应用中心误判应用已停止；按钮文案同步改为「使设置生效」。
- 修复安装后在 NAS 上打不开：网关前缀从 `/app/com.haozi.lottery` 改为无点号的 `/app/com-haozi-lottery`，符合飞牛官方「公开路径避免点号」的要求；同步后端、前端、总后台资源与生命周期脚本。
- 网关 Socket 路径改为遵循 `${TRIM_APPDEST}/app.sock`，与官方文档一致。
- 补充本 README。

### v1.0.0 早期（2026-12-22）

- 修复安装向导端口正则：旧正则误拒了 58500 个合法端口，含默认端口 `16688` / `16689`；向导改为只暴露主服务 HTTP 端口，其余安装后再设。
- 首个版本：四种抽奖玩法、三种发放方式、奖品图片、大屏、可选飞牛证书内置反向代理与飞牛统一网关集成。

</details>
