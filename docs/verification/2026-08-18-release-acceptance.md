# 0.1.0 发布验收记录

## 发布身份与结论

- 验收日期：2026-08-18（Asia/Shanghai）
- 版本：`0.1.0`
- 被验收源码 HEAD：`7166c3f172e3e5ee20fcd6e25c5c1019091cbf37`
- 被验收提交：`fix: exclude mock artifacts from release package`
- 自动化结论：**PASS**。搜索、热门发现、本地分析、Excel 导出、隐私日志和 Windows 打包的确定性离线门禁通过。
- 发布边界：**NEEDS_USER_ENV**。本记录不把 mock 登录、合成页面、模拟模型/ASR、未签名本机构建或本机打包 smoke 解释为真实平台、真实模型或 Windows 发行矩阵已经通过。

此文档提交发生在被验收源码 HEAD 之后；上面的 SHA 固定指向实际生成并验证下列二进制的源码状态。

## 自动化门禁

Task 5 按要求没有重复运行整套重型门禁；下表汇总同一被验收 HEAD 的最新证据，并在本记录阶段重新运行了仓库状态、产物哈希和正式包校验。

| 门禁 | 状态 | 最新证据 |
| --- | --- | --- |
| 串行 Vitest 单元/集成测试 | 自动 PASS | `58` 个测试文件、`694` 个测试通过，失败 `0` |
| TypeScript 类型检查 | 自动 PASS | `npm run typecheck` 退出码 `0` |
| 生产构建 | 自动 PASS | `npm run build` 退出码 `0` |
| 源码 Electron E2E | 自动 PASS（阶段证据） | 4/4 确定性工作流：搜索完成/重启、搜索暂停/继续、热门发现、分析取消/重试/历史恢复 |
| 正式 Windows 打包 | 自动 PASS | `npm run package:win` 生成 x64 unpacked 应用与 assisted per-user NSIS installer |
| 正式包结构验证 | 自动 PASS（本记录复核） | `npm run verify-package` 退出码 `0`；正式入口、迁移、Win x64 SQLite 原生模块、installer/exe 均存在 |
| 正式 ASAR 隔离 | 自动 PASS | 枚举 `2,617` 个条目；test/spec/fixture/map/mock/mocking 与 Markdown 残留为 `0`，无测试运行时标记 |
| 正式包 smoke | 自动 PASS | 1/1；抖音和小红书均为 `logged-out`，填写主题后搜索仍禁用，攻击参数/环境未启用 mock，decoy DB 未被使用 |
| E2E-only 打包与结构验证 | 自动 PASS | `package:test` 与 `verify-package:test` 通过；只生成明确命名的 unpacked 测试应用，不生成 installer |
| E2E-only 打包业务 smoke | 自动 PASS | 1/1；24 条搜索记录、结果卡、fixture 分析、真实 `.xlsx` 写入与 ExcelJS 五表重载、SQLite 检查和应用重启恢复通过 |

## 产品验收矩阵

### 搜索、账号与恢复

| 验收项 | 状态 | 证据/边界 |
| --- | --- | --- |
| 主题、`#话题`、精确话题/话题标签/相关匹配分类 | 自动 PASS | SearchService、连接器解析和 UI 请求测试覆盖规范化、匹配类型与精确匹配词 |
| 抖音、小红书单平台与双平台顺序搜索 | 自动 PASS（确定性） | 两连接器串行调度、独立平台上限、当前平台暂停时不启动下一平台均有覆盖 |
| 最大粉丝、最小点赞、最小赞粉比、日期、平台和单平台上限筛选 | 自动 PASS | UI 传递全部可编辑筛选；服务/SQLite 集成验证当前任务 matched associations、过滤和计数 |
| 分页、排序、缺失值、原视频链接、选择与分析交接 | 自动 PASS | 10/20 条分页、第二页、发布时间排序、安全链接和稳定 video key 交接已覆盖 |
| 稳定去重、唯一计数、取消、任务持久化和应用重启恢复 | 自动 PASS | 重复记录不重复计数；取消保留已收集结果；同一 SQLite 数据目录重启恢复 |
| 登录失效与人工验证暂停、同任务继续、重启 logical restart + dedupe | 自动 PASS（确定性） | typed pause、账号状态复核、已完成平台不重跑、历史结果/顺序保留和敏感恢复字段拒绝均有覆盖 |
| 明确网络导航错误重试与 parser/selector 错误 fail-closed | 自动 PASS | 仅明确 `net::ERR`/导航超时可重试；普通解析/选择器漂移转为固定、脱敏失败诊断 |
| 100 条结果的真实 UI 响应性 | **NEEDS_USER_ENV** | 当前打包 E2E 验证 24 条；尚无真实 100 条人工响应性记录 |
| 真实平台登录持久性、查询结果、公开指标、网络中断和风控行为 | **NEEDS_USER_ENV** | 自动化仅使用 mock/合成页面，不能证明线上行为 |

### 热门发现

| 验收项 | 状态 | 证据/边界 |
| --- | --- | --- |
| 全部平台、单平台、当前搜索主题范围 | 自动 PASS | 默认全平台以及单平台路由、冻结的 current-topic search job 都有服务/UI 覆盖 |
| 24 小时、7 天、自定义日期窗口 | 自动 PASS | 无效/缺失/过期发布时间排除，本地日历边界转 ISO、自定义范围验证均有覆盖 |
| Top 5、Top 10、Top 20 | 自动 PASS | 严格 schema、服务切片、UI 切换和稳定排序均有覆盖 |
| 热门话题/视频分区、热度计算、缺失指标、稳定 tie-break | 自动 PASS | 可见指标归一化、可用权重、话题聚合、缺失值不臆造和稳定次序均有测试 |
| 取消、部分快照、最新快照恢复、话题带入搜索和视频带入分析 | 自动 PASS | 服务持久化、renderer/IPC 和确定性 Electron 工作流覆盖 |
| 真实抖音/小红书热门页 selector、指标可见性与验证暂停 | **NEEDS_USER_ENV** | 现有适配器证据来自脱敏合成 HTML，不是实时平台采集 |

### 本地 AI 分析

| 验收项 | 状态 | 证据/边界 |
| --- | --- | --- |
| 可信字幕/正文的完整分析 | 自动 PASS（fixture） | 平台特定 evidence profile、cross-platform fail-closed、严格结构化 schema 和精确保存记录均有覆盖 |
| 本地 ASR 路径与仅本次声音授权 | 自动 PASS（process double） | 明确 opt-in、任务身份、临时媒体成功/失败/取消清理均有覆盖 |
| 无可信正文/ASR 时的基础分析 | 自动 PASS | metadata-only 强制 basic、识别文本和脚本为空、限制说明与 warning 均有覆盖 |
| 模型输出校验、一次修复、失败脱敏 | 自动 PASS | 非法 JSON/schema 只修复一次；失败不返回原始模型输出 |
| 取消、重试、单活动任务、重新附着、历史恢复和有界 shutdown | 自动 PASS | IPC/service/UI、pending page、late page、stuck close/source dispose 均有确定性覆盖 |
| 真实 Ollama/兼容服务与目标 Qwen 模型 | **NEEDS_USER_ENV** | 未运行用户本机真实模型服务或模型质量验收 |
| 真实 ASR executable/model、资源消耗与识别质量 | **NEEDS_USER_ENV** | 未运行真实 `radar-asr.exe`/`model.bin` |
| 真实两平台详情页字幕/正文 selector | **NEEDS_USER_ENV** | 需登录后逐平台校准，并确认评论、推荐和周边 UI 不成为正文证据 |

### Excel 导出

| 验收项 | 状态 | 证据/边界 |
| --- | --- | --- |
| 当前筛选结果与仅已选择两种范围 | 自动 PASS | exact job/selection 读取、零选择禁用、缺失 job/key fail-closed |
| 预览与保存一致性 | 自动 PASS | 主进程不可伪造 snapshot token 绑定规范化 scope/input；TTL、single-use、wrong request、replay、shutdown 清理均覆盖 |
| 五个中文工作表及精确列序 | 自动 PASS | `搜索结果`、`视频拆解`、`搜索条件`、`热门话题`、`热门视频` 完整验证 |
| 数字、日期、空值、超链接、冻结首行、筛选和样式 | 自动 PASS | 内存 workbook 与序列化后 ExcelJS 重载均验证类型和值；缺失值不转为 `0` |
| 原子保存、重名、文件占用、partial 清理 | 自动 PASS | 唯一 partial、原子 rename、编号回退、`file-in-use` 与失败清理均覆盖 |
| 保存成功但历史写入失败 | 自动 PASS | 返回 typed saved-with-warning，UI 明确文件已保存且不重复写文件 |
| 打包应用真实 `.xlsx` 写入、五表重载与导出历史重启恢复 | 自动 PASS | E2E-only packaged workflow 已验证 |

### 隐私、安全与 Windows 包

| 验收项 | 状态 | 证据/边界 |
| --- | --- | --- |
| 日志字段 allowlist 与敏感字符串丢弃 | 自动 PASS | 未知结构、Error、cycle、hostile getter/proxy、path、URL query、token、prompt、transcript 均 fail-closed |
| 正式 main 与测试运行时隔离 | 自动 PASS | 正式入口只接真实 runtime；攻击 args/env smoke 仍为双平台未登录；ASAR 无 mock/mocking/test artifact |
| 数据库、迁移、原生 SQLite 与重启 | 自动 PASS | 正式包结构验证及打包业务 smoke 通过 |
| installer per-user、升级数据目录与卸载选项的安全目标 | 自动 PASS（静态） | NSIS 配置为 per-user；默认保留；显式删除只指向精确应用 userData，不删除父目录或外部模型目录 |
| 真实 Windows 10/11 安装、启动与覆盖升级 | **NEEDS_USER_ENV** | 尚未在干净目标账号执行人工矩阵 |
| 卸载“保留本地数据与模型”及“删除本地数据与模型” | **NEEDS_USER_ENV** | 需分别卸载/重装并核对只删除应用精确 userData；外部模型必须保留 |
| Authenticode 签名、发布者信任与 SmartScreen | **NEEDS_USER_ENV** | 当前产物为允许的本地 unsigned build；需发布证书环境验证 |
| 真实工作流后的日志敏感信息检查 | **NEEDS_USER_ENV** | 需在真实平台、模型和 ASR 验收后检查实际日志 |

## 正式产物

本记录阶段重新计算的哈希与 `docs/verification/windows-packaging.md` 中 `7166c3f` 构建记录完全一致：

| 产物 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `release/视频灵感雷达-0.1.0-x64-setup.exe` | `114,078,855` | `7E9B4BD097C8189EBCC65DFFE23A046F25DA54BB67BFAC86D732DC6DC3A4ABDF` |
| `release/win-unpacked/视频灵感雷达.exe` | `225,533,952` | `8A50F5C7C76BDD882F2F39338C0A51CAB66C46518668AB68BE6773381846C03F` |

`npm run verify-package` 在本记录阶段再次返回 `status: ok`、`architecture: x64`、`signing: not-required-for-local-build`。这些本地 unsigned 产物不能替代签名发行候选的哈希与信任验证。

## NEEDS_USER_ENV 清单

- [ ] 在可见浏览器中分别登录真实抖音和小红书测试账号；验证会话持久性、退出登录、登录失效、验证码/人工验证暂停与继续。
- [ ] 每个平台运行公开中性查询的 `limit=3` 搜索，校准搜索与热门页 selector/公开指标；再运行双平台、`#话题`、筛选、取消、强制退出与真实网络中断流程。
- [ ] 用真实两平台详情页校准字幕/正文 evidence selector，确认评论、推荐、个人信息和周边 UI 均被排除。
- [ ] 配置真实本地 Ollama/兼容服务与目标 Qwen 模型，验证完整/基础分析、模型不可用、取消、重试、历史和脱敏日志。
- [ ] 配置可信来源的真实 ASR executable/model，验证 opt-in、识别质量、资源占用、取消、有界关闭和应用自有临时媒体清理。
- [ ] 在干净 Windows 10 与 Windows 11 测试账号分别执行安装、首次启动、覆盖升级、重启和历史保留。
- [ ] 分别执行卸载“保留本地数据与模型”与“删除本地数据与模型”，重装后核对历史，并确认删除范围仅为精确应用 userData，外部模型目录未被删除。
- [ ] 在正式证书环境构建，设置 `RADAR_RELEASE_REQUIRE_SIGNING=1`，验证 installer/exe Authenticode、发布者信任和 SmartScreen，并记录新的签名产物哈希。
- [ ] 完成上述真实环境流程后检查日志，确认没有密码、Cookie、Authorization、短信码、token、私密 URL 查询、原始 DOM、prompt、transcript 或临时媒体内容。

在以上项目完成并留下可复核记录前，只能称为“自动化离线验收通过”，不得声称真实平台、真实 AI/ASR 或 Windows 发行人工验收完成。
