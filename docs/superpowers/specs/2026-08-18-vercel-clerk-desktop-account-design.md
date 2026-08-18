# 视频灵感雷达：Vercel + Clerk 双层账号设计

日期：2026-08-18
状态：待用户书面审阅
范围：软件账号联网；抖音/小红书会话继续仅保存在本机

## 1. 背景与目标

当前应用已有两类本地平台会话：抖音和小红书。它们通过受控的本机浏览器资料目录登录，平台 Cookie 和会话不会离开用户电脑。应用尚无自己的云端用户身份，也没有 Vercel 项目或云端 API。

本设计新增“软件账号”，让用户通过系统浏览器登录视频灵感雷达，并让桌面端从 Vercel API 获取经过验证的账号资料。第一阶段只提供身份、基础会员状态和能力开关；搜索结果、视频拆解、导出记录及平台会话仍保存在本机。

成功标准：

- 用户可在桌面应用内发起登录，并在系统浏览器完成 Clerk 登录。
- 桌面端只通过标准 OAuth 2.0 Authorization Code + PKCE 获取令牌，不内置客户端密钥。
- Vercel API 能返回当前软件账号的稳定用户 ID、显示名称、脱敏邮箱、会员状态和能力列表。
- 断网或云端不可用时，本地搜索、热门发现、拆解和导出仍可使用。
- 抖音/小红书 Cookie、验证码、浏览器资料目录、搜索正文、提示词、转写文本和本地数据库永不上传。

## 2. 方案比较与决策

### 方案 A：Vercel + Clerk 公共 OAuth 客户端（采用）

Clerk 负责身份、登录页面、OAuth/OIDC 和令牌；Vercel 承载视频灵感雷达的账号 API。桌面应用是不能安全保存客户端密钥的公共客户端，因此使用 PKCE。优点是认证协议成熟、桌面包内没有服务端密钥、后续可扩展会员和跨设备设置；代价是需要配置 Clerk 与 Vercel 两个受管服务。

### 方案 B：在 Vercel 自建邮箱验证码和令牌系统（不采用）

服务数量较少，但密码、验证码、会话撤销、令牌轮换、风控和账号恢复都需要自行实现和长期维护，安全风险明显高于采用成熟身份服务。

### 方案 C：把抖音/小红书登录代理到云端（拒绝）

该方案需要上传平台 Cookie 或远程托管浏览器会话，会扩大隐私、平台风控和凭据泄漏风险，也会破坏现有“平台凭据仅在本机”的安全边界。

## 3. 账号模型与隐私边界

界面同时展示两个相互独立的账号层：

1. **软件账号**：视频灵感雷达用户，由 Clerk 标识，Vercel API 返回资料。
2. **平台账号**：抖音、小红书，由现有 `SessionManager` 管理本地会话。

第一阶段云端允许的数据：

- Clerk 用户 ID；
- 显示名称；
- 邮箱的脱敏显示值；
- `free` 或后续定义的会员方案；
- 版本化能力列表，例如 `cloudAccountV1`；
- 服务端生成的账号更新时间。

第一阶段禁止上传的数据：

- 抖音/小红书 Cookie、Authorization、验证码、会话标识和浏览器资料；
- 平台账号密码、昵称抓取快照或平台私有字段；
- 搜索任务、搜索结果、作者列表、热门结果、视频拆解、字幕、ASR 文本、提示词；
- Excel 文件、本地 SQLite 数据库和本地文件路径；
- Ollama、ASR 可执行文件、模型路径和运行日志原文。

Vercel 日志只记录固定事件、固定错误码、耗时和 HTTP 状态，不记录用户 ID、邮箱、令牌、URL 查询参数或请求正文。

## 4. 系统架构

### 4.1 云端项目

在现有仓库增加独立 `cloud/` 应用，并在 Vercel 创建单独项目，项目根目录指向 `cloud/`。正式桌面安装包不包含 Clerk 服务端密钥。

云端组件：

- Clerk：用户目录、登录页面、OAuth/OIDC 授权服务。
- Vercel Functions：账号 API、令牌验证、响应规范化、安全响应头和速率限制。
- 第一阶段不增加业务数据库；会员方案与能力从 Clerk 服务端元数据读取。跨设备业务数据同步属于后续独立设计。

公开路由：

- `GET /api/v1/health`：不返回环境、版本密钥或内部依赖详情。
- `GET /privacy`：说明双层账号和本地凭据边界。

鉴权路由：

- `GET /api/v1/me`：返回严格版本化的账号资料。
- `POST /api/v1/logout`：验证当前 OAuth access token，并使用仅存在于 Vercel 的 Clerk 服务端权限撤销对应 refresh token；无论云端撤销是否成功，桌面端都清除本地令牌。

`/api/v1/me` 的响应固定为：

```json
{
  "schemaVersion": 1,
  "account": {
    "id": "user_...",
    "displayName": "用户",
    "maskedEmail": "a***@example.com",
    "plan": "free",
    "capabilities": ["cloudAccountV1"],
    "updatedAt": "2026-08-18T00:00:00.000Z"
  }
}
```

响应拒绝未知字段；服务端不把 Clerk 原始用户对象直接传给桌面端。

### 4.2 桌面端主进程

新增独立 `CloudAccountService`，只有主进程能接触 OAuth 令牌和网络 API。渲染器只能通过受信 IPC 获取经过白名单过滤的账号资料和状态。

职责：

- 生成 PKCE `code_verifier`、`code_challenge`、随机 `state` 和 `nonce`；
- 通过系统默认浏览器打开 Clerk 授权地址；
- 接收 `video-inspiration-radar://oauth/callback` 协议回调；
- 严格校验回调协议、主机、路径、`state`、授权码格式和一次性消费状态；
- 在主进程交换令牌，并调用 Vercel `/api/v1/me`；
- 访问令牌只保存在内存；刷新令牌使用 Electron `safeStorage` 加密后落盘；
- `safeStorage` 不可用时不持久化刷新令牌，退出后需要重新登录；
- 登出时通过受保护的 Vercel `/api/v1/logout` 请求撤销 refresh token，并物理删除本地令牌文件和缓存资料；请求正文和令牌不进入日志。

应用必须取得单实例锁。第二实例收到 OAuth 回调时只把经过严格解析的回调转交给主实例，然后退出。普通外部参数不能触发测试账号或跳过 `state`/PKCE 校验。

### 4.3 渲染器

设置页新增“软件账号”卡片，现有“平台账号”区域保持独立。

软件账号状态：

- `signed-out`：显示“登录视频灵感雷达”；
- `authorizing`：显示“请在浏览器完成登录”和取消按钮；
- `authenticated`：显示名称、脱敏邮箱、会员方案和退出按钮；
- `offline-cached`：显示上次成功同步的资料并明确标记“离线”；
- `expired`：提示重新登录；
- `unavailable`：说明云端暂时不可用，但不禁用本地平台功能。

渲染器不能接收访问令牌、刷新令牌、Clerk 原始对象或服务端错误堆栈。

## 5. 登录与数据流

1. 用户点击“登录视频灵感雷达”。
2. 主进程生成一次性 PKCE 和 `state`，保存为有绝对过期时间的内存事务。
3. 主进程使用系统浏览器打开 Clerk 授权端点，请求 `openid profile email` 最小权限。
4. 用户完成登录后，Clerk 重定向到已注册的 `video-inspiration-radar://oauth/callback`。
5. 主实例校验回调和 `state`，使用 `code_verifier` 交换令牌；事务无论成功、失败或取消都只能消费一次。
6. 主进程用 Bearer 令牌请求 Vercel `/api/v1/me`。
7. Vercel 验证令牌，只返回版本化白名单资料。
8. 主进程缓存脱敏资料，向渲染器广播账号状态；刷新令牌按安全存储能力决定是否持久化。

应用启动时：

- 有有效刷新令牌：后台刷新并拉取 `/me`；
- 刷新失败且是网络问题：显示 `offline-cached`；
- 刷新令牌被拒绝：清除令牌，显示 `expired`；
- 没有令牌：显示 `signed-out`。

## 6. 网络与安全要求

- 只允许正式 Clerk 发行者域名和单一 Vercel API HTTPS 源；禁止 HTTP、IP 地址、用户信息 URL、非默认端口和重定向逃逸。
- 每次请求有绝对超时、响应体上限和 AbortSignal；退出时先取消并等待有界清理。
- OAuth `state`、PKCE verifier 和授权码不会写入日志或渲染器状态。
- API 请求使用 `Authorization: Bearer`，不使用跨域 Cookie。
- Vercel Functions 对令牌验证失败统一返回固定错误码，不区分用户是否存在。
- `/api/v1/logout` 只接受当前有效的 OAuth access token 和严格单字段 refresh-token 请求，服务端调用 Clerk Backend API 撤销授权；Vercel 不保存该请求正文。
- 正式包构建验证器拒绝 mock 身份提供者、测试密钥、测试路由、源码映射和调试开关。
- E2E 身份替身只允许存在于独立 E2E-only 构建，正式包的命令行参数和环境变量不能启用它。

## 7. 错误处理与离线行为

- 用户关闭浏览器或点击取消：终止本次事务，保持原登录状态。
- 回调 `state` 不匹配、重复回调或过期：固定报错并清除事务，不交换令牌。
- Vercel/Clerk 超时或断网：保留已缓存的脱敏资料，显示离线状态；不影响平台本地登录。
- 云端返回额外字段、超大响应或错误内容类型：严格拒绝，不部分接受。
- `safeStorage` 不可用：令牌只在本次运行有效，并向用户说明退出后需重新登录。
- 应用退出：停止新登录/刷新，请求取消后再关闭本地平台会话和数据库。

## 8. 测试与验收

严格采用测试先行。

单元测试：

- PKCE、`state`、nonce、过期、重复回调和协议解析；
- 精确 HTTPS allowlist、无重定向、超时、取消、响应大小和严格 schema；
- `safeStorage` 可用/不可用、令牌物理删除和并发刷新；
- 受信 IPC、渲染器不可见令牌、日志脱敏；
- 单实例回调转交和未知命令行参数拒绝。

集成测试：

- Vercel `/health` 和带有效/无效/过期 Clerk 令牌的 `/me`；
- Vercel `/logout` 的当前用户校验、严格请求、Clerk 撤销调用及不记录令牌；
- Clerk 原始资料到白名单响应的映射；
- 桌面端登录、刷新、离线缓存、过期和登出状态机；
- 软件账号状态不会改变抖音/小红书本地登录状态。

打包验收：

- E2E-only 身份服务覆盖登录、重启恢复、离线和登出；
- 正式包使用攻击参数仍不能启用 mock；
- 正式包枚举中不含测试密钥、mock 身份代码、测试文件或源码映射；
- 人工环境验证真实 Clerk 邮箱登录、Vercel 正式 API、断网恢复、令牌撤销和 Windows 协议回调。

## 9. 分阶段交付

第一阶段只交付：Clerk 身份、Vercel `/me`、桌面端登录/登出/刷新/离线状态和设置页软件账号卡片。

以下内容不在第一阶段：

- 搜索结果、热门快照、拆解或导出记录的云同步；
- 团队协作、共享项目、计费支付；
- 抖音/小红书凭据云同步；
- 管理后台和自定义域名；
- 微信原生登录。若后续需要，作为独立身份提供者集成设计。

## 10. 部署与运维

- 使用当前已认证的 Vercel 团队创建一个新项目，项目根目录为 `cloud/`。
- Vercel Preview 与 Production 使用不同 Clerk 实例或不同 OAuth 应用与回调地址。
- `CLERK_SECRET_KEY` 和 `CLERK_OAUTH_APPLICATION_ID` 只存 Vercel 环境变量；桌面包只包含公共 Client ID、Issuer、授权/令牌端点和 API Base URL。
- 所有生产域名、Issuer、Client ID 在构建时固定并由打包测试验证，不允许运行时任意覆盖。
- 部署前检查 Vercel/Clerk 环境变量名称，只验证存在性，不打印值。
- 正式发布前完成人工登录、撤销、离线、升级安装和日志敏感信息检查。

## 11. 参考

- Clerk OAuth public clients and PKCE: https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth
- Clerk OAuth application parameters: https://clerk.com/docs/reference/backend/oauth-applications/create
- Clerk OAuth token verification: https://clerk.com/docs/guides/configure/auth-strategies/oauth/verify-oauth-tokens
