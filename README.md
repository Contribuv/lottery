# 抽奖活动（飞牛 fnOS 应用包）

面向飞牛 fnOS 的抽奖与活动运营应用，应用标识 `com.haozi.lottery`，当前版本 `1.0.0`。后端仅使用 Node.js 内置模块（含 `node:sqlite`）与 SQLite 文件数据库，前端使用原生 HTML / CSS / JavaScript，无第三方 npm 依赖；深度集成飞牛统一网关、系统证书与应用权限。

## 功能概览

- 四种玩法：大转盘 `wheel`、刮刮奖 `scratch`、摇一摇 `shake`、倒计时开奖 `countdown`。
- 三种参与方式：游客自助 `open`、预录名单 `list`、名单与游客兼容 `both`；手机号作为唯一参与凭证，可按活动开启阿里云短信验证码。
- 奖品配置：名称、等级、说明、库存、权重、顺序、内置线性图标与奖品图片；支持「谢谢参与」与图片裁切、过期图片自动清理。
- 三种发放方式：快递邮寄 `express`、线下当面领取 `onsite`、中奖者自选 `both`；支持物流单号、线下确认发放与中奖/收货汇总 CSV 导出（含公式注入防护）。
- 总后台与商户后台分权：总后台管理商户、活动总览、中奖与收货、反向代理、系统设置、短信测试与使用说明；商户后台管理自己的活动、奖品、名单、参与结果与分享。
- 活动大屏 `/screen/:code?key=...`：按时间/玩法自动切换倒计时阶段，展示参与人数、奖品与实时结果。
- 六套活动主题色与全站深浅主题（跟随飞牛 fnOS 系统或手动切换），支持自定义强调色。
- 可选内置 HTTPS 反向代理：读取飞牛系统「证书管理」中的证书，证书续期后每 30 秒自动检测并热重载，默认关闭、安装后在总后台「反向代理」页开启。
- 主服务 HTTP 端口直接提供访问且不强制跳转；安装/升级向导仅自定义主服务 HTTP 端口（默认 `16689`），其余设置安装后配置。

## 目录结构

```text
com.haozi.lottery/
├─ manifest                    应用清单（appname/version/依赖/端口/网关等）
├─ ICON.PNG / ICON_256.PNG     应用图标
├─ config/
│  ├─ privilege                运行用户与能力（run-as root，降权用户 huodong_user）
│  └─ resource                 数据共享 huodong
├─ wizard/                     安装/升级/卸载/配置向导（JSON）
├─ cmd/                        生命周期脚本（main、install/upgrade/uninstall 回调等）
└─ app/
   ├─ server/                  Node 后端（app.js、proxy.js、auth.js、config.js、routes/ 等）
   ├─ web/                     前端页面与静态资源（home/join/screen/merchant/admin）
   └─ ui/                      桌面入口配置（config）与多尺寸图标（images/）
```

## 飞牛统一网关接入

按照[飞牛 fnOS 官方开发文档](https://developer.fnnas.com/docs/core-concepts/gateway-registration)的约束：

- `gatewayPrefix` 使用 `/app/com-haozi-lottery`（公开路径避免点号，与飞牛官方应用 `trim.security` → `/app/trim-security` 的命名方式一致），入口 URL 为 `/app/com-haozi-lottery/admin/`。
- `gatewaySocket` 只写文件名 `app.sock`，服务监听 `${TRIM_APPDEST}/app.sock`（飞牛网关固定转发到 `/var/apps/com.haozi.lottery/target/app.sock`），属组 `www-data`、权限 `0660`。
- 总后台仅通过统一网关访问，非网关访问 `/api/admin/*` 返回 404；管理员身份由网关注入的 `X-Trim-Userid`、`X-Trim-Isadmin`、`X-Trim-Username` 请求头判定。

统一网关入口由 `app/ui/config` 中的 `gatewayPrefix` 与 `gatewaySocket` 决定，`protocol` 和 `port` 不参与网关路由。总后台内的静态资源、图标与 API 路径均带 `/app/com-haozi-lottery` 前缀。

## 安装与运行

- 依赖应用：`nodejs_v22`（由 `install_dep_apps` 声明并自动安装）。
- 最低系统版本：`os_min_version=1.2.1200`。
- 安装端口：仅主服务 HTTP 端口（默认 `16689`，`1024–65535` 整数）由向导填写，安装前与启动时检测端口占用。
- 数据目录：按 `TRIM_DATA_SHARE_PATHS`、`TRIM_PKGVAR/data`、`/tmp/com.haozi.lottery/data` 顺序定位；数据库与奖品图片持久化，卸载保留用户数据。
- 生命周期：`cmd/main` 提供 `start`、`stop`、`restart`、`status`、`uninstall`、`upgrade`，`status` 返回 `0` 表示运行中、`3` 表示未运行。

## 构建签名应用包

使用 `D:\fnos-signing` 开发者证书从干净 staging 构建：

```powershell
$stage = 'C:\Users\65198\AppData\Local\Temp\opencode\fpk-sign-build'
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path $stage | Out-Null
Copy-Item -Recurse -Force 'E:\活动\fnnas\com.haozi.lottery' (Join-Path $stage 'com.haozi.lottery')
Push-Location $stage
& 'C:\Users\65198\CodeBuddy\文件收集\fnpack.exe' build -d .\com.haozi.lottery `
    --key D:\fnos-signing\developer.key --cert D:\fnos-signing\developer.crt
Pop-Location
Copy-Item -Force (Join-Path $stage 'com.haozi.lottery.fpk') 'E:\活动\fnnas\com.haozi.lottery.fpk'
```

构建前建议检查脚本语法：

```powershell
Get-ChildItem E:\活动\fnnas\com.haozi.lottery\app\server,E:\活动\fnnas\com.haozi.lottery\app\web -Recurse -Filter *.js |
  ForEach-Object { node --check $_.FullName }
& 'C:\Program Files\Git\bin\bash.exe' -lc "for f in /e/活动/fnnas/com.haozi.lottery/cmd/*; do bash -n \"\$f\" || exit 1; done"
```

## 发布

源码与签名后的 `com.haozi.lottery.fpk` 发布到 https://github.com/Contribuv/lottery 的 `main` 分支与 Releases（`v1.0.0`）。

## 本地开发

```powershell
cd E:\活动\fnnas\com.haozi.lottery\app\server
node index.js
```

开发模式（未设置 `TRIM_APPDEST` / `TRIM_PKGVAR`）默认 HTTP `http://127.0.0.1:16689`、HTTPS `https://127.0.0.1:16688`，总后台 `http://127.0.0.1:16689/app/com-haozi-lottery/admin/`，默认开启网关管理员模拟与短信调试；生产环境安装后这些开关全部关闭。

回归测试（位于仓库根目录 `scripts/`）：

```powershell
node E:\活动\scripts\test-e2e.js
node E:\活动\scripts\test-proxy-security.js
```
