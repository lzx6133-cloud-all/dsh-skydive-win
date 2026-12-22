# DSH SkyDive Panel (Windows floating window)

Keeps DeepSeek Harness in an always-on-top Windows window: ask in a **separate session**, let it operate the current window, and answer its questions and approval requests right there. Your main conversation stays free.

> Built on the DeepSeek Harness SDK protocol (`session/prompt`, `session/resume`, `approval/request`, `user-question/ask`). Inspired by [SkyDive](https://github.com/walidboulanouar/freefall). Plugin code is [MIT licensed](../LICENSE). Model and dependency licenses are listed in [THIRD_PARTY.md](../THIRD_PARTY.md).

- Platform: **Windows 10/11 (x64)**. The panel is WPF (ships with .NET Framework 4.8), no extra runtime.
- Host: DeepSeek Harness **≥ 0.3.0-rc.4** (desktop profile).

## What you get

A whale icon at the bottom of the sidebar. Click it for the panel; right-click for the menu (show / hide / exit).

The panel runs **its own session**: own session id, own toolset (including `desktop` computer use via agent-desktop), own session directory `~/.dsh/skydive-private/sessions`. It never touches the conversation you are in.

## Offline voice bundle

The Windows x64 offline tarball includes Whisper Small and Python. Install it with `dsh plugin --profile desktop add (Resolve-Path .\dsh-skydive-win-2.1.0-offline.tgz).Path` in PowerShell. Speech recognition uses NVIDIA CUDA 12 with cuBLAS when available and falls back to CPU. Draft captions are revised before submission. Opening the panel warms the model without starting microphone capture.

## Install the lightweight package

```sh
dsh plugin --profile desktop add dsh-skydive-win
```

Restart DeepSeek Harness, enable **SkyDive Panel** on the Plugins page, and the icon appears in the sidebar footer.

> The panel drives the host CLI at `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app\dsh\...`. A non-default install location needs the `cli` path in `config.mjs` adjusted.

## Use

1. Click the whale icon — the panel appears (always-on-top, draggable, independent window).
2. Type: `sort column A of this spreadsheet by date, save it, then tell me`.
3. Before it touches a window, an approval card appears in the panel: **allow for this session / allow once / deny**.
4. Stop keeps **context**: the next message resumes the same conversation through `session/resume`.
5. `新对话` starts a clean context; `退出电脑助手` closes the panel and releases the child process.

You can also raise the panel without the UI: write a file to `%USERPROFILE%\.dsh\skydive-open.request` (valid for 30 seconds) and the panel shows itself.

## Permissions and privacy

- The child session inherits `sandbox-policy: workspace-write` and `approval: ask` — every out-of-scope action waits for your click in the panel.
- agent-desktop (vercel-labs, element-level) is Windows-only: snapshot a window, then act on `@ref` ids with accessibility actions — no cursor movement, no focus stealing. Its state lives in `~/.dsh/skydive-private/agent-desktop` (`AGENT_DESKTOP_HOME` overrides); `STALE_REF` means snapshot again, `PERM_DENIED` means check that directory's DACL. Physical clicks, drags and hovers need `--headed` and still go through `requireSystemInputApproval` (auto-denied after 120 s).
- The panel makes no network requests of its own; transcripts stay in `~/.dsh/skydive-private/sessions`.
- The sidebar RPC (`/skydive`) accepts `owner` principals only.
- Diagnostics: `~/.dsh/skydive-health.txt` (state transitions only).

## Build the panel

```powershell
cd dsh-skydive
powershell -File build.ps1      # compiles panel.cs with the in-box csc.exe → HarnessPanel.exe
```

Only `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe` and the WPF assemblies are needed — no .NET SDK.

## Limitations

- Windows only; models must be configured as an `llm-pi-ai` custom provider with an `apiKeyEnv`-style credential.
- The child session always uses the `desktop` profile's sandbox and approval settings.
- Panel ↔ plugin communication is line-delimited JSON over stdio; a panel crash only loses the window.
- Voice commands start disabled. Enable them from the panel menu. Voice approval requires the foreground panel and the exact phrase 确认授权.
