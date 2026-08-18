# 软件账号发布验收

日期：2026-08-18

已验收源码提交：`3af73537560878e7de641be99dbe1da143a7e68f`

主机：Microsoft Windows 11 家庭版 中文版，64 位，版本 `10.0.26200`（Build 26200）

## 环境标识

- Vercel 团队：`team_Wvaex201KZ5Tx15ncHrWvwsg`
- Vercel 项目：`video-inspiration-radar-cloud`（`prj_wgsXJYTYyHGAYNKjOJR03r9VJNKS`）
- 已测试 Preview 部署：`dpl_5p7Aa1gLgnBsS2xyjfwAJYwsB4kz`
- Production 部署：`dpl_BoyJiuygPDapCLbCFn3DXZzUP7Rv`
- Clerk 环境：Development（固定 `accounts.dev` issuer）

本文不记录邮箱原文、用户 ID、OAuth 令牌、授权码、回调 URL 查询内容或任何服务端密钥。

## 自动化验收：通过

- 根测试：76 个文件、947 项测试通过；类型检查和生产构建通过。
- Cloud：7 个文件、24 项测试通过；类型检查和 Next.js 生产构建通过。
- Source Electron E2E：5/5 通过，无 teardown 超时。
- 软件账号 E2E：同一生命周期分别通过源码 Electron 和真实 `release-e2e\win-unpacked\视频灵感雷达-E2E-ONLY.exe` 执行；测试会读取运行进程的 EXE 路径并拒绝退回 `node_modules\electron\dist\electron.exe`。流程从未登录开始，显示浏览器授权中；普通第二实例参数不能完成登录；精确一次性回调后显示“测试用户”、脱敏邮箱和免费版；重复回调无效；导航离开并返回后监听状态正确；重启恢复“离线（上次同步）”；刷新恢复、随后确定性过期并清除状态；重新登录、退出和再次重启保持未登录；全程不改变抖音/小红书状态。
- 关机竞态：确定性测试覆盖登录后 callback 停在异步持久化、同时 shutdown、清理拒绝或永久不返回的情况；一个绝对期限约束 callback 等待和全部尽力清理。重启标记先写临时文件，只有终止状态检查通过后才原子提交，因此晚到 callback 不能恢复 authenticated 或写回最终标记。
- 正式包 verifier：通过。独立枚举正式 ASAR 共 2,630 项，扫描 1,859 个文本项；测试、spec、fixture、source map、`.env`、mock 路径、E2E 身份、原始 Clerk 密钥和端点覆盖项均为 0。
- 正式包攻击参数 smoke：1/1 通过。全部 mock/E2E/账号/端点/令牌/资料开关和环境值均不能启用测试身份；软件账号未登录，抖音和小红书未登录；诱饵目录没有文件；`cloud-account.bin` 未产生；SQLite 只出现在显式标准 `userData` 根目录。
- E2E-only 包 verifier：通过；只生成目录包，不生成安装器。
- 最终组合包验收：4/4 通过（源码软件账号生命周期、真实 E2E-only EXE 软件账号生命周期、E2E-only 完整工作流、正式包攻击参数 smoke）。
- 新 E2E-only EXE SHA-256（非正式发布产物）：`55E9027610FC2712CA51280EB480BC56988AB74EEE4A1FCB35253281540E4693`

正式产物 SHA-256（所有 package 测试通过后计算）：

- `release\视频灵感雷达-0.1.0-x64-setup.exe`：`1568912FC785F6467EA28AE74F20FD64A8BC4D6F1F1B990D268CF29B6CB5C892`
- `release\win-unpacked\视频灵感雷达.exe`：`AF5C8C69619B09F260653F53DFF8EF8BC90E156D5E9915B185FCFA037BF449F7`

这些是当前主机生成的未要求 Authenticode 的本地正式产物；未复制到 Documents，也未修改桌面快捷方式。

## 真实 Clerk/Vercel 人工验收：NEEDS_USER_ACTION

以下步骤需要用户在系统浏览器、Windows 网络设置、Clerk 控制台和 Vercel 日志中进行交互，本次自动执行没有伪装为通过：

| 检查 | 结果 |
|---|---|
| 真实测试邮箱通过系统浏览器登录 | 未执行 |
| Windows 协议回调返回同一运行实例 | 未执行 |
| UI 显示名称、脱敏邮箱、`free`，且不显示令牌 | 未执行 |
| 退出并重启后由加密 refresh 恢复 | 未执行 |
| 断网后显示 `offline-cached` 且本地功能可用 | 未执行 |
| 恢复网络、刷新、退出后 `cloud-account.bin` 删除 | 未执行 |
| Clerk 撤销 grant 后刷新变为 `expired` 并清除令牌 | 未执行 |
| Vercel 日志没有用户 ID、邮箱、令牌、回调 URL 或正文 | 未执行 |

完成时只把每项改为“通过”或“失败”，并记录执行日期、Windows 版本、上面的项目/部署 ID 和 Clerk 环境；不要把账号、凭据或令牌写入本文。
