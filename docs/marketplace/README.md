# 社区市场上架材料

本目录是 `dsh-report-ledger` 投稿到两个社区目录的定稿元数据、投稿条目与维护记录。**仓库当前发布版本为 `0.3.0`；以下社区投稿状态快照截至 2026-12-24：awesome-dsh-plugin 已收录，路由准入披露已由维护者复核并移除；聚焦长期协作可靠性的商城文案更新 PR #26095 等待复核。dsh-plugin.shop 的 #131 仍为 OPEN，已更新到 0.2.10 且文案已刷新，等待维护者放行工作流与审核。** 商城目录的更新不等同于本次 npm/GitHub 发布；本目录不随 npm 包发布（`package.json` 的 `files` 白名单不含 `docs/`）。

## 当前状态

| 渠道 | 状态 | 上游 PR | 上游目标路径 | 仓库内定稿 |
|---|---|---|---|---|
| [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com/) | 已收录；披露已移除；长期协作文案待复核 | 首次 [#24619](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24619)（已合并）；移除披露 [#25436](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25436)（已合并）；刷新文案 [#26095](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26095)（OPEN） | `data/plugins/stone-brick__dsh-report-ledger.yml` | [stone-brick__dsh-report-ledger.yml](awesome-dsh-plugin/stone-brick__dsh-report-ledger.yml) |
| [dsh-plugin.shop](https://www.dsh-plugin.shop/) | OPEN；已更新 0.2.10 与长期协作文案；远程校验待维护者放行 | [#131](https://github.com/losebird/dsh-plugin-market/pull/131) | `registry/curated/dsh-report-ledger.json` | [dsh-report-ledger.json](dsh-plugin-market/dsh-report-ledger.json) |

两处是独立目录，分别向各自的 GitHub 仓库提 PR；没有同步或代提入口。已有 PR 时更新自己的条目或分支，不为同一渠道重复开新 PR。

## 发布与投稿记录

- **2026-12-19 — awesome-dsh-plugin 首次收录**：[PR #24619](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24619) 合并（`1aa84f37`，仅新增目标 YAML）。随后维护者在 `fdeeed4fca` 给英文、中文描述追加披露：`registers HTTP routes without DSH route admission` / `注册了未接入 DSH 路由准入的 HTTP 路由`。原因是 0.2.9 的三条只读 HTTP 路由声明 `auth: 'anonymous'`，且没有声明 `engines.dsh >= 0.2.3`。
- **2026-12-19 — dsh-plugin.shop 提交**：[PR #131](https://github.com/losebird/dsh-plugin-market/pull/131) 从 `ca1f7e2c` 提交，仅新增目标 JSON。远程 `validate` 运行对首次贡献者显示 `action_required`，需维护者放行；本地当时运行上游 `validate.mjs` 为 55 条 curated 条目且通过。
- **2026-12-22 — 发布修复版 0.2.10**：主分支 `1ebe6b5`、标签 `v0.2.10`。npm `latest` 为该版本，GitHub Release 附件 `dsh-report-ledger-0.2.10.tgz` 可用；可信发布、主分支 CI 与 Gitee 镜像均成功。
- **2026-12-22 — 向 awesome-dsh-plugin 提更新**：[PR #25436](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25436)，来源 `stone-brick:fix/stone-brick-dsh-report-ledger-route-admission`，提交 `1cd371e1`。只修改自己的条目：从英、中文描述各删掉披露句，回到原先的纯功能描述；未改其他条目或 README。
- **2026-12-22 — 更新 dsh-plugin.shop PR**：向 #131 的既有分支追加 `9e4547c`（由 `ca1f7e2c` 续上），将 JSON 的 `version` 更新为 `0.2.10`，同步长描述里的认证与 DSH 支持范围；PR 说明也更新为 0.2.10 的发布与准入实测。
- **2026-12-22（UTC）— 路由准入披露移除已合并**：[PR #25436](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25436) 已合并（`16:42:45Z`）；维护者 `fkysly` 在合并后复核确认插件已显式 `auth: 'required'` 且 `engines.dsh` 已限制 `>=0.2.3`，同意移除披露备注。上游目标条目已回读确认不含披露句。
- **2026-12-22 — README 对外定位更新**：插件主分支提交 `d018400` 重写 README 首屏，将叙事从“交互原语与功能列表”改为“多代理长期协作账本”，聚焦减少交接遗漏、状态误判与上下文断裂；架构、工具、配置与限制等深层内容保持不变。
- **2026-12-24 — 刷新商城文案**：仓库内定稿提交 `37fdd391`，仅更新 awesome YAML 的英、中文 `description` 与店铺 JSON 的 `description`、`longDescription`；仍指向已发布的 `0.2.10`，未改版本、安装源、分类、标签或作者。店铺既有 PR #131 追加提交 `0c2ba15`（第三个提交），并在 PR 说明中补充新文案与验证信息。awesome 新开 [PR #26095](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26095)，来源 `stone-brick:update/stone-brick-dsh-report-ledger-copy`，提交 `3600fb2f`，只替换自己条目的两行描述；开 PR 时 `check` 为 in progress，尚无最终结论。店铺远程 `validate` 对首次贡献者仍为 `action_required`，本地上游校验通过 55 个 curated 条目。
- **2026-12-28 — 发布 0.3.0**：合入 Agent Teams 伴随模式、`occasional` 轻量预设与 DSH 0.4.0-rc.1 兼容；支持范围更新为 `>=0.2.3 <0.5.0`。仓库内店铺 JSON 同步到 `0.3.0`，仅作后续更新上游 PR 的定稿材料，不表示上游商城已审核通过或 PR 已推送本次更新。

下一次推进：关注 [#26095](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26095) 的检查、维护者复核与合并，以及 [#131](https://github.com/losebird/dsh-plugin-market/pull/131) 的维护者放行与合并；合并后在对应站点确认新文案生效。不要为同一插件重复开新 PR。

## 对外口径

- **显示名**：DSH Report Ledger
- **ID / npm 包 / 仓库名**：`dsh-report-ledger`；仓库 `stone-brick/dsh-report-ledger`
- **作者**：`stone-brick`，主页 <https://github.com/stone-brick>
- **许可证**：MIT
- **分类**：awesome 用 `workflow`；dsh-plugin.shop 用 `agent`（该市场的“Agent 与工作流”）
- **标签**：`multi-agent`、`collaboration`、`audit-trail`、`report-ledger`、`timeline`、`local-first`
- **英文一句话**：An auditable local ledger that keeps long-running work across DSH agents recoverable: durable hand-offs, explicit acknowledgements and closure, co-authorship with tracked amendments, session handover, and a report timeline.
- **中文一句话**：面向 DSH 多代理长期协作的可追溯本地账本：持久化交接、明确的回执与结案、共写与可追踪修订、会话交接和汇报时间线，让跨会话工作可接续、可核验。
- **详情长文案**：以 [dsh-plugin.shop 条目](dsh-plugin-market/dsh-report-ledger.json) 的 `longDescription` 为准，围绕“长期协作的可靠性账本”“它如何减少差错”“界面与工作区”“数据与边界”“安装与要求”组织，只描述现有机制、认证方式与已知边界。

文案依据仓库 README 与 `package.json`；主线是**减少长期多代理协作中的交接遗漏、状态误判与上下文断裂**。不要加入“最强”“唯一”“零风险”“保证不出错”等无法由代码核实的表述，也不要宣称做过独立安全审计；明确写出的边界（不能替代代理判断、投递为 at-least-once、单进程写入假设等）不得在营销改写时删除。

## 当前项目状态（2026-12-28）

- GitHub 默认分支 README 保持长期协作可靠性定位，并补入已发布的 Agent Teams 伴随模式和 `occasional` 轻量预设；商城短描述与详情文案据此同步，不引入未发布的功能或安全承诺。

- GitHub 仓库公开、非 fork、未归档；创建于 2026-09-24，早已超过 awesome 的“满 1 天”门槛；保留 `dsh-plugin` topic。
- [package.json](../../package.json) 为 `0.3.0`，同时声明 `dsh.bundle.patch`（`./cordis.patch.yml`）与 `dsh.client`（`web`）；`lib/index.js`、`lib/client.js` 等预构建产物已提交进 Git。dsh-plugin.shop 的一键安装判据以 `dsh.bundle.patch` 为准，本包满足。
- **路由准入与 0.4 兼容**：`src/index.ts` 的三条只读路由都注册为 `auth: 'required'`；`engines.dsh` 与 `dsh.compatibility.dsh` 均为 `>=0.2.3 <0.5.0`，最近实测为 `0.4.0-rc.1`。0.2.2 及更早会忽略 `WebRoute.auth`，现由引擎范围在安装/启用阶段拒绝，避免静默匿名暴露。插件自身的 loopback、规范 Host、同源守卫仍保留为第二层。
- npm `latest` 为 `0.3.0`；发布包含 `engines.dsh` 范围，`lib/index.js` 有三处 `auth: "required"`、没有 `auth: "anonymous"`；包 tarball 可下载。
- GitHub Release `v0.3.0` 已发布，附件 `dsh-report-ledger-0.3.0.tgz` 可下载，内容与可信发布工作流的打包产物一致。

## 维护要点

### awesome-dsh-plugin.com

依据上游[贡献指南](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)及其[路由准入说明](https://awesome-dsh-plugin.com/guides/dsh-route-admission-and-023-migration/)：

1. 首次投稿在 `data/plugins/` 新增唯一 YAML；更新自己已有条目时只改同一个文件，不手改生成的两个 README。
2. 目录会静态识别“注册 HTTP 路由”的插件；仅手写 Host/Origin 检查不足以豁免披露。当前实现采用上游列出的原生合规模式：`auth: 'required'` + `engines.dsh` 下界 `>=0.2.3`；由于用户实际从 npm 安装，修复必须先发布到 npm `latest`，再申请移除披露。“GitHub main 已修但 npm 仍旧”不足以移除。
3. 普通 CI 绿灯只是前提，维护者会核对实际安装源；若被 `held: author` 挂起，在评论中补齐说明或推送同一分支即可，不重开 PR。
4. 可选图标、截图仍未制作：仓库没有真实产品截图，不用示意图冒充。卡片暂回退作者头像。

### dsh-plugin.shop

依据上游[上传指南](https://github.com/losebird/dsh-plugin-market/blob/main/docs/SUBMIT.md)、[Registry 说明](https://github.com/losebird/dsh-plugin-market/blob/main/docs/REGISTRY.md) 与当前上传页逻辑：

1. 目录条目是 `registry/curated/<id>.json`；网站“上传插件”只生成 JSON 并打开 GitHub 新建文件页，不接收包文件，也不需要网站后端凭据。
2. 当前表单没有分类输入框；本目录 JSON 已定稿 `category: "agent"` 与 `source: "curated"`，适合直接 PR。`tags` 6 个，低于上限 8。
3. `spec` 用已发布的 npm 包名 `dsh-report-ledger`；替代方案是固定版本附件 `https://github.com/stone-brick/dsh-report-ledger/releases/download/v0.3.0/dsh-report-ledger-0.3.0.tgz`（二选一；tgz 时版本写 `v0.3.0`）。
4. 合并后按其文档，站点实时 overlay `registry/curated/`，数秒内可展示；`all.json` 由快速合并任务更新。自动采集不等同于 curated 收录，要进入人工上架目录仍走此 PR。
5. 发布新版本时更新 JSON 的 `version` 并续推同一 PR 分支；`version` 虽非校验必填项，应保持与实际发布一致。

## 提交前/更新检查

- [ ] 重查 npm 与 GitHub Release：条目 `version`、`spec`、长描述里的支持范围与已发布产物一致。
- [ ] 已发布到主安装源的是修复版；只改默认分支不能替代 npm 发布。
- [ ] awesome 条目只改自己的 YAML；不写回披露句，不手改生成 README。
- [ ] 店铺条目只改自己的 JSON；`id`、文件名、`repo`、`spec`、`package` 一致，版本号跟上。
- [ ] 两处文案保持同一事实口径，不宣称独立安全审计或夸大功能。

## 提交后验收

- [ ] 记录 PR 链接、提交日期、合并日期与来源提交，更新本文件“当前状态”。
- [ ] 在对应站点确认条目可见，描述不含已修复的准入披露，分类、版本、作者正确。
- [ ] 用明确版本在全新隔离 profile 从实际安装源安装，确认 `engines.dsh` 被宿主接受；网关拒绝匿名读取、认证后的界面仍可读账本。
- [ ] 发布不足 24 小时时，自测写明确版本，不以不带版本的解析结果判断该版本是否有问题。

## 本次修复验证（2026-12-22）

以下为当日验证记录；测试套数、断言数与通过项数会随代码和工具变化，只作历史记录，当前计数以命令输出为准。

- 两份材料的字段与格式断言通过（材料、准入文案、版本与本地链接共 12 项复核）；YAML 由项目的 `yaml` 依赖解析，JSON 为合法无 BOM UTF-8，目标路径与字段符合上游当前校验约束；更新后的店铺分支运行上游 `validate.mjs` 通过：`校验通过: 55 个 curated 条目`。
- 当时 `pnpm check` 退出码 0：23 套共 **1641/1641** 项通过（`pnpm test` 1352 项 + `pnpm test:tools` 289 项），其中新增两项回归：三条路由注册都必须显式 `required`；manifest 的 `engines.dsh` 必须排除忽略路由认证的宿主。typecheck 对照 DSH 0.3.0-rc.4。
- `pnpm build` 退出码 0，仅 `lib/index.js` 三处认证声明更新；`node scripts/release-boundary-check.ts` 32/32 项通过。
- 发布流程：标签 `v0.2.10` 触发的可信发布成功；npm `latest`、tarball 下载和 GitHub Release 附件均已回读核验；主分支 CI 与 Gitee 镜像成功。
- 隔离实机（DSH 0.3.0-rc.4，全新临时 `DSH_HOME`，从本地打出的 0.2.10 tarball 安装）：未认证直连 `timeline` / `report` / `worktrees` 全部返回宿主 `401 unauthorized` 且 `Cache-Control: no-store`；用启动 URL 的 token 登录后，带同一会话 cookie 的 `timeline?scope=all` 与 `worktrees` 返回 `200` 及插件 `{ok:true}` 信封，`report?id=R-0001` 到达 handler 后返回既定 `404 unknown-report`；有效 cookie 加 `Origin: http://evil.example` 返回 `403 forbidden`。下界依据宿主路由准入契约及上游指南；本机没有另装 0.2.3 稳定版复测，`dshReleases` 只列已实测的 0.3.0-rc.3 / rc.4。
- 更早 2026-12-18 的材料准备验证（30 条断言、当时 1639 项、0.2.9 隔离安装）保留在 git 历史；以上均为当时记录，当前测试计数以命令输出为准。

## 商城文案更新验证（2026-12-24）

- 定稿 YAML 由 `yaml` 解析：仅 `description.en`（单行、以句点结束、含冒号空格故使用单引号）与 `description.zh`（以句号结束）变化；键集合、分类与 URL 未变。
- 店铺 JSON 通过 12 项材料断言：合法无 BOM UTF-8，`version` 仍为 `0.2.10`，`id`、`type`、`repo`、`spec`、`tags`、`author` 未变；`description` 与 `longDescription` 已统一为长期协作可靠性主线，保留不能保证零错误、at-least-once 与单进程边界。
- 店铺 PR 分支（`0c2ba15`）运行上游 `node scripts/validate.mjs` 通过：`校验通过: 55 个 curated 条目`。远程工作流状态仍以 GitHub 为准，首次贡献者的 `action_required` 不是远程绿灯。
- awesome 更新 PR #26095 只替换本插件条目的两行描述；开 PR 时检查仍在进行，等待上游复核。仓库自身仅改文档，不改变 `0.2.10` 已发布产物。
