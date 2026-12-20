# DSH SkyDive Panel（Windows 桌面浮窗）

把 DeepSeek Harness 放进一个常驻的 Windows 小窗：**独立会话**里提问、让它操作当前窗口、在浮窗里直接回答它的提问和授权请求。主对话不被占用，随时叫出来、随时收起。

> 本项目基于 DeepSeek Harness 的 SDK 协议（`session/prompt`、`session/resume`、`approval/request`、`user-question/ask`）实现，灵感来自 [SkyDive](https://github.com/walidboulanouar/freefall)。**仅授权个人学习、研究与自用**，详见 [LICENSE](LICENSE)。

<img src="docs/panel.png" width="440" alt="浮窗回复状态"> <img src="docs/panel-busy.png" width="300" alt="浮窗执行中，右下角为停止按钮">

<img src="docs/welcome.png" width="300" alt="装好后的第一屏：可以直接关掉，也可以顺手点个 star"> <img src="docs/panel-auth.png" width="300" alt="授权卡片：点按钮，或者直接说「允许」">

- 平台：**Windows 10/11（x64）**。面板是 WPF（.NET Framework 4.8 自带），不需要额外运行时。
- 宿主：DeepSeek Harness **≥ 0.3.0-rc.4**（desktop profile）。

## 装什么

侧边栏底部多一个鲸鱼图标；点开是浮窗，右键是菜单（显示 / 隐藏 / 退出）。

浮窗里的会话是**另一个会话**：它有自己的会话 id、自己的工具集（含 CUA 电脑操作），跑在独立的 session 目录 `~/.dsh/skydive-private/sessions` 下，和你正在聊的会话互不干扰。

## 安装

要求：Windows 10/11、DeepSeek Harness **0.3.0-rc.4 或更新**、Node ≥ 22。

```sh
dsh plugin --profile desktop add dsh-skydive-win
```

装完重启 DeepSeek Harness，插件页里启用 **SkyDive Panel**，侧边栏底部就会出现图标。

> pnpm 12 自带发布时效策略（`minimumReleaseAge`）：刚发布几分钟的版本会被暂时压住，上面这条命令可能装到略旧的版本。要锁定版本就写全号，例如 `dsh plugin --profile desktop add dsh-skydive-win@1.4.5`。

> 面板依赖主程序的 CLI：`%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app\dsh\...`。装到非默认位置时 `config.mjs` 里的 `cli` 路径需要跟着改。

## 怎么用

1. 点侧边栏鲸鱼图标 → 浮窗出现（置顶、独立窗口、可拖动）。
2. 直接打字：`把这个 Excel 的第一列按日期排序，保存后告诉我`。
3. 它要动你的窗口时，浮窗会先出现授权卡片：**本次会话允许 / 允许一次 / 拒绝**。
4. 想打断就点停止：**上下文保留**，下次发送自动 `session/resume` 接回同一段对话。
5. 点 `新对话` 换一段干净的上下文；点 `退出电脑助手` 关掉面板并释放子进程。
6. 想直接说话：授权卡片上会写「也可以直接说『允许』或『拒绝』」，麦克风图标变绿就是常驻语音命令开着。

不点按钮也能唤起：往 `%USERPROFILE%\.dsh\skydive-open.request` 写一个文件（30 秒内有效），面板会自动显示。自定义工具或定时任务可以拿它做「弹窗提醒」。

## 说话就能用

浮窗默认**常开一路语音命令**（麦克风图标是绿色），像打电话一样：它问你、你出声回答，它继续往下走。

| 你说 | 发生什么 |
|---|---|
| 「允许」「同意」「授权」「可以」「确认」 | 通过当前授权卡片，等同于点「允许」 |
| 「拒绝」「不允许」「取消」「不用」「不行」 | 拒绝，等同于点「拒绝」 |
| 「停止」「停下」 | 停掉正在跑的这一步（上下文保留） |
| 「发送」「提交」 | 把输入框里已有文字发出去 |
| 「新会话」「隐藏」「退出」「唤起」 | 换会话 / 收起浮窗 / 退出 / 重新唤出 |

只认这些词，别的话不进流程——识别器加载的是命令语法而不是整段听写，所以聊天、电视、旁人说话都不会误触发；单个命令之间还有 400 毫秒间隔。识别置信度低于 0.55 直接丢掉。

- 想安静的场合：右键菜单 → `语音命令：关`（再点一次恢复）。点麦克风按钮是**听写**，会把整段话转成输入框文字，听写期间语音命令自动让出麦克风，听完自动接回来。
- 首次打开的那一屏会显示「GitHub 点个 star」和「直接开始」，点哪个都行，**不点也能直接用**，这页只出现一次；右键菜单 `关于 Skydive · 给个 star` 可以再打开。
- 语音走系统自带的中文识别（Windows 语言里的“中文（简体，中国）”语音包），不联网、不上传音频；没有可用识别引擎时菜单显示 `语音命令：不可用`，其余功能照常。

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
- 语音、多窗口协作、拖拽文件进浮窗都还没有。

## 致谢

- [SkyDive / Freefall](https://github.com/walidboulanouar/freefall)——流式电脑操作的设计灵感；
- DeepSeek Harness 的 SDK 协议（`@deepseek-ai/dsh-sdk-protocol`）——本插件的全部宿主接口。

## 许可

仅授权个人学习、研究与自用；商业使用、再分发二进制需作者书面许可。详见 [LICENSE](LICENSE)。第三方组件遵循各自许可。
