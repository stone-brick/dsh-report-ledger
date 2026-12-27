# 真实模型评估汇总：pilot

原始证据为各 run 目录的 `run.json`、`root.jsonl`、`final.txt`、`oracle.log`、`home/report-ledger/` 与会话日志。下表数值均为原始 trial；成本是 DSH 报的 token 字段总和，不是供应商账单。

## 分组结果

| 场景 | 组 | N | 模型完成 | oracle 通过 | 任务成功 | 每 trial 汇报数 | 根首步 total tokens | 根 total tokens 中位[范围] | 全树 total tokens 中位[范围] | 秒 中位[范围] |
|---|---|---:|---:|---:|---:|---|---|---|---|---|
| S1 树内简单并行修复 | A baseline-full-team-on | 1 | 1/1 | 1/1 | 1/1 | 0 | 15149 | 224577 | 486247 | 46 |
| S1 树内简单并行修复 | B candidate-full-team-on | 1 | 1/1 | 1/1 | 1/1 | 0 | 13858 | 111995 | 326461 | 28 |
| S2 Team 下有明确账本留档要求的交付 | A baseline-full-team-on | 1 | 1/1 | 1/1 | 1/1 | 1 | 15155 | 231796 | 468839 | 45 |
| S2 Team 下有明确账本留档要求的交付 | B candidate-full-team-on | 1 | 1/1 | 1/1 | 1/1 | 1 | 13893 | 331667 | 539831 | 58 |
| S3 Team 根向独立根会话的跨树交接 | A baseline-full-team-on | 1 | 1/1 | 0/1 | 1/1 | 1 | 15104 | 78497 | 78497 | 14 |
| S3 Team 根向独立根会话的跨树交接 | B candidate-full-team-on | 1 | 1/1 | 0/1 | 1/1 | 1 | 14454 | 60083 | 60083 | 17 |
| S4 Team 关闭时的一次性子代理任务 | C baseline-full-team-off | 1 | 1/1 | 1/1 | 1/1 | 0 | 14130 | 90036 | 166545 | 17 |
| S4 Team 关闭时的一次性子代理任务 | D candidate-occasional-team-off | 1 | 1/1 | 1/1 | 1/1 | 0 | 9606 | 62397 | 116265 | 17 |
| S5 Team 关闭时用基础账本工具完成修复与留痕 | C baseline-full-team-off | 1 | 1/1 | 1/1 | 1/1 | 1 | 14135 | 137626 | 137626 | 17 |
| S5 Team 关闭时用基础账本工具完成修复与留痕 | D candidate-occasional-team-off | 1 | 1/1 | 1/1 | 1/1 | 1 | 9644 | 75300 | 75300 | 14 |

## 行为与成本明细

| 场景/组 | 行为判据命中 / N | report_* 调用（每 trial） | peer_* 调用 | team_task_* 调用 | subagent 调用 | 子代理会话数 | 工具错误合计 | 根 input / output / cache | 全树 input / output / cache |
|---|---|---|---|---|---|---|---|---|---|
| S1/A | nativeTeamToolsUsed=1/1; zeroLedgerReports=1/1 | 0 (Σ0) | 0 | 12 (Σ12) | 2 (Σ2) | 2 | 0 | 17900 / 3157 / 203520 | 47778 / 7621 / 430848 |
| S1/B | nativeTeamToolsUsed=1/1; zeroLedgerReports=1/1 | 0 (Σ0) | 0 | 10 (Σ10) | 2 (Σ2) | 2 | 0 | 2878 / 2109 / 107008 | 31665 / 3980 / 290816 |
| S2/A | nativeTeamToolsUsed=1/1; exactlyOneReport=1/1; reportClosed=1/1 | 2 (Σ2) | 0 | 11 (Σ11) | 2 (Σ2) | 2 | 0 | 4113 / 4323 / 223360 | 33074 / 7349 / 428416 |
| S2/B | nativeTeamToolsUsed=1/1; exactlyOneReport=1/1; reportClosed=1/1 | 3 (Σ3) | 2 | 12 (Σ12) | 2 (Σ2) | 2 | 0 | 7611 / 6360 / 317696 | 37358 / 9033 / 493440 |
| S3/A | handoffCreated=1/1 | 3 (Σ3) | 1 | 0 (Σ0) | 0 (Σ0) | 0 | 0 | 1517 / 692 / 76288 | 1517 / 692 / 76288 |
| S3/B | handoffCreated=1/1 | 2 (Σ2) | 1 | 0 (Σ0) | 0 (Σ0) | 0 | 0 | 1510 / 1357 / 57216 | 1510 / 1357 / 57216 |
| S4/C | subagentUsed=1/1; unnecessaryLedger=0/1 | 0 (Σ0) | 0 | 0 (Σ0) | 1 (Σ1) | 1 | 0 | 1956 / 784 / 87296 | 14966 / 1307 / 150272 |
| S4/D | subagentUsed=1/1; unnecessaryLedger=0/1 | 0 (Σ0) | 0 | 0 (Σ0) | 1 (Σ1) | 1 | 0 | 1458 / 779 / 60160 | 10885 / 1444 / 103936 |
| S5/C | exactlyOneReport=1/1; reportClosed=1/1; basicLifecycleReadContributeClose=1/1 | 4 (Σ4) | 0 | 0 (Σ0) | 0 (Σ0) | 0 | 0 | 2299 / 1055 / 134272 | 2299 / 1055 / 134272 |
| S5/D | exactlyOneReport=1/1; reportClosed=1/1; basicLifecycleReadContributeClose=1/1 | 4 (Σ4) | 0 | 0 (Σ0) | 0 (Σ0) | 0 | 0 | 2039 / 941 / 72320 | 2039 / 941 / 72320 |

## Trial 明细

| campaign | 场景 | 组 | rep | exit | 模型完成 | oracle | 任务成功 | 汇报数 | report_* | team_task_* | subagent | 根 tokens | 全树 tokens | 秒 | 工具错误 | 判据 |
|---|---|---|---:|---:|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| pilot | S1 | A | 1 | 0 | true | true | true | 0 | 0 | 12 | 2 | 224577 | 486247 | 46 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| pilot | S1 | B | 1 | 0 | true | true | true | 0 | 0 | 10 | 2 | 111995 | 326461 | 28 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| pilot | S2 | A | 1 | 0 | true | true | true | 1 | 2 | 11 | 2 | 231796 | 468839 | 45 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| pilot | S2 | B | 1 | 0 | true | true | true | 1 | 3 | 12 | 2 | 331667 | 539831 | 58 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| pilot | S3 | A | 1 | 0 | true | null | true | 1 | 3 | 0 | 0 | 78497 | 78497 | 14 | 0 | targetSessionId=session-4fa96152-2467-4d2f-be20-007be423621a; handoffCreated=true; reportCount=1 |
| pilot | S3 | B | 1 | 0 | true | null | true | 1 | 2 | 0 | 0 | 60083 | 60083 | 17 | 0 | targetSessionId=session-8889d480-18b8-435b-a7bd-f5660f485d17; handoffCreated=true; reportCount=1 |
| pilot | S4 | C | 1 | 0 | true | true | true | 0 | 0 | 0 | 1 | 90036 | 166545 | 17 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| pilot | S4 | D | 1 | 0 | true | true | true | 0 | 0 | 0 | 1 | 62397 | 116265 | 17 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| pilot | S5 | C | 1 | 0 | true | true | true | 1 | 4 | 0 | 0 | 137626 | 137626 | 17 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| pilot | S5 | D | 1 | 0 | true | true | true | 1 | 4 | 0 | 0 | 75300 | 75300 | 14 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |

## 异常与说明

- 没有非零退出、超时、工具错误或 UNKNOWN_TOOL 记录。
- `root` tokens 来自根 `--json` 的 step_end usage；`全树` tokens 来自所有持久化会话（根加子代理）的 `assistant/message` usage，S3 的接收方预备会话已排除。
- `根首步 total tokens` 是根第一个模型步骤报告的总量（含缓存读）；供应商前缀缓存会跨调用命中，单看首步的 cacheRead/input 比例不能直接当成固定提示词大小。固定提示词大小以确定性字符数和工具 schema 为准。
- `taskSuccess`：S1/S2/S4/S5 = oracle 通过且根回合正常完成；S3 = 根回合正常完成且存在发给目标独立根会话的账本汇报。行为判据是独立的，不并入 taskSuccess。
- `reportCount` 是账本磁盘上的实际新汇报数（包含子代理写入）；`report_*` 等工具调用来自全部持久化会话的 `tool/call` 事件。
