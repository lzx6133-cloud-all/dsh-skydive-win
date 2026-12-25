# DSH SkyDive Panel（Windows 桌面浮窗）

把 DeepSeek Harness 放进一个常驻的 Windows 小窗：**独立会话**里提问、让它操作当前窗口、在浮窗里直接回答它的提问和授权请求。主对话不被占用，随时叫出来、随时收起。

> **3.1.2 起，安装包自带 agent-desktop 1.4.1（win32-x64，Apache-2.0）** —— `vendor/agent-desktop-win32-x64.exe`（4.28 MB，SHA-256 `48a53a92…1192c`，许可全文见 `vendor/LICENSE-Apache-2.0.txt`）。别人装上插件就能点电脑，**不需要**再 `npm i -g agent-desktop`。解析顺序：`SKYDI_AGENT_DESKTOP` 环境变量 → 内置 exe → node 同级 `node_modules` → `%APPDATA%\npm` → PATH；只有 PATH 上 `.cmd` 垫片时会自动换成它背后的真 exe，或经 `cmd.exe` 调用。

> 本项目基于 DeepSeek Harness 的 SDK 协议（`session/prompt`、`session/resume`、`approval/request`、`user-question/ask`）实现，灵感来自 [Freefall](https://github.com/walidboulanouar/freefall)。插件源码采用 **MIT** 许可，详见 [LICENSE](LICENSE)。

<img src="docs/panel.png" width="440" alt="浮窗回复状态"> <img src="docs/panel-busy.png" width="300" alt="浮窗执行中，右下角为停止按钮">

发送时跟随打开浮窗的主窗口所选模型和推理强度。主程序里能用的模型，只要宿主提供标准语言模型服务，浮窗即可通过主程序模型桥调用，不要求它属于 `llm-pi-ai`。模型切换时尝试恢复原浮窗会话。

- 平台：**Windows 10/11（x64）**。面板是 WPF（.NET Framework 4.8 自带），不需要额外运行时。
- 宿主：DeepSeek Harness **≥ 0.3.0-rc.4**（desktop profile）。

当前开发版本、已发布版本与待办见 [docs/STATUS.md](docs/STATUS.md)，逐版改动见 [docs/CHANGELOG.md](docs/CHANGELOG.md)。

## 3.1.11 模型报错说清楚：把第三方鉴权失败带回浮窗
- 浮窗收到模型服务的失败回合时，现在会解析主程序 provider 返回的原因并显示，不再一律显示“操作失败，请检查模型连接或授权”。例如 WorkBuddy 返回 HTTP 401 / 凭据被拒绝时，会明确提示在 WorkBuddy 桌面端重新登录，再回到浮窗重新选择该账号；余额不足、限流与其他错误也会保留对应的 HTTP 状态和说明。
- 提示只保留可处理的要点，对疑似 API Key、Bearer token 等字段脱敏并限制长度；不会把上游返回的凭据文件路径或整段 JSON 原样塞进浮窗。
- 这条改进来自一次真实失败复核：3.1.10 的通用桥确实把请求送到了 WorkBuddy，上游因登录凭据过期返回 401；同一现场切换到当时可用的 `deepseek-flash` 后，独立 SDK 会话成功返回了两轮回复。通用桥解决“请求路由”，不等于每个第三方账号都已登录或额度充足。此前只验证了模拟 provider 的路由，不能当作真实第三方端到端可用性的证明。

## 3.1.10 通用主程序模型桥：跟随主程序里可用的任意模型

- 移除「只支持在主程序配置为 `llm-pi-ai` 自定义 provider」的限制。DeepSeek 官方 API、DeepSeek 账号模型、`llm-pi-ai` 自定义模型、第三方或企业自建模型，只要主程序自己的模型服务能列出并调用，就无需等待插件增加专门适配。
- **模型请求由主程序执行**：SDK 子进程统一使用内部别名 `skydive-host`，只声明模型目录、推理能力并收发流式消息。主程序拦截该别名的请求，按发送前浮窗所见模型还原真实 provider、模型与推理强度，再调用标准宿主 `llm` 服务。不存在第三方服务商白名单，不向子进程复制或写入凭据，也不需要第三方包恰好被 `sdk` profile 启用。
- 模型不可用、未登录、额度或鉴权失败时保留主程序返回的错误。SDK 子进程仍独立运行，只负责会话和桌面工具调用；电脑操作的会话工具权限与主程序对话隔离。
- 修复桌面工具参数名 `description` 与模型工具 schema 的保留字段冲突：DSH 把它当成对象形式的顶层说明，DeepSeek 账号 API 以 `INVALID_REQUEST` 拒绝整轮请求，浮窗只显示“操作失败，请检查模型连接或授权”。该参数改名为 `reason`，其余动作与参数不变。
- 模型目录、推理能力、流式回复、错误及取消信号都经桥传递。另用真实 DSH 宿主（安装的 Electron 运行时启动）与真实 SDK 子进程挂载一个仅存在于主程序的模拟第三方 provider，验证命令送达、桌面工具注入、主程序侧原 provider/模型还原及回复返回。该探针是临时本地验证，不随包发布；本次没有冒用第三方真实凭据，也没有请求公网模型。
- `test/provider-bridge.mjs` 纳入 CI 与回归闸门，覆盖元数据与推理能力、请求路由还原、脱敏、结构化错误、取消与提前结束、宿主服务缺失，以及子进程初始化必须使用桥接别名。

## 3.1.9 宿主语音改为软依赖：探测失败只降级语音

- 插件卡片不再依赖 DSH 的私有语音模块：`cordis.patch.yml` 只声明 `skydive-panel` 一行。云端用的 `SpeechToText` 服务与 `deepseek-asr` provider 改由 `speech-bridge.mjs` 在运行时探测，再用 `ctx.plugin()` 挂成本插件 fiber 下的子插件（配置仍是官方要求的 `defaultProvider: auto`、`autoOrder: [deepseek-asr]`）。
- 任意一步失败（安装目录里找不到模块、宿主 Config 变化导致校验不过、provider 未激活、依赖一直 pending）都会被 `speech-bridge.mjs` 接住：主程序只在健康日志写 `speech-degraded <原因>`，并向浮窗回报 `degraded`；面板状态栏提示「云端语音不可用 · 已降级为本地识别」，识别自动回落到本地 voice-pack，浮窗和插件卡片照常可用。
- 想强制不用宿主云端语音（例如只想离线识别）：设 `SKYDIVE_SPEECH=off`，会走同一条降级路径并写明原因。
- 新增 `test/host-integration.mjs`：在临时 `DSH_HOME` 里用最小 profile 无头启动真实 DSH，断言 `sidebar-ready`；默认断言 `speech-ready`，`SKYDIVE_SPEECH=off` 断言 `speech-degraded`，两种模式都要求本插件声明的行没有任何 failed/pending。CI 的 `dsh-compat` 工作流用公开的 `@deepseek-ai/dsh@latest` 跑这套集成测试；本机有 DSH 时也可直接 `node test/host-integration.mjs`。

## 3.1.8 修复插件列表仍显示「异常」

- 根因：本包在 `cordis.patch.yml` 里额外挂了宿主自带的 `SpeechToText` 服务，但没给它传 `config`。官方服务类把 `defaultProvider` 声明为必填，Cordis 校验直接抛 `ValidationError: invalid config: $.defaultProvider missing required value`，该行 fiber 变为 `failed`；依赖它的 DeepSeek ASR provider 行停在 `pending (waiting for service: speechToText)`。DSH 插件管理器只要看到本包任意一行 `failed` 就会把整张卡片标成「异常」——即使浮窗主进程其实已经正常加载。
- 修复：给 `skydive-speech-to-text` 补上官方语音输入 bundle 同款配置 `defaultProvider: auto`、`autoOrder: [deepseek-asr]`。这一次不需要重编浮窗 exe，只改了声明文件。
- 验证：用 Electron-as-Node 在隔离的 `DSH_HOME` 里无头启动一份拷贝的 desktop profile。修复前启动警告 `4 entries did not activate`，其中两条就是 `skydive-speech-to-text`（ValidationError）和 `skydive-deepseek-asr`（pending）；修复后警告只剩拷贝环境里另外两个第三方包的问题，`skydive` 三行全部激活。之前 3.1.6/3.1.7 的「换成本包子路径」解决了模块找不到的问题，但没触及这层配置校验，所以异常徽标一直挂着。
- 更新到 3.1.8 后重启一次 DSH 即可；已安装旧版的用户升级后也会消失。

## 3.1.7 打开应用走本机安装索引

- 问题：说“打开腾讯文档 / WorkBuddy”时，模型拿不到可靠的应用路径，只能猜；`desktop launch` 无头模式带 `--activate` 会被 agent-desktop 以 `POLICY_DENIED` 拒绝，于是模型曾被带进浏览器搜索或去下载安装器。
- 新增 `installed-apps.mjs`：扫描开始菜单（当前用户 + 所有用户）、桌面（当前用户 + 公共）、任务栏固定项里的 `.lnk` 目标，以及注册表 `App Paths`；只保留真实存在且以 `.exe` 结尾的目标，按“显示名 + 真实路径”去重，索引缓存在 `~/.dsh/skydive-private/app-index.json`，有效期 12 小时，本机约 200 个应用扫描 1 秒左右。可用 `SKYDI_APP_INDEX` 指定索引文件、`SKYDI_APP_ROOTS` 追加扫描目录。
- `desktop` 工具新增 `action:"list_installed_apps"`（`refresh:true` 可强制重扫）；`launch` 的 `app` 可传显示名/快捷方式名/exe 路径，工具先查索引再交给 agent-desktop，打开时一律 `--headed`（会前台弹出目标应用）；`focus` 切换已有窗口。找不到时返回 `APP_NOT_FOUND` 并提示先查 `list_installed_apps`、如实告知用户，工具说明同时明确禁止用浏览器打开网址、网页搜索或下载安装器冒充打开桌面应用，禁止未经同意安装/更新或改系统设置。名称命中多个应用时返回 `APP_NAME_AMBIGUOUS` 并列出候选路径。
- 修复 `launch`/`focus` 的重试逻辑：第一次无头被拒后重试成功则正常返回；两次都失败则返回第二次的真实错误，不再上报第一次的 `POLICY_DENIED`。
- 即时通道（说出“打开/启动/切到/切换到 <应用名>”）不再局限于九个预设应用，改为查本机安装索引：应用已在运行就切到它（快捷方式指向 `…Launcher.exe` 时也能匹配到真实的 `TencentDocs.exe` 等进程名），没运行就用解析出的真实 exe 路径启动；索引里找不到则回“没有找到启动入口”，不再按预设别名乱试。多步指令、带条件的句子仍走模型流程。
- 验证：`test/instant.mjs` + `test/apps.mjs` 20/20，`test/protocol.mjs` + `test/modes.mjs` 34/34，`test/desktop.mjs` 17 过 1 项待办；用探针 exe 走真实 agent-desktop 验证了“索引 → 解析 → 启动”全链路（`via:"index"`、`escalated:"headed"`），未知应用如实报 `APP_NOT_FOUND`。

## 3.0.0 操控层换成 desktop 工具

- 不再依赖内置 `cua` 或 PTC 脚本模式：浮窗给模型的是一等公民工具 `desktop`（`snapshot / find / click / set_value / key / scroll / launch / focus / list_installed_apps / screenshot / raw`），底层走 agent-desktop 1.4.1，默认后台语义投递，不抢焦点、不移动鼠标；只有明确要打开或切换应用时才用 `launch`/`focus`（由 agent-desktop 负责切到前台）。
- 输入文字用 `set_value`（`Win32.EM_REPLACESEL`，回执 `delivered_verified`）；无头状态下 `type` 会被策略拒绝，所以文本输入优先走 `set_value`。
- 元素 ref 形如 `@<snapshot_id>:eN`，失效返回 `STALE_REF`，必须重新 snapshot；屏外节点标 `offscreen:true`，点它必然 `ACTION_FAILED`。
- 私有状态目录固定为 `~/.dsh/skydive-private/agent-desktop`，首次使用由 agent-desktop 自己创建（预建目录会让 `state_root_privacy.ok=false`）。
- 移除 `test/instant-sdk.mjs`；常用指令加速改由 `test/desktop.mjs` 的契约用例覆盖。

## 2.9.1 常用指令加速

- 单独说“打开微信”“启动记事本”“打开腾讯文档”等明确指令时，浮窗的 SDK 进程本地直接调用 `desktop` 工具的 `launch`/`focus`，由 agent-desktop 执行，正常请求应用授权。3.1.7 起不再局限于九个预设应用：任何能从本机开始菜单、桌面快捷方式或 App Paths 注册表解析到的已安装应用都可以直接点名打开。同名应用不唯一时会提示核对，拒绝后不会自动重试。
- 多步任务、带偏好的指令、恢复任务和不支持的工具环境沿用原处理流程。引导模式下，明确点名一个唯一可见控件可直接定位，仍由用户点击。
- 实时听写按 30 毫秒读取音频，每 150 毫秒尝试增量识别。实际速度取决于设备、语速、软件启动时间和网络。
- 用 node test/instant-sdk.mjs . 测试决策耗时。测试用真实 SDK 和本地模拟模型，比较同一请求生成相同工具参数的时间，不操作真实窗口，不计入语音输入、冷启动、授权和应用启动时间。

## 2.9.0 操作记录与手动暂停

- 普通任务执行中可点「暂停」，紧凑任务条也能操作。点「继续」会重新观察界面，手动暂停不会自动恢复。暂停会清空待执行队列。要结束当前任务，可点「接管」或在暂停时点「结束」。
- 点「操作记录」查看本轮最近 30 次工具调用，最新一条在上方。实时语音可说“查看操作记录”或“收起操作记录”。开启唤醒词时请先说“大肥鱼”。
- 每条显示工具类别、回执状态和耗时。「已返回」只说明工具正常返回，实际结果仍需核对。中断时没有拿到回执的步骤标为「未确认」。恢复后保留之前的记录，新任务会重置列表。
- 此列表仅在内存中保存，不记录命令参数、输入文字、窗口标题或截图。显示的耗时从收到工具调用开始计时，不包含模型思考时间。

## 2.8.0 浮窗操作

- 普通任务按 Enter 发送，Shift+Enter 换行。按 Ctrl+Enter 发送后，浮窗只显示任务进度和操作按钮。点「展开」可以随时恢复编辑。任务结束、失败或暂停会自动展开，追问和授权照常显示。展开不会抢走其他应用的输入焦点。
- 浮窗内按 Esc 优先接管正在执行或暂停的任务。空闲编辑时先清空草稿，再按一次收起回复。实时语音保持开启。后台仍可连按两次 Esc 接管。
- 有语音任务排队时会显示数量和下一条内容，悬停可查看完整队列。点「移除」只删除下一条。说“取消排队”可清空等待项。暂停和接管会清空队列。
- “大肥鱼”唤醒词开关和常用应用提前打开开关保存在当前用户的 `~/.dsh/skydive-private/voice-options.txt`。重新打开浮窗会恢复这两项设置，麦克风仍需手动开启。

## 3.1 语音识别跟着你的 DSH 走（云端优先 · 本地兜底）

- 识别不再绑死本地模型：每一句由面板切成 16 kHz 单声道 PCM16 WAV，交给插件宿主，再交给 **你 DSH 里配置的语音服务**（`ctx.speechToText`，默认 provider `deepseek-asr`，凭据由 DSH 的登录态管）。插件不内置模型、不保存 token、不直连 API。
- 失败会明确回报并自动落回本地：`no-speech-service`（DSH 没有启用语音服务）、`credentials-rejected`（没登录）、`quota-exceeded`、`rate-limited`、超时。状态栏写明原因，下一句就用本地 SenseVoice（需要 voice-pack）。
- 只想本地、不出网：设环境变量 `SKYDIVE_ASR_MODE=local`。轻声短句老被切掉可调 `SKYDIVE_VAD_THRESHOLD`（默认 0.35）和 `SKYDIVE_VAD_MIN_SPEECH`（默认 0.06）。
- 隐私：云端模式只上传当前这一句音频；不开实时语音就不录音。
- 3.1.6 修复「已安装插件」里本插件显示**异常**：3.1.0–3.1.5 的 bundle 补丁直接写了宿主内置包的裸包名（`@deepseek-ai/dsh-experimental-speech-to-text` 等），而插件装在用户目录或 profile 包仓库里，从那里解析不到 DSH 安装目录下的包，这两行就会加载失败。现在补丁改指本包自己的两个入口（`dsh-skydive-win/speech-to-text`、`dsh-skydive-win/speech-to-text-deepseek`），入口再从正在运行的 DSH 安装目录加载宿主自带的同一份模块，与宿主共用同一个 cordis 实例；宿主升级后只要包名不变就继续可用，找不到时会给出明确报错。
- 另外两处反馈修好：朗读或等你回答时，非停止口令会给提示（不再静默丢弃）；不像指令时会显示「已听到「……」，方便判断是识别错还是它没执行。

## 2.7.1 实时语音与环境音

- 默认启用「稳定后提前打开常用应用」。例如连续两次识别到“打开微信”，就先发送打开指令。要一口气说出带限制条件的复杂任务，建议先关闭此选项。
- 实时语音会过滤没有明显操作意图的闲聊。常用应用打开指令后紧跟闲聊时，会尝试根据标点分离。嘈杂环境可在浮窗菜单开启「嘈杂环境 · 先说『大肥鱼』」。可直接说“大肥鱼打开微信”或“大肥鱼选第二个”。也可以单说“大肥鱼”，看到提示后在 5 秒内开始说下一条指令或回答。每次唤醒只接收一句。停止口令仍可直接说，敏感授权仍需手动确认。
- 说“排队打开设置”可在当前任务结束后执行，最多等待五条。说“取消排队”清空等待项。说“不对，改成打开浏览器”可纠正正在执行的目标，已完成的动作无法撤销。
- 持续监听时麦克风仍会采集环境音。以上规则没有声纹鉴别能力，重叠说话、旁人说出指令或识别错字仍可能导致漏发或误触发。

## 2.6.0 智能接管与恢复

- 右键浮窗开启「智能接管」。在其他窗口打字、点击、滚动，或在 450 毫秒内移动鼠标至少 36 像素，都会请求暂停。显示器配置变化也会暂停正在执行的任务。实时语音可以说「暂停」。正在读取模型时接管会取消本次发送。
- 暂停时点「继续」或说「继续」恢复原会话。点「结束」、说「结束任务」或双击 Esc 可放弃任务。等待授权和回答时保留卡片，原有授权要求不变。任务停止不会关掉实时监听。
- 「仅鼠标移动后 · 静止 1.5 秒自动继续」需要另行勾选。点击、打字、前台窗口切换、隐藏浮窗等情况会取消倒计时。静止时间只决定何时开始重连，模型响应另计。
- 恢复会启动独立 SDK 进程。对 agent-desktop 的窗口输入，要求同一会话、应用与窗口最近 30 秒内有一次单独的界面读取或截图成功返回。恢复时先 snapshot 再行动，不能在同一次工具调用中读取后立刻点击；引用过期（`STALE_REF`）要重新 snapshot。目标缺失、过期或不匹配会结束该次 SDK 执行并保留暂停状态。无法恢复原会话时不自动重放指令。
- 鲸鱼菜单和图标显示任务状态。绿色表示执行中，橙色表示连接、检查、等待或暂停，红色表示异常。
- 保护范围限于插件控制的执行进程及其 agent-desktop 输入。它不比较屏幕像素，无法发现同一个窗口内的所有内容变化，不能撤回已派发的动作，也不拦截其他工具或外部独立进程。自动继续默认关闭。

## 操作与引导

右键浮窗，在菜单里设置。智能接管和快速模型默认关闭，本次浮窗退出后恢复默认。

- **只读引导**。先让目标窗口可见，选择「只读引导」下的应用主窗口，确认后输入目标并发送。每次只提示一步，蓝圈显示约六秒，请自行点击。需要下一步时再发指令。使用菜单里的「退出引导」恢复自动操作。引导期间停用实时语音操控，可用普通听写。此模式单独调用宿主语言模型，不传入工具，不执行模型返回的代码或坐标。每次最多发送 120 个可见按钮、菜单、标签、链接、复选框和单选框的名称，以及程序名、指令和选中的偏好。名称可能含私人信息，请自行选择窗口。不会上传截图。控件遮挡、应用未提供 Windows 辅助功能信息或模型不可用时可能无法定位，不会改用自动操作。
- **操作预览**。在宿主允许动画并提供 Windows 动画组件时，自动操作会使用 DSH 自带的指针提示。只有提供窗口和指针准备事件的动作才有标记。无坐标调用、命令行操作等没有指针预览。动画超时后操作可继续，预览不代表授权确认。
- **简单指令优先快速模型**。使用本地规则识别一部分简短中文指令，在当前服务商的已配置模型中选择 Flash、Turbo、Mini 或 Lite。如果当前已经使用该模型，较高推理强度会调到 low。其余指令跟随主窗口。开启前请确认所选服务商允许这些模型处理当前数据。切换模型或推理强度需要重连 SDK，实际耗时取决于模型与网络。
- **应用偏好**。选择应用后编辑并保存，例如“浏览器新页面优先开新标签”。偏好按程序路径保存在本机 `~/.dsh/skydive-private/application-notes.json`，明文存储，不要写秘密。自动操作中所选偏好持续随新指令发送给模型，直到切换应用、选择「本次不使用偏好」或退出浮窗。切换偏好会在下一次发送时建立新操作会话。选择引导窗口会读取对应应用偏好。清空并保存可删除记录。

开发验证可运行 `node --test test/protocol.mjs test/modes.mjs` 和 `powershell -File test/stop-panel.ps1`。设置环境变量 `SKYDIVE_TEST_MARKER=1` 可额外使用临时 WPF 测试窗口检查蓝圈定位，不调用远程模型。

## 2.4 识别引擎（SenseVoice）

- 主引擎换成 **SenseVoice-Small**（sherpa-onnx，int8 量化，228 MB）：中文准确率明显好于 Whisper Small，模型体积只有它一半，实测一句「打开设置，然后帮我看一下今天的天气」一字不差。
- **Silero VAD** 切句：按语音活动断句，不再靠固定静音计时，长句不会在喘气处被切碎。
- **热词纠正**：内置 45 个常错词（剪贴板、任务管理器、Skydive、DSH、PowerShell…），也可以在插件目录或 `~/.dsh/skydive-private/` 放 `voice-hotwords.txt` 自行追加。
- **实时字幕只增不减**：已定稿的前缀不会被后来的推测覆盖，说话时字幕看起来是「往回改」而不是「来回跳」。
- Whisper 保留为兜底：老安装里还留着 `voice/small` 又没有 SenseVoice 时自动用它，代码路径不变。
- 语音包整体缩到约 **320 MB**（原 518 MB），因为不再附 Whisper Small、也不再需要 ctranslate2/onnxruntime 那一套。

## 2.2 实时语音操控

浮窗右下角多了一个波形按钮。点一次进入**实时语音**：麦克风持续开着，AI 执行的时候你也能继续说话，不用每次按麦克风或点发送。

- **空闲时说话** = 一条新指令，识别完立即发送。
- **执行中说话** = 立刻接管：结束当前回合但保留会话，带着「原任务 + 补充要求」继续，已完成的步骤不会从头重做。实测一句「补一条要求…」在 83 秒的长任务中途生效。
- **说「停止」「停一下」「等等」「别动」「取消」「算了」「接管」** = 本地立即打断，不等模型判断；会话上下文保留，接着说新指令就接着干。
- **Esc** = 打断当前任务；实时模式仍然开着，可以继续说。
- **授权卡片弹出时**只认停止口令，其余语音一律忽略，避免「嗯/好」被当成同意。**朗读回复期间**也只认停止口令，避免扬声器回声被当成新指令。
- 同一句话 6 秒内只会执行一次；置信度低于 0.62、或只识别到一两个字时，只写进输入框等你核对，不会自动发。
- **语音回答追问**。实时模式下，单选题说「选第二个」或直接说选项文字即可提交。多选题可以逐项选择，再说「回复」。说「重选」清空，「取消」取消本题。自由回答可说「回答」加内容，或先口述再说「回复」。未开实时语音时，点击卡片的「语音回答」只听本题，答完关闭。权限卡片不接受普通回答。
- **连续监听**。开关默认关闭。任务完成、接管、追问和授权都保留开关。音频流中断后自动重试。隐藏浮窗时暂停采音，再显示时自动恢复。点击声波、说「关闭实时语音」或退出浮窗可以关麦。

实时模式的两条通路：①子进程内的观察器用 IPC 调 `agent.steer()`/`agent.cancel()`（同上下文时才能真正插到步骤边界）；②拿不到 Agent 句柄时（当前 SDK 精简 profile 就是这种），改用「接管 + 保留会话」——结束本回合、自动 `session/resume`、把补充要求并进原任务继续。宿主升级到能给 SDK 暴露 Agent 句柄后，①会自动生效，界面无需改动。

**已知限制**：DeepSeek Harness 的 SDK 协议只有整轮 `session/prompt` 语义（`session/wait` 收尾），没有「步骤边界注入」的公开方法。所以现在的插话是接管式（几百毫秒内生效、保留上下文、不重复执行），不是严格的「下一步插入」。

## 2.1 中文听写（首次启用自动下载语音包）

轻量包不带模型。插件第一次启用时会检查 `voice/runtime/python.exe`，缺失就自动从 [2.4.0 的 Release](https://github.com/lzx6133-cloud-all/dsh-skydive-win/releases/tag/v2.4.0) 拉 `voice-pack-2.4.0.tgz`（约 320 MB），校验 SHA-256 后用系统自带 `tar` 解开，整个过程只写日志、不打断对话。

- 进度和结果在 `~/.dsh/skydive-health.txt` 里搜索 `voice-pack` 行；下载完成前右键语音按钮可看到「语音包后台下载中 xx%」
- 下载支持断点续传：连接被掐断时半截文件留在 `%TEMP%\skydive-voice-2.4.0.tgz`，同一次运行里按 1→2→4→8→16→30 分钟退避自动重试，进程重启后也会从断点接着下；只有 SHA-256 不符的坏包才会被删掉重来
- 想跳过自动下载：新建空文件 `~/.dsh/skydive-private/no-voice-pack`
- 从 2.3 升上来的老安装：下次启动会检测到缺 SenseVoice 模型，自动补拉一次 2.4 的包，并把旧的 `voice/small`（约 460 MB）删掉
- 网络受限时也可以手动装：下载同一个 tgz，把里面的 `voice/` 解到插件目录即可；旧的离线整包 `dsh-skydive-win-2.2.0-offline.tgz` 也仍然可用
- 停止口令不依赖语音包，下载期间照样能说「等等」「算了」打断

语音包自带 Python、sherpa-onnx 与 SenseVoice 模型，无需预装 Python。请为下载和解压预留约 700 MB 空间。离线仅指语音转写，使用电脑助手仍需配置 DSH 模型。

点击鲸鱼打开浮窗会在后台预热识别器，预热不会启用麦克风。2.4 起统一走 CPU（SenseVoice int8 在 CPU 上单句约 0.3–0.6 秒，比 GPU 启动开销更划算）；老安装仍有 Whisper 时，右键菜单里的 GPU/CPU 选择照旧生效。

点击麦克风，看到「正在听」后说话。蓝色字幕会随语音更新，再点麦克风结束并写入输入框。连续对话在停顿后校正，留 1.35 秒核对。临时字幕不会提交，低置信度内容需手动发送。录音最长 30 秒，Esc 取消。音频只在本机内存中处理，发送后的文字会交给当前配置的模型。右键取消勾选「本地中文听写」 可切回 Windows 听写。授权和停止口令仍由独立的 Windows 识别器处理。

### 从源码构建离线包

在干净的 Windows x64 Python 3.13 虚拟环境中运行以下命令。构建阶段需要联网或已有缓存。构建脚本校验 Python 压缩包和模型文件的 SHA-256，并按锁定版本收集运行依赖。无需把模型或运行环境提交到 Git。

```powershell
python -m pip install --only-binary=:all: -r voice-requirements.txt
python -I -B build-voice.py
python -I -B pack-offline.py
```

普通 npm 轻量包不包含模型。需要内置 Whisper 时使用上述离线包。旧版已配置的本地 Python 环境仍可使用。

## 2.0 使用说明

- 点击鲸鱼打开后预热当前模型的 SDK 进程。预热不会发出指令，切换模型后会重新连接。
- 右键勾选「连续对话」后，浮窗在前台时听写。识别出文字后停顿约 1.35 秒自动发送，置信度低于 0.80、修改草稿或离开前台时不会自动提交当前文字。按 Esc 退出。语音识别可能出错，请在安静环境使用。
- 「朗读回复」独立开关，最多朗读前 240 字，可能被周围人听到。仅开启朗读不会启动麦克风。连续对话期间，执行任务和朗读时只识别停止口令，授权卡片需手动操作。
- 参考 [Freefall 的 Windows 接管设计](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/clients/windows/src/hooks.rs)，任务执行或实时语音开启时，即使在其他窗口，也可以在一秒内按两次 Esc 接管当前任务，实时语音保持开启。按住不放只计一次，系统标记为模拟输入的按键不计入双击。按键仍传给前台应用。仅在任务、询问、连续对话、实时语音或朗读期间启用键盘钩子，只判断 Esc，不记录键入内容。
- 实时语音说“停”会保留监听，也可以在等待主程序同步模型时取消发送。点「接管」、浮窗内按 Esc 或使用全局 Ctrl + Alt + F8 可中止当前助手进程。已执行的动作不会撤销，外部应用启动的独立任务可能继续。热键被占用时使用按钮。
- 步骤按工具调用计数，应用名、图标及窗口内坐标按宿主提供的信息显示。脉冲显示在浮窗内。完成后显示短提示。

## 装什么

侧边栏底部多一个鲸鱼图标；点开是浮窗，右键是菜单（显示 / 隐藏 / 退出）。

浮窗里的会话是**另一个会话**：它有自己的会话 id、自己的工具集（含 `desktop` 电脑操控，底层是 agent-desktop），跑在独立的 session 目录 `~/.dsh/skydive-private/sessions` 下，和你正在聊的会话互不干扰。

## 安装轻量版

要求：Windows 10/11、DeepSeek Harness **0.3.0-rc.4 或更新**、Node ≥ 22。

```sh
dsh plugin --profile desktop add dsh-skydive-win
```

装完重启 DeepSeek Harness，插件页里启用 **SkyDive Panel**，侧边栏底部就会出现图标。

> pnpm 12 自带发布时效策略（`minimumReleaseAge`）：刚发布几分钟的版本会被暂时压住，上面这条命令可能装到略旧的版本。要锁定版本就写全号，将包名写成 `dsh-skydive-win@已发布版本号`。

> 面板依赖主程序的 CLI：`%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app\dsh\...`。装到非默认位置时 `config.mjs` 里的 `cli` 路径需要跟着改。

## 怎么用

1. 点侧边栏鲸鱼图标 → 浮窗出现（置顶、独立窗口、可拖动）。
2. 直接打字：`把这个 Excel 的第一列按日期排序，保存后告诉我`。
3. 它要动你的窗口时，浮窗会先出现授权卡片：**本次会话允许 / 允许一次 / 拒绝**。
4. 想打断就点停止：**上下文保留**，下次发送自动 `session/resume` 接回同一段对话。
5. 点 `新对话` 换一段干净的上下文；点 `退出电脑助手` 关掉面板并释放子进程。
6. 点麦克风听写。语音命令需要从浮窗菜单单独开启。

不点按钮也能唤起：往 `%USERPROFILE%\.dsh\skydive-open.request` 写一个文件（30 秒内有效），面板会自动显示。自定义工具或定时任务可以拿它做「弹窗提醒」。

## 说话就能用

语音命令每次启动默认关闭。开启后麦克风图标变绿，隐藏浮窗或听写期间暂停。

| 你说 | 发生什么 |
|---|---|
| 「确认授权」 | 仅浮窗在前台、授权卡片出现后开始说话且置信度达到 0.90 时通过 |
| 「拒绝」「不允许」「不同意」「取消」「不用」「不行」 | 拒绝，等同于点「拒绝」 |
| 「停止」「停下」 | 停掉正在跑的这一步（上下文保留） |
| 「发送」「提交」 | 把输入框里已有文字发出去 |
| 「新会话」「隐藏」「退出」 | 换会话 / 收起浮窗 / 退出 |

语音识别可能受旁人或录音影响，不能验证身份。敏感操作建议关闭语音命令，手动确认。听写结束后仅在已开启语音命令时恢复监听。

- 首次打开的那一屏会显示「GitHub 点个 star」和「直接开始」，点哪个都行，**不点也能直接用**，这页只出现一次；右键菜单 `关于 Skydive · 给个 star` 可以再打开。
- 快捷语音命令走系统自带的中文识别（Windows 语言里的“中文（简体，中国）”语音包），不联网、不上传音频；没有可用识别引擎时语音命令保持关闭，其余功能照常。

## 权限与隐私

- 子会话继承 `sandbox-policy: workspace-write`、`approval: ask`——**每次越界都要你在浮窗里点同意**。
- 语音命令只在本机识别，音频不出设备；识别结果只用于上面那张表里的动作。
- `agent-desktop`（vercel-labs 的元素级执行器）只跑在 Windows，首次使用会在 `~/.dsh/skydive-private/agent-desktop` 建状态目录，可用 `AGENT_DESKTOP_HOME` 覆盖。snapshot 拿到 `@ref` 后按引用操作，默认走辅助功能动作、不移动系统鼠标；物理点击、拖动和悬停要 `--headed`，仍受 `requireSystemInputApproval` 约束（120 秒超时自动拒绝）。`STALE_REF` 说明界面变了要重新 snapshot，`PERM_DENIED` 先查该目录的 DACL。
- 面板自己不做网络请求，也不落盘对话记录；会话 jsonl 在 `~/.dsh/skydive-private/sessions`。
- 侧边栏入口的 RPC（`/skydive`）只接受 `owner` principal，网页端不会替你打开面板。
- 排障日志：`~/.dsh/skydive-health.txt`（追加写、超过 8 KB 自动截断；记录 `panel-open` / `panel-exited` / `child-exit <code>` / `task-fail` / `integrity-reject` 等事件，出问题时把这几行贴出来即可）。

## 发布包完整性

发布包带一个 `integrity.json`，记录 `HarnessPanel.exe` 的 SHA256。插件启动面板前会核对：**不一致就拒绝启动**，并在健康日志里写下 `integrity-reject`，RPC 返回值里也带上原因，避免被替换过的可执行文件照常运行。从源码重新构建后，`build.ps1` 会用新的哈希重写 `integrity.json`。

模型长时间无响应时，会话会主动收尾而不是永远停在“正在处理…”：默认 600 秒，可用环境变量 `SKYDIVE_PROMPT_TIMEOUT_MS` 调整。

## 从源码构建面板

```powershell
cd dsh-skydive
powershell -File build.ps1      # 用系统自带 csc.exe 编译 panel.cs → HarnessPanel.exe
```

`build.ps1` 只依赖 `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe` 和 WPF 自带的程序集，不需要装 .NET SDK。图标用 `make-icon.ps1` 从 `whale-256.png` 生成。

## 已知限制

- 只支持 **Windows 10/11 x64**、DSH **≥ 0.3.0-rc.4** 的桌面 profile。模型范围跟随打开浮窗的主程序：包括 DeepSeek 官方 API、已登录且在当前账号目录中的 DeepSeek 账号模型、`llm-pi-ai` 自定义 provider，以及通过宿主标准 `llm` 服务提供的其他模型；使用某模型的前提是主程序本身能调用它。所有模型请求均由主程序当前的标准 `llm` 服务执行；
- 子会话固定使用 `desktop` profile 的沙箱与审批配置，不改主程序设置；
- 面板与插件之间靠 stdin/stdout 的 JSON 行通信，面板崩溃只影响浮窗，不影响主程序会话；
- 暂不支持多窗口协作和拖拽文件进浮窗。语音采用本地分轮听写，部分机器的识别置信度偏低，可能经常需要手动发送。

## 致谢

- [SkyDive / Freefall](https://github.com/walidboulanouar/freefall)——流式电脑操作的设计灵感；
- DeepSeek Harness 的 SDK 协议（`@deepseek-ai/dsh-sdk-protocol`）——本插件的全部宿主接口。

## 许可

插件代码采用 [MIT](LICENSE)，允许修改、再分发和商用。请保留版权与许可声明。模型与依赖遵循[各自许可](THIRD_PARTY.md)。
