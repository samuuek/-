# 2026-08-21 本地可靠版本归档

## 归档基线

- 应用源码基线：`2921a7eb78942860ca5a8085f6727f05712d75f9`（`fix: keep passive account checks browserless`）。
- 应用版本：`0.1.0`。
- 正式免安装程序：`D:\AI热点搜索项目\应用程序\正式版-2026-08-20-EPIPE修复-v5\视频灵感雷达.exe`。
- 桌面快捷方式：`C:\Users\76518\Desktop\视频灵感雷达.lnk`，目标为上述正式程序，不指向源码或测试入口。
- 本地归档目录：`D:\AI热点搜索项目\归档\2026-08-21-可靠版本`。
- Git 归档分支：`stable/2026-08-21`。远端原有 `main` 使用另一套无共同祖先的快照历史，因此本次不强制覆盖远端默认分支。

## 2026-08-21 新鲜自动验证

以下命令均在应用源码基线上重新执行，并以退出码 0 完成：

- `npm test -- --maxWorkers=1`：92 个测试文件、1060 项测试通过。
- `npm run typecheck`：通过。
- `npm run test:miniapp`：小程序 15 个测试文件、94 项测试通过；发布验证器 10/10 通过。
- `npm run build`：桌面生产构建通过，并在 E2E 后再次执行以恢复正式生产入口。
- `npm run verify:miniapp`：小程序上传暂存目录通过 fail-closed 检查。
- `npm run verify-package`：正式 Windows x64 EXE、安装包、生产入口、原生数据库模块和正式包隔离策略通过。
- `npm run test:e2e`：5/5 通过；覆盖软件账号、搜索/恢复、热门发现以及视频分析的取消、重试、字幕、ASR、仅元数据和历史恢复。
- `npm run test:packaged`：2/2 通过；E2E-only 正式形态工作流可写入并重新读取五张表 Excel，正式发布程序拒绝测试开关。

测试期间曾直接在生产构建后启动源码 Playwright，源码 `package.json` 需要的 `dist/electron/main-bootstrap.js` 当时不存在，因此出现一次“Error launching app”测试弹窗。该弹窗来自隔离的源码测试进程，不是正式程序故障。改用项目提供的 `npm run test:e2e`（先执行 `build:test`）后视频分析场景 1/1 通过，最后已重新执行生产构建。

## 归档文件哈希

- 正式安装包 `视频灵感雷达-0.1.0-x64-setup.exe`：`14E2D75007D221A41BB4EC38874656532732D64D978CB979A69ACB409790A56D`。
- 正式免安装 EXE `视频灵感雷达.exe`：`4731CD1C5FBF24E23356CF550D938CB1CC760280C3132596C87019B3AAF31C25`。
- `应用程序` 目录中的正式 EXE 与 `release/win-unpacked` EXE 哈希完全一致。

## 数据边界

归档和 Git 只包含程序、安装包、源码、公开配置、使用说明和交接资料。以下内容不会进入归档压缩包或 Git：

- Clerk/OAuth 令牌与本机加密账号缓存；
- 抖音、小红书浏览器会话、Cookie、二维码或验证码；
- 当前 Windows 用户的 SQLite 业务数据库；
- 本地模型、ASR 模型、临时媒体和测试 userData；
- 用户自行导出的 Excel，除非用户单独复制。

同一 Windows 用户继续使用正式程序时，上述本地状态仍保存在 `%APPDATA%\video-inspiration-radar`。更换 Windows 用户或电脑时需要重新登录，不能通过复制令牌规避安全边界。

## 仍需真实环境验证

- 抖音页面可能只返回官方搜索外壳；项目不会调用私有接口或绕过平台限制。
- 小红书/抖音真实页面选择器仍可能因平台改版而变化。
- Ollama/Qwen 模型和第三方 ASR 需要用户自行安装并做真实质量验收。
- 当前 Windows 包为本地未签名构建；正式分发仍需证书、SmartScreen 与干净 Windows 10/11 安装矩阵。
