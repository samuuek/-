# 视频灵感雷达：项目交接说明

## 1. 项目定位

这是一个 Windows 桌面软件，用于在用户已正常登录的平台页面中搜索抖音、小红书的低粉高赞视频，并提供筛选、热门发现、本地视频拆解和 Excel 导出。

核心原则：不绕过验证码、风控或访问控制；登录状态、搜索数据、分析结果和导出历史保存在本机；平台没有公开的数据保持空白，不猜测、不补零。

## 2. 当前代码与产物

- 项目目录：`D:\AI热点搜索项目\源码\.worktrees\implementation`
- Git 分支：`feature/implementation`
- 已验收源码基线：`3af73537560878e7de641be99dbe1da143a7e68f fix: bound cloud callback cleanup`
- Task 8 验收文档提交：见当前分支最新的 `docs: verify cloud account release`
- 应用版本：`0.1.0`
- 正式安装包：`release\视频灵感雷达-0.1.0-x64-setup.exe`
- 正式免安装程序：`release\win-unpacked\视频灵感雷达.exe`
- 桌面快捷方式：`C:\Users\76518\Desktop\视频灵感雷达.lnk`

SHA-256：

- 安装包：`1568912FC785F6467EA28AE74F20FD64A8BC4D6F1F1B990D268CF29B6CB5C892`
- 正式 EXE：`AF5C8C69619B09F260653F53DFF8EF8BC90E156D5E9915B185FCFA037BF449F7`

`release/` 是本机生成的忽略目录，二进制没有提交到 Git。换电脑或清理工作区后，需要重新执行 Windows 打包命令生成。

## 2026-08-19 平台登录与本地执行补充

- 当前源码提交：`b6f14b809e3c8b5f1e63c7c6b20a1e66e8af187e`（平台登录与小红书搜索修复）。
- GitHub 源码快照：`https://github.com/samuuek/-`，使用远端 `main` 分支最新提交。
- 当前本机修复版：`D:\AI热点搜索项目\应用程序\正式版-2026-08-19-平台搜索修复-v4\视频灵感雷达.exe`；桌面仅保留快捷方式。
- 登录浏览器改为调用本机 Microsoft Edge，并使用 30 秒登录专用期限；抖音、小红书的扫码会话均保存在各自隔离的本地 profile 中，应用重试时会逐出失联页面并重新载入已保存会话。
- 小红书公开搜索页的当前卡片结构已适配。真实本地搜索主题“AI工具”共扫描 23 条、匹配 18 条；已导出并复验 `D:\AI热点搜索项目\导出文件\AI工具-小红书-2026-08-19.xlsx`，五个工作表均可由 ExcelJS 重新读取。
- 抖音扫码登录本身已成功，但抖音在自动化搜索会话中只返回官方搜索外壳，没有公开结果 DOM；项目没有尝试私有接口或绕过平台限制，因此不能声称抖音搜索已经恢复。
- 最终自动检查：定向 196 项、全量 76 个测试文件 / 962 项测试、TypeScript 检查、正式构建和差异检查均通过；独立复审没有剩余 Critical/Important 问题。
- 用户可见源码、程序、安装包、导出和交接资料统一放在 `D:\AI热点搜索项目`。加密云令牌、平台浏览器会话和 SQLite 仍位于 Windows 私有 `AppData`，避免普通目录扩大敏感数据暴露；这些不是桌面散落文件。
- `COMMUNICATION-TRANSCRIPT.md` 是截至 2026-08-18 的逐条可见沟通导出；本节是 2026-08-19 新增工作的可验证交接摘要。

## 2026-08-19 D 盘迁移补充

- 源码、应用、安装包、导出和交接资料已迁移到 `D:\AI热点搜索项目`。
- Git worktree 的绝对指针已更新；在新路径执行 `git status` 正常且工作树干净。
- 桌面快捷方式仍为 `C:\Users\76518\Desktop\视频灵感雷达.lnk`，目标已更新为 D 盘 v4 正式程序。
- 原桌面源码目录与原 Documents 项目目录已清空并移除；迁移过程对正式 EXE、真实 Excel 和源码关键文件进行了 SHA-256 一致性校验。
- `应用程序` 只保留当前 `正式版-2026-08-19-平台搜索修复-v4`；历史应用副本、旧安装包和迁移碎片均已移入回收站。
- 另一个 Codex/ChatGPT 账号在同一台 Windows 电脑上继续时，先读取 `D:\AI热点搜索项目\交接资料\START-HERE-NEW-ACCOUNT.md`，再读取本文件和 `COMMUNICATION-TRANSCRIPT.md`。
- 平台浏览器会话、云令牌和 SQLite 使用当前 Windows 用户的私有 `AppData`。更换 Codex/ChatGPT 账号不影响它们；更换 Windows 用户则必须重新扫码，且不能复制令牌规避这一安全边界。

## 3. 已完成能力

- Windows Electron 桌面外壳，iOS/macOS 风格卡片布局。
- 抖音、小红书可见登录与持久会话管理；登录失效、验证码和页面变化使用明确暂停/失败状态。
- 主题词与 `#话题` 搜索；平台、粉丝、点赞、赞粉比、日期筛选；排序、分页、多选、原视频和作者链接。
- 搜索断点恢复、任务级去重、重启后结果恢复。
- 最近热门话题和热门视频，支持全平台、单平台、当前主题、24 小时/7 天/30 天/自定义日期、Top 5/10/20。
- 本地视频拆解：摘要、受众、钩子、结构、识别文本、脚本、情绪、痛点、利益点、行动引导、爆点因素和可复用公式。
- 证据不足时降级为基础分析；抖音与小红书证据选择器严格隔离，未知平台安全拒绝。
- 本地模型健康检查；可选本地 ASR，仅从应用数据目录的固定受信位置加载，不自动下载模型。
- Excel 导出五张表：`搜索结果`、`视频拆解`、`搜索条件`、`热门话题`、`热门视频`。
- Excel 支持当前筛选结果或仅已选择；保存前预览、一次性快照、原子写入、文件占用提示、导出历史。
- 严格诊断日志白名单，不记录密码、Cookie、令牌、提示词、识别文本或临时媒体路径。
- 正式包与 E2E 测试包彻底隔离；正式 ASAR 不含测试、夹具、source map、mock/mocking 模块或入口。
- 独立软件账号：系统浏览器 Clerk OAuth PKCE、Vercel 严格 `/api/v1/me`、一次性 Windows 协议回调、加密 refresh/脱敏缓存、离线状态、刷新、过期与退出；不会改变抖音/小红书平台会话或本地业务功能。

## 4. 自动验收状态

最新发布门禁记录：

- Vitest：76 个文件、947 项测试通过。
- 根项目与 Cloud 类型检查：通过。
- Electron 与 Cloud 生产构建：通过。
- 正式 Windows 打包：通过。
- 正式包验证：2,630 个 ASAR 条目；独立路径与 1,859 个文本项扫描的禁用项均为 0。
- 正式程序攻击参数 smoke：通过；软件账号和双平台仍未登录，诱饵目录无文件，token/profile 文件未产生，数据库只在标准 `userData` 根目录。
- Source Electron E2E：5/5 通过，无 teardown 超时。
- 最终组合包验收：4/4 通过，包括源码软件账号生命周期、真实 E2E-only EXE 软件账号生命周期、独立 E2E 包工作流和正式包负向 smoke。打包账号测试会核对实际运行 EXE 路径；callback 与 shutdown 共用一个绝对期限，临时文件只会在终止状态检查通过后原子提交，清理拒绝或永久挂起也不会恢复账号或写回最终重启标记。

详细证据：

- `docs/verification/2026-08-18-release-acceptance.md`
- `docs/verification/cloud-account.md`
- `docs/verification/windows-packaging.md`
- `docs/verification/local-ai-analysis.md`
- `docs/verification/platform-connectors.md`
- `docs/verification/trending-discovery.md`

## 5. 必须由用户环境完成的验收

这些项目没有被伪装成已通过：

1. 在真实抖音、小红书账号中扫码登录。
2. 登录后校准并脱敏保存真实页面样本；两个平台各做 3 条结果、组合搜索、强制退出登录、验证码暂停/继续、取消与日志敏感信息检查。
3. 用真实页面确认粉丝、评论、收藏等指标是否确实公开可见；不可见时必须保持空白。
4. 安装并验证 Ollama/Qwen（或项目支持的本地模型）。
5. 如需语音转写，将受信的 `radar-asr.exe` 和模型文件放入用户指南指定的应用数据目录，再做真实音频验收。
6. 在干净的 Windows 10、Windows 11 账号上测试安装、启动、覆盖升级、卸载保留数据、重装恢复、卸载删除数据。
7. 使用正式证书签名并检查 SmartScreen；当前本地安装包是未签名构建。
8. 用真实平台和真实模型完成一次端到端日志审查。
9. 完成真实 Clerk/Vercel 软件账号矩阵：真实邮箱、同实例协议回调、加密重启恢复、断网/重连、退出删除、grant 撤销后过期，以及 Vercel 敏感日志检查。当前自动化只验证确定性 E2E 身份，不能替代这一步。

## 6. 继续开发时的顺序

1. 先阅读 `START-HERE-NEW-ACCOUNT.md`、本文件和最新 release acceptance。
2. 检查 `git status --short`，不要覆盖用户已有改动。
3. 不要重新实现已经完成的离线功能。
4. 下一步优先是用户在本机完成两个平台真实登录，然后执行第 5 节的人工验收矩阵。
5. 真实页面若发生变化，先新增脱敏 fixture 和失败测试，再修改 selector；不直接在生产代码里试探。
6. 任何新功能继续使用测试先行、独立代码审查和完整发布门禁。

## 7. 相关用户文档

- `docs/user-guide.md`
- `docs/privacy.md`
- `docs/troubleshooting.md`
- `docs/handoff/COMMUNICATION-TRANSCRIPT.md`
- `docs/handoff/NEW-ACCOUNT-CONTINUE.md`
