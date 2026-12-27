# 开发、构建与验证

本仓库的开发回路、测试分层与本地验证。安装到 profile 的细节也在本文；发布流程见 [发布](publishing.md)。

```sh
pnpm build        # 三个产物：lib/index.js（host 半）、lib/client.js（client 半）、
                  # dev/bundle/lib/index.js（开发者附加包，不发布、不在 files 白名单里）
pnpm test         # 可移植的确定性检查（不需要 DSH，不触碰真实账本，不启动服务器；
                  # worktree 相关套件会在临时目录里建真仓库）
pnpm test:tools   # 工作区工具面 + 宿主接线 + 同伴名册 + 读路径工具面 —— 需要官方包层，见下
pnpm typecheck    # 对部署中的 harness 类型做全量类型检查
pnpm check        # typecheck + test + test:tools；不包含发布边界检查
node scripts/release-boundary-check.ts   # 发布边界检查（打包产物不得携带 dev/）；当前不在 pnpm check 内
```

套数与断言数以命令输出为准；本文当前说明不再抄录这些会随提交变化的精确数字，下文日期化历史记录中的数字只保留为当时快照。

开发与测试需要 **Node ≥ 22.18**（脚本直接跑 `.ts`，依赖 type stripping；当前构建依赖链也声明
`^22.18.0 || >=24.11.0`）；运行产物本身只要求 Node ≥ 20（见 `engines`）。

## 为什么工具面那一套不在 `pnpm test` 里

`scripts/worktree-tools-check.ts` 要运行期 import
`src/report/tools.ts`，而后者运行期 import `@deepseek-ai/dsh-tools`；`scripts/workspace-check.ts`
还要 import `src/index.ts`（`@deepseek-ai/dsh-workspace`）；`scripts/roster-check.ts` 的同伴创建测试
与 `scripts/read-path-tools-check.ts` 的线程渲染测试也要 import `src/report/tools.ts`——四者都是**未在
package.json 里声明**的包：本机靠 `node_modules/@deepseek-ai` 的 junction 解析，而 lockfile 里没有它们，
所以 runner 上 `pnpm install` 之后必然解析不到。这就是这四个脚本放在 `test:tools` 而不是 `test` 的原因：
可移植子集必须只依赖 `yaml` 与 Node 内置模块。

这与 typecheck 面对的是同一个约束（CI 里没有官方包层），处理方式也刻意一致：**CI 跑它跑得了的
那部分，跑不了的留在本地 `pnpm check` 里**。`pnpm check` 是 `typecheck + test + test:tools` 的组合，`pnpm test` 是其中可移植的子集；它**不包含**发布边界检查，发版前另行运行 `node scripts/release-boundary-check.ts`。`ci.yml` 与 `publish.yml` 都跑 `pnpm test`、构建和发布边界检查，不跑 `test:tools` 或 typecheck；`ci.yml` 另在构建后核对已提交的 `lib/`，`publish.yml` 在测试与构建后执行发布。把这个分工写在脚本名上而不是注释里，是为了失败信息不至于指向一个与
被测代码毫无关系的模块名。

## 安装到 profile

**发布形态**：一个 bundle，包里只有 release 行（`report-ledger`）。开发者模式**不随包走**——它由检出里的附加 bundle `dev/bundle/` 提供（不在 `files` 白名单里，不发布）。

**接进本机（检出）**：profile 的 `package.json` 加两个依赖与两条 bundles 项，

```json
"dependencies": {
  "dsh-report-ledger": "link:D:/Projects/dsh-report-ledger",
  "dsh-report-ledger-dev": "link:D:/Projects/dsh-report-ledger/dev/bundle"
},
"dsh": { "profile": { "bundles": ["…", "dsh-report-ledger", "dsh-report-ledger-dev"] } }
```

⚠️ **`link:` 不一定能解析到宿主包（2026-11-23 本机实测）。** 插件 `lib/index.js` 静态 import `@deepseek-ai/dsh-tools` 与 `@deepseek-ai/dsh-workspace`，这两份由 profile 的祖先 `node_modules`（上面说的那层 junction 映射）提供。本机那一层里没有 `@deepseek-ai`（只有一条指向已不存在目录的死链），于是 `link:` 进 profile 的包在启动时报 `Cannot find package '@deepseek-ai/dsh-workspace'`：只有**位于 profiles 树内**的包，其 `@deepseek-ai/*` 依赖才会被路由到安装层，linked 包走另一条路由（要求祖先 `package.json` 把它们声明为 `peerDependencies`）。做提示词 A/B 时的可行做法：把包**字节相同地复制**进 `profiles/<name>/node_modules/`（`lib/` 的 sha256 与检出一致），profile 其余部分不动。第二个坑：写出的 `package.json` 带 BOM 时宿主 `JSON.parse` 直接报错——Windows PowerShell 5.1 的 `Out-File -Encoding utf8` 就带 BOM，改用 `[IO.File]::WriteAllText($path, $json, [Text.UTF8Encoding]::new($false))`（或 PS 7 的 `utf8NoBOM`）写入。

附加包自己是一个插件包（构建到 `dev/bundle/lib/`，约 60 KB）：它按路径导入主包的 `lib/index.js`，但不复制宿主代码；patch 只插一行 `report-ledger-dev`（`name: dsh-report-ledger-dev`），**不再禁用 release 行**。两张卡都选中时，release 行挂载宿主半并把 `reportLedger` 服务发布出来，dev 行在 `inject` 里等这个服务，叠加 `dev_*` 工具与提示词段——**纯附加，不是替换**。

这样做的直接好处是浏览器半：客户端 bundle 由 release 行声明，dev 行禁用 release 行时整个客户端半不会被服务（页面上没有「汇报」标签页）。纯附加之后两张卡同时启用，release 行的 `lib/client.js` 照常经 `/plugins/dsh-report-ledger/client.js` 服务。

关掉 release 行时，`reportLedger` 服务随它的 fiber 撤回，Cordis 连同 dev 行一起卸载，所以开发者模式仍然不可能脱离主 bundle 单独成为一个部署。`claimInstanceSlot` 仍在，作为「永远只有一个宿主实例」的最后一道保险。

行由包自带的 `cordis.patch.yml`（`dsh.bundle.patch`）插入，profile 补丁里**不要**再写 `insert`（同 id 会报 `duplicate loader entry id`）；要改 config 就按 id 覆盖，补丁**替换整段 config**，字段要给全。

**不登记 bundle（旧接法，仍可用）**：包经 junction 出现在 `~/.dsh/profiles/node_modules/dsh-report-ledger`，再在 profile 补丁里手写一行 `insert`。代价是「插件」页看不到它，也没有卡片开关。

⚠️ **开发者模式只有检出能开**：`dev/agents.yml` 不在 `files` 白名单里，npm / tgz / git 装出来的包没有名册；附加包即使被复制到别处，它也只能去注入 release 行发布的 `reportLedger` 服务，而 `installDevMode` 找不到名册就只返回空 disposer——dev 工具一个都不注册。这是设计，不是故障（见 [开发者模式](dev-agents.md)）。

宿主侧配置（`announceToAgent`、`footprint`、`maxPeersPerAgent`、`worktree`）属于 release 行；dev 行没有 config。补丁**替换整段 config**，所以想让开发者模式带工作区功能，就在 profile 补丁里给 `report-ledger` 行补上（连同 `announceToAgent`、`footprint` 一起写全）。

## 开发回路

- **宿主半：保存即生效。** web profile 的 `cordis.patch.yml` 里把 `dsh-base` 默认禁用的 `hmr` 行打开，并把 `root` 扩到本仓库的 `lib/`（因为插件经 junction 挂载、真实路径在 profile 之外）。配合 `pnpm watch`，回路是：**保存 → tsdown 重建（约 0.2s）→ HMR 就地重载该插件条目**。进程不重启、端口不断、正在进行的会话不中断。
  - 已实测确认：改 `lib/index.js` 后新代码即刻生效，**且宿主进程 PID 不变**。本插件被判定为"直接变更"走局部重载，不会触发 `loader.exit()`（那是 **CLI 入口静态依赖树**里文件改动才会走的路径；插件由 Loader 动态 `import()` 加载，不属于那棵树）。
  - 重载是安全的：插件的持久状态全在磁盘账本上，内存里只有一个互斥锁表，重载不丢数据。
  - ⚠️ **启用 `hmr` 需要一次重启才生效。** 通过 `patchReload: live` 在运行中启用只会"启用行"而**不应用 `config`**——实测服务自己报 `root: []`（空监视）与 schema 默认 `debounce: 100`。组合树本身是对的（`dsh --profile web --dump-config` 可见完整 config），只是生效时机问题。
- **客户端半：保存即生效，同样不需要刷新页面（已实测）。** 原先这里写的是「重建 + 页面刷新」，并注明"未验证"——**那条是错的**。`dsh-web-app` 的 `client-hmr` 行是**常驻**的（`dsh-web-app/cordis.patch.yml`：*always mounted: it is idle until a rebuild watcher actually rewrites client bundles*），其 node 半侧每 `pollIntervalMs`（默认 500ms）stat 轮询**每个图 bundle**，变化时经 `/plugins/events` 的 SSE 通道广播 `rebuilt` 帧；浏览器半侧据此 `invalidate` → `prefetch` 新 factory → 拆旧 fiber → `entry.refresh()` 重新挂载。插件经 junction 挂在 profile 之外**不影响**这条链路：轮询的是解析后的真实路径。
  - 实测方式与结果：直接改写插件 `lib/client.js` 里的 `"view.tab"` 字面量（不重建源码、不刷新、不点击），标签在**约 1 秒内**变成新值；改回去又自动回退。两次 `performance.getEntriesByType('navigation').length` 始终为 1，页面没有重新导航。也就是说 `pnpm watch`（或任何写 `lib/client.js` 的构建）对客户端半就是**完整回路：保存 → 重建 → 页面自己换掉这个插件**。
  - 代价与边界：换掉的是**插件**，插件内的 React 状态会丢（展开的详情会收起），而会话、工作区与连接状态不受影响；重载失败不回滚，该 entry 停在 FAILED 视图并在下一次 `rebuilt` 帧从头重试。
  - **仍然需要刷新页面的只有一种情况：启动图本身变了。** 装／卸插件、启用／禁用某一行（即 `dsh.client` 名单变化）只在页面加载时组合——每个 `rebuilt` 帧只携带单个插件产物的 revision，不替换启动图。
- **`pnpm watch` 的生命周期**：它是个前台常驻进程。由代理会话启动的那种只在该会话存活期间有效；要长期常驻请在自己的终端里跑。
- 离线/批量集成验证仍可走独立的 headless profile（`~/.dsh/profiles/reports-dev/`），它一次性跑任务、不干扰正在服务的 GUI：
  ```sh
  $env:DSH_REPORT_LEDGER_ROOT = "$env:TEMP\report-ledger-it"
  dsh --profile reports-dev "<task>"
  ```
  该 profile 的补丁里同样把 `hmr` 打开并把 `root` 扩到 `lib/`。
- **验证浏览器侧能力时，在隔离的 DSH_HOME 里另起一个 web profile**，不要动正在服务的那个：DSH 明确声明两个 harness 进程不协调共享同一持久化 store，共用会威胁正在运行的实例。
  ```sh
  # 只把包解析层 junction 进去，会话/账本留在临时 home 里
  $iso = "$env:TEMP\dsh-web-test"
  mkdir "$iso\profiles"
  cmd /c mklink /J "$iso\profiles\node_modules" "$env:USERPROFILE\.dsh\profiles\node_modules"
  # 在该 home 内建一个 bundles = [dsh-base, dsh-web-app] + 本插件行的 profile
  $env:DSH_HOME = $iso
  dsh --profile <你的-web-profile> --port 3099 --no-open
  ```
  启动会打印一个带 `?token=` 的 URL —— **web profile 用 URL token 鉴权**，带上它就能让自动化浏览器登录这个隔离实例，从而验证真实渲染。用完**先删 junction 再递归删除**临时 home，否则删除会顺着 junction 冲进真实 profile 层。
  另外：DSH 0.3 里 `/api` 默认要求会话认证，插件三个只读端点自 0.2.10 起也显式声明 `auth: 'required'`，属于受保护路由；**未认证的直连请求被宿主拒绝，不能再靠免 token 的 curl 自测**。请先用隔离实例启动时打印的带 `?token=` URL 完成登录，再沿用该浏览器会话或同一认证 cookie 请求。中央 webserver 与 Connection 先做来源和凭据检查，插件守卫再检查 loopback 对端与同源；自查从本机直连并使用规范的 loopback `Host`，不把反向代理后的请求当成受支持访问（见 [界面守卫](ui.md#守卫与信任假设)）。
- 补丁语法：插新行用 `- insert:`；**按 id 修改已有行必须写成顶层 `- id:`**，把已有行放进 `insert` 会新建一条同 id 的行并报 `duplicate loader entry id`。


## 升级本机 DSH

全局安装是唯一"跑着的"那份；`~/.dsh/profiles/node_modules` 只是一层**扁平的 junction 映射**，每条指向全局安装里的嵌套包（`…\@deepseek-ai\dsh\node_modules\…`）。所以升级全局安装就等于升级这一层——junction 按路径跟随，不需要重建。四步：

1. **先关 GUI。** 运行中的 harness 持着 `lib/bin.js`，Windows 下 npm 无法替换那个目录（报 `Access is denied`）。因此这一步在会话内部做不到：会话本身就跑在那个目录上。
2. `npm i -g @deepseek-ai/dsh@<版本>`。两个坑：npm 12 默认拦 install scripts，而它需要 `--allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,@google/genai,protobufjs`（spawn helper、node-pty 的 prebuild、koffi 的原生构建都在这张表里）；这台机器的 registry 连接在大流量下会 `ECONNRESET`，加 `--fetch-retries 10 --fetch-timeout 120000 --maxsockets 3` 才稳。
3. **验证要新起进程**（不是 GUI）：`dsh --version` 是目标版本；`dsh --profile web --dump-config` 能组合且含 `id: report-ledger`；`<global>\@deepseek-ai\dsh\node_modules\{dsh-tools,dsh-workspace,dsh-mcp-client,yaml}` 都还在——前三个分别是插件 host 半的运行时外部依赖与 web 补丁里的绝对路径。
4. 再开 GUI：`dsh web`。**回滚**就是把版本号换回旧的再跑一遍。

升级后 `profiles/node_modules` 里会留下目标已消失的 junction（rc.2 预演里约 100 条，属于历史依赖的残迹）。它们是死链接，不会被任何解析命中，可以留着也可以删。本机有一份把上面四步 + 校验 + 剪枝做在一起的脚本：`~/.dsh/upgrade-dsh.ps1`（支持 `-DryRun` / `-Version` / `-PruneLayer`；它在本机、不入库）。


## 兼容性与依赖契约

> **当前支持范围（0.3.0 起）：DSH `>=0.2.3 <0.5.0`。** 下界是宿主开始执行 `WebRoute.auth` 的版本线；三条只读路由全部要求宿主认证。下面关于 0.2.0-rc.2 至 0.2.2 及其他 rc 的记录是当时版本的实测历史，不再单独构成当前兼容承诺。0.3.0 的 `dshReleases` 记录了最近实测的 rc 版本；0.4 正式版发布后仍应复测再宣布对应稳定版。

- **DSH 0.2.0-rc.2 对齐**：构建产物与该版本的平台模块表逐条比对一致，类型检查、构建与全部确定性断言均通过（套数与数量以命令输出为准）。0.1.5-rc.3 已不再支持：那个 shell 的图标导出带画板尺寸后缀（如 `IconCopyOutline16`），0.2.0 改成尺寸中立的 `…Regular` / `…Medium` 成对导出，尺寸交给 `size` prop。
- **DSH 0.2.1 线已实测（rc.2 / rc.3 / rc.4，两半都测）**：每个版本都在隔离 prefix（`npm i @deepseek-ai/dsh@<ver> --prefix <scratch>`）+ 隔离 `DSH_HOME` + 从模板生成的 `headless` 与 `web` 两个 profile 里跑。
  - **宿主半**：工具注册与调用（`report_author` 真的落盘并回显 `hops/reads`）、投递、对非驻留会话的挂账、`peer_wake` 经 `ctx.agents.resume` 恢复会话并补投（工具自报「it was not resident, and the host resumed it」）、权限继承。三个版本逐条一致。类型面另做逐字比对：`defineTool`、`realpathNormalize`、`SESSION_FORMAT_VERSION = 4`（投递消息的 producer source kind 未变）、`agents.resume` / `ResumeAgentOptions` 整块未动；0.2.1 真正的差异只有 `ToolPresentationMode` 去掉 `'both'` 与新增 `ptc-calls`，都不在本插件的接口面上。
  - **浏览器半**：`dsh webdemo --port <p> --no-open` 起隔离实例，用带 token 的 URL 在浏览器里验：会话视图的三标签出现「对话 / 轨迹 / 汇报」，汇报页渲染筛选条与行（`R-0001 … from=… · 6 跳 · 1 读 · 最后 送达`，`reads` 的显示在这个版本上同样生效），右侧栏的「汇报画布」胶囊可停靠并画出卡片（`1 个框 · 1 份汇报` / `2 个框 · 1 份汇报`）。三个版本都通过。
  - ⚠️ **那套实测踩到了部署坑，值得记住**：在 profile 里再装一份 `@deepseek-ai/dsh-tools` 会让所有工具调用失败（报 `Cannot read properties of undefined (reading 'prepare')`）。原因是调度器挂在 `Symbol("@deepseek-ai/dsh-tools.scheduler")` 这个**模块内** Symbol 上，两份 copy 的 Symbol 不相等，agent loop 找不到调度器。**官方包只能由 harness 自己那一份提供**；插件缺 `dsh-tools`/`dsh-workspace` 时应该把它们指向 harness 的 copy（例如在插件目录里 junction 到 harness 的 `node_modules/@deepseek-ai`），而不是在 profile 里另装一份。
- **DSH 0.2.2-rc.3 已实测（2026-11-14，两半都测）**：`npm i @deepseek-ai/dsh@0.2.2-rc.3 --prefix <scratch>` 得到该版本的官方包层，junction 到仓库的 `node_modules/@deepseek-ai` 后：
  - **类型面**：`pnpm typecheck` 通过，并用 `tsc --listFiles` 确认真的解析到该层的 `.d.ts`，不是空跑。0.2.1 线之后新增的 `Session.append` 两种调用签名、`ToolPresentationMode`、`agents.resume` 都不在本插件的错处：它只**调用** `append`，不替换实现，也从不给 `Session['append']` 赋测试替身。
  - **确定性测试**：`pnpm test`（当时的 1231 项断言）与 `pnpm test:tools`（278 项，真 `import` 该版本的 `dsh-tools` / `ctx.agents`）全绿；`pnpm build` 通过，产物与已提交 `lib/` 一致（构建后 `git status` 干净），没有陈旧产物。
  - **升级指南逐条核过**：`v0.2.1-rc.4` → `v0.2.2-rc.3` 之间带 guide 的只有 `v0.2.1-rc.4`、`v0.2.2-alpha.2`、`v0.2.2-alpha.3`、`v0.2.2-rc.1`（rc.2 / rc.3 没有目录）。命中本插件面的只有两条，判定都不适用：`css-anchored-menus`（`Menu` 去掉 `getAnchorRect`、改用 `anchorRef` / `anchorPoint`；本插件用的是**内联 `anchor`**，指南明说内联 anchor 无需迁移）与 `projection-snapshot-scope`（废弃的是**注册表**的 `cachedSnapshot`；本插件读 `ctx.sessionProjectionCache.cachedSnapshot(header, keys)`，指南明写“不变”）。`context-menu-target`（不注册右键菜单）、`subagent-names`（peer 走自有名册，不写 subagent 目录）、`archive-worktrees`（工作区是自研 git 适配器）、`runtime-context-reminders`（不解析 runtime-context）、`window-drag-regions`（macOS 专用）都不触及。
  - **隔离 web profile 实测浏览器半**：npm 版 CLI（`node <scratch>/node_modules/@deepseek-ai/dsh/lib/bin.js --profile report-web --port 3099 --no-open`）+ 隔离 `DSH_HOME`，profile 的 bundles 为 `dsh-base` + `dsh-web-app` + 本插件（`link:` 到检出），账本用真实账本的副本；Playwright 带 `?token=` 进页面后：会话视图「对话 / 轨迹 / 汇报」三标签出现，「汇报」切到「全部汇报」渲染 17 份汇报（状态计数、任务标签、`from=… · 8 跳 · 1 读 · 最后 修正` 摘要与时间都对），展开 R-0010 后「传递路径」逐跳渲染，含 `body amended (appended)`；右侧栏「汇报画布」画出 `1 个框 · 17 份汇报`，状态点、任务 chip、连线与图例正常；控制台 **Errors: 0 / Warnings: 0**。
  - **交付链路与 attention 的真机验证（2026-11-17）**：同一套隔离 profile（`npm i @deepseek-ai/dsh@0.2.2-rc.3 --prefix <scratch>` + 隔离 `DSH_HOME` + 从 web 模板生成的 profile + `link:` 检出）里，用一个临时探针插件经真实 `ctx.agents` / `ctx.reportLedger` 驱动：
    - self-delivery 立即返回 `delivered`；`deliveryDiagnostics` 状态为 `taken`，说明真实的 `agent.inbox` 与 `sessionPersistence` 历史扫描路径可用。
    - 手工删掉唯一一条 `delivered` 跳后再 `flushForAgent`：返回 `delivered, recovered: true`，路径**只**新增一条 `wakeup (recovered)`，pending 归零——幂等恢复在真实宿主成立，而不是只在假宿主上。
    - 汇报页渲染 3 份汇报、`进行中` + `等回答` 徽标（原生 title 为问题）、详情「等待回答：…」、路径「提问」；免 token 的 `/api/report-ledger/timeline?scope=all` 与 `report?id=R-0001` 返回同一事实；干净加载后控制台 **0 errors / 0 warnings**；`pnpm test:tools` 对官方包层 278 项全绿。
    - 验证中修掉一处面板问题：shell 的 `Tag` 不转发 `Tooltip` 触发器所需的事件，attention 徽标改用 wrapper `span` 的原生 `title`。
    - **失败退避的真机验证**：探针把活 Agent 的 `steer` 临时替换为抛错函数，再走真实 `service.send` / `retryFailedDeliveries`。第一次失败后 `failing.attempts=1`、`pending=true`；窗口内 sweep 不尝试（次数仍为 1）；2s 后第二次、4s 后第三次，次数依次 2/3，退避时间随次数后移。恢复 `steer`、等过 8s 后 sweep 成功：`pending=false`、`hasDeliveryTrouble()=false`、路径只新增一条 `delivered`（不是 `recovered`，因为失败的注入从未把消息放进 inbox）。故障是注入的，但 catch → 退避 → 重试 → 恢复走的是真实宿主与真实 service。
    - **顺带修掉一处缺口**：持久化屏障（`sessionPersistence.flush()`）失败原先只让欠账停在 pending，不进失败表，重试扫描因此不会启动；现在每个已 steer 的 arrival 记一次失败，按同一退避表重试，`report_check` 的 `failing` 也能看到（`delivery-check` 覆盖窗口内跳过与到期恢复）。
    - 限制：隔离环境没有模型凭据，未跑模型回合与工具调用；真实 dispose 竞态没有专门构造（注入替代）。
- **DSH 0.2.2-rc.5 已实测（2026-11-22）**：`npm i @deepseek-ai/dsh@0.2.2-rc.5 --prefix <scratch>` 得到官方包层，junction 到仓库 `node_modules/@deepseek-ai` 后：
  - **类型面**：`pnpm typecheck` 通过，客户端与服务端都对照该版本官方 `.d.ts`。
  - **确定性测试**：`pnpm test`（1319 项）、`pnpm test:tools`（278 项）与 `pnpm build` 全绿；构建产物与源码一致。
  - **升级指南**：rc.3 → rc.5 之间只有两条 guide——`v0.2.2-rc.3` 的 DeepSeek 内容拒绝错误码（`MALFORMED_RESPONSE` → `CONTENT_REFUSED`）与 `v0.2.2-rc.4` 的网页搜索默认值（改用旧版 Messages 搜索）；本插件不消费前者，也没有搜索配置，均不适用。`v0.2.2-rc.5` 没有 guide 目录。
  - **隔离 web profile**：插件 host 半正常挂载，免 token 的 `/api/report-ledger/timeline?scope=all` 与 `report?id=R-0001` 返回带 `attention` 的账本（2 份汇报、详情 4 跳）。浏览器半本次没有做有效的交互验证：隔离环境没有模型凭据，无法创建可渲染的会话视图；客户端类型面由 typecheck 覆盖。
  - **兼容记录**：`package.json` 的 `dshReleases` 补 `0.2.2-rc.5: compatible`。
- **DSH 0.3.0-rc.3 已实测（2026-12-17）**：`npm i @deepseek-ai/dsh@0.3.0-rc.3 --prefix <scratch>` 得到官方包层（含类型），junction 到仓库 `node_modules/@deepseek-ai` 后：
  - **迁移的三处**：① Cordis 4.2.1 的上下文代理对未注入属性的读取直接抛错，`ctx.root` 已不是属性，改用 `ctx[Context.root]`（`claimInstanceSlot`）；② Web 路由默认 `auth: 'required'`（0.3 起），0.2.9 时三个只读端点曾显式传 `auth: 'anonymous'` 以避免旧路径 401（该选择已由 0.2.10 的宿主路由准入取代，见下方记录）；③ `sessionProjectionCache.cachedSnapshot` / `cachedPredecessorTitle` 被移除，标题零 I/O 路径改走 `ctx.sessionProjections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })`（`workspace-check` 的假服务同步迁移）。`systemPrompt.section`、`tools.register`、`agent/created`、`session/event`、`agents.create/resume`、工作区 `attachSession` 的契约在 0.3.0-rc.3 不变。
  - **验证**：`pnpm check` 全绿（`pnpm test` 19 套 1352 项 + `pnpm test:tools` 287 项 + typecheck 对照 0.3.0-rc.3 类型）；`lib/index.js` 重新构建并装入 desktop profile。真实桌面进程里：`list_plugins` 的 `include:report-ledger` 从 `failed`（`cannot get property "root" without inject`）变为 `active`；提示词段出现；`report_list` 可读；三个 HTTP 端点 200；`report_author` 自投递 R-0020 → 摘要送达 → `report_ack` → `report_close` 全程成立；客户端 `conversation.view` 槽位上 `report-ledger` occupant 为 active。
  - **兼容记录**：`package.json` 的 `dshReleases` 补 `0.3.0-rc.3: compatible`。
  - **已知限制**：客户端**没有**在浏览器里实际点开标签页验证（只确认 occupant active），React 19 类型面没有逐项迁移；`dsh.compatibility` 字段本身是死字段，真正的运行时关卡是引擎/peer 依赖（本包没有声明，任意版本可加载）。
- **DSH 0.3.0-rc.4 已实测（2026-12-18）**：官方 `dsh-v0.3.0-rc.3...dsh-v0.3.0-rc.4` 共 4 个提交；除各包 `package.json` 版本号外，源码改动只在 `packages/shell/tool-bash` 与 `packages/client/ui-tool`（bash/terminal 卡片描述与模型/测试），**没有新增 upgrade-guide，也没有触及本插件使用的 service、事件、slot、Remote 或工具协议**。插件无需改源码。
  - 用 `@deepseek-ai/dsh@0.3.0-rc.4` 包层替换仓库 `node_modules/@deepseek-ai` junction 后，`pnpm check` 全绿（`pnpm test` 19 套 1352 项 + `pnpm test:tools` 287 项 + typecheck 对照 rc.4 类型）。
  - 运行中的 desktop 为 `0.3.0-rc.4`：`include:report-ledger` 仍为 `active`；`report_check` 检查 21 份汇报全部一致；两个只读端点 200；system prompt 仍以 order 2900/2901 激活；客户端 bundle 与已发布 0.2.8 相同（本次仅版本号与兼容声明变更，未重建逻辑）。
  - **兼容记录**：`package.json` 的 `dshReleases` 补 `0.3.0-rc.4: compatible`；版本升为 `0.2.9`。
- **DSH 0.2.10：接入宿主 HTTP 路由准入（2026-12-22）**：三条只读路由由 `auth: 'anonymous'` 改为 `auth: 'required'`；`package.json` 的 `engines.dsh` 声明 `>=0.2.3 <0.4.0`，`dsh.compatibility.dsh` 同步，`dshReleases` 只保留当前范围内已实测的 `0.3.0-rc.3` / `0.3.0-rc.4`。这样由宿主在进入 handler 前认证并执行来源围栏，同时让忽略 `auth` 的旧宿主在安装/启用时被引擎范围拒绝，不再出现“装了但匿名暴露”的静默降级。下界依据宿主路由准入契约及上游市场迁移指南；本次实机使用 rc.4 官方包层，未另装 0.2.3 稳定版复测。
  - `pnpm check` 全绿：`pnpm test` 19 套 1352 项 + `pnpm test:tools` 289 项（工作区套件新增“三条路由都声明显式 required”和“manifest 的引擎下界”两项回归），typecheck 对照 0.3.0-rc.4；`pnpm build` 后 `lib/index.js` 的三处注册均为 `auth: "required"`，发布边界 32/32 通过。
  - 隔离实机：在全新临时 `DSH_HOME` 用 `--from-default-profile web` 建 profile，从本地打出的 `dsh-report-ledger-0.2.10.tgz` 安装成功，`--dump-config` 含 `report-ledger` 行。启动 `127.0.0.1:3199` 的隔离 web 实例后，不带凭据直连 `timeline` / `report` / `worktrees` **全部由宿主返回 401 `unauthorized` 且 `Cache-Control: no-store`**；用启动 URL 的 token 完成 303 登录后携带同一会话 cookie，`timeline?scope=all` 与 `worktrees` 返回 200 及插件的 `{ok:true}` 信封，`report?id=R-0001` 到达 handler 后返回 404 `unknown-report`；带有效 cookie 但 `Origin: http://evil.example` 的跨源请求返回 403 `forbidden`。
- **DSH 0.4.0-rc.1 已实测（2026-12-28）**：用 rc.1 官方包层作为检出依赖层，`pnpm test` 19 套 1316 项与 `pnpm test:tools` 4 套 311 项全部通过，`pnpm typecheck`、`pnpm build`、发布边界 32/32 全部通过。升级指南中命中本插件面的两项是 `workspace-environment`（`Workspace.path` / `status()` 移除）和类型侧的 `MessageSourceMap` 声明入口迁移；生产源码不读取前者、也不做包根模块扩充。手动探针 `scripts/registry-attach-probe.ts` 改用 `registry.environments.mainDirectory(defaultEnvironmentId)` 读取主目录；`attachToWorkspace` 继续使用仍存在的 `resolveByPath` / `attachSession` / `title`，行为保持不变。`engines.dsh` 与 `dsh.compatibility.dsh` 放宽到 `>=0.2.3 <0.5.0`，`dshReleases` 补 `0.3.0-rc.5` 与 `0.4.0-rc.1`。
  - 隔离实测使用临时 `DSH_HOME`：从本地打出的 tarball 安装 0.3.0 到 rc.1 headless profile，真实模型成功调用 `report_list` 和 `team_task_list`；另在隔离 web profile 确认三条账本只读路由的宿主认证与认证后的读取。升级后仍运行 0.2.8 的当前 desktop 中，Report 视图和画布槽位 occupant 均为 active；这不是新版的浏览器交互回归。
  - 兼容边界：0.4 的 Workspace 支持一个工作区拥有多个目录；当前同伴挂载仍用 `resolveByPath(cwd)` 找默认环境主目录，非主目录或共享主目录的归属语义尚无实测覆盖，后续可单独收敛，不改变账本行为。
- **宿主半的运行时外部依赖有三条**：`@deepseek-ai/dsh-tools` 与 `@deepseek-ai/dsh-workspace`（都由 profile 提供，**不在 package.json 里声明**），以及 `yaml`（声明在 `dependencies` 里，由包管理器安装；front matter 的 YAML 编解码用它）。`lib/` 随源码提交，固定 Commit 里就带着可运行的构建产物。
- **浏览器半 require** `react`、`react/jsx-runtime` 与 `@deepseek-ai/dsh-client-ui-primitives`（面板里的按钮、芯片、悬停、状态点、输入框与正文渲染全部用它，与内置的 Chat / 轨迹视图同一套），其余全部内联。宿主半在 headless profile 里同样可用（没有 web server 时只是少了那三个只读端点）。
- ⚠️ 于是浏览器半多了一条硬依赖：**shell 的冻结模块表里必须有 `dsh-client-ui-primitives`**。它自带的对话视图就依赖它，所以缺了它意味着那个 shell 本身已经坏了；真缺的话失败模式是「汇报标签页不出现」而不是整个 GUI 崩。

---

← 返回 [README](../README.md)
