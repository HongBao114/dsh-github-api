# dsh-github-api

> 原名 `dsh-github-repos`，因与本生态中另一个同名插件（走 `gh` CLI + 本地克隆的路线）重名而改名；GitHub 会自动把旧地址跳转到新地址。

让 DeepSeek Harness 里的模型用**你自己 GitHub 账号的令牌**读写仓库内容：看仓库、看分支和提交、读文件、写文件、删文件、建仓库，以及发任意 GitHub REST 请求（issue、PR、release、workflow……）。它也能把本地包**发布到 npm**。

npm：<https://www.npmjs.com/package/dsh-github-api> · 发布记录：<https://github.com/HongBao114/dsh-github-api/releases>

写文件就是一次 commit，删文件也是一次 commit，和你在网页上手动改没区别，提交记录里看得见。

*English: A DeepSeek Harness plugin that gives the agent GitHub repository tools (read/write/delete files, list repos, branches, commits, create repositories, raw REST calls) using your own personal access token, configured from a settings page. It also publishes local packages to npm with a stored npm token.*

- **零依赖**：只用 DSH 运行时自带的 Node 能力（`fetch`、`Buffer`、`node:fs`），没有 npm 依赖、没有构建步骤、没有安装脚本。
- **令牌不进对话**：在设置页里填，存在本机凭据服务；工具结果里也不会回显令牌。
- **自动降级**：profile 没有 `credentials` 服务就用 0600 权限的本地文件；没有 Web 界面就只注册工具、不注册设置页。

## 安装

在 DSH 里打开 **设置 → 插件 → 添加插件**，填下面任意一个：

```
dsh-github-api                    # 从 npm 装（推荐）
github:HongBao114/dsh-github-api  # 从 GitHub 直接装
```

也可以让 agent 调用 `plugin_manager`：`action: install_bundle`、`target: dsh-github-api`。

装好即用，不需要额外安装任何东西。

> npm 包地址：<https://www.npmjs.com/package/dsh-github-api>。

## 第一次使用：填令牌

打开 **设置 → GitHub 账号**，把个人访问令牌（PAT）粘进去，点「保存并验证」。

令牌在 <https://github.com/settings/tokens> 生成：

- **classic**：勾 `repo`（读写私有仓库、提交、建仓库都靠它）。
- **fine-grained**：选定仓库，给 **Contents: Read and write**；想建仓库再加 **Administration: Read and write**。

> 不要把令牌贴进对话：工具参数会留在会话记录里，设置页不会。

令牌存在哪：优先 DSH 的凭据服务（`ctx.credentials`）；没有该服务时回落到 `~/.dsh/plugins-data/github-api/token`（0600）。也支持 `GITHUB_TOKEN` / `GH_TOKEN` 环境变量和 `config.token`。

## 用法

直接说人话就行，不用记工具语法：

- 「看看我最近推了哪些仓库」
- 「把我博客仓库里 `posts/hello.md` 的内容换成下面这段，提交说明写『重写一篇』」
- 「在 my-blog 里新建 `notes/todo.md`，写三行待办」
- 「给我建一个私有仓库叫 scratch，带一个 README」
- 「去我的 notes 仓库开一个 issue，标题写『想法』」

模型侧有五个工具：

| 工具 | 能做什么 |
|---|---|
| `github_auth` | `status` 看当前令牌、账号、令牌类型、限流；`save` 保存令牌；`forget` 删掉保存的令牌 |
| `github_repos` | `list` 列账号下的仓库；`info` 仓库详情；`branches` 分支；`commits` 最近提交；`create` 新建仓库 |
| `github_file` | `read` 读文件或列目录；`write` 新建 / 覆盖一个文件；`delete` 删一个文件；`list` 列目录 |
| `github_request` | 兜底的任意 REST 请求，比如发 issue、开 PR、建 release、触发 workflow |
| `npm_publish` | `status` 看 npm 令牌和账号；`save` / `forget` 管理令牌；`publish` 在指定目录发布到 npm |

`owner` 不填时按「配置里的 `defaultOwner` → 上次认证的账号 → 当前令牌对应的账号」自动补上，个人仓库一般只写 `repo` 就行。

## 发布到 npm

插件也能把本地包发到 npm（默认 <https://registry.npmjs.org>）：

1. 打开 **设置 → npm 发布**，粘贴 npm 令牌，点「保存并验证」。令牌同样只存在本机。
2. 让模型发布：「用 npm_publish 发布 `C:\path\to\pkg`」；或者直接调工具：`action: "publish"`、`dir: "<包目录>"`，可选 `tag`、`access`、`dryRun`。

发布时插件会在包目录里跑 `pnpm publish --no-git-checks`（优先用 DSH 自带的 pnpm，其次找 PATH 里的 pnpm），把令牌写进一个临时 `.npmrc`（0600）、**用完立刻删除**，然后去 registry 确认版本真的上线。`dryRun: true` 只列文件、不上传。

npm 令牌怎么做：npm 网站 → 头像 → **Access Tokens** → Generate New Token，选 **Granular Access Token**，权限 **Read and write**，Packages 选 **All packages**，勾上 **Bypass 2FA**（不勾的话命令行发布会卡在一次性验证码上）。

令牌存在哪：优先凭据服务（键 `github-api/npm-token`）；没有该服务时回落到 `~/.dsh/plugins-data/github-api/npm-token`（0600）。也支持 `NPM_TOKEN` 环境变量，以及 `npm_publish action="save"`。

## 配置

在 profile 的 `cordis.patch.yml` 里 `github-api` 这一行的 `config` 下（改完重载插件生效）：

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `token` | 字符串 | `""` | 直接写令牌，优先级最高。明文，一般不用，优先用设置页 |
| `defaultOwner` | 字符串 | `""` | 不传 `owner` 时默认用哪个账号 |
| `readOnly` | 布尔 | `false` | 打开后 `write` / `delete` / `create` / 非 GET 的 `github_request` 全被拒绝 |
| `allowEnvToken` | 布尔 | `true` | 是否读 `GITHUB_TOKEN` / `GH_TOKEN` |
| `apiBase` | 字符串 | `https://api.github.com` | GitHub 企业版改成 `https://<域名>/api/v3` |
| `timeoutMs` | 数字 | `30000` | 单次请求超时（毫秒，1000–120000） |
| `npmRegistry` | 字符串 | `https://registry.npmjs.org` | npm 发布用的 registry |
| `userAgent` | 字符串 | `dsh-github-api/1.1.2` | 请求里的 User-Agent |

## 行为与限制

- 一次只改一个文件（contents 接口）。要一次提交改多个文件，用 `github_request` 走 Git Data 接口自己拼 tree。
- `write` 不用先读：插件自己查当前文件的 sha，有就更新、没有就新建。要是你先传了 `sha`，文件在这期间被别人改过就会失败（409），不会悄悄覆盖。
- 超过 1 MB 的文件 contents 接口不返回内容，只能拿到大小和 sha；要抓正文用 `github_request` 加 `accept="application/vnd.github.raw"`，长响应再用 `maxChars` / `offset` 分段读。
- `github_request` 的返回默认截断在 16000 字符；用 `maxChars`（最多 60000）和 `offset` 可以接着往下读。
- 二进制文件（含 NUL 字节）不返回内容，避免把乱码塞进对话；确要写就 `encoding="base64"`。
- `delete` 不能删目录，只能逐个文件删。
- 只走 HTTPS 请求，不 clone、不跑 git 命令、不碰本地磁盘上的仓库。
- 读公开仓库不需要令牌（匿名限流每小时 60 次，配了令牌每小时 5000 次）。

## 兼容性

- DSH 0.2.x、0.3.x 与 0.4.x（已在 0.4.1-alpha.1 上实测）。设置页依赖 Web 界面（桌面版或 `dsh web` profile）和 `settings.section` 槽位；纯 CLI profile 下五个工具照常可用，只是没有设置页。
- 0.3 起 `webServer` 可能比插件行更晚就绪，插件用 `ctx.inject` 等服务可用后再注册设置页接口（0.2 下这段同样成立）。
- Node ≥ 20（用了 `fetch`、`AbortSignal.any`）。DSH 自带的 Electron 是 Node 24。

## 开发

```
index.js          宿主半边：5 个工具 + /plugins/github-api/* 设置页接口（GitHub / npm）
client.js         网页半边：设置里的「GitHub 账号」「npm 发布」两块（window.__ModuleLoader__ 格式，无构建）
cordis.patch.yml  bundle 行声明
locale/           插件卡片的中英文标题和描述
icon.svg          插件图标
```

没有构建步骤：改完直接用 `link:` 装本地目录调试。宿主代码改动需要重载插件（禁用再启用），网页半边改动刷新页面即可。

## 更新日志

- **1.1.2**：包描述缩短到 255 字符以内（npm 会把更长的描述截断，之前断在半个单词上）；README 同步更新。
- **1.1.1**：没有功能改动；在 DSH 0.4.1-alpha.1 上重新验证了全部工具和设置页，并把兼容性说明补到 0.4.x。
- **1.1.0**：新增 npm 发布。设置页多了「npm 发布」区块（保存 / 验证 / 删除 npm 令牌），新增 `npm_publish` 工具（`status` / `save` / `forget` / `publish`）：发布时在包目录里跑 DSH 自带的 pnpm，令牌写进临时 `.npmrc`、用完即删，令牌不进对话。
- **1.0.4**：`github_request` 新增 `maxChars` / `offset`，长响应可以分段读（以前固定截断在 16000 字符，且没有续读入口）。修正 404 的错误提示：以前 404 也会说「大概率是权限不够」，现在只有 403 才提示权限，404 改为提示检查仓库、分支和路径。
- **1.0.3**：修 DSH 0.3 下设置页读不到状态的问题。0.3 里插件行可能先于 `webServer` 服务就绪，原来在 `apply` 里当场 `ctx.get('webServer')` 会拿到 `undefined`，三个 `/plugins/github-api/*` 接口根本没有注册（浏览器拿到 404，页面显示读取状态失败）。改成用 `ctx.inject(['webServer'], …)` 等服务就绪后再注册；纯 CLI profile 里仍然只注册四个工具。
- **1.0.2**：修复 1.0.1 把令牌写进凭据服务时用了不带 `<归属>/<名字>` 的旧键（`github-repos`），导致**下次启动 DSH 读凭据文件失败、应用打不开**的问题；升级后到「设置 → GitHub 账号」重新填一次令牌即可。另外在加载时就校验凭据键格式，再写错会报错而不是把应用带崩。这一版也是首次发布到 npm（`dsh-github-api@1.0.2`）。
- **1.0.1**：改名为 `dsh-github-api`（原名 `dsh-github-repos` 与本生态另一个插件重名）；修复设置页主按钮悬停变白。
- **1.0.0**：首个版本。

## 许可证

[MIT](LICENSE)
