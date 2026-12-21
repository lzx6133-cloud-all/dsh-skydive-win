# 当前状态快照

采集时间：2026-12-21 23:30（Asia/Shanghai）。所有结论都来自本机实测，不是记忆或推测。

## 版本真值

| 位置 | 版本 | 证据 |
|---|---|---|
| 仓库工作区 | **2.9.1** | `package.json` 的 `version` |
| 已安装副本 `~/.dsh/plugins/dsh-skydive` | **2.9.1** | 同文件；`HarnessPanel.exe` sha256 前缀 `cb753a39d56e037c`，153.5 KB，与工作区一致 |
| git HEAD | `74d8bb4`（2.5.0） | 2.6.0 → 2.9.1 的改动全部仍是未提交状态（30 项，23 文件 +678/−108） |
| npm `dsh-skydive-win` | **2.5.0** 为 `latest` | 已发布：0.0.0-stage、1.3.0、1.4.2–1.4.6、2.0.0、2.2.0、2.2.1、2.3.0、2.4.0、2.4.1、2.5.0 |
| GitHub Releases | 最新 **v2.5.0** | v2.5.0 无资产；`voice-pack-2.4.0.tgz`（186 MB）挂在 v2.4.0 |

结论：**2.6.0 → 2.9.1 既没有提交，也没有发布**。npm 用户装到的最新版是 2.5.0。

## 市场收录

- PR `awesome-dsh-plugin/awesome-dsh-plugin#24902`（"Add lzx6133-cloud-all/dsh-skydive-win (ui)"）：`state: open`、`merged: false`，最后更新 2026-12-20T14:53:24Z，0 评论。
- 市场目录 `plugins.json` 共 16,706 条，按 `skydive-win` 命中 0；条目页 `dshmarket.com` / `awesome-dsh-plugin.com` 均 404。
- 仓库内 `market-entry.yml` 是条目草稿（`category: ui`），描述还是 2.2 时代的口径（未提 SenseVoice、实时接管、鼠标接管、按应用偏好）。
- 备注：`gh` CLI 的令牌已过期（`Could not refresh the token of account lzx6133-cloud-all`），公开 API 仍可查；要用 `gh` 建 Release/看 PR 需先 `gh auth login`。

## 运行时构成

- `HarnessPanel.exe`：WPF 浮窗，.NET Framework 4.8 自带；`build.ps1` 输入 `Replies.cs Modes.cs panel.cs VoicePolicy.cs LiveRoute.cs Conversation.cs LocalSpeech.cs TaskPanel.cs VoiceFlow.cs`。
- 插件 JS：`index.js`（cordis 插件、命令路由、审批卡）、`client.js`（SDK JSON-RPC）、`desktop.mjs`（拉起 SDK 子进程并常驻交互）、`observer.mjs`（SDK 侧观察者，读 cua 事件、IPC steer/cancel）、`instant.mjs`（常用指令的本地模板计划）、`guide.mjs`（只读引导）、`config.mjs`、`voice-pack.mjs`。
- 语音：`asr.py` + `voice/runtime`（Python 3.13 + sherpa-onnx 2.0.4），模型 SenseVoice-small int8（228 MB）+ Silero VAD；Whisper 仅作后备。
- `integrity.json` 记录 `HarnessPanel.exe` 的 sha256，加载时校验。

## 待办

1. 提交 2.6.0 → 2.9.1 的改动，打 `v2.9.1` tag 并推送（publish 工作流按 tag 触发，会校验 tag 与 `package.json` 版本一致）。
2. `gh auth login` 恢复 CLI 会话，然后建 `v2.9.1` Release。
3. 刷新 `market-entry.yml` 的描述到当前能力（SenseVoice 本地识别、实时语音接管、鼠标/智能接管、操作记录、常用指令加速），推到 PR 分支。
4. 语音包 URL 仍指向 `v2.4.0/voice-pack-2.4.0.tgz`；若模型或运行时升级，需要重新上传资产并改 `voice-pack.mjs`。

## 记忆同步说明

本项目的 Hindsight 记忆库（bank `coding-agent::skydive`）当前**不可写**：`C:\Users\29707\.hindsight\coding-agent.json` 不存在，未配置 API token，写入返回 `401 Authentication failed: API key required`。因此本次“同步记忆”落在仓库内的可版本化文档：本文件 + [CHANGELOG.md](CHANGELOG.md)。补齐 token 后再执行一次 Hindsight 写入即可。
