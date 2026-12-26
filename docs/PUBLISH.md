# 上线清单（dsh-market / awesome-dsh-plugin）

市场本身不收录条目：插件列表来自 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)，
往那边提 PR 加一条即可，站点与 dsh-market 会自动收录（通常一天内）。装包时市场优先用
「仓库可验证的 npm 包」，其次 GitHub Release 的预构建 tarball，最后才回退到仓库源码。

## 0. 已完成（本仓库内）

- 包名 `dsh-skydive-win`（`dsh-skydive` 在 npm 上已被上游 deprecate 成 `dsh-cua-turbo`，不能再用）；
- 去掉 `private`，补 `repository` / `homepage` / `bugs` / `keywords` / `license` / `icon`；
- `os: ["win32"]`、`engines.dsh: ">=0.3.0-rc.4"`（市场据此判断兼容性）；
- `files` 白名单只带运行所需文件（见下）+ README + LICENSE；
- `cordis.patch.yml` 的 `name` 与 `client.js` 的模块 id 已同步改为 `dsh-skydive-win`；
- 去掉对 profile 里 `js-yaml` 的隐式依赖（改从主程序自带的 CLI 目录解析，找不到才退回 profile）。

包内文件（`files`）：`index.js` `client.js` `config.mjs` `desktop.mjs` `cordis.patch.yml`
`HarnessPanel.exe` `panel.xaml` `whale-pointer.ico` `whale-256.png` `README.md` `LICENSE`。
**`panel.xaml` 与 `whale-pointer.ico` 是运行时读取的文件，不能省；`panel.cs` / `build.ps1` 只在仓库里。**

## 1. 换成你自己的 GitHub 账号

`package.json` 与本文里出现 `OWNER` 的三处（`repository` / `homepage` / `bugs`）替换成真实用户名，然后：

```sh
git init && git add . && git commit -m "dsh-skydive-win 1.3.0"
git remote add origin https://github.com/OWNER/dsh-skydive-win.git
git push -u origin main
```

仓库要保持公开：PR 评审会打开源码逐个核对描述（会数工具个数、会看 panel.cs 能不能用 `build.ps1` 编出来）。

## 2. 发 npm

```sh
npm login                     # 用你自己的 npm 账号
npm pack --dry-run            # 先看 tarball 里到底有什么
npm publish                   # publishConfig 已指到 registry.npmjs.org，public
```

发布前自检：

- `npm pack --dry-run` 里**没有** `panel.cs` / `build.ps1` / `whale.xaml` / `whale-16.png` 等构建产物；
- 有 `HarnessPanel.exe`（市场默认禁止跑构建脚本，所以 exe 必须预编译进包）；
- `engines.dsh` 与当前宿主版本对得上（本机 0.3.0-rc.4）。

## 3. 提 PR 到 awesome-dsh-plugin

分类：`Tools & Capabilities`（也在 `Computer Use` 语境下，二者取一即可，按列表现有分节放）。

往对应分节末尾加一行（描述必须和实际行为一致，评审会核对）：

```markdown
- [OWNER/dsh-skydive-win](https://github.com/OWNER/dsh-skydive-win) - Windows 桌面浮窗：常驻小窗里的独立 DSH 会话，可提问、可授权它操作当前窗口，不占用主对话。仅 Windows。
```

PR 说明写清三件事：做什么、怎么装（`dsh plugin --profile desktop add dsh-skydive-win`）、只在 Windows 上跑。

## 4. 卡片素材

dsh-market 的截图：README 里放图就会被自动抽取（`docs/assets/*.png`，建议 2–3 张：浮窗全貌、授权卡片、侧边栏入口）。
图标已经在 `package.json` 的 `icon` 字段指到 `whale-256.png`。

## 5. 版本与更新

市场按 npm 版本判断更新，`dsh plugin add` 之后用户能一键升级。改版本只动 `package.json` 一处，
`cordis.patch.yml` 无需改；跨 DSH 大版本时同步 `engines.dsh`。

## 6. 回滚

```sh
npm unpublish dsh-skydive-win@1.3.0 --force   # 24 小时内；之后用 npm deprecate 代替
npm deprecate dsh-skydive-win@1.3.0 "broken build, use 1.3.1"
```