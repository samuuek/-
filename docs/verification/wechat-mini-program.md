# 微信小程序体验版验证记录

日期：2026-08-20
范围：视频灵感雷达内部体验版（测试数据模式）

## 自动验证

| 项目 | 状态 | 证据 / 说明 |
| --- | --- | --- |
| 小程序单元测试 | PASS（本次开发机） | `npm run test:miniapp`：15 个 Vitest 文件 / 94 项测试，加 10 项发布验证器测试，全部通过；发布前须在提交版本重新运行。 |
| 上传工件安全扫描 | PASS（本次开发机） | `npm run verify:miniapp` 通过；重建并扫描全部暂存上传文件。完整 `dist/miniprogram` 为 1,391,944 字节（23 个文件），低于 1,800,000 字节发布上限，并逐项验证一个 App、四个 Page、一个 Component 均仅注册一次正确类型。 |
| 微信开发者工具发现 | PASS（只读） | 发现本机命令行入口 `C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat`；未启动、未登录、未上传，因为这些步骤需要账号主体授权。 |
| 测试数据模式 | PASS（代码级） | 服务端只接受 `fixture`，`service_config/runtime` 缺失或异常时失败关闭。 |
| 桌面应用隔离 | PASS（代码级） | 小程序只调用云函数 `api`，不读取 Electron、SQLite、桌面登录态或本地文件。 |
| 抖音真实搜索 | NEEDS_DOUYIN_APPROVAL | 未获官方 `video.search` 权限；不得启用。 |

## 官方部署检查表

| 项目 | 状态 | 账号主体本人需执行的最小动作 |
| --- | --- | --- |
| 真实 AppID | NEEDS_USER_ACTION | 在微信开发者工具的私有项目设置中选择真实 AppID；公开项目配置只指向 `dist` 暂存上传目录，不得提交真实 AppID。 |
| 云开发环境 | NEEDS_USER_ACTION | 在官方控制台创建或选择目标环境，并把它设为该真实 AppID 的默认环境。客户端不携带环境 ID，只使用官方 AppID 默认环境。上传前必须用真机预览确认账号状态请求命中该环境。 |
| 云函数 `api` | NEEDS_USER_ACTION | 运行构建后，在开发者工具部署 `dist/cloudfunctions/api`，默认入口为 `index.main`；CloudBase 根据暂存包清单安装生产依赖。 |
| 服务端 pepper | NEEDS_USER_ACTION | 仅在 CloudBase 服务端安全配置中设置 `WECHAT_USER_PEPPER` 和 `SEARCH_KEYWORD_PEPPER`。 |
| 集合与索引 | NEEDS_USER_ACTION | 按 `miniapp/README.md` 创建 7 个集合；为 `favorites` 建 `userId` 升序 + `savedAt` 降序 + `id` 升序复合索引；为 `search_events`、`security_logs` 建 30 天 TTL（`2592000` 秒），为 `search_rate_states.updatedAt` 建 1 小时 TTL（`3600` 秒）。隐私清除不得删除或重置限流状态。 |
| `service_config/runtime` | NEEDS_USER_ACTION | 写入准确 fixture 配置：`{"dataMode":"fixture","apiVersion":"v1","searchEnabled":true}`。 |
| 体验成员 | NEEDS_USER_ACTION | 在微信公众平台将测试微信号加入体验成员，上传体验版。 |
| 白名单管理员 | NEEDS_USER_ACTION | 由管理员在官方 CloudBase 控制台创建批准记录；access request 本身不能授予权限。 |
| 白名单测试用户 | NEEDS_USER_ACTION | 让测试账号先打开一次应用生成请求码，管理员核验后再加白名单。 |

## 手机离线验收

| 场景 | 状态 | 通过条件 |
| --- | --- | --- |
| 开发电脑关闭后打开体验版 | NEEDS_USER_ACTION | 不启动桌面应用或本地服务，手机仍能访问 CloudBase。 |
| 白名单拦截 | NEEDS_USER_ACTION | 非白名单账号不能搜索、读取或枚举收藏。 |
| 测试数据搜索 | NEEDS_USER_ACTION | 结果明确标“测试数据”，每页 10 条；无官方内容链接。 |
| 收藏同步 | NEEDS_USER_ACTION | 同一微信账号换另一台手机可看到收藏；删除后同步消失。 |
| 网络中断恢复 | NEEDS_USER_ACTION | 不产生虚假收藏或重复收藏。 |

## 真实抖音接口验收

所有项目目前均为 `NEEDS_DOUYIN_APPROVAL`。在官方 `video.search` 权限批准、主体/额度/字段范围确认、官方跳转与品牌规范通过后，才可创建新的受审查变更。该体验版不得通过配置、隐藏入口或网页抓取提前启用真实搜索。
