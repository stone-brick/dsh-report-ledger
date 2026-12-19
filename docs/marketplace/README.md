# 社区市场上架材料

本目录是 `dsh-report-ledger` 投稿到两个社区目录的定稿元数据与投稿条目。**状态截至 2026-12-19：两个 PR 均已提交并保持开放，等待上游审核、门禁与合并；尚未上架。** 本目录不随 npm 包发布（`package.json` 的 `files` 白名单不含 `docs/`）。

## 当前状态

| 渠道 | 状态 | 上游 PR | 上游目标路径 | 仓库内定稿 |
|---|---|---|---|---|
| [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com/) | 已提交，OPEN；CI 排队中 | [#24619](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24619) | `data/plugins/stone-brick__dsh-report-ledger.yml` | [stone-brick__dsh-report-ledger.yml](awesome-dsh-plugin/stone-brick__dsh-report-ledger.yml) |
| [dsh-plugin.shop](https://www.dsh-plugin.shop/) | 已提交，OPEN；GitHub 校验待维护者放行 | [#131](https://github.com/losebird/dsh-plugin-market/pull/131) | `registry/curated/dsh-report-ledger.json` | [dsh-report-ledger.json](dsh-plugin-market/dsh-report-ledger.json) |

两处是独立目录，需分别提 PR；没有同步或代提入口。PR 已创建，不要为同一渠道重复开 PR。

## 投稿记录

- **awesome-dsh-plugin.com**：2026-12-19 提交 [PR #24619](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24619)，标题 `Add stone-brick/dsh-report-ledger`。来源分支 `stone-brick:add-stone-brick-dsh-report-ledger`，提交 `1aa84f37`，仅新增一个目标 YAML（6 行）；开 PR 时 GitHub `check` 工作流处于 queued，尚无最终结论。
- **dsh-plugin.shop**：2026-12-19 提交 [PR #131](https://github.com/losebird/dsh-plugin-market/pull/131)，标题 `curated: add dsh-report-ledger`。来源分支 `stone-brick:curated-add-dsh-report-ledger`，提交 `ca1f7e2c`，仅新增一个目标 JSON（26 行）。在上游分支工作副本运行上游 `node scripts/validate.mjs` 通过：`校验通过: 55 个 curated 条目`。GitHub 上的 `validate` 运行对首次贡献者显示 `action_required`，需维护者放行后才能得到远程绿灯；本地通过不等同于远程已通过。

下一次推进：关注两个 PR 的评论、检查和合并状态，响应维护者意见；合并后再更新本文件并核验站点条目。

## 对外口径

- **显示名**：DSH Report Ledger
- **ID / npm 包 / 仓库名**：`dsh-report-ledger`；仓库 `stone-brick/dsh-report-ledger`
- **作者**：`stone-brick`，主页 <https://github.com/stone-brick>
- **许可证**：MIT
- **分类**：awesome 用 `workflow`；dsh-plugin.shop 用 `agent`（该市场的“Agent 与工作流”）
- **标签**：`multi-agent`、`collaboration`、`audit-trail`、`report-ledger`、`timeline`、`local-first`
- **英文一句话**：Persists agent-to-agent reports in a local, auditable ledger, with durable delivery, acknowledgements, co-authorship, amendments, handoffs, and a session timeline tab.
- **中文一句话**：把代理之间的汇报持久化为本地可审计账本，支持持久投递、回执、共写、修正、结案、交接与会话时间线。
- **详情长文案**：以 [dsh-plugin.shop 条目](dsh-plugin-market/dsh-report-ledger.json) 的 `longDescription` 为准，只描述现有功能和已知边界。

文案依据仓库 README 与 `package.json`；不要加入“最强”“唯一”“零风险”等无法由代码核实的表述，也不要宣称做过独立安全审计。

## 已核对的项目状态

以下是 2026-12-18 的只读查证基线，提交前如已发新版本应重查：

- GitHub 仓库公开、非 fork、未归档；创建于 2026-09-24，满足 awesome 的“仓库满 1 天”门槛；已有 `dsh-plugin` topic。
- [package.json](../../package.json) 同时声明 `dsh.bundle.patch`（`./cordis.patch.yml`）和 `dsh.client`（`web`）；`lib/index.js`、`lib/client.js` 等构建产物已提交进 Git。dsh-plugin.shop 的一键安装判据以 `dsh.bundle.patch` 为准，本包满足。
- npm `latest` 为 `0.2.9`，`repository` 指向本仓库，包 tarball 可下载。
- GitHub Release `v0.2.9` 已发布，附件 `dsh-report-ledger-0.2.9.tgz` 可下载。
- 当时两个目录均无本插件条目：awesome 的对应 YAML 不存在；dsh-plugin.shop 的 `registry/all.json`（其 `updatedAt` 为 2026-12-17T13:17:10.897Z）没有该仓库或包名，预期 curated 文件也不存在。每日自动采集可能在以后收录，投稿前应再查一次；手写 curated 条目在同仓库/同包名上优先于自动条目。

## 投稿操作

### awesome-dsh-plugin.com

依据上游[贡献指南](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)：

1. Fork `awesome-dsh-plugin/awesome-dsh-plugin`，创建分支。
2. 把本地 `awesome-dsh-plugin/stone-brick__dsh-report-ledger.yml` 原样放到上游 `data/plugins/stone-brick__dsh-report-ledger.yml`。一个 PR 只加这一个文件，不编辑自动生成的两个 README，不在 YAML 中写注释。
3. 提交并 push，开 PR。CI 会查条目数量、`dsh.bundle`、仓库年龄、格式、`awesome-lint` 与站点构建；绿灯后仍由维护者阅读源码评审。
4. 如需返工，向同一分支 push 修复即可。若被标记 `held: author`，修复后留一条说明变更的评论等待复审。
5. 合并后上游自动重建站点，无需维护者操作。

可选增强尚未制作：`icon` 需要 GitHub 托管的位图（png/jpg/jpeg/webp），截图需要在自己仓库声明 `screenshots.json`（1–8 张仓库内路径）。本仓库目前没有图标或产品截图，因此条目先省略这两个可选字段，卡片回退作者头像。不要用示意图冒充产品截图。

### dsh-plugin.shop

依据上游[上传指南](https://github.com/losebird/dsh-plugin-market/blob/main/docs/SUBMIT.md)、[Registry 说明](https://github.com/losebird/dsh-plugin-market/blob/main/docs/REGISTRY.md) 与当前上传页逻辑：

1. 推荐直接把本地 `dsh-plugin-market/dsh-report-ledger.json` 放入上游 `registry/curated/dsh-report-ledger.json` 后开 PR。也可用网站“上传插件 → DSH 插件（bundle）”填表预览并点“发起 PR”；该页面只生成 JSON 并打开 GitHub 新建文件页，不接收包文件，也不需要向网站提供 token。
2. 当前上传表单没有分类输入框；网站表单会省略 `category` 并自动分类。本目录的 JSON 已定稿为 `agent`，并带 `source: "curated"`，适合直接 PR。
3. 条目用已发布的 npm 包名 `dsh-report-ledger` 作为 `spec`。也可改用固定版本的附件地址 `https://github.com/stone-brick/dsh-report-ledger/releases/download/v0.2.9/dsh-report-ledger-0.2.9.tgz`；二选一，不要同时写。换用 tgz 时把 `version` 写成与 tag 对应的 `v0.2.9`。
4. 合并后按其文档，站点会实时 overlay `registry/curated/`，数秒内可展示；`all.json` 由快速合并任务更新，每日采集继续刷新统计。该市场的自动采集不等同于 curated 收录，要进入人工上架目录仍走此 PR。
5. 后续发布新版本若保留 npm 源码 spec，通常无需改条目；若改了 `spec` 或要让页面版本字段跟上，需另提 PR 修改自己的 JSON。`version` 不是该市场校验的必填字段。

## 提交前检查

- [ ] 重查 npm 与 GitHub Release：条目 `version`、`spec` 指向仍有效，且没有更高版本需要写入。
- [ ] 重查上游是否已自动收录本仓库；如已存在，不重复另起 id/包名。
- [ ] awesome 的 PR 只新增 `data/plugins/stone-brick__dsh-report-ledger.yml`；不手改生成 README。
- [ ] dsh-plugin.shop 的 PR 只新增 `registry/curated/dsh-report-ledger.json`；文件名与 `id` 一致，`repo`、`spec`、`package` 与已发布产物一致。
- [ ] 两处文案保持同一事实口径；若要调整名称、分类或标签，先改本目录定稿再复制。
- [ ] 投稿使用维护者自己的 GitHub 身份；不把任何 token 写进文件。

## 提交后验收

- [ ] 记录两个 PR 的链接、提交日期与合并日期，并更新本文件“当前状态”。
- [ ] 在对应站点确认条目可见且描述、分类、版本、作者正确。
- [ ] 在一个全新的隔离 profile 中按明确版本安装并检查配置，再重启实际 profile 确认界面入口。发布不足 24 小时时不要用不带版本的包名判断安装结果。

## 本次准备验证

2026-12-18 在独立 worktree 中完成，未改动运行时源码、版本号或已发布产物：

- 两份投稿材料通过 30 条字段与格式断言；YAML 用项目依赖的 `yaml` 解析，JSON 为合法 UTF-8、无 BOM，条目约束对齐上游当前校验脚本。
- `pnpm check` 退出码 0：23 套检查共 1639/1639 项通过（`pnpm test` 1352 项 + `pnpm test:tools` 287 项），其中包含类型检查。
- `pnpm build` 退出码 0，构建后 `lib/` 与 `dev/bundle/lib/` 无任何变化；`node scripts/release-boundary-check.ts` 32/32 项通过。
- `npm pack --dry-run --ignore-scripts --json` 显示包内仍是 9 个文件；本目录的说明、YAML 与 JSON 均不进入 npm 包。
- 用 DSH 0.3.0-rc.4 CLI 在全新临时 `DSH_HOME` 建隔离 profile，`dsh plugin --profile smoke add dsh-report-ledger@0.2.9` 成功；`--dump-config` 退出码 0，包含 `# == dsh-report-ledger`、`id: report-ledger`、`name: dsh-report-ledger` 与 `announceToAgent: true`。该验证使用了临时目录，不触碰真实账本和现有 profile。
