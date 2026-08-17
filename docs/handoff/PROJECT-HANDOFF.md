# 视频灵感雷达：项目交接说明

## 1. 项目定位

这是一个 Windows 桌面软件，用于在用户已正常登录的平台页面中搜索抖音、小红书的低粉高赞视频，并提供筛选、热门发现、本地视频拆解和 Excel 导出。

核心原则：不绕过验证码、风控或访问控制；登录状态、搜索数据、分析结果和导出历史保存在本机；平台没有公开的数据保持空白，不猜测、不补零。

## 2. 当前代码与产物

- 项目目录：`C:\Users\76518\Desktop\视频灵感雷达\.worktrees\implementation`
- Git 分支：`feature/implementation`
- 最终验收提交：`44f166b docs: record windows release acceptance`
- 已验收源码基线：`7166c3f fix: exclude mock artifacts from release package`
- 应用版本：`0.1.0`
- 正式安装包：`release\视频灵感雷达-0.1.0-x64-setup.exe`
- 正式免安装程序：`release\win-unpacked\视频灵感雷达.exe`
- 桌面快捷方式：`C:\Users\76518\Desktop\视频灵感雷达.lnk`

SHA-256：

- 安装包：`7E9B4BD097C8189EBCC65DFFE23A046F25DA54BB67BFAC86D732DC6DC3A4ABDF`
- 正式 EXE：`8A50F5C7C76BDD882F2F39338C0A51CAB66C46518668AB68BE6773381846C03F`

`release/` 是本机生成的忽略目录，二进制没有提交到 Git。换电脑或清理工作区后，需要重新执行 Windows 打包命令生成。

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

## 4. 自动验收状态

最新发布门禁记录：

- Vitest：58 个文件、694 项测试通过。
- 类型检查：通过。
- 生产构建：通过。
- 正式 Windows 打包：通过。
- 正式包验证：2,617 个 ASAR 条目，禁用项 0。
- 正式程序攻击参数基础启动：通过，双平台仍为未登录，填写主题后搜索仍禁用，模拟目录未产生数据库。
- 独立 E2E 测试包：搜索、拆解、真实 Excel 写入与重读、数据库计数、关闭重启恢复通过。

详细证据：

- `docs/verification/2026-08-18-release-acceptance.md`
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
