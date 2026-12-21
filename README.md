# DSH SkyDive Panel（Windows 桌面浮窗）

把 DeepSeek Harness 放进一个常驻的 Windows 小窗：**独立会话**里提问、让它操作当前窗口、在浮窗里直接回答它的提问和授权请求。主对话不被占用，随时叫出来、随时收起。

> 本项目基于 DeepSeek Harness 的 SDK 协议（`session/prompt`、`session/resume`、`approval/request`、`user-question/ask`）实现，灵感来自 [SkyDive](https://github.com/walidboulanouar/freefall)。插件源码采用 **MIT** 许可，详见 [LICENSE](LICENSE)。

<img src="docs/panel.png" width="440" alt="浮窗回复状态"> <img src="docs/panel-busy.png" width="300" alt="浮窗执行中，右下角为停止按钮">

发送时跟随打开浮窗的主窗口所选模型和推理强度。模型切换时尝试恢复原浮窗会话。

- 平台：**Windows 10/11（x64）**。面板是 WPF（.NET Framework 4.8 自带），不需要额外运行时。
- 宿主：DeepSeek Harness **≥ 0.3.0-rc.4**（desktop profile）。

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
- **说「停止」「停一下」「等等」「暂停」「别动」「取消」「算了」「接管」** = 本地立即打断，不等模型判断；会话上下文保留，接着说新指令就接着干。
- **Esc** = 打断当前任务；实时模式仍然开着，可以继续说。
- **授权卡片弹出时**只认停止口令，其余语音一律忽略，避免「嗯/好」被当成同意。**朗读回复期间**也只认停止口令，避免扬声器回声被当成新指令。
- 同一句话 6 秒内只会执行一次；置信度低于 0.62、或只识别到一两个字时，只写进输入框等你核对，不会自动发。
- 再点一次波形按钮、隐藏浮窗或退出，都会立刻释放麦克风。实时模式需要用户主动开启，启动程序本身不会开麦。

实时模式的两条通路：①子进程内的观察器用 IPC 调 `agent.steer()`/`agent.cancel()`（同上下文时才能真正插到步骤边界）；②拿不到 Agent 句柄时（当前 SDK 精简 profile 就是这种），改用「接管 + 保留会话」——结束本回合、自动 `session/resume`、把补充要求并进原任务继续。宿主升级到能给 SDK 暴露 Agent 句柄后，①会自动生效，界面无需改动。

**已知限制**：DeepSeek Harness 的 SDK 协议只有整轮 `session/prompt` 语义（`session/wait` 收尾），没有「步骤边界注入」的公开方法。所以现在的插话是接管式（几百毫秒内生效、保留上下文、不重复执行），不是严格的「下一步插入」。

## 2.1 中文听写（首次启用自动下载语音包）

轻量包不带模型。插件第一次启用时会检查 `voice/runtime/python.exe`，缺失就自动从 [2.4.0 的 Release](https://github.com/lzx6133-cloud-all/dsh-skydive-win/releases/tag/v2.4.0) 拉 `voice-pack-2.4.0.tgz`（约 320 MB），校验 SHA-256 后用系统自带 `tar` 解开，整个过程只写日志、不打断对话。

- 进度和结果在 `~/.dsh/skydive-health.txt` 里搜索 `voice-pack` 行；下载完成前语音按钮会提示识别器不可用
- 想跳过自动下载：新建空文件 `~/.dsh/skydive-private/no-voice-pack`
- 从 2.3 升上来的老安装：下次启动会检测到缺 SenseVoice 模型，自动补拉一次 2.4 的包，并把旧的 `voice/small`（约 460 MB）删掉
- 网络受限时也可以手动装：下载同一个 tgz，把里面的 `voice/` 解到插件目录即可；旧的离线整包 `dsh-skydive-win-2.2.0-offline.tgz` 也仍然可用
- 停止口令不依赖语音包，下载期间照样能说「等等」「算了」打断

语音包自带 Python、sherpa-onnx 与 SenseVoice 模型，无需预装 Python。请为下载和解压预留约 700 MB 空间。离线仅指语音转写，使用电脑助手仍需配置 DSH 模型。

点击鲸鱼打开浮窗会在后台预热识别器，预热不会启用麦克风。2.4 起统一走 CPU（SenseVoice int8 在 CPU 上单句约 0.3–0.6 秒，比 GPU 启动开销更划算）；老安装仍有 Whisper 时，右键菜单里的 GPU/CPU 选择照旧生效。

点击麦克风，看到「正在听」后说话。蓝色字幕会随语音更新，再点麦克风结束并写入输入框。连续对话在停顿后校正，留 1.35 秒核对。临时字幕不会提交，低置信度内容需手动发送。录音最长 30 秒，Esc 取消。音频只在本机内存中处理，发送后的文字会交给当前配置的模型。右键取消勾选 Whisper 可切回 Windows 听写。授权和停止口令仍由独立的 Windows 识别器处理。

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
- 点「接管」、按 Esc 或使用全局 Ctrl + Alt + F8 可中止当前助手进程。已执行的动作不会撤销，外部应用启动的独立任务可能继续。热键被占用时使用按钮。
- 步骤按工具调用计数，应用名、图标及窗口内坐标按宿主提供的信息显示。脉冲显示在浮窗内。完成后显示短提示。

## 装什么

侧边栏底部多一个鲸鱼图标；点开是浮窗，右键是菜单（显示 / 隐藏 / 退出）。

浮窗里的会话是**另一个会话**：它有自己的会话 id、自己的工具集（含 CUA 电脑操作），跑在独立的 session 目录 `~/.dsh/skydive-private/sessions` 下，和你正在聊的会话互不干扰。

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
- CUA 默认后台操作、不移动系统鼠标；要它真的动键鼠，走 `requireSystemInputApproval`（120 秒超时自动拒绝）。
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

- 只支持 **Windows**，只支持主程序里配成 `llm-pi-ai` 自定义 provider 的模型（`apiKeyEnv` 形式的凭据）；
- 子会话固定使用 `desktop` profile 的沙箱与审批配置，不改主程序设置；
- 面板与插件之间靠 stdin/stdout 的 JSON 行通信，面板崩溃只影响浮窗，不影响主程序会话；
- 暂不支持多窗口协作和拖拽文件进浮窗。语音采用本地分轮听写，部分机器的识别置信度偏低，可能经常需要手动发送。

## 致谢

- [SkyDive / Freefall](https://github.com/walidboulanouar/freefall)——流式电脑操作的设计灵感；
- DeepSeek Harness 的 SDK 协议（`@deepseek-ai/dsh-sdk-protocol`）——本插件的全部宿主接口。

## 许可

插件代码采用 [MIT](LICENSE)，允许修改、再分发和商用。请保留版权与许可声明。模型与依赖遵循[各自许可](THIRD_PARTY.md)。
