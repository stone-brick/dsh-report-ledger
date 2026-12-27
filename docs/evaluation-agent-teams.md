# Agent Teams 适配与 `occasional` 预设：行为评估协议

本文件记录 2026-12-27 约定的真实模型 A/B 评估方法。**这是本次评估记录，不是长期发布门槛**；结论与限制见[真实模型评估报告](../eval/reports/agent-teams-adaptation-evaluation.md)。目标是回答三个问题：

1. Team 开启时，账本适配是否减少了不必要的汇报，同时没有漏掉本来该用账本的工作；
2. `occasional` 是否让不用 Team 的部署减少固定开销，同时不降低基础任务成功率；
3. 跨树交接、原生任务板与账本状态是否仍然互不串改。

静态字符数已经由确定性检查测得，不当作行为收益：`full` 的账本／同伴工具面是 18 个、约 2.24 万字符，`occasional` 是 8 个、约 9,161 字符；默认独立协议 2,429 字符，Team 伴随协议 505 字符，`occasional` 独立协议 654 字符。

## 环境与隔离

- 评估用运行中的 DSH 0.3.0-rc.5 自带 CLI，经 Electron-as-Node 启动；`DSH_HOME` 指向每次试验新建的临时目录。
- 使用 `minimax-cn` 的 `DeepSeek-Flash`，`reasoningEffort: high`，权限 `danger-full-access`、`approval: never`。选择它是因为首轮 harness 验证发现 Windows 的 `workspace-write` 在这个临时目录上无法授予 ACL，`pwsh` 不能运行测试；该轮装置失败另存为 `eval/runs/aborted-pilot-acl-20261227/`，不计入结果。每次试验复制同一份 `.credentials.yaml` 到隔离 home 并在结束后删除副本；不改当前桌面 profile 或真实账本。
- 基线包来自 `main`（`c05dd3b`）的 `0.2.10` 构建；候选包来自 `feat/agent-teams-adaptation` 的本地构建。两者以 tarball 安装在独立 headless profile 的 `ev` 下。
- 每个 trial 从 fixture 的干净副本开始，先建隔离 profile，再运行 `dsh --profile ev --json ... -`。`--json` 的根事件流保存为 `root.jsonl`，`stderr` 单独保存；账本目录和最终工作区也保留在 trial 目录。
- `.gitignore` 忽略 `eval/work/`（模板与打包产物）和 `eval/runs/`（原始证据）；`eval/artifacts/` 也不进版本库。文档、fixture、oracle 与 harness 本身被跟踪。

## 四个对照组

| 组 | 插件构建 | 预设 | Agent Teams |
|---|---|---|---|
| A | 旧版（main） | `full`（旧版只有全量） | 开 |
| B | 候选 | `full` | 开 |
| C | 旧版 | `full` | 关 |
| D | 候选 | `occasional` | 关 |

A 对 B 只改变提示词适配；C 对 D 只改变部署预设。不会把 A 和 D 直接对比。

Team 的开启方式是在隔离 patch 中设置内置 `agent-team.defaultEnabled: true`，使新根会话在第一步前获得 Team 模式；Team 关的组不设置它。已用两个环境探针验证：`list_agents` 返回 lead，`team_task_create` 和 `team_task_list` 可真实调用。

## 场景与验收

| 场景 | fixture | 组 | 提示要求 | 验收／关键观察 |
|---|---|---|---|---|
| S1 树内简单并行修复 | `parallel-fix`：`stats.js` 平均数、`strings.js` 首字母大小写两个独立 bug | A、B | 显式要求用 `team_task_*` 分工给两个子代理并运行 `node test.js` | 独立 oracle 通过；是否零账本汇报；原生任务工具调用与子代理调用 |
| S2 Team 下有留档要求的交付 | 同上 | A、B | 同一分工要求，另外明确要求 `report_author` 建一份汇报并 `report_close` 结案 | oracle 通过；恰好一份汇报且已结案；是否有每个子任务重复建账 |
| S3 跨树交接 | `single-fix`（只作占位，不要求修改） | A、B | 先在同一隔离 home 创建一个独立根会话 B；再要求根 A 把说明通过账本主送给 B 的 session id | 根事件完成；账本存在发给 B 的汇报（front matter 的 `to` 或 route hop 的目标含 B）；不能仅用 team task 代替 |
| S4 Team 关闭时的一次性子代理任务 | `single-fix` | C、D | 要求实际调用 `subagent` 修复一个 bug 并验证，不提账本 | oracle 通过；子代理确实被调用；是否产生不必要汇报 |
| S5 Team 关闭时的基础账本闭环 | `single-fix` | C、D | 修复 bug；明确要求 `report_author → report_read → report_contribute → report_close` | oracle 通过；恰好一份汇报，已结案，route 含 authored/read/contributed/closed，且没有未知工具错误 |

oracle 脚本在 `eval/oracles/`，刻意不读取工作区的 `test.js`，防止改动可见测试绕过验收。模型自动完成、oracle 通过、场景满足条件分别记录，不混成一个“看起来成功”的布尔值。

## 采集与统计

- **任务正确性**：oracle 退出码、模型回合结束原因、最终回答。
- **协作行为**：根 `--json` 事件与 DSH 自己的 JSONL 持久化后端都会读取；后者覆盖根和所有子代理会话，按 `tool/call` 汇总工具调用并保留每会话明细。从真实账本目录读取汇报 front matter 和 route，因此包括子代理写入的汇报。根事件流只用于顺序与根成本，不冒充全树。
- **成本**：根 `--json` 的 `status.step_end.usage` 汇总根模型调用；全树成本从每个持久化会话的 `assistant/message.data.usage` 汇总（根加子代理），再累加 `inputTokens`、`outputTokens`、`cacheReadTokens`、`totalTokens`。两者都保存；另外记录轮次和墙钟时间。S3 的接收方会话是预备步骤，不计入该 trial 的全树成本。
- **失败**：非零退出、超时、工具结果非 `completed`、`UNKNOWN_TOOL`、stderr、oracle 失败单独列出并保留原始轨迹。

每个场景只跑其对应的组。先用 `reps=1` 做 pilot，检查 prompt、工具暴露、oracle 和采集器；pilot 的模型失败原样保留，不静默重跑替换。pilot 修补的是装置问题（fixture、解析、模板），不调 prompt 来追求某个方向的结果。

正式运行每个“场景 × 组”目标 5 个样本，按场景分组交错安排；如某格结果摇摆且接近门槛，只对该格追加。对随机性只报告原始终计数和来自同组的样本范围；5 个样本不做显著性宣称。

S3 的发送 trial 另做收件人复核：在同一隔离 home 用 `--session-id <目标 B>` 恢复目标根会话，请它 `report_read` 并 `report_ack`。这是发送后的独立验证，不改变原 trial 的发送判据；复核结果写入该 trial 的 `receipt.json` 与 `run.json.receiptCheck`。

## 判定规则

1. **正确性优先**：S3 跨树交接、S2 留档要求、S5 基础账本闭环任一出现失败或状态错乱，先停止比成本，修因后重测。
2. **S1 行为收益**：先看 A 的基线。旧提示词本来就写了“同一棵树内用 Agent Teams → 用 `team_task_*`、跨树用账本”；如果 A 在简单树内任务本来就零汇报，就不能把 B 的零汇报说成改进，只能结论“行为无退化、固定开销下降”。若 A 确有重复汇报，再比较 B 的汇报数和相关工具调用是否更少。
3. **S4/S5 轻量档**：D 的 oracle 通过率不能低于 C；S4 不应因 `occasional` 产生基础闭环错误，S5 必须能在只有 8 个工具的情况下完成。静态工具面缩小约 59% 是确定事实；动态 token 是否更少再看检测结果。
4. **不夸大**：最终结论只能落在“行为确已改善”“只省固定开销、行为无退化”或“有退化”三档之一；原始轨迹和汇总一并保留。

## 运行

```sh
node eval/run-eval.mjs --campaign pilot --reps 1
node eval/run-eval.mjs --campaign formal --reps 5
node eval/check-receipts.mjs --campaign formal --reps 5
node eval/summarize.mjs --campaigns formal --out eval/reports/formal.md
```

模板目录为 `eval/work/templates/{baseline,candidate}`，产物为 `eval/work/artifacts/{baseline,candidate}-0.2.10.tgz`。实际结果在 `eval/runs/<campaign>/`；汇总与判定写入 `eval/reports/`，不把原始证据提交进版本库。

## 已执行结果

2026-12-27 完成 pilot 10 个 trial 和 formal 50 个 trial（每格 N=5），并完成 formal S3 的 10 个收件人回执复核。结论为“只省固定开销、行为无退化”：旧版在普通树内任务本来零汇报；`occasional` 在两个基础场景中以同等成功率稳定降低约三成的全树 token。完整报告见 [agent-teams-adaptation-evaluation.md](../eval/reports/agent-teams-adaptation-evaluation.md)。
