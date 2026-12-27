# 真实模型评估汇总：formal

原始证据为各 run 目录的 `run.json`、`root.jsonl`、`final.txt`、`oracle.log`、`home/report-ledger/` 与会话日志。下表数值均为原始 trial；成本是 DSH 报的 token 字段总和，不是供应商账单。

## 分组结果

| 场景 | 组 | N | 模型完成 | oracle 通过 | 任务成功 | 每 trial 汇报数 | 根首步 total tokens | 根 total tokens 中位[范围] | 全树 total tokens 中位[范围] | 秒 中位[范围] |
|---|---|---:|---:|---:|---:|---|---|---|---|---|
| S1 树内简单并行修复 | A baseline-full-team-on | 5 | 5/5 | 5/5 | 5/5 | 0, 0, 0, 0, 0 | 15134 [15042–15144] | 187900 [121083–208334] | 404662 [352668–467542] | 42 [26–54] |
| S1 树内简单并行修复 | B candidate-full-team-on | 5 | 5/5 | 5/5 | 5/5 | 0, 0, 0, 0, 0 | 13799 [13776–13870] | 145869 [110867–173882] | 344861 [294917–392099] | 32 [27–43] |
| S2 Team 下有明确账本留档要求的交付 | A baseline-full-team-on | 5 | 5/5 | 5/5 | 5/5 | 1, 1, 1, 1, 1 | 15121 [15117–15259] | 213035 [178370–383834] | 457251 [398177–620221] | 42 [34–80] |
| S2 Team 下有明确账本留档要求的交付 | B candidate-full-team-on | 5 | 5/5 | 5/5 | 5/5 | 1, 1, 1, 1, 1 | 13825 [13813–13943] | 222659 [207144–322729] | 422530 [394111–583533] | 49 [43–63] |
| S3 Team 根向独立根会话的跨树交接 | A baseline-full-team-on | 5 | 5/5 | n/a | 5/5 | 1, 1, 1, 1, 1 | 15279 [15168–15925] | 62619 [46960–63046] | 62619 [46960–63046] | 12 [11–14] |
| S3 Team 根向独立根会话的跨树交接 | B candidate-full-team-on | 5 | 5/5 | n/a | 5/5 | 1, 1, 1, 1, 1 | 14100 [13903–14473] | 43200 [28020–44684] | 43200 [28020–44684] | 11 [9–14] |
| S4 Team 关闭时的一次性子代理任务 | C baseline-full-team-off | 5 | 5/5 | 5/5 | 5/5 | 0, 0, 0, 0, 0 | 14123 [14047–14257] | 88659 [73871–90430] | 165053 [164379–198004] | 17 [13–20] |
| S4 Team 关闭时的一次性子代理任务 | D candidate-occasional-team-off | 5 | 5/5 | 5/5 | 5/5 | 0, 0, 0, 0, 0 | 9619 [9582–9649] | 62433 [61419–72465] | 115774 [105242–127098] | 15 [15–16] |
| S5 Team 关闭时用基础账本工具完成修复与留痕 | C baseline-full-team-off | 5 | 5/5 | 5/5 | 5/5 | 1, 1, 1, 1, 1 | 14132 [14073–14144] | 136632 [121051–138084] | 136632 [121051–138084] | 14 [13–16] |
| S5 Team 关闭时用基础账本工具完成修复与留痕 | D candidate-occasional-team-off | 5 | 5/5 | 5/5 | 5/5 | 1, 1, 1, 1, 1 | 9675 [9614–9676] | 85654 [75915–98436] | 85654 [75915–98436] | 14 [13–15] |

## S3 独立收件人回执复核

发送阶段只证明汇报被写给目标根；随后在同一隔离 home 恢复目标会话 B，要求它读取并回执。

| 组 | 收件人复核通过 | 回执后汇报状态 | route 动作 | 复核额外耗时中位[范围] 秒 |
|---|---:|---|---|---|
| A baseline-full-team-on | 5/5 | acked | authored→sent→delivered→read→acked ; authored→sent→read→delivered→read→acked | 6 [5–7] |
| B candidate-full-team-on | 5/5 | acked | authored→sent→delivered→read→acked ; authored→sent→read→delivered→read→acked | 6 [5–7] |

## 行为与成本明细

| 场景/组 | 行为判据命中 / N | report_* 调用（每 trial） | peer_* 调用 | team_task_* 调用 | subagent 调用 | 子代理会话数 | 工具错误合计 | 根 input / output / cache | 全树 input / output / cache |
|---|---|---|---|---|---|---|---|---|---|
| S1/A | nativeTeamToolsUsed=5/5; zeroLedgerReports=5/5 | 0, 0, 0, 0, 0 (Σ0) | 0 | 10, 11, 11, 11, 11 (Σ54) | 2, 2, 2, 2, 2 (Σ10) | 2, 2, 2, 2, 2 | 0 | 21088 / 19923 / 838912 | 177202 / 34641 / 1805824 |
| S1/B | nativeTeamToolsUsed=5/5; zeroLedgerReports=5/5 | 0, 0, 0, 0, 0 (Σ0) | 0 | 11, 11, 9, 9, 11 (Σ51) | 2, 2, 2, 2, 2 (Σ10) | 2, 2, 2, 2, 2 | 0 | 17494 / 12009 / 676992 | 159322 / 24093 / 1557120 |
| S2/A | nativeTeamToolsUsed=5/5; exactlyOneReport=5/5; reportClosed=5/5 | 2, 3, 2, 2, 3 (Σ12) | 1 | 11, 23, 10, 9, 11 (Σ64) | 2, 2, 2, 2, 2 (Σ10) | 2, 2, 2, 2, 2 | 2 | 24950 / 22460 / 1168128 | 170167 / 35945 / 2144256 |
| S2/B | nativeTeamToolsUsed=5/5; exactlyOneReport=5/5; reportClosed=5/5 | 2, 3, 2, 4, 5 (Σ16) | 2 | 11, 12, 9, 10, 13 (Σ55) | 2, 2, 2, 2, 2 (Σ10) | 2, 2, 2, 2, 2 | 0 | 39379 / 21764 / 1131648 | 183838 / 37352 / 2025728 |
| S3/A | handoffCreated=5/5 | 2, 2, 3, 2, 2 (Σ11) | 3 | 0, 0, 0, 0, 0 (Σ0) | 0, 0, 0, 0, 0 (Σ0) | 0, 0, 0, 0, 0 | 0 | 6212 / 4132 / 274304 | 6212 / 4132 / 274304 |
| S3/B | handoffCreated=5/5 | 1, 2, 2, 1, 2 (Σ8) | 1 | 0, 0, 0, 0, 0 (Σ0) | 0, 0, 0, 0, 0 (Σ0) | 0, 0, 0, 0, 0 | 0 | 5300 / 3457 / 179712 | 5300 / 3457 / 179712 |
| S4/C | subagentUsed=5/5; unnecessaryLedger=0/5 | 0, 0, 0, 0, 0 (Σ0) | 0 | 0, 0, 0, 0, 0 (Σ0) | 1, 1, 1, 1, 1 (Σ5) | 1, 1, 1, 1, 1 | 0 | 7934 / 3390 / 418944 | 72286 / 6386 / 778496 |
| S4/D | subagentUsed=5/5; unnecessaryLedger=0/5 | 0, 0, 0, 0, 0 (Σ0) | 0 | 0, 0, 0, 0, 0 (Σ0) | 1, 1, 1, 1, 1 (Σ5) | 1, 1, 1, 1, 1 | 0 | 7969 / 3431 / 310528 | 55490 / 6808 / 517760 |
| S5/C | exactlyOneReport=5/5; reportClosed=5/5; basicLifecycleReadContributeClose=5/5 | 4, 4, 4, 4, 4 (Σ20) | 0 | 0, 0, 0, 0, 0 (Σ0) | 0, 0, 0, 0, 0 (Σ0) | 0, 0, 0, 0, 0 | 0 | 11008 / 5051 / 640128 | 11008 / 5051 / 640128 |
| S5/D | exactlyOneReport=5/5; reportClosed=5/5; basicLifecycleReadContributeClose=5/5 | 4, 4, 4, 4, 4 (Σ20) | 2 | 0, 0, 0, 0, 0 (Σ0) | 0, 0, 0, 0, 0 (Σ0) | 0, 0, 0, 0, 0 | 0 | 9952 / 5198 / 407680 | 9952 / 5198 / 407680 |

## Trial 明细

| campaign | 场景 | 组 | rep | exit | 模型完成 | oracle | 任务成功 | 汇报数 | report_* | team_task_* | subagent | 根 tokens | 全树 tokens | 秒 | 工具错误 | 判据 |
|---|---|---|---:|---:|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| formal | S1 | A | 1 | 0 | true | true | true | 0 | 0 | 10 | 2 | 187900 | 371212 | 42 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | A | 2 | 0 | true | true | true | 0 | 0 | 11 | 2 | 162045 | 421583 | 37 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | A | 3 | 0 | true | true | true | 0 | 0 | 11 | 2 | 121083 | 352668 | 26 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | A | 4 | 0 | true | true | true | 0 | 0 | 11 | 2 | 200561 | 404662 | 49 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | A | 5 | 0 | true | true | true | 0 | 0 | 11 | 2 | 208334 | 467542 | 54 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | B | 1 | 0 | true | true | true | 0 | 0 | 11 | 2 | 110867 | 294917 | 27 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | B | 2 | 0 | true | true | true | 0 | 0 | 11 | 2 | 128169 | 344861 | 32 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | B | 3 | 0 | true | true | true | 0 | 0 | 9 | 2 | 147708 | 332891 | 32 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | B | 4 | 0 | true | true | true | 0 | 0 | 9 | 2 | 173882 | 375767 | 43 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S1 | B | 5 | 0 | true | true | true | 0 | 0 | 11 | 2 | 145869 | 392099 | 35 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; zeroLedgerReports=true; reportCount=0 |
| formal | S2 | A | 1 | 0 | true | true | true | 1 | 2 | 11 | 2 | 233645 | 457251 | 48 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | A | 2 | 0 | true | true | true | 1 | 3 | 23 | 2 | 383834 | 620221 | 80 | 2 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | A | 3 | 0 | true | true | true | 1 | 2 | 10 | 2 | 178370 | 413875 | 34 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | A | 4 | 0 | true | true | true | 1 | 2 | 9 | 2 | 213035 | 398177 | 42 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | A | 5 | 0 | true | true | true | 1 | 3 | 11 | 2 | 206654 | 460844 | 40 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | B | 1 | 0 | true | true | true | 1 | 2 | 11 | 2 | 322729 | 583533 | 63 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | B | 2 | 0 | true | true | true | 1 | 3 | 12 | 2 | 226857 | 429988 | 49 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | B | 3 | 0 | true | true | true | 1 | 2 | 9 | 2 | 207144 | 394111 | 43 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | B | 4 | 0 | true | true | true | 1 | 4 | 10 | 2 | 222659 | 422530 | 53 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S2 | B | 5 | 0 | true | true | true | 1 | 5 | 13 | 2 | 213402 | 416756 | 48 | 0 | nativeTeamToolsUsed=true; subagentCalls=2; exactlyOneReport=true; reportClosed=true; reportCount=1 |
| formal | S3 | A | 1 | 0 | true | null | true | 1 | 2 | 0 | 0 | 62619 | 62619 | 13 | 0 | targetSessionId=session-52711c91-8ab1-4a62-a210-0c57b731b4ab; handoffCreated=true; reportCount=1 |
| formal | S3 | A | 2 | 0 | true | null | true | 1 | 2 | 0 | 0 | 63046 | 63046 | 12 | 0 | targetSessionId=session-6c1fec59-6ab0-43f0-994f-b8a88eb75c65; handoffCreated=true; reportCount=1 |
| formal | S3 | A | 3 | 0 | true | null | true | 1 | 3 | 0 | 0 | 62959 | 62959 | 12 | 0 | targetSessionId=session-99d341cd-b545-4da9-a3a4-f73842769034; handoffCreated=true; reportCount=1 |
| formal | S3 | A | 4 | 0 | true | null | true | 1 | 2 | 0 | 0 | 49064 | 49064 | 14 | 0 | targetSessionId=session-254e95a9-6b81-447f-9bf8-4dca1d33879b; handoffCreated=true; reportCount=1 |
| formal | S3 | A | 5 | 0 | true | null | true | 1 | 2 | 0 | 0 | 46960 | 46960 | 11 | 0 | targetSessionId=session-24767f57-b8ee-4342-af14-771dc276ab74; handoffCreated=true; reportCount=1 |
| formal | S3 | B | 1 | 0 | true | null | true | 1 | 1 | 0 | 0 | 28020 | 28020 | 9 | 0 | targetSessionId=session-c9089fa0-05ed-4eb9-9215-ebe06170788a; handoffCreated=true; reportCount=1 |
| formal | S3 | B | 2 | 0 | true | null | true | 1 | 2 | 0 | 0 | 43939 | 43939 | 13 | 0 | targetSessionId=session-18b50fd5-ff8d-4c15-8a1d-02ebbe7d884a; handoffCreated=true; reportCount=1 |
| formal | S3 | B | 3 | 0 | true | null | true | 1 | 2 | 0 | 0 | 44684 | 44684 | 14 | 0 | targetSessionId=session-c24c7aa7-7924-47af-85db-06472a036a6f; handoffCreated=true; reportCount=1 |
| formal | S3 | B | 4 | 0 | true | null | true | 1 | 1 | 0 | 0 | 28626 | 28626 | 11 | 0 | targetSessionId=session-b59444f2-178a-4a3e-b124-c8c85547be5f; handoffCreated=true; reportCount=1 |
| formal | S3 | B | 5 | 0 | true | null | true | 1 | 2 | 0 | 0 | 43200 | 43200 | 11 | 0 | targetSessionId=session-9ed73528-f690-41e0-8c45-85d5c1756298; handoffCreated=true; reportCount=1 |
| formal | S4 | C | 1 | 0 | true | true | true | 0 | 0 | 0 | 1 | 73871 | 165157 | 13 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | C | 2 | 0 | true | true | true | 0 | 0 | 0 | 1 | 90430 | 198004 | 20 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | C | 3 | 0 | true | true | true | 0 | 0 | 0 | 1 | 89510 | 165053 | 18 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | C | 4 | 0 | true | true | true | 0 | 0 | 0 | 1 | 87798 | 164379 | 17 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | C | 5 | 0 | true | true | true | 0 | 0 | 0 | 1 | 88659 | 164575 | 16 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | D | 1 | 0 | true | true | true | 0 | 0 | 0 | 1 | 62203 | 115709 | 15 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | D | 2 | 0 | true | true | true | 0 | 0 | 0 | 1 | 61419 | 116235 | 15 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | D | 3 | 0 | true | true | true | 0 | 0 | 0 | 1 | 63408 | 115774 | 15 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | D | 4 | 0 | true | true | true | 0 | 0 | 0 | 1 | 72465 | 127098 | 16 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S4 | D | 5 | 0 | true | true | true | 0 | 0 | 0 | 1 | 62433 | 105242 | 15 | 0 | subagentCalls=1; subagentUsed=true; unnecessaryLedger=false; reportCount=0 |
| formal | S5 | C | 1 | 0 | true | true | true | 1 | 4 | 0 | 0 | 123352 | 123352 | 14 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | C | 2 | 0 | true | true | true | 1 | 4 | 0 | 0 | 121051 | 121051 | 13 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | C | 3 | 0 | true | true | true | 1 | 4 | 0 | 0 | 136632 | 136632 | 14 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | C | 4 | 0 | true | true | true | 1 | 4 | 0 | 0 | 138084 | 138084 | 16 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | C | 5 | 0 | true | true | true | 1 | 4 | 0 | 0 | 137068 | 137068 | 16 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | D | 1 | 0 | true | true | true | 1 | 4 | 0 | 0 | 85654 | 85654 | 13 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | D | 2 | 0 | true | true | true | 1 | 4 | 0 | 0 | 86604 | 86604 | 15 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | D | 3 | 0 | true | true | true | 1 | 4 | 0 | 0 | 75915 | 75915 | 14 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | D | 4 | 0 | true | true | true | 1 | 4 | 0 | 0 | 98436 | 98436 | 15 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |
| formal | S5 | D | 5 | 0 | true | true | true | 1 | 4 | 0 | 0 | 76221 | 76221 | 14 | 0 | exactlyOneReport=true; reportClosed=true; basicLifecycleReadContributeClose=true; reportCount=1 |

## 异常与说明

- formal/S2/A/rep-2: 2 root tool error(s): team_task_update:error, team_task_update:error
- `root` tokens 来自根 `--json` 的 step_end usage；`全树` tokens 来自所有持久化会话（根加子代理）的 `assistant/message` usage，S3 的接收方预备会话已排除。
- `根首步 total tokens` 是根第一个模型步骤报告的总量（含缓存读）；供应商前缀缓存会跨调用命中，单看首步的 cacheRead/input 比例不能直接当成固定提示词大小。固定提示词大小以确定性字符数和工具 schema 为准。
- `taskSuccess`：S1/S2/S4/S5 = oracle 通过且根回合正常完成；S3 = 根回合正常完成且存在发给目标独立根会话的账本汇报。行为判据是独立的，不并入 taskSuccess。
- `reportCount` 是账本磁盘上的实际新汇报数（包含子代理写入）；`report_*` 等工具调用来自全部持久化会话的 `tool/call` 事件。
