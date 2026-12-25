# 版本记录

时间均为本机时区（Asia/Shanghai）。npm 一侧的发布时间取自 `registry.npmjs.org/dsh-skydive-win` 的 `time` 字段；仓库提交时间取自 `git log`。

| 版本 | 时间 | 主要内容 | npm | GitHub Release |
|---|---|---|---|---|
| 3.1.11 | 2026-12-25（未发布） | 区分模型桥故障与第三方上游错误：`DesktopTask.receive` 解析失败的 `turn/end.reason.error`，浮窗显示可操作原因。WorkBuddy HTTP 401 / `not_signed_in` 指引在 WorkBuddy 桌面端重新登录并重新选账号；其他 provider 保留 HTTP 状态与清理后的原因，402/403/429 给出余额、鉴权或额度提示；敏感字段脱敏、长度上限 420 字，健康日志只记状态与错误类别。现场证据：用户第一段真实浮窗会话在 `skydive-host` / `deepseek-v4.1-flash` 上收到 WorkBuddy 上游 401（桌面登录凭据已过期并被拒绝）；第二段使用 `deepseek-flash` 的会话成功回复两轮。修正此前把模拟 provider 路由验证表述成所有第三方真实可用的过度承诺。`test/protocol.mjs` 新增三项回归并 32/32 通过。 | 未发布 | — |
| 3.1.10 | 2026-12-25（未发布） | ① 通用主程序模型桥：移除 `config.mjs` 的 `llm-pi-ai` 白名单，不再向 SDK 子进程复制 provider 配置。DeepSeek 官方 API、账号选择、`llm-pi-ai`、第三方与自建模型统一由主程序标准 `llm` 服务列出模型、执行流式请求；子进程初始化使用内部别名 `skydive-host`，主程序按用户本次选择还原真实 provider、模型与推理强度，不要求 SDK 子进程认识第三方 provider，也不向子进程传凭据。② 修复 `desktop` 工具参数 `description` 与模型工具 schema 的顶层说明字段冲突：参数改名为 `reason`。③ `provider-bridge.mjs` 随 npm 包发布；`test/provider-bridge.mjs` 覆盖元数据、推理能力、请求还原、结构化错误、取消、宿主服务缺失和子进程桥接别名，已纳入 CI 与 `run-all`。真实 DSH 宿主与真实 SDK 子进程挂载仅存在于主程序的模拟第三方 provider，端到端验证通过（命令、桌面工具注入、模型调用与回复）；未调用第三方真实凭据或公网模型。 | 未发布 | — |
| 3.1.9 | 2026-12-25（未发布） | 宿主语音改软依赖：`cordis.patch.yml` 只声明 `skydive-panel`，云端 `SpeechToText` 与 `deepseek-asr` provider 由 `speech-bridge.mjs` 运行时探测并作为子插件挂载，失败只降级为本地识别；同时兼容公开 npm CLI 与桌面版的宿主模块根路径（`speech-bundled.mjs`）；新增 `test/host-integration.mjs` 与 `dsh-compat` 工作流 | 未发布 | — |
| 3.1.8 | 2026-12-23 | 修插件管理器仍显示「异常」：3.1.6/3.1.7 虽然把三行都解析到了，但 `skydive-speech-to-text` 直接挂载宿主 `SpeechToText` 服务却没有传 `config`，其 `Config` 把 `defaultProvider` 声明为必填 → Cordis 抛 `ValidationError: invalid config: $.defaultProvider missing required value`，该行 fiber failed；provider 行因此一直 `pending (waiting for service: speechToText)`，插件卡片判为 problem。在 `cordis.patch.yml` 给该行补 `config: { defaultProvider: auto, autoOrder: [deepseek-asr] }`。验证：用 Electron-as-Node 以拷贝的 desktop profile 在隔离 DSH_HOME 无头启动，未修前 `dsh: warning: 4 entries did not activate`（含 skydive-speech-to-text 的 ValidationError 与 skydive-deepseek-asr 的 pending），修复后只剩拷贝环境里另外两个第三方包缺 `@deepseek-ai/schemastery`，skydive 三行均不再报未激活。 | 待发布 | — |
| 3.1.7 | 2026-12-23（未提交） | 修「让打开桌面应用却被带进浏览器」：新增 `installed-apps.mjs` 本机安装索引（开始菜单/桌面/任务栏 `.lnk` 目标 + App Paths 注册表，缓存 12 小时约 1–2 秒可重扫）；`desktop` 工具新增 `action:"list_installed_apps"`，`launch` 的 `app` 可传应用显示名并解析到真实 exe，歧义/找不到分别返回 `APP_NAME_AMBIGUOUS`/`APP_NOT_FOUND` 且提示不得用浏览器、搜索或下载安装器冒充；`launch` 改为一律 `--headed` 直接调 agent-desktop（修无头 `--activate` 被 `POLICY_DENIED` 后第二次失败仍上报第一次错误的 bug）；即时通道 `打开/切到 <应用名>` 不再限九个预设应用，支持快捷方式指向启动器 exe 时匹配真实运行进程名。实测：单元 20/20（instant+apps）、34/34（protocol+modes）、desktop 17 过 1 待办；真实 adapter 用探针 exe 从索引路径启动成功（pid 17228，escalated=headed，via=index），未知应用如实报 `APP_NOT_FOUND`，未实际操作用户正在用的桌面应用。 | — | — |
| 3.1.6 | 2026-12-23（未提交） | 修复 DSH 插件管理器把本插件标成「异常」：bundle 补丁里两条宿主语音服务行原先写的是裸包名 `@deepseek-ai/dsh-experimental-speech-to-text` / `@deepseek-ai/dsh-speech-to-text-deepseek`，从用户目录的插件作用域解析不到 DSH 安装目录里的包，行加载失败 → 包状态 problem。改为本包自有的两个 exports 子路径（`./speech-to-text`、`./speech-to-text-deepseek` → `speech-to-text.mjs`、`speech-to-text-deepseek.mjs`，共用 `speech-bundled.mjs`），入口从正在运行的 DSH 安装目录（优先命令行的 `app.asar/dsh`，其次 `resources/app/dsh`）动态加载宿主自带的同一份模块，与宿主共用同一 cordis 实例。实测：从 bundle 补丁作用域与 desktop profile 作用域的 `import.meta.resolve` 均解析到入口；在 Electron 运行时里加载得到的 `SpeechToText` 是宿主 `cordis.Service` 的子类，provider 的 `inject`/`apply`/`Config` 正常；`test/protocol.mjs` 29/29 通过；线上插件目录已同步 3.1.6。 | — | — |
| 3.0.0 | 2026-12-22（未提交） | 操控层去 cua：浮窗给模型一等公民工具 `desktop`（snapshot/find/click/set_value/key/scroll/launch/focus/screenshot/raw），底层 agent-desktop 1.4.1，后台语义投递不抢焦点；文本输入走 `set_value`（`delivered_verified`），无头 `type` 被拒；`state_root_privacy` 由 CLI 自建目录保证 ok；工具 `output.schema` 改成裸 JSON Schema 子集（`type:'json'`、`required:true` 会被宿主整条拒绝）；删 `test/instant-sdk.mjs`。自检 14 项全过，闸门 7/7。 | — | — |
| 2.9.3 | 2026-12-21（未提交） | 识别准确率：VAD 端点 0.42 s（4 条样本 0 切段 / 0 丢句）、开头填充词与同音词归一化、127-tap 抗混叠重采样；30 条样本 exact 60%→96.7%，CER 0.409→0.033 | — | — |
| 2.9.2 | 2026-12-21（未提交） | 提速：快速通道缓存应用句柄（省 0.1–0.7 s）、回合结束后静默预热子进程（8–12 s 冷启动不再计入第二轮）、修复预热期间首句被吞；安全：`panel.xaml`/`whale.xaml` 纳入完整性清单；稳健：语音包写入失败不再带崩宿主、发布流水线加回归测试 | — | — |
| 2.9.1 | 2026-12-21（未提交） | 常用指令加速：本地规则生成固定模板的调用计划 | — | — |
| 2.9.0 | 2026-12-21（未提交） | 手动暂停/继续、操作记录（最近 30 次工具调用） | — | — |
| 2.8.0 | 2026-12-21（未提交） | 浮窗操作：Ctrl+Enter 紧凑模式、Esc 接管优先级、队列显示 | — | — |
| 2.7.1 | 2026-12-21（未提交） | 实时语音与环境音：稳定后提前打开常用应用、闲聊过滤、唤醒词 | — | — |
| 2.6.0 | 2026-12-21（未提交） | 智能接管与恢复：他处输入即暂停、可恢复原会话 | — | — |
| 2.5.0 | 2026-12-21 17:55 | 鼠标接管、只读引导、简单指令快速模型、应用偏好；修复 asr 读 stdin 线程未启动 | 已发布 | v2.5.0 |
| 2.4.1 | 2026-12-21 15:15 | 老安装自动补拉 SenseVoice 包并清理旧 Whisper 模型 | 已发布 | v2.4.1 |
| 2.4.0 | 2026-12-21 15:03 | SenseVoice 替换 Whisper，语音包从 518 MB 降到 186 MB | 已发布 | v2.4.0（含 voice-pack-2.4.0.tgz） |
| 2.3.0 | 2026-12-21 14:22 | 首次启用时自动下载语音包，校验 sha256 | 已发布 | v2.3.0（含 voice-pack-2.3.0.tgz） |
| 2.2.1 | 2026-12-21 13:23 | 包元数据改到项目所有者名下 | 已发布 | v2.2.1 |
| 2.2.0 | 2026-12-20 22:48 | 实时语音操控、即时打断、服务端会话 id | 已发布 | v2.2.0 |
| 2.0.0 | 2026-12-20 20:11 | 连续语音、朗读回复、接管、实时步骤标签 | 已发布 | v2.0.0 |
| 1.4.6 | 2026-12-20 19:20 | 语音命令默认关闭、更严格的授权口令、主窗口模型握手 | 已发布 | v1.4.6 |
| 1.4.5 | 2026-12-20 18:46 | 安装段补版本时效与锁定说明 | 已发布 | v1.4.5 |
| 1.4.4 | 2026-12-20 18:16 | 版本化欢迎卡片、修复发布工作流 | 已发布 | v1.4.4 |
| 1.4.3 | 2026-12-20 17:57 | 欢迎卡片、publish.yml 修正 | 已发布 | v1.4.3 |
| 1.4.2 | 2026-12-20 17:44 | 首个正式 tag 发布 | 已发布 | v1.4.2 |
| 1.3.0 | 2026-12-20 16:39 | 语音、模型选择、停止后保留上下文 | 已发布 | v1.3.0 |
| 0.0.0-stage | 2026-12-20 16:31 | 首次 trial 发布（已废弃） | 已废弃 | — |

## 细节

### 2.6.0 智能接管与恢复

- 在其他窗口打字、点击、滚动，或 450 毫秒内移动鼠标至少 36 像素，都会请求暂停；显示器配置变化也会暂停。
- 暂停时点「继续」或说「继续」恢复原会话；「结束」/「结束任务」/双击 Esc 放弃任务。
- 恢复会启动独立 SDK 进程；对 CUA 窗口输入要求同一会话、同一应用与窗口在最近 30 秒内有一次单独的界面读取或截图成功返回。
- 鲸鱼菜单与图标显示状态：绿=执行中，橙=连接/检查/等待/暂停，红=异常。

### 2.7.1 实时语音与环境音

- 默认启用「稳定后提前打开常用应用」；复杂指令建议关闭。
- 过滤没有明显操作意图的闲聊；嘈杂环境可开「先说『大肥鱼』」，唤醒后 5 秒内说下一条指令，每次唤醒只收一句。
- 支持「排队打开设置」「取消排队」「不对，改成打开浏览器」。
- 局限：没有声纹鉴别，重叠加话或旁人指令可能误触发。

### 2.8.0 浮窗操作

- Enter 发送、Shift+Enter 换行；Ctrl+Enter 发送后进入紧凑任务条，点「展开」恢复编辑。
- Esc 优先接管执行中/暂停的任务；空闲时先清草稿再收起回复。
- 队列显示数量与下一条内容，可「移除」；「取消排队」清空。
- 唤醒词与「提前打开常用应用」设置保存在 `~/.dsh/skydive-private/voice-options.txt`。

### 2.9.0 操作记录与手动暂停

- 执行中可点「暂停」，紧凑条也能操作；暂停会清空待执行队列，手动暂停不会自动恢复。
- 「操作记录」显示本轮最近 30 次工具调用（工具类别、回执状态、耗时），仅在内存中，不记录命令参数、输入文字、窗口标题或截图。
- 中断时没拿到回执的步骤标为「未确认」。

### 2.9.1 常用指令加速

- 单独说「打开微信」「启动记事本」等明确指令时，SDK 进程本地生成调用计划，仍由 `cua_run_code` 执行并正常请求授权；同名应用不唯一时提示核对，拒绝后不自动重试。
- 支持的应用：微信、记事本、计算器、画图、QQ、Edge、Chrome、网易云音乐、酷狗音乐。
- 实时听写按 30 毫秒读音频、每 150 毫秒尝试增量识别。
- `node test/instant-sdk.mjs .` 用真实 SDK + 本地模拟模型比较同一请求的决策耗时，不操作真实窗口。
