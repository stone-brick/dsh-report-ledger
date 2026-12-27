# 文档导航

本目录按用途分成四类：**现行入口**、**维护参考**、**评估档案**、**历史归档**。

**什么算契约**：现行行为由源码、可运行的行为测试与下列现行文档共同定义。修改行为时，一并更新实现、测试与现行文档。[历史归档](archive/README.md) 保存过去的设计、审计与验证原文，**不是现行契约，也不是长期禁令**——其中的旧禁令不应直接挡住演进；但真实的安全、兼容与审计边界并未被归档解除，改动前仍应检查现行实现和现行文档。

## 现行入口

| 文档 | 什么时候读 |
|---|---|
| [README.md](../README.md) | 安装、快速上手、产品定位、关键边界与限制摘要 |
| [设计](design.md) | 账本布局、读路径、投递幂等、修正与生命周期、退役交接、提示词协议；改核心行为前读 |
| [界面](ui.md) | 「汇报」时间线、右侧栏画布、数据通路、HTTP 守卫与信任假设 |
| [工作区](worktree.md) | git 检出隔离、占用锁、清理规则与安全边界（默认关闭） |
| [同伴](peers.md) | `peer_start` / `peer_wake`、继承、授权、名册与已知限制 |

## 维护参考

| 文档 | 什么时候读 |
|---|---|
| [开发、构建与验证](dev-build.md) | 构建、测试分层、当前兼容范围、安装到 profile、开发回路 |
| [开发者模式](dev-agents.md) | 检出内的 `dev_*` 工具、名册与归档（不随发布包） |
| [发布](publishing.md) | 维护者：产物清单、开发者模式边界、可信发布、CI 分工、Gitee 镜像 |
| [社区市场上架材料](marketplace/README.md) | 维护者：对外口径、投稿条目、提交与验收清单 |

## 评估档案

评估结果保留为**日期化证据**，不是现行功能的长期承诺，也不是长期发布门槛。

- [Agent Teams 适配与 occasional 评估协议](evaluation-agent-teams.md)：2026-12-27 的评估设计、判据与结果摘要；**本次评估记录，不是长期发布门槛**。
- [真实模型评估报告](../eval/reports/agent-teams-adaptation-evaluation.md)：本次结论、分类解读与限制。
- [formal 汇总](../eval/reports/formal.md)（[JSON](../eval/reports/formal.json)）、[pilot 汇总](../eval/reports/pilot.md)（[JSON](../eval/reports/pilot.json)）。原始运行证据在 `eval/runs/`，不提交进版本库。

## 历史归档

完整说明、迁移原因与归档清单见[历史归档索引](archive/README.md)。当前包含：

- [Super-agent 研究笔记](archive/super-agent-notes.md)：2026-11-16 对 `dsh-superagent-prototype` 的研究与取舍。
- [已知未修问题（2026-11 审计快照）](archive/known-issues-2026-11.md)：2026-11-06 审计确认并暂缓的问题；不是当前路线图。
- [工程约定（历史原文）](archive/pitfalls.md)：过去故障的症状、根因与修法。
- [画布设计、几何与实测（历史原文）](archive/ui-canvas.md)：卡片画布的演变、几何推导与浏览器实测。

`dev/archive/` 是另一套东西：它由 `dev_archive` 从账本报告蒸馏生成、索引会进入开发期提示词，不要与本目录混放或手工编辑。

## 维护约定

- 现行参考不抄录会随提交变化的测试套数/断言数；计数以 `pnpm test`、`pnpm test:tools` 等命令的实际输出为准。
- 历史归档只保留历史原文，不把其中的旧规则复活成现行禁令；新归档先在本目录的 [归档索引](archive/README.md) 登记。
- 评估结果与原始证据不被后续文档整理改写；如评估条件变化，应另开新的评估记录。
