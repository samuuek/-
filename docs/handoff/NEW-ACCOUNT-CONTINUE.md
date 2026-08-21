# 新账号继续处理提示词

将下面整段复制到另一个 Codex/ChatGPT 账号，并同时上传或让它读取本项目目录中的交接文件。

同一台 Windows 电脑上可直接让新账号读取：`D:\AI热点搜索项目\交接资料\START-HERE-NEW-ACCOUNT.md`。

```text
请继续维护我的 Windows 桌面项目“视频灵感雷达”。

项目目录：D:\AI热点搜索项目\源码\.worktrees\implementation
分支：feature/implementation
当前版本：0.1.0
已验收应用源码：2921a7eb78942860ca5a8085f6727f05712d75f9
GitHub 完整归档分支：stable/2026-08-21

开始前必须完整读取：
1. START-HERE-NEW-ACCOUNT.md
2. docs/handoff/PROJECT-HANDOFF.md
3. docs/handoff/COMMUNICATION-TRANSCRIPT.md
4. docs/verification/2026-08-21-local-reliability-archive.md
5. docs/verification/2026-08-18-release-acceptance.md
6. docs/user-guide.md、docs/privacy.md、docs/troubleshooting.md

不要重新实现已完成的搜索、热门发现、本地拆解、Excel 导出和 Windows 打包。先检查 git status 与最新提交，保护用户已有改动。

当前桌面端、小程序测试版源码和归档已经完成自动验证。不要从远端旧 `main` 猜测当前状态；优先读取 `stable/2026-08-21` 或本地 `视频灵感雷达源码.bundle`。下一步优先任务是需要真实用户环境的人工验收：
- 我扫码登录抖音和小红书；
- 两个平台各做 limit=3 搜索、组合搜索、强制退出、验证码暂停/继续、取消和日志脱敏检查；
- 校准真实页面 selector 与公开指标；
- 安装并验证本地 Ollama/Qwen；需要时再放置受信 ASR 程序和模型；
- 在 Windows 10/11 干净账号测试安装、升级、卸载保留/删除与正式签名。

安全要求：不绕过验证码或平台控制；不下载视频；不使用私有 API；不可见数据保持空白；真实页面变化先写脱敏 fixture 和失败测试；日志不得包含密码、Cookie、令牌、提示词、识别文本或临时媒体路径。

请先用简短中文告诉我你已经读取了哪些交接文件、当前 Git 状态和第一项需要我配合的真实验收，然后继续执行，不要只给计划。
```
