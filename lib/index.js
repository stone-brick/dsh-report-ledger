import { Context } from "@deepseek-ai/cordis";
import { realpathNormalize } from "@deepseek-ai/dsh-workspace";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { appendFile, mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { execFile } from "node:child_process";
import { Buffer as Buffer$1 } from "node:buffer";
import { defineTool } from "@deepseek-ai/dsh-tools";
//#region src/report/deliver.ts
/**
* Delivery: getting a report digest into the right agent's context.
*
* The harness's own delegation seam only delivers between exact neighbours — a
* direct child or a direct parent that is currently resident — and it has no
* durable mailbox, so a message to an absent parent is refused rather than held.
* This module provides the missing half:
*
*  - **Any live agent is addressable.** It uses the `Agent`'s own
*    `steer`/`inject` entries, which take a message and no authority, rather than
*    the adjacency-checked delegation path. That is what makes a carbon copy to a
*    non-adjacent peer (or a sibling) possible at all.
*  - **An absent recipient is queued, not refused.** Nothing extra is stored for
*    that: a recipient is pending exactly when the transfer path records a
*    hand-off to it but no arrival. The audit trail *is* the mailbox, so it
*    survives a restart for free and cannot disagree with the history.
*  - **Wake policy is explicit.** An addressed report steers (an idle target
*    starts a turn), while a carbon copy injects context without waking anyone.
*
* @module dsh-report-ledger/report/deliver
*/
/**
* Every delivery message id starts with this prefix.
*
* The id is the ledger's half of at-most-once delivery: it is derived from the
* hand-off that caused it, so a retry after a crash names the same message the
* recipient may already hold. The prefix is what lets a later diagnostic pick
* these messages back out of a session history without re-deriving every id.
*/
const DELIVERY_ID_PREFIX = "report-ledger:";
/** Whether a message id names a digest this plugin delivered. */
function isDeliveryId(id) {
	return id.startsWith(DELIVERY_ID_PREFIX);
}
/**
* Build the message that carries a digest into a recipient's context.
*
* The text is intentionally compact: it is a transport notice, not the report.
* The body stays in the ledger and is opened on demand, which is what keeps a
* long-horizon collaboration affordable in context.
* @param front - the report digest.
* @param path - absolute path of the report document, offered as the on-demand body.
* @param mode - how this recipient received it.
* @param id - stable message id for this hand-off; random only when a caller that
* cannot name one still needs a message.
* @returns the outbound message.
*/
function renderDigest(front, path, mode, id = randomUUID()) {
	const audience = mode === "wakeup" ? "addressed to you" : "copied to you";
	const lines = [`[report ${front.report} — ${audience}] ${front.subject}`, `from=${front.from} status=${front.status} hops=${front.hops} reads=${front.reads} authors=${front.authors.length}`];
	if (front.to.length > 0) lines.push(`to=${front.to.join(",")}`);
	if (front.cc.length > 0) lines.push(`cc=${front.cc.join(",")}`);
	if (front.task !== void 0) lines.push(`task=${front.task}`);
	if (front.artifacts.length > 0) lines.push(`artifacts=${front.artifacts.join(", ")}`);
	lines.push(`body=${path}`);
	lines.push(`Read the body on demand; use report_list to see other reports and report_ack to close your loop.`);
	return {
		id,
		role: "user",
		content: [{
			type: "text",
			text: lines.join("\n")
		}],
		source: {
			kind: "plugin:report-ledger",
			form: "relay"
		}
	};
}
/**
* The stable message id of one hand-off to one target.
*
* Derived from the transfer path, not from wall-clock randomness: the last hop
* that addressed the target IS the hand-off, so its index is a name that every
* retry of the same obligation reproduces. A later send or transfer creates a
* new hand-off and therefore a new id — which is correct, because it carries new
* information for the recipient. The index is the hop's position in the path,
* which is append-only for the life of the report.
* @param report - report identifier.
* @param hops - the complete transfer path, oldest first.
* @param target - the recipient this hand-off is owed to.
* @returns the message id; ends in `:-1` only if the target was never addressed,
* which callers derive from {@link pendingTargets} and so never pass.
*/
function deliveryId(report, hops, target) {
	let handoff = -1;
	hops.forEach((hop, index) => {
		if (addressedBy(hop, target)) handoff = index;
	});
	return `${DELIVERY_ID_PREFIX}${report}:${handoff}`;
}
/** Whether one hop created the hand-off the target currently holds. */
function addressedBy(hop, target) {
	if (!hop.to.includes(target)) return false;
	return hop.action === "sent" || hop.action === "cc" || hop.action === "forwarded" || hop.action === "copied" || hop.action === "transferred";
}
/**
* Deliver one digest to every target.
*
* Transport only: this function never touches the ledger. The caller records the
* arrival hops, which keeps the audit trail's writer in one place and lets the
* same transport serve a first hand-off and a deferred one.
*
* **Idempotent when the host can answer.** Each delivery carries a stable id
* (see {@link deliveryId}); if the host reports the recipient already holds that
* id, the arrival is reported without steering again. That is what makes a crash
* between `steer` and the `delivered` hop harmless: the retry reconciles instead
* of duplicating.
* @param host - agent resolution, and the optional holds probe.
* @param front - the report digest.
* @param path - absolute path of the report document.
* @param targets - recipient session ids.
* @param mode - wake policy for this hand-off.
* @param ids - the stable message id per target, when the caller has the hop path.
* @returns one outcome per distinct target.
*/
async function deliver(host, front, path, targets, mode, ids = {}) {
	const outcomes = [];
	const seen = /* @__PURE__ */ new Set();
	for (const targetId of targets) {
		if (targetId === "" || seen.has(targetId)) continue;
		seen.add(targetId);
		const agent = host.getAgent(targetId);
		if (agent === void 0) {
			outcomes.push({
				targetId,
				status: "queued"
			});
			continue;
		}
		const id = ids[targetId] ?? randomUUID();
		if (host.holds !== void 0) {
			let held = false;
			try {
				held = await host.holds(targetId, id);
			} catch {
				held = false;
			}
			if (held) {
				outcomes.push({
					targetId,
					status: "delivered",
					recovered: true
				});
				continue;
			}
		}
		const message = renderDigest(front, path, mode, id);
		if (mode === "wakeup") agent.steer(message);
		else agent.inject(message);
		outcomes.push({
			targetId,
			status: "delivered"
		});
	}
	return outcomes;
}
/**
* Derive the set of recipients still owed a delivery.
*
* Pending is computed from the audit trail instead of a separate queue: every
* hop that addressed a target counts as a hand-off, every `delivered` hop counts
* as an arrival, and the difference is what remains. Deriving it this way means
* the mailbox is exactly as durable as the history, and a hand-edited ledger
* stays self-consistent.
* @param hops - the complete transfer path of one report.
* @returns session ids that were addressed but have no recorded arrival.
*/
function pendingTargets(hops) {
	const owed = /* @__PURE__ */ new Set();
	for (const hop of hops) {
		if (hop.action === "sent" || hop.action === "cc" || hop.action === "forwarded" || hop.action === "copied") for (const target of hop.to) owed.add(target);
		if (hop.action === "transferred") {
			if (hop.from !== void 0) owed.delete(hop.from);
			for (const target of hop.to) owed.add(target);
		}
		if (hop.action === "delivered") for (const target of hop.to) owed.delete(target);
	}
	return [...owed];
}
/**
* The wake policy of the hand-off a target is still owed.
*
* Decided per window, not by the last hop: if the target is owed even one
* **addressed** hand-off (`sent`/`forwarded`) that has not been answered by an
* arrival, the delivery must wake it. A later carbon copy must not downgrade
* that — the recipient would receive the digest but never run, which is
* indistinguishable from a dropped hand-off. Read the other way ("the latest
* addressing hop wins") a `sent` followed by a `cc` while the target is absent
* silently loses the wake, which is the same failure the mailbox exists to
* prevent. Arrivals close the window, so a `cc` after an answered send is quiet.
* @param hops - the report's complete transfer path, oldest first.
* @param target - the recipient that is pending.
* @returns `wakeup` when an unanswered addressed hand-off exists, else `quiet`.
*/
function pendingMode(hops, target) {
	let addressed = false;
	for (const [index, hop] of hops.entries()) {
		if (hop.action === "transferred") {
			if (hop.from === target) addressed = false;
			if (hop.to.includes(target)) {
				if (hop.from === void 0 ? true : pendingMode(hops.slice(0, index), hop.from) === "wakeup") addressed = true;
			}
			continue;
		}
		if (!hop.to.includes(target)) continue;
		if (hop.action === "delivered") addressed = false;
		else if (hop.action === "sent" || hop.action === "forwarded") addressed = true;
	}
	return addressed ? "wakeup" : "quiet";
}
//#endregion
//#region src/report/guidance.ts
/** Heading that opens the delegated-agent branch; also the marker tests assert on. */
const DELEGATED_HEADING = "## 你当前是被委派的代理";
/**
* The capability statement: what the ledger is, **when to reach for it**, and the
* deployment facts that change behaviour. Identical for every agent in one
* deployment.
*
* The opening block is the whole point of this file: a model chooses tools from
* the situation in front of it, so the ledger has to name the situation — and the
* native tool it competes with — before it names any capability. The tool index
* that follows is an index only; semantics live in the tool descriptions, which
* the model reads on every request and which cannot drift from the code.
*
* The working-tree paragraph is the only deployment-dependent part: a
* deployment with the feature off has no `report_lease` tool and no `worktree`
* parameter, so listing them unconditionally would advertise capabilities the
* deployment does not have. {@link protocolText} swaps that paragraph for the
* fact; everything else — including the stable prefix — stays byte-identical.
*/
const PROTOCOL_HEAD = [
	"本机已安装 dsh-report-ledger 插件（汇报账本）：在代理之间传递工作、结论与决策的持久、可追溯通道。",
	"",
	"## 什么时候用（先读这一节）",
	"",
	"1. 要把工作交给另一个会话，且这件事**跨轮**（对方要回执、要接手、要别人日后能查）→ 先 `report_author` 建账，再用 `subagent` / `peer_start` 派活；收件人 id 从 `peer_list` 取。**一次性拿个结果、不需要留痕 → 直接用 `subagent`，不必建账。**",
	"2. 怀疑另一个会话在同一仓库 / 端口 / 文件上做事 → 先 `report_list` 查（按 `task` 或 `worktree` 过滤）；已有相关汇报就 `report_contribute` 接上，没有就在动手前 `report_author` 留一条交接说明。",
	"3. 收到 `[report R-xxxx — addressed to you]` → 先 `report_read` 读正文，不要只看缩略就动手；之后的回执、追加与结案按约定 3、4 走。",
	"4. 会话或网络中断后继续 → 按约定 6 先对账，不要从头重做。",
	"5. 同一 subagent 树内拆分、认领、跟踪子任务 → 根会话启用 Agent Teams 后，用官方 `team_task_*`；跨会话/跨树的交接、回执与审计仍用本账本。",
	"",
	"其余工具的适用场景写在**各自工具描述的第一句**，命令语义以描述为准；这一节只回答「此刻该不该进账本」。",
	"",
	"结构：front matter 是缩略（主题、收发、抄送、共写者、跳数），进入上下文很便宜；正文留在账本里按需读取。",
	"账本落盘在 $DSH_HOME/report-ledger/，跨会话与项目长期可追溯。",
	"",
	"工具索引（只给一句话，细节见工具描述）：`report_author` 开汇报 · `report_contribute` 追加一节 · `report_send` 主送并唤醒 · `report_cc` 抄送不唤醒 · `report_forward` 转呈 / 复制 · `report_read` 读正文与传递路径 · `report_list` 列缩略 / 线程 / 等回答 · `report_check` 只读自检 · `report_ack` 回执 · `report_attention` 提一个在等的问题 · `report_amend` 修正 · `report_close` 结案 · `report_release` / `report_lease` 交还 / 认领检出 · `report_transfer` 转移未送达的欠账 · `report_handover` 退役 / 接管 · `peer_list` 看谁在场 · `peer_start` 开同伴 · `peer_wake` 叫回同伴。"
].join("\n");
/** What the protocol says about working trees when the deployment has them. */
const WORKTREE_ENABLED = [
	"工作区（若本部署启用）：peer_start / report_author 加 worktree:true，会为该汇报分配一个**独立的 git 检出**，分支名形如 dsh/R-0007-<主题>。",
	"独立的只有**工作目录与索引**；config、hooks、对象库、以及机器上一切检出之外的东西都是**共享**的——装一个 hook 或改一项配置，会影响所有检出里每一次提交。",
	"一个分支同一时刻只能被一个检出占用，所以它同时也是一把锁：认领已有检出用 report_lease，交还用 report_release，结案会自动交还。被占用时会明确告诉你占用者是谁。"
].join("\n");
/** What it says instead on a deployment that offers no working trees. */
const WORKTREE_DISABLED = "本部署未启用工作区：`report_lease` 不存在；`report_release` 仍在，但这里没有检出可交还，调用它只会得到这条部署事实。`peer_start` / `report_author` / `report_close` 也都没有 `worktree` 参数——不要照上面的条目去调它们。";
/**
* The behavior conventions, identical in both variants.
*
* These are kept out of the decision block on purpose: they are not situations to
* detect but facts that hold whenever the ledger is used at all. Convention
* numbers 3, 4 and 6 are cross-referenced by the decision block above, so
* renumbering them means editing both places.
*/
const PROTOCOL_RULES = [
	"六条行为约定：",
	"1. 收件方不在线不是错误。投递由账本持有，等该会话重新驻留时自动送达；不要因为对方此刻不在就放弃交接、或改为自己扛下。但**它不会自己回来**：只有开启它的会话能用 peer_wake（且仅当账本还欠它投递），其余情况要靠人或宿主把它恢复。所以派活时把任务切到一轮能交付，或者准备接手（report_transfer / report_handover）。",
	"2. 传递路径（含每一份抄送与副本）由账本自动记录，不需要你手工维护——但每一步都必须经工具完成，绕过工具的口信不会进入路径。",
	"3. **一份汇报不断累积 contribution 就是你们之间的对话线程。** 多轮交流不必另开通道：把每一轮追加进同一份汇报，共写者与传递路径都会自动记录，日后可完整回放。判定式：同一阶段的来回讨论 → 追加 contribution；跨阶段的里程碑 → 新报告 + parent 挂回。粒度：每完成一个可验收项写一条，别攒到最后。",
	"4. 回执（report_ack）与结案（report_close）是两件事：回执表示\"我收到了\"，结案表示\"这件事结束了\"。别用回执代替结案，也别把还在推进的汇报关掉——真关了也安全，任何后续活动（贡献／主送／抄送／转呈／修正）都会自动重开并记录。结案只有发起者或共写者能做，被拒绝时会点名该找谁。结案时在 note 里交代做到了哪、怎么验证、剩什么；一条进展都没写就结案的，写明为什么——这种结案会被直接拒绝，没有 note 就关不掉。",
	"5. **写错了就用 report_amend 修正，不要重开一份新汇报**——重开会丢掉原有的传递路径与收件人。只有发起者或共写者能改，被拒绝时会点名该找谁。正文默认**追加**一段更正，明确要求（replace_body:true）才会整段替换，两种都会在传递路径里留下记录。改错别怕留痕：修正会被记成一跳，附上改前改后的值，这正是账本该有的样子。注意：只改摘要字段（标题／任务标签／产物）也算一次修正，已结案的汇报会被重新打开——status 回到 open，路径上多一条 reopened，所以改完要重新结案。",
	"6. **会话或网络中断后，先对账再继续，不要从头重做。** 用 report_list / peer_list 找到最后落下的跳、谁已交付、谁还在线；把汇报正文、任务标签与传递路径当作检查点。断点若在写操作中间，先读回半完成状态再决定重试或回滚；重试投递或创建前，先确认它是否已经落地。"
].join("\n");
[
	PROTOCOL_HEAD,
	WORKTREE_ENABLED,
	PROTOCOL_RULES
].join("\n\n");
/**
* The ledger's role when native Agent Teams owns task coordination.
*
* This intentionally does not repeat the full standalone protocol. The native
* `team:policy` already tells every member how the board works; the ledger only
* has to say what it is still for, and which of its own rules survive there.
*/
const TEAM_PROTOCOL = [
	"## Agent Teams 已开启：账本只做补充",
	"",
	"同一棵 subagent 树内的任务拆分、认领、依赖和完成，用原生 `team_task_*`、`send_message` 与成员完成通知；不要把普通子任务改写成账本汇报，也不要维护第二份任务状态。原生任务板不会主动唤醒成员；需要谁行动就用 `send_message`。",
	"",
	"账本只用于原生任务板和会话日志之外仍需保留的事：跨树或独立会话的交接、需要签收的交付、重要决策、长期可回查的记录，以及明确要求汇报的工作。需要时用 `report_author` 建账、用 `report_send` 交付；收到 `[report R-xxxx — addressed to you]` 摘要先 `report_read` 正文，再按需 `report_ack`、`report_contribute` 或 `report_close`。",
	"",
	"两边状态独立：原生任务 completed 不等于账本结案，账本结案也不改变原生任务。只有发起者或共写者能结案，结案时在 note 说明完成了什么；其他汇报规则仍按各自工具描述执行。收件方不在线不是错误，投递会留在账本。"
].join("\n");
/** The ledger's own worktree rules remain in force only when that feature is on. */
const TEAM_WORKTREE = "账本的 git 工作区不随 Agent Teams 自动分配：仍由 `report_author(worktree:true)` 为一份汇报申请独立检出，用 `report_lease` / `report_release` 认领和交还。Team 成员共享工作目录；独立的只有该汇报检出的工作目录与索引，config、hooks 和对象库仍共享。";
/**
* The compact standalone protocol for deployments that rarely need more than
* one agent. It names only tools registered by `occasional`.
*/
const OCCASIONAL_PROTOCOL = [
	"本机已安装 dsh-report-ledger（轻量预设）：为需要跨轮或跨会话留痕的工作提供基础汇报工具。",
	"",
	"## 什么时候用",
	"",
	"1. 只要一次性结果、不需要以后回查 → 直接用原生 `subagent`，不建账。",
	"2. 工作跨轮，或需要对方回执、接手、留痕 → 先用 `peer_list` 找到收件人的 session id，再用 `report_author` 建一份汇报；收到摘要的收件方先 `report_read` 正文，不要只看摘要。",
	"3. 怀疑另一个会话在同一仓库、端口或文件上做事 → 用 `report_list` 查相关汇报；有就用 `report_read` / `report_contribute` 接上，没有就在动手前建账说明。",
	"4. 会话或网络中断后继续 → 先 `report_list` / `report_read` 对账，不要从头重做。",
	"",
	"基本闭环：`report_author` 开账 → `report_read` → `report_ack` 表示收到（事情仍在推进）→ `report_contribute` 追加进展 → 发起者或共写者用 `report_close` 结案（在 note 说明完成了什么、如何验证、还剩什么）。回执不是结案；需要把已有汇报交给另一会话时用 `report_send`。收件方不在线不是错误，投递由账本持有；不要反复重试。",
	"",
	"本预设只提供上述基础汇报工具，不提供同伴创建、工作区租约、移交或其他高级管理操作；不要假设它们存在。"
].join("\n");
/** Shared partnership contract while native Agent Teams owns the task board. */
const TEAM_PARTNERSHIP = [
	"## 你与其他代理的关系",
	"",
	"原生 Agent Teams 已在这棵树开启：任务归属与进展用原生任务板，普通协作消息用 `send_message`。账本不是第二块任务板，只在需要跨树交接、对外签收或长期回查时使用。",
	"",
	"- 收到 `[report R-xxxx — addressed to you]` 是持久交接：先 `report_read`，再按需回执、追加或结案。",
	"- 原生任务完成不等于汇报结案；汇报结案也不会改变任务板。"
].join("\n");
/** Shared partnership contract for the compact standalone deployment. */
const OCCASIONAL_PARTNERSHIP = [
	"## 你与其他代理的关系",
	"",
	"交接用汇报，不要只用口信：汇报留在账本里，可回读、可审计。其他代理的会话可能在你结束本轮后继续存在。收到汇报先读；按需回执、追加或结案。",
	"本部署是轻量预设，只提供基础汇报工具：它负责跨轮留痕，不负责调度成员或维护任务板。一次性结果直接返回即可。"
].join("\n");
/**
* The protocol for one deployment.
*
* The text depends only on stable facts: the worktree setting, the deployment
* footprint, and whether the agent's tree has Team mode on. It contains no
* task counts or other turn-varying state, so every agent in the same mode
* sees the same bytes and the section remains cache-friendly.
* @param worktreeEnabled - whether this deployment offers git checkouts.
* @param mode - footprint and live Agent Teams selection for this assembly.
* @returns the section text.
*/
function protocolText(worktreeEnabled, mode = {}) {
	const footprint = mode.footprint ?? "full";
	if (mode.teams === true) {
		const parts = [TEAM_PROTOCOL];
		if (worktreeEnabled && footprint === "full") parts.push(TEAM_WORKTREE);
		return parts.join("\n\n");
	}
	if (footprint === "occasional") return OCCASIONAL_PROTOCOL;
	return [
		PROTOCOL_HEAD,
		worktreeEnabled ? WORKTREE_ENABLED : WORKTREE_DISABLED,
		PROTOCOL_RULES
	].join("\n\n");
}
/**
* Describe one assembly's reader.
*
* @param context - the assembly context; `agent` is absent on diagnostics.
* @returns `'delegated'` for a subagent child, `'root'` otherwise.
*/
function roleOf(context) {
	const agent = context.agent;
	if (agent === void 0) return "root";
	const header = agent.session?.header;
	if (header === void 0) return "root";
	if (header.origin === "subagent") return "delegated";
	return (header.delegationDepth ?? 0) > 0 ? "delegated" : "root";
}
/**
* The session this agent reports to, when it is a delegated child.
* @param context - the assembly context.
* @returns the parent session id, or `undefined`.
*/
function parentOf(context) {
	if (roleOf(context) !== "delegated") return void 0;
	const parent = context.agent?.session?.header?.parentSession;
	return typeof parent === "string" && parent !== "" ? parent : void 0;
}
/** The part of the contract that does not depend on the reader's role. */
const PARTNERSHIP_COMMON = [
	"## 你与其他代理的关系",
	"",
	"其他代理不是「做完一项任务就可以终止的工具」，而是长期相处的同伴：他们各有持久会话，会记住你交给他们的事，也值得你把上下文交接清楚。",
	"",
	"- 交接用汇报，不要只用一句口信。口信读完即忘；汇报留在账本里，日后可追溯、可抄送、可转呈。",
	"- 派出任务后默认对方会继续存在。一次任务的结束（settlement）是这段关系的逗号而不是句号——你随时可以再派活、追问，或把新结论同步给它。",
	"- 收到汇报就回执（report_ack）。发送方无法从「对方在忙」推断出「对方已知情」，回执是唯一确定的闭环信号。",
	"- 需要让人知情但不必打扰时用 report_cc：它进入对方上下文但不唤醒对方。同伴之间不必只有上下级通信，兄弟代理之间也可以互相抄送。",
	"- 向上说明、向下派发、或把一份汇报转给另一条线时，用 report_send / report_forward，不要重写一份新汇报而丢掉原有的传递路径。",
	"- 工作区那两个工具是**部署相关**的：本部署若没有启用 git 检出支持，`report_lease` 根本不存在，`report_release` 也没有对象可交还——不要把它当成坏掉的工具去反复重试。",
	"- 不必猜谁在场：peer_list 会告诉你有哪些代理、各自与你的关系、以及谁此刻在线。要找一个能长期共事的伙伴（而不是一次性的下属），用 peer_start 开启一个独立会话——它有自己的生命周期，会比你活得更久。"
].join("\n");
/** The branch only a delegated agent needs to read. */
function delegatedBranch(parent) {
	const parentLine = parent === void 0 ? "- 你可以把汇报主送（report_send）给你的父代理；父会话 id 见你的运行上下文。" : `- 你的父会话 id 是 ${parent}，可以直接 report_send 到它。`;
	return [
		DELEGATED_HEADING,
		"",
		"- 你的会话是持久的，不是一次性的函数调用。完成任务后你仍会存在并接受后续消息，所以要把状态与结论留在汇报里，而不是留在即将消失的上下文里。",
		"- 主动汇报，不要默默结束。出现以下任一情况就向上汇报：任务有结论；遇到阻塞或权限不足；发现范围外但你判断重要的风险；需要多份工作汇合。",
		parentLine,
		"  若父代理此刻不在线，投递会被账本持有，等它回来自动送达——不必因此放弃汇报，也不必反复重试。",
		"- 你的权限范围在启动时已固定，无法在会话内自行放宽。需要越界时不要反复重试同一操作，把限制写进汇报交给上级处理。"
	].join("\n");
}
/** A native Team member does not duplicate ordinary subtasks into the ledger. */
function teamDelegatedBranch(parent) {
	const ledgerLine = parent === void 0 ? "- 任务明确要求账本留痕时，可以把结论写进已有汇报或新建汇报；父会话 id 见你的运行上下文。" : `- 任务明确要求账本留痕时，可以把结论写进已有汇报，或用 report_send 主送给父会话 ${parent}。`;
	return [
		DELEGATED_HEADING,
		"",
		"- 你是原生团队树内的成员：用 team_task_* 认领和完成任务，结果按原生完成通知返回即可，不要为普通子任务主动建账。",
		ledgerLine,
		"- 收到发给你的汇报摘要时，先 report_read，再按汇报的约定处理。"
	].join("\n");
}
/** The occasional fallback keeps the parent address for genuine ledger hand-offs. */
function occasionalDelegatedBranch(parent) {
	const parentLine = parent === void 0 ? "- 需要给父会话留下账本记录时，父会话 id 见你的运行上下文。" : `- 需要给父会话留下账本记录时，用 report_send 主送到 ${parent}。`;
	return [
		DELEGATED_HEADING,
		"",
		"- 你的会话可继续接受后续消息。普通任务按原生子代理机制返回结果即可；只有结果需要跨轮留存、明确要求汇报，或遇到阻塞与风险时，才用汇报留痕。",
		parentLine
	].join("\n");
}
/**
* Build the partnership section text for one assembly.
* @param context - the assembly context.
* @param mode - footprint and live Agent Teams selection for this assembly.
* @returns the section text: the shared contract, plus the delegated-agent branch when it applies.
*/
function partnershipText(context, mode = {}) {
	const footprint = mode.footprint ?? "full";
	const delegated = roleOf(context) !== "root";
	if (mode.teams === true) return delegated ? `${TEAM_PARTNERSHIP}\n\n${teamDelegatedBranch(parentOf(context))}` : TEAM_PARTNERSHIP;
	if (footprint === "occasional") return delegated ? `${OCCASIONAL_PARTNERSHIP}\n\n${occasionalDelegatedBranch(parentOf(context))}` : OCCASIONAL_PARTNERSHIP;
	if (!delegated) return PARTNERSHIP_COMMON;
	return `${PARTNERSHIP_COMMON}\n\n${delegatedBranch(parentOf(context))}`;
}
//#endregion
//#region src/report/footprint.ts
/**
* The only model tools registered by `occasional`.
*
* These cover the complete basic hand-off loop: author a report, read it,
* append to it, acknowledge it, send it to another session, find the report or
* its recipient again, and close it. `peer_list` is read-only discovery; peer
* creation and wake-up stay in `full`. Advanced lifecycle tools stay in `full`
* too; the on-disk ledger and the browser views are unchanged by this selection.
*/
const OCCASIONAL_TOOLS = [
	"report_author",
	"report_contribute",
	"report_send",
	"report_read",
	"report_list",
	"report_ack",
	"report_close",
	"peer_list"
];
/**
* Validate the configured footprint and any combination that cannot be honoured.
* @param value - the plugin row's `footprint` value.
* @param worktreeEnabled - whether the ledger's git checkout feature is on.
* @returns the resolved footprint (`full` when omitted).
* @throws when the value is unknown, or `occasional` is combined with worktrees.
*/
function resolveFootprint(value, worktreeEnabled = false) {
	if (value === void 0) return "full";
	if (value !== "full" && value !== "occasional") throw new Error("report-ledger: footprint must be \"full\" or \"occasional\"");
	if (value === "occasional" && worktreeEnabled) throw new Error("report-ledger: footprint \"occasional\" does not provide the worktree tools; set footprint: full or turn off worktree.enabled");
	return value;
}
//#endregion
//#region src/report/types.ts
/**
* The report model.
*
* A report is the plugin's first-class interaction primitive between agents. It
* is deliberately two-layered:
*
*  - the FRONT MATTER is the digest — a bounded flat mapping that can enter a
*    model context, an index, or a timeline card without dragging the body in;
*  - the BODY is the detail, stored out of context and read on demand.
*
* The transfer path is a third, append-only stream (see {@link RouteHop}): every
* hop — authoring, contribution, send, delivery, CC, forwarding, copying, read,
* acknowledgement — is recorded with its actor and time, so the complete route
* including every copy survives independently of the report text.
*
* @module dsh-report-ledger/report/types
*/
/**
* Every report status, as both the runtime list and the source of
* {@link ReportStatus}.
*
* A union type and a validator array are two spellings of one fact, and two
* spellings drift. The parser falls back to `open` for anything it does not
* recognize, so a status that existed in the type but not in the array would
* quietly rewrite itself on the next read.
*/
const REPORT_STATUSES = [
	"open",
	"acked",
	"closed"
];
/**
* One recorded hop in a report's transfer path.
*
* `authored` and `contributed` establish co-authorship; `sent`/`delivered` are
* the addressed hand-off and its arrival; `cc` is a quiet copy; `forwarded` and
* `copied` are onward transfer and duplication; `read`/`acked` close the loop for
* one reader; `leased`/`released` bracket a claim on a working tree, and
* `reclaimed` records that the ledger cleared a checkout away because the owner
* asked for it at closing time;
* `amended` records a correction to the digest or the body; `closed` concludes
* the matter, and `reopened` records that fresh activity brought it back to life;
* `transferred` moves one unpaid hand-off from the session that owed it to
* another, without ever claiming it was delivered.
*
* Declared as a value and derived into a type on purpose. The parser validates
* each record against this list and **drops** one it does not recognize, so a
* union that named an action this array omitted would lose those hops from the
* audit trail without a word — the single failure a ledger must not have.
* Deriving the type from the value makes that drift impossible rather than
* merely unlikely; it happened once already, when `leased` and `released`
* reached the union before the array.
*/
const HOP_ACTIONS = [
	"authored",
	"contributed",
	"sent",
	"delivered",
	"cc",
	"forwarded",
	"copied",
	"read",
	"acked",
	"attention",
	"leased",
	"released",
	"reclaimed",
	"amended",
	"closed",
	"reopened",
	"transferred"
];
//#endregion
//#region src/report/frontmatter.ts
/**
* The report file codec: YAML front matter plus a Markdown body.
*
* The format deliberately mirrors what this harness already uses for its own
* documents (skills, package READMEs): an opening `---` line, a flat YAML
* mapping, a closing `---` line, then free text. The parser below is a
* reimplementation of the shipped skills parser
* (`@deepseek-ai/dsh-skill-filesystem`, whose `parseFrontmatter` is module
* private and not re-exported), tuned for the report schema: it tolerates a
* hand-edited ledger by normalizing whatever it finds instead of throwing, so a
* human can correct a report file without breaking the ledger.
*
* @module dsh-report-ledger/report/frontmatter
*/
/** The front-matter fence. */
const FENCE = "---";
/**
* Normalize a document's BOM and line endings before any line-oriented parse.
*
* A Windows editor saves CRLF by default, and the YAML parser refuses a document
* whose last front-matter line is terminated by a lone `\r` — which is exactly
* what the block looks like once it has been joined back together. Getting this
* wrong made a hand-edited report invisible rather than merely misformatted.
* @param raw - the file text.
* @returns the same text with a leading BOM removed and every CRLF/CR read as a newline.
*/
function normalizeDocument(raw) {
	return (raw.charCodeAt(0) === 65279 ? raw.slice(1) : raw).replace(/\r\n?/g, "\n");
}
/**
* Offset just past a document's closing fence line.
*
* The opening fence must be the very first line, so an indented `---` inside a
* body can never be mistaken for metadata.
*
* `atEnd` says whether `text` is the whole document or only a prefix of it, and
* it decides exactly one case: a fence on the final line with no terminating
* newline. In a whole document that is a complete (if unusual) block a hand edit
* may well produce. In a prefix it is indistinguishable from a cut in the middle
* of a longer line, so a prefix reader must call it unterminated rather than
* truncate a document at a guess — the caller then falls back to a full read.
* @param text - a normalized document or prefix of one.
* @param atEnd - whether `text` is known to be the whole document.
* @returns the offset, or `undefined` when no complete block is present.
*/
function frontMatterEnd(text, atEnd) {
	if (!text.startsWith(`${FENCE}\n`)) return void 0;
	let from = 4;
	for (;;) {
		const next = text.indexOf("\n", from);
		if (next < 0) return atEnd && text.slice(from) === FENCE ? text.length : void 0;
		if (text.slice(from, next) === FENCE) return next + 1;
		from = next + 1;
	}
}
/**
* Whether a document — or a bounded prefix of one — carries a front-matter block.
*
* This is what lets the listing read a digest without reading the body: the
* caller reads a head of the file, asks this question, and parses only when the
* answer is yes. A prefix whose block is not yet complete is not damage, it is a
* budget that was too small, and the caller's fallback is a full read.
* @param raw - the whole document, or a prefix containing at least its front matter.
* @param complete - whether `raw` is the whole document rather than a prefix.
* @returns true when a complete front-matter block is present.
*/
function hasFrontMatter(raw, complete) {
	return frontMatterEnd(normalizeDocument(raw), complete) !== void 0;
}
/**
* Split a document into its YAML front matter and body.
*
* A BOM and CRLF line endings are tolerated (see {@link normalizeDocument}).
* @param raw - the file text.
* @returns the parsed mapping, the body, and the body's first line, or `undefined` when there is no front matter.
*/
function splitFrontMatter(raw) {
	const text = normalizeDocument(raw);
	const end = frontMatterEnd(text, true);
	if (end === void 0) return void 0;
	const lines = text.slice(0, end).split("\n");
	if (lines[lines.length - 1] === "") lines.pop();
	const close = lines.length - 1;
	const yamlText = lines.slice(1, close).join("\n");
	let parsed;
	try {
		parsed = parse(yamlText, { uniqueKeys: false });
	} catch {
		return;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return void 0;
	const rest = text.slice(end);
	const bodyLines = rest === "" ? [] : rest.split("\n");
	let lead = 0;
	while (lead < bodyLines.length && (bodyLines[lead] ?? "").trim() === "") lead++;
	return {
		data: parsed,
		body: bodyLines.join("\n").replace(/^\n/, ""),
		bodyLine: close + 2 + lead
	};
}
/** Read a string field, tolerating numbers and quoteless scalars. */
function str$2(value) {
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed === "" ? void 0 : trimmed;
	}
	if (typeof value === "number" || typeof value === "boolean") return String(value);
}
/** Read a plain list of strings from a scalar or sequence. */
function strList(value) {
	if (value === void 0 || value === null) return [];
	const source = Array.isArray(value) ? value : [value];
	const out = [];
	for (const item of source) {
		const text = str$2(item);
		if (text !== void 0 && !out.includes(text)) out.push(text);
	}
	return out;
}
/** Read a finite number, or `undefined`. */
function num(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
}
/** Read a timestamp, defaulting when absent or invalid. */
function time(value, fallback) {
	const parsed = num(value);
	return parsed === void 0 || parsed < 0 ? fallback : parsed;
}
/**
* Read a working-tree binding, tolerating the hand-edited short form.
*
* A human who wants to point a report at a checkout should be able to write
* `worktree: /path/to/tree` and have it mean what it looks like, so a bare
* scalar is normalized to a path-only binding. A mapping with no usable path is
* dropped whole rather than half-read: a binding with a branch but no path would
* claim a branch the ledger cannot locate, which is worse than no binding.
* @param value - the raw front-matter value.
* @returns the binding, or `undefined` when there is no usable path.
*/
function toWorktree(value) {
	if (value === void 0 || value === null) return void 0;
	const record = typeof value === "object" && !Array.isArray(value) ? value : { path: value };
	const path = str$2(record.path);
	if (path === void 0) return void 0;
	const branch = str$2(record.branch);
	const head = str$2(record.head);
	const repo = str$2(record.repo);
	return {
		path,
		...branch === void 0 ? {} : { branch },
		...head === void 0 ? {} : { head },
		...repo === void 0 ? {} : { repo },
		...typeof record.allocated === "boolean" ? { allocated: record.allocated } : {}
	};
}
/**
* Read the optional attention block.
*
* A hand-edited block without a question is dropped whole: an attention that
* asks nothing would show as "waiting" forever and could never be answered.
* @param value - the raw front-matter value.
* @returns the attention, or `undefined` when no question was recorded.
*/
function toAttention(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return void 0;
	const record = value;
	const question = str$2(record.question);
	if (question === void 0) return void 0;
	const options = strList(record.options);
	return {
		question,
		...options.length === 0 ? {} : { options },
		by: str$2(record.by) ?? "unknown",
		at: time(record.at, 0)
	};
}
/**
* Normalize a raw front-matter mapping into the report schema.
*
* Every field is optional on the way in: a missing recipient list becomes empty,
* an unknown status becomes `open`, and an unknown hop action in `last` is
* dropped. Only `report` is required, because it is the file's identity.
* @param data - the parsed YAML mapping.
* @returns the normalized front matter, or `undefined` when the identity is missing.
*/
function toFrontMatter(data) {
	const report = str$2(data.report) ?? str$2(data.id);
	if (report === void 0) return void 0;
	const statusText = str$2(data.status);
	const status = REPORT_STATUSES.find((candidate) => candidate === statusText) ?? "open";
	const created = time(data.created, 0);
	const updated = time(data.updated, created);
	const worktree = toWorktree(data.worktree);
	const attention = toAttention(data.attention);
	const lastRaw = data.last;
	let last;
	if (lastRaw !== null && typeof lastRaw === "object" && !Array.isArray(lastRaw)) {
		const record = lastRaw;
		const actionText = str$2(record.action);
		const action = HOP_ACTIONS.find((candidate) => candidate === actionText);
		const actor = str$2(record.actor);
		if (action !== void 0 && actor !== void 0) last = {
			at: time(record.at, updated),
			action,
			actor
		};
	}
	return {
		report,
		subject: str$2(data.subject) ?? "(no subject)",
		status,
		from: str$2(data.from) ?? "unknown",
		...str$2(data.fromName) === void 0 ? {} : { fromName: str$2(data.fromName) },
		to: strList(data.to),
		cc: strList(data.cc),
		authors: strList(data.authors),
		created,
		updated,
		...str$2(data.parent) === void 0 ? {} : { parent: str$2(data.parent) },
		children: strList(data.children),
		...str$2(data.task) === void 0 ? {} : { task: str$2(data.task) },
		...attention === void 0 ? {} : { attention },
		...worktree === void 0 ? {} : { worktree },
		artifacts: strList(data.artifacts),
		hops: num(data.hops) ?? 0,
		reads: num(data.reads) ?? 0,
		...last === void 0 ? {} : { last },
		...str$2(data.spill) === void 0 ? {} : { spill: str$2(data.spill) }
	};
}
/**
* Parse one report document.
* @param raw - the file text.
* @returns the report, or `undefined` when the document has no usable front matter.
*/
function parseReport(raw) {
	const split = splitFrontMatter(raw);
	if (split === void 0) return void 0;
	const front = toFrontMatter(split.data);
	if (front === void 0) return void 0;
	return {
		front,
		body: split.body,
		bodyLine: split.bodyLine
	};
}
/**
* Render the digest as a YAML mapping in a fixed key order.
*
* Absent optional fields are omitted rather than written as nulls, so a report
* file stays readable and cheap to diff.
* @param front - the normalized front matter.
* @returns the YAML text (without fences).
*/
function frontMatterYaml(front) {
	const ordered = {
		report: front.report,
		subject: front.subject,
		status: front.status,
		from: front.from
	};
	if (front.fromName !== void 0) ordered.fromName = front.fromName;
	ordered.to = [...front.to];
	ordered.cc = [...front.cc];
	ordered.authors = [...front.authors];
	ordered.created = front.created;
	ordered.updated = front.updated;
	if (front.parent !== void 0) ordered.parent = front.parent;
	ordered.children = [...front.children];
	if (front.task !== void 0) ordered.task = front.task;
	if (front.attention !== void 0) ordered.attention = {
		question: front.attention.question,
		...front.attention.options === void 0 ? {} : { options: [...front.attention.options] },
		by: front.attention.by,
		at: front.attention.at
	};
	if (front.worktree !== void 0) ordered.worktree = {
		path: front.worktree.path,
		...front.worktree.branch === void 0 ? {} : { branch: front.worktree.branch },
		...front.worktree.head === void 0 ? {} : { head: front.worktree.head },
		...front.worktree.repo === void 0 ? {} : { repo: front.worktree.repo },
		...front.worktree.allocated === void 0 ? {} : { allocated: front.worktree.allocated }
	};
	ordered.artifacts = [...front.artifacts];
	ordered.hops = front.hops;
	ordered.reads = front.reads;
	if (front.last !== void 0) ordered.last = {
		at: front.last.at,
		action: front.last.action,
		actor: front.last.actor
	};
	if (front.spill !== void 0) ordered.spill = front.spill;
	return stringify(ordered, {
		lineWidth: 0,
		defaultStringType: "QUOTE_DOUBLE",
		defaultKeyType: "PLAIN"
	});
}
/**
* Serialize one report to its on-disk document form.
* @param report - the report.
* @returns the complete file text.
*/
function serializeReport(report) {
	const body = report.body.endsWith("\n") || report.body === "" ? report.body : `${report.body}\n`;
	return `${FENCE}\n${frontMatterYaml(report.front)}${FENCE}\n\n${body}`;
}
/**
* Parse one hop from its JSONL record.
*
* Hops are the audit trail, so a malformed line is skipped rather than allowed
* to poison the rest of the path.
* @param raw - one line of the route sidecar.
* @returns the hop, or `undefined` when the record is unusable.
*/
function parseHop(raw) {
	const text = raw.trim();
	if (text === "") return void 0;
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		return;
	}
	if (value === null || typeof value !== "object" || Array.isArray(value)) return void 0;
	const record = value;
	const actionText = str$2(record.action);
	const action = HOP_ACTIONS.find((candidate) => candidate === actionText);
	const actor = str$2(record.actor);
	if (action === void 0 || actor === void 0) return void 0;
	const from = str$2(record.from);
	const note = str$2(record.note);
	const actorName = str$2(record.actorName);
	const question = str$2(record.question);
	const options = strList(record.options);
	return {
		at: time(record.at, 0),
		actor,
		action,
		to: strList(record.to),
		...actorName === void 0 ? {} : { actorName },
		...from === void 0 ? {} : { from },
		...note === void 0 ? {} : { note },
		...question === void 0 ? {} : { question },
		...options.length === 0 ? {} : { options }
	};
}
//#endregion
//#region src/report/ledger.ts
/**
* The durable ledger.
*
* Layout under the ledger root (`$DSH_HOME/report-ledger`):
*
* ```
* reports/R-0001.md          front matter (the digest) + body
* reports/R-0001.route.jsonl append-only transfer path, one hop per line
* ```
*
* Two deliberate choices:
*
*  - **Files, not a private database.** The ledger is the long-horizon memory of
*    a collaboration, so it stays inspectable and hand-editable: a human can fix
*    a subject line or annotate a hop without a migration. Front matter makes the
*    digest readable without opening a body.
*  - **The digest is the index.** Listing reads only a bounded head of each file,
*    so a digest scan stays cheap no matter how large the reports themselves grow
*    — see {@link DIGEST_HEAD_BYTES}.
*
* Reading is the operation that happens most: every tool call, every browser
* poll, and every delivery sweep goes through the digest listing, and on Windows
* one open/read/close costs far more than the bytes it moves. Two rules follow
* from that, and they are the whole of the read path's design:
*
*  - **Never read a body to build a digest.** A listing opens each document, reads
*    at most {@link DIGEST_HEAD_BYTES}, and stops at the closing fence.
*  - **Read each file at most once per change.** Digests and transfer paths are
*    cached in this process, keyed by the file's `mtime`/`ctime`/size signature,
*    and the cache entry for a file this process wrote is refreshed from the write
*    itself. A concurrent writer in another process is therefore still seen (its
*    signature differs), and nothing here is a second source of truth: the cache
*    is derived state that a stat invalidates.
*
* The route sidecar is append-only and separate from the report file: the audit
* trail must be able to grow without rewriting the document, and a torn write in
* one must not corrupt the other.
*
* @module dsh-report-ledger/report/ledger
*/
/** Directory name under the DSH home that holds the whole ledger. */
const LEDGER_DIR = "report-ledger";
/**
* Explicit override of the ledger root.
*
* Two legitimate uses: relocating the ledger on a deployment that keeps state
* somewhere other than the DSH home, and pointing a test or a second profile at
* a throwaway root so a test run cannot touch the real ledger.
*/
const ROOT_OVERRIDE = "DSH_REPORT_LEDGER_ROOT";
/** Report id shape: `R-` and at least four digits. */
const REPORT_ID$1 = /^R-(\d{4,})$/;
/** Report file name shape. */
const REPORT_FILE = /^R-(\d{4,})\.md$/;
const REPORT_ROUTE = /^R-(\d{4,})\.route\.jsonl$/;
/**
* How much of a document is opened to build its digest.
*
* A front matter is a flat mapping of short scalars — recipients are the only
* field that grows without bound, at roughly 60 bytes per entry — so 16 KiB is
* around 250 addressees, and anything beyond that is a hand-built outlier. A head
* that does not contain the closing fence is not damage: the reader falls back to
* a full read, which costs what it always did and leaves the fast path honest.
*/
const DIGEST_HEAD_BYTES = 16 * 1024;
/**
* How many files may be open at once during one listing.
*
* The per-file cost of a read is dominated by the operating system and by any
* on-access scanner, not by the bytes: measured on Windows, 200 sequential reads
* of the same files took ~200 ms while the same reads in flight took ~68 ms. A
* bound keeps a large ledger from opening thousands of handles at once without
* giving up that gain.
*/
const READ_CONCURRENCY = 32;
/** How many digests are held in memory before the oldest is dropped. */
const DIGEST_CACHE_ENTRIES = 8192;
/**
* How many bytes of transfer paths are held in memory.
*
* Accounted in bytes rather than entries because a path's size is what a report
* actually accumulates: a long-lived report can carry hundreds of hops, while a
* fresh one carries two. A single sidecar larger than the whole budget is not
* cached at all — it would evict everything else to hold one file.
*/
const HOP_CACHE_BYTES = 8 * 1024 * 1024;
/** Digests read in this process, keyed by report id. */
const digestCache = /* @__PURE__ */ new Map();
/** Transfer paths read in this process, keyed by report id. */
const hopCache = /* @__PURE__ */ new Map();
/** Running sum of {@link hopCache} sizes. */
let hopCacheBytes = 0;
/**
* The signature that decides whether a cached read is still true.
*
* Modification and change time plus size is the whole check: every write path
* here either renames a new document into place (new `mtime`, usually new size)
* or appends to an existing one (always new size), and a hand edit changes at
* least the `mtime`. A concurrent writer in another process therefore cannot
* hide behind a stale entry, and there is no TTL to tune: a stale entry is
* wrong, and a short enough TTL is still wrong for that window.
* @param info - the file's stat result.
* @returns the signature.
*/
function signature(info) {
	return `${info.mtimeMs}:${info.ctimeMs}:${info.size}`;
}
/**
* Store one digest, dropping the oldest entries when the budget is exceeded.
*
* Insertion order is the eviction order, and a hit re-inserts so a hot report
* survives a sweep that touches everything else once.
* @param id - report id.
* @param entry - the digest and its signature.
*/
function rememberDigest(id, entry) {
	digestCache.delete(id);
	digestCache.set(id, entry);
	for (const key of digestCache.keys()) {
		if (digestCache.size <= DIGEST_CACHE_ENTRIES) break;
		digestCache.delete(key);
	}
}
/**
* Store one transfer path, dropping oldest entries to stay inside the byte budget.
* @param id - report id.
* @param entry - the hops and their signature.
*/
function rememberHops(id, entry) {
	const previous = hopCache.get(id);
	if (previous !== void 0) {
		hopCache.delete(id);
		hopCacheBytes -= previous.bytes;
	}
	if (entry.bytes > HOP_CACHE_BYTES) return;
	hopCache.set(id, entry);
	hopCacheBytes += entry.bytes;
	for (const [key, value] of hopCache) {
		if (hopCacheBytes <= HOP_CACHE_BYTES) break;
		if (key === id) break;
		hopCache.delete(key);
		hopCacheBytes -= value.bytes;
	}
}
/**
* Forget everything cached for one report.
* @param id - report id.
*/
function forget(id) {
	digestCache.delete(id);
	const hops = hopCache.get(id);
	if (hops !== void 0) {
		hopCache.delete(id);
		hopCacheBytes -= hops.bytes;
	}
}
/**
* Resolve the DSH home directory.
*
* Read from the environment rather than imported from a harness package: this
* module must stay usable from any host context, and `DSH_HOME` is the same
* value the harness itself uses to place its own state.
* @returns the absolute DSH home path.
*/
function dshHome() {
	const fromEnv = process.env.DSH_HOME;
	if (typeof fromEnv === "string" && fromEnv.trim() !== "") return fromEnv;
	return join(homedir(), ".dsh");
}
/** Absolute path of the ledger root. */
function ledgerRoot() {
	const override = process.env[ROOT_OVERRIDE];
	if (typeof override === "string" && override.trim() !== "") return override;
	return join(dshHome(), LEDGER_DIR);
}
/** Absolute path of the directory holding report documents. */
function reportsDir() {
	return join(ledgerRoot(), "reports");
}
/**
* Absolute path of one report document.
* @param id - report identifier.
* @returns the path.
*/
function reportPath(id) {
	return join(reportsDir(), `${id}.md`);
}
/**
* Absolute path of one report's transfer-path sidecar.
* @param id - report identifier.
* @returns the path.
*/
function routePath(id) {
	return join(reportsDir(), `${id}.route.jsonl`);
}
/**
* Whether a string is a well-formed report identifier.
* @param id - candidate identifier.
* @returns true when it matches the ledger's id shape.
*/
function isValidReportId(id) {
	return REPORT_ID$1.test(id);
}
/** Create the ledger directories if they do not exist yet. */
async function ensureDirs() {
	await mkdir(reportsDir(), { recursive: true });
}
/**
* Claim the next report identifier.
*
* The counter is derived from the directory rather than kept in a separate
* state file, so the ledger cannot drift out of sync with its own contents. The
* claim is an exclusive create, which makes a concurrent claim lose cleanly and
* retry on the next number instead of two reports sharing an id.
* @returns the claimed identifier.
*/
async function allocateId() {
	await ensureDirs();
	let highest = 0;
	for (const name of await readdir(reportsDir())) {
		const match = REPORT_FILE.exec(name) ?? REPORT_ROUTE.exec(name);
		if (match === null) continue;
		const value = Number(match[1]);
		if (Number.isFinite(value) && value > highest) highest = value;
	}
	for (let attempt = 0; attempt < 64; attempt++) {
		const candidate = `R-${String(highest + 1 + attempt).padStart(4, "0")}`;
		const path = reportPath(candidate);
		if (existsSync(routePath(candidate))) continue;
		try {
			await writeFile(path, "", { flag: "wx" });
			return candidate;
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
		}
	}
	throw new Error("report-ledger: could not allocate a report id after 64 attempts");
}
/**
* File-operation codes that mean "someone else has the target open right now".
*
* Windows reports a rename over a file another handle holds (an editor, a
* virus scanner, a concurrent writer) as `EPERM`/`EBUSY`/`EACCES` rather than
* retrying it itself, and the momentary hold is almost always gone a few
* milliseconds later. Retrying a couple of times turns a spurious tool failure
* into a normal write; the final error is still thrown.
*/
const TRANSIENT_RENAME_CODES = /* @__PURE__ */ new Set([
	"EPERM",
	"EBUSY",
	"EACCES"
]);
/**
* Rename, retrying briefly on a transient Windows sharing violation.
* @param from - the temp file.
* @param to - the report document.
*/
async function renameWithRetry(from, to) {
	for (let attempt = 0;; attempt++) try {
		await rename(from, to);
		return;
	} catch (error) {
		const code = error.code;
		if (attempt >= 2 || code === void 0 || !TRANSIENT_RENAME_CODES.has(code)) throw error;
		await new Promise((resolve) => setTimeout(resolve, 10 + attempt * 10));
	}
}
/**
* Write one report atomically.
*
* The temp-file-plus-rename form keeps a reader from ever observing a half
* written document, which matters because the ledger is read by other sessions
* and by the timeline UI while a turn is still running. A failed rename leaves
* no litter: the temp file is removed in a `finally`.
*
* The destination is `id`, not `report.front.report`. The digest's own identity
* field is data a human can edit, and a write path that trusted it let a copied
* or hand-edited file redirect the next mutation into another report's document
* — or, with `../`, outside the ledger entirely. The file name is the identity;
* the field is normalized from it on every write.
* @param report - the report to persist.
* @param id - the report id that owns the destination; defaults to the digest's own.
* @throws when `id` is not a usable report id.
*/
async function writeReport(report, id = report.front.report) {
	if (!isValidReportId(id)) throw new Error(`report-ledger: ${JSON.stringify(id)} is not a usable report id`);
	await ensureDirs();
	const target = reportPath(id);
	const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
	const front = report.front.report === id ? report.front : {
		...report.front,
		report: id
	};
	try {
		await writeFile(temp, serializeReport({
			front,
			body: report.body
		}), "utf8");
		await renameWithRetry(temp, target);
		try {
			rememberDigest(id, {
				sig: signature(await stat(target)),
				front
			});
		} catch {
			digestCache.delete(id);
		}
	} finally {
		await unlink(temp).catch(() => void 0);
	}
}
/**
* Read at most `limit` bytes from the head of a file.
*
* One `open`/`read`/`close` either way, and the buffer is sized by the budget
* rather than the file, so a 4 MiB body costs no more than a 4 KiB one.
* @param path - the file.
* @param limit - maximum bytes to read.
* @returns the decoded prefix, and whether it reached the end of the file.
*/
async function readHead(path, limit) {
	const handle = await open(path, "r");
	try {
		const buffer = Buffer.allocUnsafe(Math.max(limit, 1));
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		return {
			text: buffer.subarray(0, bytesRead).toString("utf8"),
			complete: bytesRead < buffer.length
		};
	} finally {
		await handle.close();
	}
}
/**
* Map over a list with a fixed number of readers in flight.
*
* Order is preserved, and no more than `limit` calls are ever outstanding. The
* work function is expected to contain its own failures: a throw rejects the
* whole map, which is deliberate — a caller that wants per-item isolation (the
* listing does) catches inside it.
* @param items - the inputs.
* @param limit - maximum concurrent calls.
* @param work - the per-item call.
* @returns one result per input, in input order.
*/
async function mapPool(items, limit, work) {
	const results = new Array(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		for (;;) {
			const index = next++;
			if (index >= items.length) return;
			results[index] = await work(items[index]);
		}
	});
	const failed = (await Promise.allSettled(workers)).find((entry) => entry.status === "rejected");
	if (failed !== void 0) throw failed.reason;
	return results;
}
/**
* Read a document's digest without reading its body.
*
* Every way this can fail is a reason to fall back to the full read rather than
* to report damage, because the head budget is our choice and not the file's
* fault: a front matter that does not fit is read whole, and a document the
* prefix cannot explain is left to {@link parseReport}.
* @param path - the document.
* @param size - the file's size, from the stat that produced the signature.
* @returns the digest, or `undefined` when the document has no usable front matter.
* @throws when the file cannot be read at all (the caller skips one entry).
*/
async function readDigestAt(path, size) {
	const head = await readHead(path, Math.min(size, DIGEST_HEAD_BYTES));
	if (head.complete || hasFrontMatter(head.text, false)) return parseReport(head.text)?.front;
	return parseReport(await readFile(path, "utf8"))?.front;
}
/**
* Read one report's digest, through the cache.
*
* The stat comes first and both branches use it: its signature decides whether
* the cached digest is still true, and its size bounds the head read. That makes
* the steady state one metadata call per report instead of one open/read/close.
* @param id - report identifier.
* @returns the digest, or `undefined` when the document is missing or malformed.
*/
async function readDigest(id) {
	const path = reportPath(id);
	let info;
	try {
		info = await stat(path);
	} catch (error) {
		if (error.code === "ENOENT") forget(id);
		throw error;
	}
	const sig = signature(info);
	const cached = digestCache.get(id);
	if (cached !== void 0 && cached.sig === sig) {
		rememberDigest(id, cached);
		return cached.front;
	}
	const front = await readDigestAt(path, Number(info.size));
	if (front === void 0) {
		digestCache.delete(id);
		return;
	}
	rememberDigest(id, {
		sig,
		front
	});
	return front;
}
/**
* Read one report.
* @param id - report identifier.
* @returns the report, or `undefined` when it does not exist or is unreadable.
*/
async function readReport(id) {
	if (!isValidReportId(id)) return void 0;
	try {
		const parsed = parseReport(await readFile(reportPath(id), "utf8"));
		if (parsed === void 0) return void 0;
		return {
			front: parsed.front.report === id ? parsed.front : {
				...parsed.front,
				report: id
			},
			body: parsed.body
		};
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		throw error;
	}
}
/**
* Read one report's digest without reading its body.
*
* The repair sweep and the model-facing check both need a single report's
* digest; reading its body for it would cost whatever the body costs. The
* digest is cached by file signature, so a sweep that walks the whole ledger
* pays one stat per report in the steady state.
* @param id - report identifier.
* @returns the digest, or `undefined` when the document is missing or malformed.
*/
async function readDigestOf(id) {
	if (!isValidReportId(id)) return void 0;
	try {
		return await readDigest(id);
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		throw error;
	}
}
/**
* The 1-based document line at which a report's body begins.
*
* Read on demand by the one caller that has to point a model at the rest of an
* oversized body: a character budget cannot be turned into a line offset without
* knowing how many lines the front matter occupies, and guessing either wastes
* a read or skips body text. The body is by definition large when this is asked,
* so it is read as a head: the front matter is what the answer comes from.
* @param id - report identifier.
* @returns the line, or `undefined` when the document is missing or malformed.
*/
async function bodyStartLine(id) {
	if (!isValidReportId(id)) return void 0;
	const path = reportPath(id);
	let info;
	try {
		info = await stat(path);
	} catch {
		return;
	}
	try {
		const head = await readHead(path, Math.min(Number(info.size), DIGEST_HEAD_BYTES));
		if (head.complete || hasFrontMatter(head.text, false)) return splitFrontMatter(head.text)?.bodyLine;
		return splitFrontMatter(await readFile(path, "utf8"))?.bodyLine;
	} catch {
		return;
	}
}
/**
* Append one hop to a report's transfer path.
*
* Append-only by construction: the audit trail is never rewritten, so a
* concurrent reader sees a prefix of hops rather than a torn file.
*
* The cached path is dropped rather than extended. Appending to the cached array
* would be faster but would silently lose a hop another process appended in the
* meantime; the next read returns exactly what the file says, and a delivery
* sweep re-reads each path once anyway.
* @param id - report identifier.
* @param hop - the hop to record.
*/
async function appendHop(id, hop) {
	if (!isValidReportId(id)) throw new Error(`report-ledger: invalid report id ${JSON.stringify(id)}`);
	await ensureDirs();
	const path = routePath(id);
	let needsNewline = false;
	try {
		const info = await stat(path);
		if (info.size > 0) {
			const handle = await open(path, "r");
			try {
				const last = Buffer.alloc(1);
				await handle.read(last, 0, 1, Number(info.size) - 1);
				needsNewline = last[0] !== 10;
			} finally {
				await handle.close();
			}
		}
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	await appendFile(path, `${needsNewline ? "\n" : ""}${JSON.stringify(hop)}\n`, "utf8");
	const cached = hopCache.get(id);
	if (cached !== void 0) {
		hopCache.delete(id);
		hopCacheBytes -= cached.bytes;
	}
}
/**
* Append to a report's body in place.
*
* The counterpart of {@link writeReport} for the two mutations that must not
* rewrite a document — a contribution and an appending amendment — because
* several agents may be adding their own section. It exists here rather than as a
* bare `appendFile` at the call site so that every change to a document crosses
* one place that can drop the cached digest; an in-place append changes the file's
* signature, but the cache has no reason to learn that through a failed lookup.
* @param id - report identifier.
* @param text - the text to append verbatim.
*/
async function appendReportBody(id, text) {
	if (!isValidReportId(id)) throw new Error(`report-ledger: invalid report id ${JSON.stringify(id)}`);
	await appendFile(reportPath(id), text, "utf8");
	digestCache.delete(id);
}
/**
* Read the complete transfer path of a report.
*
* Cached by file signature. The returned array is a copy, so a caller may sort or
* splice its own list without disturbing the next reader; the hop objects in it
* are shared and are treated as immutable throughout.
* @param id - report identifier.
* @returns every readable hop, oldest first.
*/
async function readHops(id) {
	if (!isValidReportId(id)) return [];
	const path = routePath(id);
	let info;
	try {
		info = await stat(path);
	} catch (error) {
		if (error.code === "ENOENT") {
			const cached = hopCache.get(id);
			if (cached !== void 0) {
				hopCache.delete(id);
				hopCacheBytes -= cached.bytes;
			}
			return [];
		}
		throw error;
	}
	const sig = signature(info);
	const cached = hopCache.get(id);
	if (cached !== void 0 && cached.sig === sig) return [...cached.hops];
	const raw = await readFile(path, "utf8");
	const hops = [];
	for (const line of raw.split("\n")) {
		const hop = parseHop(line);
		if (hop !== void 0) hops.push(hop);
	}
	rememberHops(id, {
		sig,
		bytes: Number(info.size),
		hops
	});
	return [...hops];
}
/**
* List every report digest, newest first.
*
* Only the front matter of each document is read — a bounded head, never the
* body — and the reads are overlapped, so the cost tracks the number of files
* rather than the bytes in them. Repeated listings in one process cost one stat
* per report, because a digest is cached by its file signature (see the module
* header).
*
* A single unreadable entry is skipped rather than allowed to take the index
* down: a directory where a file is expected, a sharing violation, a permissions
* problem — any of them used to make the whole listing (and therefore the tools,
* the timeline, and the deferred-delivery pump, which all list first) fail. One
* record the ledger cannot read is a record to look at; it is not a reason to
* stop showing the others. Parse-level damage is already skipped a layer down.
* @returns every readable digest.
*/
async function listReports() {
	await ensureDirs();
	let names;
	try {
		names = await readdir(reportsDir());
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
	const ids = [];
	for (const name of names) {
		const match = REPORT_FILE.exec(name);
		if (match !== null) ids.push(`R-${match[1]}`);
	}
	const digests = (await mapPool(ids, READ_CONCURRENCY, async (id) => {
		try {
			const digest = await readDigest(id);
			return digest === void 0 ? void 0 : {
				...digest,
				report: id
			};
		} catch {
			return;
		}
	})).filter((digest) => digest !== void 0);
	digests.sort((left, right) => right.updated - left.updated || right.report.localeCompare(left.report));
	return digests;
}
/**
* Every report id the directory names, including ones {@link listReports} drops.
*
* `listReports` is deliberately silent about an entry it cannot parse or read:
* a listing must not fail behind one broken record. A diagnostic sweep has the
* opposite duty — it exists to name the broken records — so it enumerates the
* files first and reads each one under its own try. That is also why this does
* not go through the digest cache: the point is to try every file.
* @returns the ids, sorted, whether or not their contents parse.
*/
async function listReportIds() {
	await ensureDirs();
	let names;
	try {
		names = await readdir(reportsDir());
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
	const ids = [];
	for (const name of names) {
		const match = REPORT_FILE.exec(name);
		if (match !== null) ids.push(`R-${match[1]}`);
	}
	return ids.sort();
}
/**
* Whether a report document exists on disk.
* @param id - report identifier.
* @returns true when the document exists.
*/
function reportExists(id) {
	return isValidReportId(id) && existsSync(reportPath(id));
}
/**
* Give back an id that was claimed but never became a report.
*
* {@link allocateId} claims a name by creating an empty document, which is what
* makes a concurrent claim lose cleanly. When the work that needed the id then
* fails — a working tree that could not be created, a peer that never started —
* the claim would otherwise leave an empty file behind forever, burning the
* number and showing up in no listing.
*
* Only an **empty** document is removed. A report with any content is kept, so a
* misuse of this function can cost at most a placeholder, never a record.
* @param id - the claimed identifier.
* @returns true when an empty claim was removed.
*/
async function discardUnwrittenId(id) {
	if (!isValidReportId(id)) return false;
	const path = reportPath(id);
	try {
		if (await readFile(path, "utf8") !== "") return false;
	} catch {
		return false;
	}
	try {
		await unlink(path);
		try {
			if (await readFile(routePath(id), "utf8") === "") await unlink(routePath(id));
		} catch {}
		forget(id);
		return true;
	} catch {
		return false;
	}
}
//#endregion
//#region src/report/worktree.ts
/**
* Git worktree adapter.
*
* The ledger records *intent*; git records *reality*. This module is the whole
* of the second half: it shells out to `git`, reads `git worktree list`, and
* decides nothing. Every policy question — which report may hold a branch, when
* a checkout may be removed, what to do when the two layers disagree — belongs to
* the service layer, because answering it needs the ledger. This module must
* stay usable and testable without one.
*
* Four deliberate choices:
*
*  - **Shell out, never reimplement.** Git's occupancy check, its refusal to
*    remove an unclean tree, and its `repair` are the authority. A weaker
*    reimplementation in TypeScript would be a second source of truth about the
*    same bytes, which is the exact failure this plugin exists to avoid.
*  - **No `--force`, anywhere.** Neither {@link addWorktree} nor
*    {@link removeWorktree} exposes a force flag, so no caller can acquire the
*    ability to discard uncommitted work or to claim a branch git says is taken.
*    A safeguard can only be overridden by a human running git, deliberately.
*  - **`--porcelain -z` for parsing.** The non-`-z` form escapes unusual
*    characters and quotes paths containing them, so a parser for it must
*    reimplement git's C-style quoting. The `-z` form emits raw NUL-separated
*    fields, which makes parsing a split rather than an unescape.
*  - **Paths stay native, comparison normalizes.** Git prints forward slashes
*    even on Windows while the harness hands us backslashes. Rather than pick a
*    dialect everywhere, stored paths keep the form the OS uses and
*    {@link compareKey} is the single place that decides when two spellings name
*    one file.
*
* @module dsh-report-ledger/report/worktree
*/
/** Directory name, under a repository's parent, that holds ledger-allocated worktrees. */
const WORKTREE_DIR = ".dsh-worktrees";
/** Default timeout for one git invocation. */
const GIT_TIMEOUT_MS = 3e4;
/** Exit status used for a failure that never reached git (a missing binary). */
const NOT_EXECUTED = -1;
/**
* Recognized refusals, most specific first.
*
* Every pattern is copied from a message observed from git 2.49 on Windows.
* Matching on prose is brittle by nature, so the classifier exists only to let
* the caller choose a *remedy*; the raw stderr is always passed through
* unchanged, and `unknown` is a correct answer rather than a failure.
*
* Order carries meaning. `a branch named 'x' already exists` and `'<path>'
* already exists` are different problems with different remedies — reuse or
* rename the branch, versus choose another directory — and git words both with
* "already exists", so the branch form has to be recognized before the generic
* one or every name collision looks like a full directory.
*/
const REFUSALS = [
	["branch-in-use", /is already used by worktree at/i],
	["branch-exists", /a branch named .* already exists/i],
	["missing-but-registered", /is a missing but already registered worktree/i],
	["main-working-tree", /is a main working tree|cannot be locked or unlocked/i],
	["locked", /cannot remove a locked working tree/i],
	["unclean", /contains modified or untracked files/i],
	["path-exists", /already exists/i]
];
/**
* Run one git command and capture its result without throwing.
*
* The ledger treats a git refusal as information, not as an exception: "this
* branch is taken" is a normal answer that has to reach a model as a sentence.
* So this returns the exit status instead of rejecting, and a binary that cannot
* be run at all is reported the same way rather than as a crash.
* @param cwd - directory to run in.
* @param args - arguments after the program name.
* @returns the exit status and both streams.
*/
async function runGit(cwd, args) {
	return await new Promise((settle) => {
		const env = { ...process.env };
		delete env.GIT_DIR;
		delete env.GIT_WORK_TREE;
		delete env.GIT_INDEX_FILE;
		delete env.GIT_OBJECT_DIRECTORY;
		delete env.GIT_COMMON_DIR;
		execFile("git", [...args], {
			cwd,
			env,
			encoding: "utf8",
			timeout: GIT_TIMEOUT_MS,
			maxBuffer: 8 * 1024 * 1024,
			windowsHide: true
		}, (error, stdout, stderr) => {
			const raw = error?.code;
			const out = typeof stdout === "string" ? stdout : "";
			const err = typeof stderr === "string" ? stderr : "";
			settle({
				ok: error === null,
				code: error === null ? 0 : typeof raw === "number" ? raw : NOT_EXECUTED,
				stdout: out,
				stderr: err === "" ? error?.message ?? "" : err
			});
		});
	});
}
/**
* Read the installed git version.
* @param cwd - directory to run in; defaults to the current directory.
* @returns the version line, or `undefined` when git is unavailable.
*/
async function gitVersion(cwd) {
	const result = await runGit(cwd ?? process.cwd(), ["--version"]);
	return result.ok ? result.stdout.trim() : void 0;
}
/**
* Whether a git version supports `git worktree add --relative-paths`.
*
* Worth asking before using the flag, because it is not merely cosmetic: it
* implies the `extensions.relativeWorktrees` repository format extension, so
* turning it on raises `core.repositoryformatversion` to 1 and older git
* installations refuse to touch the repository at all.
* @param version - a `git --version` line.
* @returns true when the version is 2.48 or newer.
*/
function supportsRelativePaths(version) {
	const match = /(\d+)\.(\d+)/.exec(version);
	if (match === null) return false;
	const major = Number(match[1]);
	const minor = Number(match[2]);
	return major > 2 || major === 2 && minor >= 48;
}
/**
* Why the `relativePaths` option cannot be honoured on this host, if it cannot.
*
* Exists because the gate has to be *asked*: the flag only exists from git
* 2.48, and passing it to an older git fails every single allocation with
* `unknown option 'relative-paths'` — a refusal that is correct but arrives
* after the work has started, and says nothing about the one-line fix. Asking
* first turns that into a sentence naming the version and the remedy.
* @param version - a `git --version` line, or `undefined` when git could not be
* asked at all.
* @returns `undefined` when the option is supported, otherwise the reason.
*/
function relativePathsRefusal(version) {
	if (version === void 0) return "the relativePaths option needs git 2.48 or newer, and git could not be asked for its version";
	if (supportsRelativePaths(version)) return void 0;
	return `the relativePaths option needs git 2.48 or newer, and this host reports "${version.trim()}"`;
}
/**
* Locate the repository a directory belongs to.
*
* Answers `undefined` rather than throwing when the directory is not in a
* repository, because "not a repository" is the ordinary answer for the many
* sessions that never touch one, and the caller must be able to ask cheaply.
* @param cwd - a directory inside the repository (or the repository itself).
* @returns the location, or `undefined` when this is not a git repository.
*/
async function resolveRepo(cwd) {
	if (cwd.trim() === "") return void 0;
	const common = await runGit(cwd, ["rev-parse", "--git-common-dir"]);
	if (!common.ok) return void 0;
	const reported = common.stdout.trim();
	if (reported === "") return void 0;
	const commonDir = normalize(resolve(cwd, reported));
	const bare = (await runGit(cwd, ["rev-parse", "--is-bare-repository"])).stdout.trim() === "true";
	const repoRoot = bare ? commonDir : dirname(commonDir);
	const repoParent = dirname(repoRoot);
	const repoName = basename(repoRoot).replace(/\.git$/i, "") || "repo";
	return {
		commonDir,
		repoRoot,
		repoParent,
		repoName,
		bare,
		worktreeRoot: join(repoParent, WORKTREE_DIR, repoName)
	};
}
/** Strip `refs/heads/` so a branch is named the way every other layer names it. */
function shortBranch(ref) {
	return ref.startsWith("refs/heads/") ? ref.slice(11) : ref;
}
/**
* Parse `git worktree list --porcelain -z` output.
*
* In the `-z` form every field is NUL-terminated and a record ends at an empty
* field, so a record boundary is a split on `\0` that yields `''`. Fields are
* `key value`, or a bare `key` for a boolean one (`detached`, `bare`) and for a
* flag whose reason is optional (`locked`, `prunable`).
* @param raw - the command's standard output.
* @returns one entry per record that carried a path.
*/
function parseWorktreeList(raw) {
	const entries = [];
	let fields = /* @__PURE__ */ new Map();
	const flush = () => {
		const path = fields.get("worktree");
		if (path !== void 0 && path !== "") {
			const head = fields.get("HEAD");
			const branchRef = fields.get("branch");
			const lockReason = fields.get("locked");
			const prunableReason = fields.get("prunable");
			entries.push({
				path: normalize(path),
				detached: fields.has("detached"),
				bare: fields.has("bare"),
				locked: fields.has("locked"),
				prunable: fields.has("prunable"),
				...head === void 0 || head === "" ? {} : { head },
				...branchRef === void 0 || branchRef === "" ? {} : { branch: shortBranch(branchRef) },
				...lockReason === void 0 || lockReason === "" ? {} : { lockReason },
				...prunableReason === void 0 || prunableReason === "" ? {} : { prunableReason }
			});
		}
		fields = /* @__PURE__ */ new Map();
	};
	for (const field of raw.split("\0")) {
		if (field === "") {
			flush();
			continue;
		}
		const space = field.indexOf(" ");
		if (space < 0) fields.set(field, "");
		else fields.set(field.slice(0, space), field.slice(space + 1));
	}
	flush();
	return entries;
}
/**
* List every working tree of a repository.
* @param repo - the repository.
* @returns one entry per working tree, main worktree first.
* @throws when git itself cannot be asked.
*/
async function listWorktrees(repo) {
	const result = await runGit(repo.commonDir, [
		"worktree",
		"list",
		"--porcelain",
		"-z"
	]);
	if (!result.ok) throw new Error(`report-ledger: git worktree list failed: ${result.stderr.trim() || `exit ${result.code}`}`);
	return parseWorktreeList(result.stdout);
}
/**
* Map each branch to the entry currently holding it.
*
* Prunable entries are skipped deliberately. Their working tree is gone, so they
* do not actually hold anything — which is precisely why a stale entry must not
* be allowed to block reuse forever, and why the same list yields two different
* answers depending on the question being asked.
* @param entries - entries from {@link listWorktrees}.
* @returns branch name to holding entry.
*/
function branchHolders(entries) {
	const holders = /* @__PURE__ */ new Map();
	for (const entry of entries) {
		if (entry.branch === void 0 || entry.prunable) continue;
		if (!holders.has(entry.branch)) holders.set(entry.branch, entry);
	}
	return holders;
}
/**
* Whether a working tree has no modification, no staged change and no untracked
* file.
*
* Untracked files count as dirty on purpose: they are exactly what `git worktree
* remove` refuses to delete, so a check that ignored them would authorize a
* removal git then rejects.
* @param worktreePath - the working tree to inspect.
* @returns true only when git confirms a clean tree; a failure to ask answers
* false, because an unreadable tree must never be treated as safe to delete.
*/
async function isWorktreeClean(worktreePath) {
	const result = await runGit(worktreePath, ["status", "--porcelain"]);
	if (!result.ok) return false;
	return result.stdout.trim() === "";
}
/**
* Count the ignored paths a `remove-if-clean` would delete.
*
* `git status --porcelain` does not call an ignored file uncommitted, so a tree
* holding only a `.env`, a cache directory or a local notes file is "clean" to
* {@link isWorktreeClean}. `git worktree remove` still deletes all of them. That
* is the one way the removal can destroy something the owner wanted, so the
* service asks for this count before it removes and reports it afterwards; the
* removal itself stays a plain git removal (no `--force`, no `git clean`).
* @param worktreePath - the working tree to inspect.
* @returns the number of ignored entries, or `undefined` when git cannot answer.
*/
async function ignoredPathCount(worktreePath) {
	const result = await runGit(worktreePath, [
		"status",
		"--porcelain",
		"--ignored"
	]);
	if (!result.ok) return void 0;
	return result.stdout.split("\n").filter((line) => line.startsWith("!! ")).length;
}
/**
* Count the commits on a checkout's branch that are not reachable from the
* repository's current branch.
*
* Used only for a warning: a kept checkout whose branch has unmerged commits is
* the shape that becomes orphaned after its report closes. The base is the main
* worktree's current branch (`repoRoot`'s HEAD); when that cannot be resolved,
* or the checkout is already on that branch, nothing is claimed.
* @param worktreePath - the linked checkout to inspect.
* @param branch - its branch, as recorded on the binding.
* @returns the base branch and count, or `undefined` when the question cannot be answered.
*/
async function unmergedCommitCount(worktreePath, branch) {
	const repo = await resolveRepo(worktreePath);
	if (repo === void 0 || repo.bare) return void 0;
	const baseResult = await runGit(repo.repoRoot, [
		"rev-parse",
		"--abbrev-ref",
		"HEAD"
	]);
	if (!baseResult.ok) return void 0;
	const base = baseResult.stdout.trim();
	if (base === "" || base === "HEAD" || base === branch) return void 0;
	const countResult = await runGit(repo.repoRoot, [
		"rev-list",
		"--count",
		`${base}..${branch}`
	]);
	if (!countResult.ok) return void 0;
	const count = Number.parseInt(countResult.stdout.trim(), 10);
	if (!Number.isInteger(count) || count < 0) return void 0;
	return {
		base,
		count
	};
}
/**
* Read the commit a working tree is on.
* @param worktreePath - the working tree to inspect.
* @returns the object id, or `undefined` for an unborn branch or a failure.
*/
async function headOf(worktreePath) {
	const result = await runGit(worktreePath, ["rev-parse", "HEAD"]);
	if (!result.ok) return void 0;
	const sha = result.stdout.trim();
	return /^[0-9a-f]{40,64}$/.test(sha) ? sha : void 0;
}
/**
* Ask git what is at a recorded path.
*
* The single place that answers "is this still a checkout", so reclamation and
* the maintenance view cannot disagree about it. A failure to *ask* is answered
* as `worktree`: calling a checkout stale on a broken subprocess would hand the
* caller a licence to delete something no one managed to look at.
* @param worktreePath - the recorded path.
* @returns the reality, classified.
*/
async function inspectCheckout(worktreePath) {
	if (!existsSync(worktreePath)) return { presence: "missing" };
	const repo = await resolveRepo(worktreePath);
	if (repo === void 0) return { presence: "not-a-worktree" };
	let entries;
	try {
		entries = await listWorktrees(repo);
	} catch {
		return {
			presence: "worktree",
			repo
		};
	}
	const entry = entries.find((candidate) => samePath(candidate.path, worktreePath));
	if (entry === void 0 || entry.prunable) return {
		presence: "not-a-worktree",
		repo
	};
	return {
		presence: "worktree",
		...entry.branch === void 0 ? {} : { branch: entry.branch },
		repo
	};
}
/**
* Whether a repository uses submodules.
*
* Git's own manual is explicit that multiple checkouts are experimental and that
* support for submodules is incomplete — a linked worktree containing submodules
* cannot even be moved. So this is a gate the caller is expected to consult
* before allocating, not a warning to print afterwards.
*
* A bare repository answers false: the answer is derived from the working tree's
* `.gitmodules`, which a bare repository does not have.
* @param repo - the repository.
* @returns true when `.gitmodules` exists in the main working tree.
*/
function hasSubmodules(repo) {
	if (repo.bare) return false;
	return existsSync(join(repo.repoRoot, ".gitmodules"));
}
/**
* Attach a linked working tree.
*
* There is no force flag: git's occupancy check and its refusal of an unclean
* path are returned to the caller as results, never overridden. A refusal is
* data the ledger turns into a sentence naming a remedy.
* @param input - what to create or check out.
* @returns the git result; the caller decides whether a refusal is fatal.
*/
async function addWorktree(input) {
	const args = ["worktree", "add"];
	if (input.relativePaths === true) args.push("--relative-paths");
	if (input.checkoutExisting === true) args.push(input.path, input.branch);
	else args.push("-b", input.branch, input.path, input.base);
	return await runGit(input.repo.commonDir, args);
}
/**
* Remove a linked working tree.
*
* Deliberately without a force option. Git refuses when the tree is unclean or
* locked, and that refusal is the last line of defence for work no one has
* committed; exposing `--force` here would turn a policy mistake in the ledger
* into silent data loss. A human who truly wants the tree gone can run the
* command themselves, which is the correct amount of friction.
* @param repo - the repository the tree belongs to.
* @param worktreePath - the working tree to remove.
* @returns the git result; a refusal is data, not an exception.
*/
async function removeWorktree(repo, worktreePath) {
	return await runGit(repo.commonDir, [
		"worktree",
		"remove",
		worktreePath
	]);
}
/**
* Classify a git refusal so the caller can name a remedy.
* @param stderr - the command's standard error.
* @returns the recognized kind, or `'unknown'`.
*/
function classifyGitRefusal(stderr) {
	for (const [kind, pattern] of REFUSALS) if (pattern.test(stderr)) return kind;
	return "unknown";
}
/** Strip a trailing separator without ever eating a root. */
function stripTrailingSeparators(path) {
	if (/^[a-zA-Z]:[\\/]$/.test(path)) return path;
	if (/^[\\/]{1,2}$/.test(path)) return path;
	return path.replace(/[\\/]+$/, "");
}
/**
* Reduce a path to the string two spellings are compared by.
*
* The single place that decides when two paths name one file. Windows compares
* case-insensitively and treats either separator as a separator; a POSIX host
* does neither, so the rule is the host's rather than a lowest common
* denominator — comparing case-insensitively on Linux would merge two directories
* git considers distinct.
* @param path - a path, absolute or relative to the current directory.
* @returns the comparison key.
*/
function compareKey(path) {
	let absolute = stripTrailingSeparators(normalize(resolve(path)));
	try {
		absolute = stripTrailingSeparators(normalize(realpathSync.native(absolute)));
	} catch {}
	return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}
/**
* Whether two paths name the same file.
* @param left - one path.
* @param right - another path.
* @returns true when they share a comparison key.
*/
function samePath(left, right) {
	return compareKey(left) === compareKey(right);
}
//#endregion
//#region src/report/lease.ts
/**
* The working-tree lease referee.
*
* A lease answers one question: may *this* report work in *that* checkout? The
* answer needs two authorities, and this module consults both.
*
*  - **The ledger knows intent.** It can say which report claims a branch, and
*    therefore name the agent to talk to. Git cannot: it reports a path, and a
*    path is not a colleague.
*  - **Git knows reality.** It can say which working tree actually has a branch
*    checked out. The ledger cannot: a checkout a human made by hand never
*    appears in it.
*
* Neither is sufficient, and when they disagree the disagreement is reported
* rather than resolved — a ledger that silently overrode git would be lying
* about the filesystem, and one that silently deferred to git would lose the
* only party who can be asked to let go.
*
* **Lease liveness is derived from the hop stream, never stored as a flag.** The
* digest is a cache of current state, and `leased`/`released` hops are the
* authority for whether a claim is still held — the same shape as
* `pendingTargets`, which derives the durable mailbox from hops rather than
* recording it. The binding itself *does* persist in the digest after release,
* because a working tree kept on disk must still be traceable back to the report
* that made it.
*
* @module dsh-report-ledger/report/lease
*/
/**
* Derive lease liveness from the authoritative hop stream.
* @param hops - a report's hops, oldest first.
* @returns the current lease state.
*/
function leaseState(hops) {
	let state = "none";
	for (const hop of hops) if (hop.action === "leased") state = "held";
	else if (hop.action === "reclaimed") state = "reclaimed";
	else if (hop.action === "released" && state !== "reclaimed") state = "released";
	return state;
}
/**
* Whether two bindings name the same claim.
*
* Two rules, in order, because a checkout has two identities and they differ in
* scope:
*
*  - **The path is the checkout's identity.** Two reports cannot work in one
*    directory, whatever branch each of them believes it is on — and a binding
*    whose branch is stale (the holder checked something else out) must not open
*    a second report's road into that directory. Nothing is more local than a
*    directory, so this rule needs no further context.
*  - **A branch is the claim's identity only inside one repository.** Branch
*    names are repository-local, so `main` in this repository and `main` in
*    another are two different branches that happen to share a spelling.
*    Comparing only the name would refuse a legitimate claim and name a
*    colleague in another project as the holder.
*
* With no branch on one side, and no shared repository to compare, there is no
* claim identity left to assert: two detached trees at different paths are not
* the same claim.
* @param left - one binding.
* @param right - another binding.
* @returns true when they are the same claim.
*/
function sameClaim(left, right) {
	if (samePath(left.path, right.path)) return true;
	if (left.repo !== void 0 && right.repo !== void 0 && !samePath(left.repo, right.repo)) return false;
	if (left.branch !== void 0 && right.branch !== void 0) return left.branch === right.branch;
	return false;
}
/** The claimed name in prose: the branch when there is one, else the path. */
function claimName(binding) {
	return binding.branch ?? `${binding.path} (detached)`;
}
/**
* Decide whether a claim may be taken.
*
* Git is consulted before the ledger on purpose. Accusing a colleague of holding
* something that turns out not to exist is a worse answer than "there is no such
* checkout", and the ledger layer is only meaningful once the thing being
* claimed is real.
* @param query - the claim and the authorities to check it against.
* @returns the refusal, or `undefined` when the claim may be taken.
* @throws when git cannot be asked at all.
*/
async function evaluateLease(query) {
	const { binding, repo } = query;
	const refuse = (refusal) => ({
		kind: "refused",
		refusal
	});
	if (!isAbsolute(binding.path)) return refuse({
		kind: "invalid-binding",
		message: `${binding.path} is not an absolute path, so it does not name a working tree. Pass the checkout's absolute path, as git worktree list reports it.`
	});
	if (repo === void 0) return refuse({
		kind: "no-repository",
		message: `${binding.path} is not inside a git repository, so there is no working tree to claim. Bind a checkout that exists, or let the ledger allocate one.`
	});
	const entries = await listWorktrees(repo);
	const entry = entries.find((candidate) => samePath(candidate.path, binding.path));
	if (entry === void 0) return refuse({
		kind: "not-a-worktree",
		message: `${binding.path} is not a working tree of ${repo.commonDir}. An existing checkout can be listed with git worktree list.`
	});
	if (entry.prunable) return refuse({
		kind: "not-a-worktree",
		message: `${binding.path} is registered but its working tree is gone, so git reports it prunable${entry.prunableReason === void 0 ? "" : ` (${entry.prunableReason})`}. If it was moved by hand, run git worktree repair from the new location; otherwise remove the stale entry first.`
	});
	if (binding.branch !== void 0) {
		const actual = entry.branch;
		if (actual !== binding.branch) return refuse({
			kind: "branch-mismatch",
			message: `${binding.path} is on ${actual === void 0 ? "a detached HEAD" : `'${actual}'`}, not '${binding.branch}', so the binding no longer describes the checkout.`
		});
		const holder = branchHolders(entries).get(binding.branch);
		if (holder !== void 0 && !samePath(holder.path, binding.path)) return refuse({
			kind: "checked-out",
			heldAt: holder.path,
			message: `'${binding.branch}' is checked out at ${holder.path}, and a branch is held by exactly one working tree. Claim ${holder.path} instead, or use a different branch.`
		});
	}
	const claim = {
		...binding,
		repo: repo.commonDir
	};
	for (const front of query.digests) {
		if (front.report === query.report) continue;
		if (front.worktree === void 0) continue;
		if (!sameClaim(front.worktree, claim)) continue;
		if (front.status === "closed") continue;
		if (leaseState(await query.hopsOf(front.report)) !== "held") continue;
		const holders = [.../* @__PURE__ */ new Set([front.from, ...front.authors])];
		return refuse({
			kind: "held-by-report",
			heldBy: front.report,
			heldByActor: front.from,
			message: `${front.report} (opened by ${front.from}) already holds ${claimName(binding)}. A claim is held by one report at a time. Ask it to release with report_release, or to close — closing releases the claim. Its authors are ${holders.join(", ")}.`
		});
	}
	return {
		kind: "granted",
		binding: {
			path: entry.path,
			...entry.branch === void 0 ? {} : { branch: entry.branch },
			...entry.head === void 0 ? {} : { head: entry.head },
			repo: repo.commonDir,
			...binding.allocated === void 0 ? {} : { allocated: binding.allocated }
		}
	};
}
/** Longest slug kept in a branch and directory name. */
const SLUG_LIMIT = 40;
/**
* Reduce a subject to a ref-safe slug.
*
* The output alphabet is `[a-z0-9-]`, a subset of what git accepts in a ref
* name, so nothing needs escaping afterwards. That narrowness is the point: git
* forbids `~^:?*[`, `..`, `@{`, spaces, control characters, and a leading or
* trailing `.`, and a slug that can only hold lower-case letters, digits and
* interior hyphens cannot spell any of them. A subject in a non-Latin script
* reduces to nothing, which is why a name without a slug exists too.
* @param subject - the report subject.
* @returns the slug, possibly empty.
*/
function slugify(subject) {
	return subject.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, SLUG_LIMIT).replace(/-+$/g, "");
}
/**
* The name a report's checkout goes by, in both its branch and its directory.
*
* A report id is always part of it, so a checkout traces back to its report from
* `git branch` alone, and the report id is recoverable from a directory listing
* without consulting the ledger.
* @param report - report identifier.
* @param subject - the report subject, for the readable suffix.
* @returns the name.
*/
function worktreeName(report, subject) {
	const slug = slugify(subject);
	return slug === "" ? report : `${report}-${slug}`;
}
/**
* The branch a report's checkout is on.
* @param report - report identifier.
* @param subject - the report subject.
* @returns the branch name.
*/
function worktreeBranch(report, subject) {
	return `dsh/${worktreeName(report, subject)}`;
}
/**
* Where a report's checkout is created.
*
* The repository name is always a path component, so two repositories sharing a
* parent — the ordinary case for anyone with several projects — cannot allocate
* into each other's directory.
* @param repo - the repository.
* @param report - report identifier.
* @param subject - the report subject.
* @param base - base directory override, when configured.
* @returns the absolute path.
*/
function worktreePath(repo, report, subject, base) {
	const name = worktreeName(report, subject);
	return base === void 0 ? join(repo.worktreeRoot, name) : join(base, repo.repoName, name);
}
/** One configured count, or its default when it is not a usable number. */
function countSetting(value, fallback, minimum) {
	if (value === void 0) return fallback;
	return Number.isInteger(value) && value >= minimum ? value : fallback;
}
/**
* Fill in the defaults for working-tree support.
*
* A count is validated rather than trusted: `maxActive: 0` would otherwise turn
* every allocation into a permanent refusal that names no holder, and a
* fractional or negative cap would be obeyed in ways nobody meant. A value that
* cannot be honoured falls back to its documented default, which keeps the
* feature working and confinable instead of silently dead.
* @param config - the plugin configuration, when one was supplied.
* @returns the resolved runtime.
*/
function resolveWorktree(config) {
	return {
		enabled: config?.enabled === true,
		settings: {
			maxActive: countSetting(config?.maxActive, 4, 1),
			maxRetained: countSetting(config?.maxRetained, 4, 0),
			relativePaths: config?.relativePaths === true,
			...config?.root === void 0 || !isAbsolute(config.root) ? {} : { base: config.root }
		},
		onClose: config?.onClose === "remove-if-clean" ? "remove-if-clean" : "keep"
	};
}
/**
* The message shown when the active budget is full.
*
* "Wait" is useless advice unless it says for whom, and the ledger already knows
* both the holders and whether each is around — so the refusal names them, and
* names the two ways out that do not involve waiting.
* @param held - the reports currently holding a checkout.
* @param limit - the configured cap.
* @returns the refusal message.
*/
function budgetMessage(held, limit) {
	const holders = held.map((holder) => `${holder.report} -> ${holder.actor} (${holder.live ? "live" : "absent"})`).join(", ");
	return `the working-tree budget is full (${held.length} of ${limit} held). Held by: ${holders}. Wait for one of these to finish, hand one back with report_release, or close its report — closing releases the claim.`;
}
/**
* Decide what to allocate, or refuse.
*
* One pass over the ledger yields both answers: which checkouts are held now,
* and which ended claims left one behind. Only the held set can refuse the
* allocation (the active budget); the ended set is examined only to correct
* stale beliefs and to count what remains on disk. **Nothing is deleted here.**
*
* A checkout a live report *adopted* is still named by the closed report that
* made it. Its ended binding must not be mistaken for a vanished checkout just
* because someone else is working in it, so a live holder skips the stale check.
* @param query - the allocation and the ledger it must fit into.
* @param settings - the resolved settings.
* @returns the plan, or the refusal.
*/
async function planAllocation(query, settings) {
	if (hasSubmodules(query.repo)) return {
		kind: "submodules",
		message: `${query.repo.repoRoot} uses submodules (it has a .gitmodules file). Git does not recommend multiple checkouts of a superproject, and a linked worktree containing submodules cannot be moved, so the ledger will not allocate one here.`
	};
	if (settings.relativePaths) {
		const refusal = relativePathsRefusal(query.version ?? await gitVersion(query.repo.commonDir));
		if (refusal !== void 0) return {
			kind: "git-version",
			message: `${refusal}. Allocate without relative paths (set worktree.relativePaths: false), or upgrade git.`
		};
	}
	const held = [];
	const liveClaims = [];
	const ended = [];
	for (const front of query.digests) {
		if (front.report === query.report) continue;
		const binding = front.worktree;
		if (binding === void 0) continue;
		const state = leaseState(await query.hopsOf(front.report));
		if (state === "held") {
			held.push({
				report: front.report,
				actor: front.from,
				live: query.isLive(front.from)
			});
			if (front.status !== "closed") liveClaims.push({
				report: front.report,
				worktree: binding
			});
			continue;
		}
		if (state !== "released" || front.status !== "closed" || binding.allocated !== true) continue;
		ended.push({
			report: front.report,
			binding
		});
	}
	if (held.length >= settings.maxActive) return {
		kind: "budget",
		message: budgetMessage(held, settings.maxActive)
	};
	const stale = [];
	let retained = 0;
	for (const candidate of ended) {
		if (candidate.binding.repo === void 0 || !samePath(candidate.binding.repo, query.repo.commonDir)) continue;
		if (liveClaims.find((live) => samePath(live.worktree.path, candidate.binding.path)) !== void 0) continue;
		const reality = await inspectCheckout(candidate.binding.path);
		if (reality.presence === "missing") {
			stale.push({
				report: candidate.report,
				path: candidate.binding.path
			});
			continue;
		}
		if (reality.presence === "not-a-worktree") {
			stale.push({
				report: candidate.report,
				path: candidate.binding.path,
				detail: "exists but is no longer a working tree of the repository"
			});
			continue;
		}
		retained++;
	}
	return {
		binding: {
			path: worktreePath(query.repo, query.report, query.subject, settings.base),
			branch: worktreeBranch(query.report, query.subject),
			repo: query.repo.commonDir,
			allocated: true
		},
		retained,
		stale
	};
}
//#endregion
//#region src/report/maintenance.ts
/**
* The maintenance view: what the ledger thinks it owns, and what is true of it.
*
* This exists because of an asymmetry the design accepts deliberately. A working
* tree is not a first-class object in the ledger — it is a field on a report plus
* a directory on disk — so there is no index to consult when an operator asks
* "what checkouts are out there, and is any of it broken?". The answer has to be
* assembled from the reports and from git, every time, and that is what this
* module does.
*
* It **reports and never repairs**. Nothing here removes, prunes or reclaims: a
* checkout moved by hand still works from its own side while git calls it
* dangling, so an automatic prune destroys live work, and the whole point of a
* maintenance view is to let a human decide with the facts in front of them.
*
* @module dsh-report-ledger/report/maintenance
*/
/**
* Assemble the maintenance view.
*
* Two passes, because they cost different things: the first asks the ledger what
* it believes (cheap), the second asks git what is true (one `worktree list` per
* repository, plus one `status` per checkout that is actually on disk).
* @param deps - the ledger readers.
* @param settings - the configured limits.
* @param enabled - whether allocation is on in this deployment.
* @returns the view.
*/
async function buildWorktreeReport(deps, settings, enabled) {
	const digests = await deps.listReports();
	const records = [];
	for (const front of digests) {
		const binding = front.worktree;
		if (binding === void 0) continue;
		const reality = await inspectCheckout(binding.path);
		const onDisk = reality.presence !== "missing";
		records.push({
			report: front.report,
			subject: front.subject,
			status: front.status,
			path: binding.path,
			...binding.branch === void 0 ? {} : { branch: binding.branch },
			...binding.head === void 0 ? {} : { head: binding.head },
			...binding.repo === void 0 ? {} : { repo: binding.repo },
			allocated: binding.allocated === true,
			state: leaseState(await deps.readHops(front.report)),
			onDisk,
			presence: reality.presence,
			...reality.presence === "worktree" ? { clean: await isWorktreeClean(binding.path) } : {},
			prunable: false
		});
	}
	const byRepo = /* @__PURE__ */ new Map();
	for (const record of records) {
		const key = record.repo ?? record.path;
		const bucket = byRepo.get(key);
		if (bucket === void 0) byRepo.set(key, [record]);
		else bucket.push(record);
	}
	const warnings = [];
	const unmanaged = [];
	const dangling = [];
	const prunable = [];
	for (const bucket of byRepo.values()) {
		const first = bucket[0];
		if (first === void 0) continue;
		const repo = await resolveRepo(first.path) ?? (first.repo === void 0 ? void 0 : await resolveRepo(first.repo));
		if (repo === void 0) {
			warnings.push(`the repository holding ${bucket.map((record) => record.report).join(", ")} could not be resolved, so those checkouts were not inspected`);
			continue;
		}
		let entries;
		try {
			entries = await listWorktrees(repo);
		} catch (error) {
			warnings.push(`git could not list the working trees of ${repo.commonDir}: ${error instanceof Error ? error.message : String(error)}`);
			continue;
		}
		for (const entry of entries) if (entry.prunable) {
			prunable.push(entry.path);
			dangling.push(entry.path);
		}
		for (const entry of entries) {
			if (entry.bare || entry.prunable || samePath(entry.path, repo.repoRoot)) continue;
			if (records.some((record) => samePath(record.path, entry.path))) continue;
			unmanaged.push(entry.path);
		}
	}
	const resolved = records.map((record) => prunable.some((path) => samePath(path, record.path)) ? {
		...record,
		prunable: true
	} : record);
	const active = resolved.filter((record) => record.state === "held").length;
	const retained = resolved.filter((record) => record.state === "released" && record.onDisk && record.presence === "worktree").length;
	for (const record of resolved) {
		if (record.presence === "not-a-worktree") {
			warnings.push(`the directory at ${record.path} (${record.report}) is no longer a working tree; it is not counted as retained. Move it back, repair it, or remove it by hand.`);
			continue;
		}
		if (record.state === "held" && !record.onDisk) warnings.push(`${record.report} holds a claim on ${record.path}, and that checkout is no longer on disk. Release the claim, or close the report — closing releases it.`);
		if (record.state === "released" && !record.onDisk) warnings.push(`${record.report}'s bound checkout at ${record.path} is gone, and the ledger still records the claim as released rather than reclaimed. The next allocation will note that it is gone.`);
		if (record.clean === false && record.state !== "held") warnings.push(`the kept checkout at ${record.path} (${record.report}) has uncommitted work; it must be cleaned up or removed by hand.`);
		if (record.state === "released" && record.onDisk && record.presence === "worktree" && record.clean === true && record.branch !== void 0) {
			const unmerged = await unmergedCommitCount(record.path, record.branch);
			if (unmerged !== void 0 && unmerged.count > 0) warnings.push(`${record.report}'s kept checkout at ${record.path} has ${unmerged.count} commit(s) on '${record.branch}' not merged into '${unmerged.base}'. Merge it or remove the checkout; nothing deletes or merges it automatically.`);
		}
	}
	if (retained > settings.maxRetained) warnings.push(`${retained} checkouts are kept on disk past the warning threshold of ${settings.maxRetained}. Nothing is deleted automatically; close reports with worktree:"remove-if-clean" or clean them up by hand.`);
	const uniqueDangling = [...new Set(dangling)].sort();
	for (const path of uniqueDangling) warnings.push(`git reports the worktree entry at ${path} as dangling. If it was moved by hand, run git worktree repair from the new location; otherwise prune the stale entry.`);
	for (const path of unmanaged) warnings.push(`git has a working tree no report is bound to: ${path}. A report can adopt it with report_lease.`);
	resolved.sort((left, right) => left.report.localeCompare(right.report));
	return {
		generatedAt: Date.now(),
		enabled,
		limits: {
			maxActive: settings.maxActive,
			maxRetained: settings.maxRetained
		},
		active,
		retained,
		records: resolved,
		unmanaged: [...new Set(unmanaged)].sort(),
		dangling: uniqueDangling,
		warnings
	};
}
//#endregion
//#region src/report/roster.ts
/**
* The peer roster: who exists, how they relate to the caller, and who may be
* addressed.
*
* The harness records lineage durably (`SessionHeader.parentSession`) but nothing
* else about relationships, and it has no notion of an agent that started an
* independent peer rather than a subordinate. A peer session is deliberately a
* *root* session — not a child — so that it survives the delegating agent, owns
* its own preset and lifecycle, and is not counted against a delegation budget.
* That choice means lineage cannot express the relationship, so this module keeps
* the one record that can: an append-only peer log beside the ledger.
*
* The log is the relationship record, not an authority gate. DSH's delegation
* seam refuses non-adjacent messaging with the note that "other agents,
* ancestors, teams, workflows, and hosts remain rejected until an explicit
* authority protocol has a production consumer". This plugin does not claim to
* be that consumer for its own tools: report_send and report_cc are open to any
* session id by design, because reaching out through the ledger is how contact
* is established in the first place. What {@link holdsChannelTo} and {@link
* buildRoster} provide is **classification for display and discovery** — lineage
* in either direction, a sibling under the same parent, a prior recorded
* exchange, and a session the caller started — so an agent can see who it is
* related to instead of guessing. Nothing in the delivery path consults it, and
* the docs must not imply otherwise.
*
* @module dsh-report-ledger/report/roster
*/
/** Append-only peer log file name. */
const PEER_LOG = "peers.jsonl";
/**
* Absolute path of the peer log.
* @returns the path.
*/
function peerLogPath() {
	return join(ledgerRoot(), PEER_LOG);
}
/** Read one string field, tolerating absent values. */
function str$1(source, key) {
	const value = source[key];
	return typeof value === "string" && value !== "" ? value : void 0;
}
/**
* Append one peer record.
* @param record - the record to persist.
*/
async function appendPeer(record) {
	await mkdir(ledgerRoot(), { recursive: true });
	await appendFile(peerLogPath(), `${JSON.stringify(record)}\n`, "utf8");
}
/**
* Read the whole peer log.
*
* A malformed line is skipped rather than allowed to poison the roster: the file
* is append-only and human-editable, so robustness beats strictness here.
* @returns every readable record, oldest first.
*/
async function readPeers() {
	let raw;
	try {
		raw = await readFile(peerLogPath(), "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
	const records = [];
	for (const line of raw.split("\n")) {
		const text = line.trim();
		if (text === "") continue;
		let value;
		try {
			value = JSON.parse(text);
		} catch {
			continue;
		}
		if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
		const entry = value;
		const sessionId = str$1(entry, "sessionId");
		const startedBy = str$1(entry, "startedBy");
		if (sessionId === void 0 || startedBy === void 0) continue;
		const name = str$1(entry, "name");
		const cwd = str$1(entry, "cwd");
		records.push({
			sessionId,
			startedBy,
			startedAt: typeof entry.startedAt === "number" ? entry.startedAt : 0,
			...name === void 0 ? {} : { name },
			...cwd === void 0 ? {} : { cwd }
		});
	}
	return records;
}
/** Walk the ancestor chain of one session. */
function ancestorsOf(byId, id) {
	const ancestors = /* @__PURE__ */ new Set();
	let cursor = byId.get(id)?.header.parentSession;
	for (let step = 0; typeof cursor === "string" && cursor !== "" && step <= byId.size; step++) {
		if (ancestors.has(cursor)) break;
		ancestors.add(cursor);
		cursor = byId.get(cursor)?.header.parentSession;
	}
	return ancestors;
}
/** Collect every descendant of one session. */
function descendantsOf(children, id) {
	const found = /* @__PURE__ */ new Set();
	const queue = [id];
	while (queue.length > 0) {
		const current = queue.shift();
		for (const child of children.get(current) ?? []) {
			if (found.has(child)) continue;
			found.add(child);
			queue.push(child);
		}
	}
	return found;
}
/**
* Build the roster the caller sees.
*
* Classification is ordered by how strong the relationship is, and the first
* match wins: an ancestor that is also a ledger contact is reported as an
* ancestor, because that is the channel the caller should reason about.
* @param input - the roster inputs.
* @returns the rows, strongest relation first, capped at the limit.
*/
function buildRoster(input) {
	const byId = /* @__PURE__ */ new Map();
	const children = /* @__PURE__ */ new Map();
	for (const record of input.records) {
		const id = record.header?.id;
		if (typeof id !== "string" || id === "") continue;
		byId.set(id, record);
		const parent = record.header.parentSession;
		if (typeof parent === "string" && parent !== "") {
			const bucket = children.get(parent);
			if (bucket === void 0) children.set(parent, [id]);
			else bucket.push(id);
		}
	}
	const ancestors = ancestorsOf(byId, input.self);
	const descendants = descendantsOf(children, input.self);
	const selfParent = byId.get(input.self)?.header.parentSession;
	const siblings = /* @__PURE__ */ new Set();
	if (typeof selfParent === "string" && selfParent !== "") {
		for (const sibling of children.get(selfParent) ?? []) if (sibling !== input.self) siblings.add(sibling);
	}
	const started = /* @__PURE__ */ new Set();
	const names = /* @__PURE__ */ new Map();
	for (const peer of input.peers) {
		if (peer.startedBy !== input.self) continue;
		started.add(peer.sessionId);
		if (peer.name !== void 0) names.set(peer.sessionId, peer.name);
	}
	const contacts = /* @__PURE__ */ new Map();
	for (const front of input.reports) {
		const others = /* @__PURE__ */ new Set([
			front.from,
			...front.to,
			...front.cc,
			...front.authors
		]);
		if (!others.has(input.self)) continue;
		for (const other of others) {
			if (other === input.self || other === "") continue;
			const existing = contacts.get(other);
			if (existing === void 0) contacts.set(other, {
				reports: 1,
				lastActivity: front.updated
			});
			else {
				existing.reports += 1;
				if (front.updated > existing.lastActivity) existing.lastActivity = front.updated;
			}
		}
	}
	const rows = [];
	const candidates = new Set(byId.keys());
	for (const id of started) candidates.add(id);
	for (const id of contacts.keys()) candidates.add(id);
	for (const id of candidates) {
		if (id === input.self) continue;
		const record = byId.get(id);
		const live = input.liveIds.has(id);
		if (input.scope === "live" && !live) continue;
		let relation;
		if (ancestors.has(id)) relation = "ancestor";
		else if (descendants.has(id)) relation = "descendant";
		else if (siblings.has(id)) relation = "sibling";
		else if (started.has(id)) relation = "started";
		else if (contacts.has(id)) relation = "contact";
		else if (input.scope === "live" || input.scope === "all") relation = "co-present";
		if (relation === void 0) continue;
		const contact = contacts.get(id);
		const title = input.titles.get(id);
		const name = names.get(id);
		const depth = record?.header.delegationDepth;
		rows.push({
			sessionId: id,
			relation,
			live,
			reports: contact?.reports ?? 0,
			...title === void 0 ? {} : { title },
			...name === void 0 ? {} : { name },
			...depth === void 0 ? {} : { depth },
			...contact === void 0 ? {} : { lastActivity: contact.lastActivity }
		});
	}
	const rank = {
		ancestor: 0,
		descendant: 1,
		sibling: 2,
		started: 3,
		contact: 4,
		"co-present": 5
	};
	rows.sort((left, right) => rank[left.relation] - rank[right.relation] || Number(right.live) - Number(left.live) || (right.lastActivity ?? 0) - (left.lastActivity ?? 0) || left.sessionId.localeCompare(right.sessionId));
	return rows.slice(0, Math.max(0, input.limit));
}
/**
* The relationship predicate behind the roster's classification.
*
* Lineage in either direction, a sibling under the same parent, or a session
* the caller started. It is deliberately **not** consulted before delivery:
* report_send / report_cc accept any session id by design, so this answers a
* display-and-discovery question, not an authorization one.
*
* A ledger contact is deliberately **not** sufficient on its own for a fresh
* channel — reaching out through the ledger is how contact is established, and
* the recorded exchange is what makes the relationship real.
* @param input - the roster inputs (scope and limit are ignored).
* @param target - the session id being addressed.
* @returns true when the relationship classifier places the two in contact.
*/
function holdsChannelTo(input, target) {
	if (target === input.self || target === "") return false;
	const byId = /* @__PURE__ */ new Map();
	const children = /* @__PURE__ */ new Map();
	for (const record of input.records) {
		const id = record.header?.id;
		if (typeof id !== "string" || id === "") continue;
		byId.set(id, record);
		const parent = record.header.parentSession;
		if (typeof parent === "string" && parent !== "") {
			const bucket = children.get(parent);
			if (bucket === void 0) children.set(parent, [id]);
			else bucket.push(id);
		}
	}
	if (ancestorsOf(byId, input.self).has(target)) return true;
	if (descendantsOf(children, input.self).has(target)) return true;
	const selfParent = byId.get(input.self)?.header.parentSession;
	if (typeof selfParent === "string" && selfParent !== "" && (children.get(selfParent) ?? []).includes(target)) return true;
	if (byId.get(target)?.header.parentSession === input.self) return true;
	return input.peers.some((peer) => peer.startedBy === input.self && peer.sessionId === target);
}
/** How long a caller waits for evidence about a peer's first turn, by default. */
const DEFAULT_RECEIPT_MS = 1500;
/** Terminal escape and control sequences a session title must not carry. */
const OSC_SEQUENCE = /(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu;
const CSI_SEQUENCE = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu;
const ESC_SEQUENCE = /\u001B[@-_]/gu;
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;
const DIRECTIONAL_CONTROL = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu;
/** Truncate text to a UTF-8 byte budget without splitting a code point. */
function truncateUtf8(input, maxBytes) {
	if (Buffer$1.byteLength(input, "utf8") <= maxBytes) return input;
	let used = 0;
	let output = "";
	for (const character of input) {
		const bytes = Buffer$1.byteLength(character, "utf8");
		if (used + bytes > maxBytes) break;
		output += character;
		used += bytes;
	}
	return output;
}
/**
* Normalize one title this plugin is about to give a peer session.
*
* Shape mirrors the harness's own accepted-title rules (strip terminal escapes,
* C0/C1 controls and directional controls, collapse whitespace to one line, then
* truncate to the byte budget) because the value is written onto the session log
* directly rather than handed to the title service for normalization.
*
* The reason it is this plugin that writes it: the harness derives a session
* title only from `user/message` events whose source is `user`. A peer's first
* message is its assignment, delivered by this plugin, and no human ever types
* into it — so the title service has nothing to work from and the session list
* shows the localized "untitled" row. A starter that has just opened a partner
* would be unable to find it again by name.
* @param input - the starter's name for the peer, or its assignment subject.
* @returns a one-line title within the byte budget, or `undefined` when nothing printable is left.
*/
function peerSessionTitle(input) {
	if (input === void 0) return void 0;
	const cleaned = input.replace(OSC_SEQUENCE, "").replace(CSI_SEQUENCE, "").replace(ESC_SEQUENCE, "").replace(CONTROL_CHARACTER, "").replace(DIRECTIONAL_CONTROL, "").replace(/\s+/gu, " ").trim();
	if (cleaned === "") return void 0;
	const title = truncateUtf8(cleaned, 80).trimEnd();
	return title === "" ? void 0 : title;
}
/** The peer service. */
var PeerService = class {
	#host;
	#maxPeers;
	/**
	* @param host - harness capabilities.
	* @param maxPeers - cap on peers one session may start.
	*/
	constructor(host, maxPeers = 8) {
		this.#host = host;
		this.#maxPeers = typeof maxPeers === "number" && Number.isInteger(maxPeers) && maxPeers > 0 ? maxPeers : 8;
	}
	/** Assemble the shared roster inputs for one caller. */
	async #inputs(self) {
		const [records, reports, peers] = await Promise.allSettled([
			this.#host.listSessionRecords(),
			this.#host.listReports(),
			readPeers()
		]);
		return {
			self,
			records: records.status === "fulfilled" ? records.value : [],
			liveIds: this.#host.liveIds(),
			peers: peers.status === "fulfilled" ? peers.value : [],
			reports: reports.status === "fulfilled" ? reports.value : [],
			titles: /* @__PURE__ */ new Map()
		};
	}
	/**
	* List the sessions this caller can see.
	* @param self - the caller's session id.
	* @param options - scope and row cap.
	* @returns the roster rows.
	*/
	async roster(self, options = {}) {
		const scope = options.scope ?? "related";
		const limit = options.limit === void 0 || options.limit <= 0 ? 40 : Math.min(options.limit, 200);
		const rows = buildRoster({
			...await this.#inputs(self),
			scope,
			limit
		});
		if (rows.length === 0) return rows;
		const titles = await this.#host.readTitles(rows.map((row) => row.sessionId));
		return rows.map((row) => {
			const title = titles.get(row.sessionId);
			return title === void 0 ? row : {
				...row,
				title
			};
		});
	}
	/**
	* How many peers one session has already started.
	* @param self - the caller's session id.
	* @returns the count.
	*/
	async startedCount(self) {
		const peers = await readPeers();
		return new Set(peers.filter((peer) => peer.startedBy === self).map((peer) => peer.sessionId)).size;
	}
	/**
	* Classify the relationship for display and discovery.
	*
	* This is **not** an authorization check before delivery: report_send and
	* report_cc accept any session id by design, because reaching out through the
	* ledger is how contact is established. Nothing in the delivery path consults
	* this predicate; it answers the narrower question the roster shows.
	* @param self - the caller's session id.
	* @param target - the session being addressed.
	* @returns true when the relationship classifier places them in contact.
	*/
	async holdsChannel(self, target) {
		return holdsChannelTo(await this.#inputs(self), target);
	}
	/**
	* Observe what became of a peer's first turn.
	*
	* Not a status check: it is the honest answer to "did the thing I just handed
	* this peer actually start working?" — the question a bare `delivered` cannot
	* answer. Call it after the assignment report has been delivered.
	* @param sessionId - the peer session to observe.
	* @param timeoutMs - how long a still-running turn is awaited before being reported as running.
	* @returns the observation, or `undefined` when the peer is not resident.
	*/
	async receipt(sessionId, timeoutMs = DEFAULT_RECEIPT_MS) {
		return await this.#host.confirmPeer(sessionId, timeoutMs);
	}
	/**
	* Register one freshly created peer with the workspace registry, if the
	* deployment has one, and never let the attempt be fatal.
	*
	* Three outcomes are possible and only one is a defect: no hook means there are
	* no groups to join, an unmatched directory is a legitimate ungrouped peer, and
	* anything that throws or answers with an unusable shape is reported back as a
	* failure for the caller to see.
	* @param sessionId - the peer session that now exists.
	* @param cwd - the directory it was created in, when one was inherited or supplied.
	* @returns the outcome, or `undefined` when this host implements no registration.
	*/
	async #register(sessionId, cwd) {
		if (this.#host.attachToWorkspace === void 0) return void 0;
		try {
			const result = await this.#host.attachToWorkspace({
				sessionId,
				...cwd === void 0 ? {} : { cwd }
			});
			if (result === null || typeof result !== "object" || typeof result.outcome !== "string") return {
				outcome: "failed",
				warning: `the workspace host answered with ${JSON.stringify(result)}`
			};
			return result;
		} catch (error) {
			return {
				outcome: "failed",
				warning: error instanceof Error ? error.message : String(error)
			};
		}
	}
	/**
	* Open one independent peer session.
	*
	* The peer is recorded before it is returned, so the relationship survives even
	* if the caller's next step fails. Nothing here disposes the handle: the
	* handle's `dispose()` removes the session from the store, which is exactly
	* wrong for a partner that must outlive this turn.
	* @param self - the caller's session id.
	* @param input - the task, optional name, and optional session title.
	* @returns the created peer.
	* @throws when the task is empty, the name is unusable, or the cap is reached.
	*/
	async start(self, input) {
		if (input.task.trim() === "") throw new Error("report-ledger: peer_start requires a non-empty task");
		const name = input.name?.trim() || void 0;
		if (name !== void 0 && [...name].length > 60) throw new Error("report-ledger: peer_start name must be 60 characters or fewer");
		const title = peerSessionTitle(input.title ?? name);
		const already = await this.startedCount(self);
		if (already >= this.#maxPeers) throw new Error(`report-ledger: this session has already started ${already} peers (lifetime limit ${this.#maxPeers}, counting peers that are no longer resident or that died on their first turn); reuse an existing peer by sending it a report instead of opening another, or recover a slot as a human act: back up \$DSH_HOME/report-ledger/peers.jsonl, then delete the lines of peers that are finished`);
		const cwd = input.cwd ?? this.#host.selfCwd(self);
		const sessionId = `session-${randomUUID()}`;
		const created = await this.#host.createPeer({
			sessionId,
			startedBy: self,
			...cwd === void 0 ? {} : { cwd },
			...title === void 0 ? {} : { title }
		});
		const workspace = await this.#register(created.id, cwd);
		try {
			await appendPeer({
				sessionId: created.id,
				startedBy: self,
				startedAt: Date.now(),
				...name === void 0 ? {} : { name },
				...cwd === void 0 ? {} : { cwd }
			});
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			const failure = /* @__PURE__ */ new Error(`report-ledger: peer ${created.id} was created, but its roster record could not be written (${reason}). The peer is alive and is NOT counted against the lifetime budget; address it later with report_send (to=${created.id}) and keep any checkout it was given.`);
			failure.peerCreated = true;
			failure.sessionId = created.id;
			throw failure;
		}
		return {
			sessionId: created.id,
			started: already + 1,
			...name === void 0 ? {} : { name },
			...title === void 0 ? {} : { title },
			...cwd === void 0 ? {} : { cwd },
			...created.permission === void 0 ? {} : { permission: created.permission },
			...workspace === void 0 ? {} : { workspace }
		};
	}
	/**
	* Bring one of the caller's peers back, or say plainly why it cannot be.
	*
	* The authority rule is the point of this method, so it is checked before any
	* side effect: only the session whose roster line started the peer may wake it,
	* and a refusal names that session so the caller can hand the job over instead
	* of retrying. Two refusals are deliberately not errors of the same kind:
	*
	*  - **no roster line at all** means the plugin never started it (a subagent, a
	*    GUI session, a session from another deployment). Waking those is the
	*    harness's business; here the answer is the ledger's other tools.
	*  - **somebody else's line** means the relationship exists, it just is not the
	*    caller's. Naming the starter turns a dead end into a hand-off.
	*
	* A resume failure is wrapped rather than passed through: the host's message is
	* kept verbatim, but the caller also needs to know that nothing was delivered
	* and that the obligation is still owed — otherwise a failed wake reads exactly
	* like a queue that will be delivered later, which is the misunderstanding this
	* whole capability exists to end.
	* @param self - the calling session id.
	* @param sessionId - the peer to wake.
	* @param options - whether to actually resume it; see {@link WakeOptions}.
	* @returns what was found and what was done.
	* @throws when the target is not one of the caller's peers, or cannot be resumed.
	*/
	async wake(self, sessionId, options = {}) {
		const target = sessionId.trim();
		if (target === "") throw new Error("report-ledger: peer_wake needs a session id");
		if (target === self) throw new Error("report-ledger: a session cannot wake itself — it is already resident. Pick the peer you mean with peer_list.");
		const peers = await readPeers();
		let record;
		for (let index = peers.length - 1; index >= 0; index -= 1) {
			const candidate = peers[index];
			if (candidate !== void 0 && candidate.sessionId === target) {
				record = candidate;
				break;
			}
		}
		if (record === void 0) throw new Error(`report-ledger: ${target} has no line in the peer log, so this plugin did not start it and there is nothing here to resume it with. Waking a session somebody else created is the harness's job: address it with report_send (the hand-off is held until it returns), or move the obligation with report_transfer / report_handover.`);
		if (record.startedBy !== self) throw new Error(`report-ledger: ${target} was started by ${record.startedBy}, and only that session may wake it. Address it with report_send (the hand-off is held until it returns), or ask ${record.startedBy} to wake it.`);
		const name = record.name === void 0 ? {} : { name: record.name };
		const resident = this.#host.liveIds().has(target);
		if (resident || options.resume === false) return {
			sessionId: target,
			startedBy: record.startedBy,
			resident,
			resumed: false,
			...name
		};
		try {
			await this.#host.resumePeer({
				sessionId: target,
				startedBy: self
			});
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(`report-ledger: ${target} could not be resumed (${reason}). Nothing was delivered — the hand-offs are still owed to it. If it is not coming back, move them with report_transfer (to a session that is resident) or retire it with report_handover.`);
		}
		return {
			sessionId: target,
			startedBy: record.startedBy,
			resident: false,
			resumed: true,
			...name
		};
	}
	/**
	* Give one of the caller's peers a session title, or keep the title it has.
	*
	* Naming is deliberately not folded into {@link PeerService.wake}: waking is
	* about making an absent session reachable, while naming is about the "untitled"
	* row a caller sees in the session list — and those two answers disagree exactly
	* where it matters, because a peer that never left is never woken but is still
	* untitled if it was started before this plugin titled sessions.
	*
	* The host decides whether anything is written: it keeps any title the session
	* already carries (a human rename outranks the name its starter gave it) and
	* answers `false` for a session that is not resident. Authority follows the
	* roster for the same reason waking does — this writes onto somebody's session
	* log, so only the session that started the peer may do it — but a refusal here is
	* just `false`, because naming is a courtesy and not a command.
	* @param self - the calling session id.
	* @param sessionId - the peer to name.
	* @returns whether a title was written.
	*/
	async ensureTitle(self, sessionId) {
		const target = sessionId.trim();
		if (target === "") return false;
		if (target === self) return false;
		const peers = await readPeers();
		let record;
		for (let index = peers.length - 1; index >= 0; index -= 1) {
			const candidate = peers[index];
			if (candidate !== void 0 && candidate.sessionId === target) {
				record = candidate;
				break;
			}
		}
		if (record === void 0 || record.startedBy !== self) return false;
		const title = peerSessionTitle(record.name);
		if (title === void 0) return false;
		return this.#host.nameSession?.({
			sessionId: target,
			title
		}) === true;
	}
};
//#endregion
//#region src/report/route.ts
/** Path of the subtree + digest listing. */
const TIMELINE_PATH = "/api/report-ledger/timeline";
/** Path of one report's detail. */
const REPORT_PATH = "/api/report-ledger/report";
/**
* Path of the working-tree maintenance view.
*
* Registered whatever the feature's state, so an operator asking "is anything
* out there?" gets an answer even when the answer is "nothing, and allocation is
* off". A 404 would be indistinguishable from a typo.
*/
const WORKTREES_PATH = "/api/report-ledger/worktrees";
/** Longest accepted root session id. */
const MAX_ID_LENGTH = 200;
/** Conservative session-id shape: no separators that could escape a query. */
const SESSION_ID = /^[A-Za-z0-9._:-]+$/;
/** Report id shape. */
const REPORT_ID = /^R-\d{4,}$/;
/**
* Whether a TCP peer address is loopback.
* @param address - `socket.remoteAddress`.
* @returns true for IPv4 loopback, IPv6 loopback, and IPv4-mapped loopback.
*/
function isLoopbackAddress(address) {
	if (typeof address !== "string" || address === "") return false;
	if (address === "::1") return true;
	const mapped = address.startsWith("::ffff:") ? address.slice(7) : address;
	return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(mapped);
}
/**
* Whether a parsed hostname is loopback.
* @param hostname - `URL.hostname` of the request authority.
* @returns true for the loopback names only.
*/
function isLoopbackHostname(hostname) {
	return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}
/** Parse a `Host` header into a canonical authority plus its URL. */
function parseAuthority(host) {
	if (!/^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/.test(host) && !/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return void 0;
	let url;
	try {
		url = new URL(`http://${host}`);
	} catch {
		return;
	}
	if (url.username !== "" || url.password !== "" || url.pathname !== "/") return void 0;
	return {
		canonical: url.host,
		url
	};
}
/** Whether the browser's own same-origin markers agree with this authority. */
function isSameOriginRequest(request, hostUrl) {
	if (request.headers["sec-fetch-site"] === "cross-site") return false;
	const origin = request.headers.origin;
	if (origin === void 0) return true;
	try {
		return new URL(origin).host === hostUrl.host;
	} catch {
		return false;
	}
}
/**
* Decide whether one request may read this plugin's data.
* @param request - the incoming request.
* @returns true only for a canonical loopback, same-origin read.
*/
function isTrustedRequest(request) {
	if (!isLoopbackAddress(request.socket?.remoteAddress)) return false;
	const host = request.headers.host;
	if (typeof host !== "string") return false;
	const parsed = parseAuthority(host);
	if (parsed === void 0 || parsed.canonical !== host.toLowerCase()) return false;
	if (!isLoopbackHostname(parsed.url.hostname)) return false;
	return isSameOriginRequest(request, parsed.url);
}
/**
* Write one JSON response with the headers this surface always wants.
*
* Every JSON answer, including a refusal or a method rejection, goes through
* this one function: a response that skipped it would be the only one on the
* surface not marked uncacheable and not marked as opaque JSON.
* @param response - the response to fill.
* @param status - HTTP status.
* @param body - the JSON envelope.
* @param extra - route-specific headers (e.g. `allow` on a 405).
*/
function writeJson(response, status, body, extra = {}) {
	const payload = JSON.stringify(body);
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"referrer-policy": "no-referrer",
		"x-content-type-options": "nosniff",
		...extra
	});
	response.end(payload);
}
/** Answer a refusal without revealing whether the resource exists. */
function refuse(response, status, code) {
	writeJson(response, status, {
		ok: false,
		code
	});
}
/**
* Wrap one read-only handler with the shared guard, method check, and error
* containment: a failing data source must surface as a JSON error, never as an
* unhandled rejection inside the web server.
* @param log - where a contained failure's detail goes instead of the response.
* @param work - the handler body, receiving the request URL.
* @returns a route handler.
*/
function guarded(log, work) {
	return async (request, response) => {
		try {
			if (!isTrustedRequest(request)) {
				refuse(response, 403, "untrusted-request");
				return;
			}
			if (request.method !== "GET" && request.method !== "HEAD") {
				writeJson(response, 405, {
					ok: false,
					code: "method-not-allowed"
				}, { allow: "GET, HEAD" });
				return;
			}
			await work(new URL(request.url ?? "/", "http://localhost"), response);
		} catch (error) {
			log?.(`report-ledger: read request failed: ${error instanceof Error ? error.message : String(error)}`);
			refuse(response, 500, "internal-error");
		}
	};
}
/**
* Build the timeline handler.
* @param deps - data sources.
* @returns the route handler.
*/
function createTimelineHandler(deps) {
	return guarded(deps.log, async (url, response) => {
		const requested = url.searchParams.get("scope");
		if (requested !== null && requested !== "tree" && requested !== "all") {
			refuse(response, 400, "invalid-scope");
			return;
		}
		if (requested === "all") {
			writeJson(response, 200, {
				ok: true,
				value: await deps.timeline("all", "")
			});
			return;
		}
		const root = url.searchParams.get("root") ?? "";
		if (root === "" || root.length > MAX_ID_LENGTH || !SESSION_ID.test(root)) {
			refuse(response, 400, "invalid-root");
			return;
		}
		writeJson(response, 200, {
			ok: true,
			value: await deps.timeline("tree", root)
		});
	});
}
/**
* Build the working-tree maintenance handler.
*
* Read-only and unparameterised: it answers one question — what checkouts does
* the ledger know about, and what is true of them — with no way to change any of
* it. Repair stays a human decision made from these facts.
* @param deps - data sources.
* @returns the route handler.
*/
function createWorktreesHandler(deps) {
	return guarded(deps.log, async (_url, response) => {
		writeJson(response, 200, {
			ok: true,
			value: await deps.worktrees()
		});
	});
}
/**
* Build the single-report handler.
* @param deps - data sources.
* @returns the route handler.
*/
function createReportHandler(deps) {
	return guarded(deps.log, async (url, response) => {
		const id = url.searchParams.get("id") ?? "";
		if (!REPORT_ID.test(id)) {
			refuse(response, 400, "invalid-report-id");
			return;
		}
		const detail = await deps.report(id);
		if (detail === void 0) {
			refuse(response, 404, "unknown-report");
			return;
		}
		writeJson(response, 200, {
			ok: true,
			value: detail
		});
	});
}
//#endregion
//#region src/report/assets.ts
/**
* What one session still owns in the ledger.
*
* A handover needs an answer no single file holds: the reports this session is
* responsible for, the checkouts its ownership is holding, and the hand-offs it
* has been addressed but never received. All three are derived from the same two
* streams the rest of the plugin reads — the digests for identity, the hop stream
* for state — so a handover can never describe an obligation the ledger does not
* contain, and a hand-edited digest cannot invent one.
*
* Pure on purpose: enumeration is the part that decides what a retirement will
* touch, so it is checked deterministically rather than inferred from a live run.
*
* @module dsh-report-ledger/report/assets
*/
/**
* Whether a session owns a digest.
*
* Kept identical to the service's ownership rule — originator or co-author — so a
* handover never lists something the service would refuse to let the session act
* on, and never omits something it would allow.
* @param front - the report digest.
* @param session - session id.
* @returns true when the session may act as an owner.
*/
function owns(front, session) {
	return front.from === session || front.authors.includes(session);
}
/**
* Whether a report could possibly concern a session.
*
* A cheap prefilter, not an authority check: a session can only own what names it
* as originator or co-author, and can only be owed what addressed it. Requiring
* the hop stream for every report in the ledger would make a handover read the
* whole ledger; this narrows it to the handful that can matter.
* @param front - the report digest.
* @param session - session id.
* @returns true when the digest names the session.
*/
function mentions(front, session) {
	return owns(front, session) || front.to.includes(session) || front.cc.includes(session);
}
/**
* Enumerate what one session still holds.
* @param pieces - the reports to scan, already narrowed by {@link mentions}.
* @param session - the session whose assets are wanted.
* @returns its owned open reports, the checkouts among them, and what it is owed.
*/
function assetsOf(pieces, session) {
	const owned = [];
	const checkouts = [];
	const owed = [];
	for (const piece of pieces) {
		if (owns(piece.front, session) && piece.front.status !== "closed") {
			owned.push(piece.front.report);
			if (leaseState(piece.hops) === "held") checkouts.push(piece.front.report);
		}
		if (pendingTargets(piece.hops).includes(session)) owed.push({
			report: piece.front.report,
			status: piece.front.status
		});
	}
	return {
		session,
		owned,
		checkouts,
		owed
	};
}
//#endregion
//#region src/report/service.ts
/**
* The report service: the business operations behind the model-facing tools.
*
* Two invariants shape this module.
*
* **The transfer path is authoritative.** `to`, `cc`, `authors`, `hops`, and
* `last` in the front matter are a *derived cache* of the append-only hop
* stream, recomputed after every recorded hop. Nothing can report a recipient
* the history does not contain, and a hand-edited digest is corrected on the
* next hop rather than trusted.
*
* **One report, one writer.** Every mutation of a given report runs under a
* per-report mutex, so a body rewrite (front-matter refresh) can never clobber a
* concurrent contribution. This is correct for a single host process, which is
* the residency the harness itself assumes; sharing one ledger across processes
* would need the lease protocol the subagent seam also defers.
*
* @module dsh-report-ledger/report/service
*/
/** Body size above which `report_read` returns a head-and-tail excerpt instead of everything. */
const BODY_INLINE_LIMIT = 8e3;
/** Characters of a truncated body shown from its start. */
const BODY_HEAD_LIMIT = 1200;
/**
* Characters of a truncated body shown from its end.
*
* Larger than the head on purpose: a running collaboration appends its newest —
* and therefore most relevant — sections at the end, and a head-only excerpt used
* to hide exactly those. The tail is what a returning reader came for.
*/
const BODY_TAIL_LIMIT = 2e3;
/** Body lines one windowed read returns when the caller does not name a limit. */
const BODY_WINDOW_DEFAULT_LINES = 120;
/** Reports one outstanding-report notice names before it summarizes the rest. */
const NOTICE_MAX_REPORTS = 5;
/** Hop actions that can change which reports a session still owes a receipt for. */
const OUTSTANDING_HOPS = /* @__PURE__ */ new Set([
	"contributed",
	"sent",
	"forwarded",
	"copied",
	"acked",
	"amended",
	"closed",
	"reopened",
	"transferred"
]);
/** Hard cap on the lines one window may return, whatever the caller asks. */
const BODY_WINDOW_MAX_LINES = 400;
/**
* Hard cap on the characters one window may return.
*
* A limit counted in lines is only a budget if lines have a bounded size, and a
* body may legitimately contain one enormous line (a minified payload, a pasted
* blob). Without this the "default 120 lines" could still be megabytes.
*/
const BODY_WINDOW_MAX_CHARS = 2e4;
/** How many headings the derived outline lists before it stops. */
const OUTLINE_MAX_ENTRIES = 30;
/** Longest heading text one outline row keeps. */
const OUTLINE_MAX_CHARS = 120;
/** Most rows one thread listing returns before it stops. */
const THREAD_MAX_ROWS = 400;
/** Deepest nesting a thread listing follows before it stops. */
const THREAD_MAX_DEPTH = 64;
/** Longest question one `report_attention` accepts. */
const ATTENTION_MAX_QUESTION_CHARS = 500;
/** Most answer options one attention may offer. */
const ATTENTION_MAX_OPTIONS = 8;
/** Longest single answer option. */
const ATTENTION_MAX_OPTION_CHARS = 120;
/** First delay before retrying a failed delivery to one recipient. */
const DELIVERY_RETRY_BASE_MS = 2e3;
/** Ceiling of the exponential delivery retry delay. */
const DELIVERY_RETRY_MAX_MS = 6e4;
/** Consecutive failures before a delivery problem is reported once. */
const DELIVERY_FAILURES_BEFORE_WARN = 3;
/** A subject is one line; a newline would forge a second row in report_list. */
function oneLineSubject(subject) {
	return subject.trim().replace(/\s*\r?\n\s*/g, " ");
}
/**
* Trim recipient ids and drop blanks.
*
* A whitespace-only id used to be appended to a hop but discarded by the read
* path, so the sender believed it had addressed someone the ledger never showed.
* If the caller supplied recipients but none survive, that is an error, not a
* silent no-op.
*/
function cleanTargets(targets, verb) {
	const cleaned = targets.map((target) => target.trim()).filter((target) => target !== "");
	if (targets.length > 0 && cleaned.length === 0) throw new Error(`report-ledger: ${verb} recipients must be non-empty session ids`);
	return cleaned;
}
/**
* One token naming a bound working tree.
*
* The branch is the lease's identity, so it is what a listing shows; a detached
* tree has none, and there the directory name is the only stable handle. The
* full path stays in the digest for anyone who needs to act on it.
* @param worktree - the binding.
* @returns the label.
*/
function worktreeLabel(worktree) {
	if (worktree.branch !== void 0) return worktree.branch;
	return basename(worktree.path) || worktree.path;
}
/**
* Cut text to a character budget without splitting a surrogate pair.
*
* The budget is expressed in characters because that is what a model reads, but
* `slice` counts UTF-16 code units: a cut inside an astral character (an emoji, a
* rare CJK ideograph) leaves a lone surrogate that renders as a replacement
* glyph and can even corrupt the surrounding text. Backing up one unit when the
* cut lands on a high surrogate keeps the excerpt a valid string.
* @param text - the text to clip.
* @param budget - maximum characters to keep.
* @returns the clipped prefix.
*/
function clipHead(text, budget) {
	if (text.length <= budget) return text;
	let end = budget;
	const last = text.charCodeAt(end - 1);
	if (last >= 55296 && last <= 56319) end--;
	return text.slice(0, end);
}
/**
* Cut text to its last `budget` characters without splitting a surrogate pair.
* The mirror of {@link clipHead}, for the end of a body.
* @param text - the text to clip.
* @param budget - maximum characters to keep.
* @returns the clipped suffix.
*/
function clipTail(text, budget) {
	if (text.length <= budget) return text;
	let start = text.length - budget;
	const first = text.charCodeAt(start);
	if (first >= 56320 && first <= 57343) start++;
	return text.slice(start);
}
/**
* Derive a table of contents from a body's ATX headings.
*
* Derived on every read rather than stored. A persisted heading index would be a
* second authority over the body: a hand edit would desync it in a way
* `report_check` — which only compares the digest with the hop stream — could
* never see. Fenced code is skipped, because a `#` inside a fence is a comment,
* not a chapter.
* @param lines - the body's lines.
* @returns the headings, in document order.
*/
function outlineOf(lines) {
	const entries = [];
	let fenced = false;
	for (const [index, line] of lines.entries()) {
		if (/^\s*(```|~~~)/.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced) continue;
		if (!/^#{1,6}\s+\S/.test(line)) continue;
		entries.push({
			line: index + 1,
			heading: clipHead(line.trim(), OUTLINE_MAX_CHARS)
		});
	}
	return entries;
}
/**
* Render the outline rows, numbering them by body line.
*
* The line number is the point: it is what makes the outline an index into the
* windowed read rather than a mere summary of what a full read would show.
* @param entries - the derived headings.
* @returns the section lines.
*/
function renderOutline(entries) {
	const shown = entries.slice(0, OUTLINE_MAX_ENTRIES);
	const width = String(shown[shown.length - 1]?.line ?? 1).length;
	const rows = shown.map((entry) => `  ${String(entry.line).padStart(width)}  ${entry.heading}`);
	const hidden = entries.length - shown.length;
	if (hidden > 0) rows.push(`  … ${hidden} more heading(s); window the body to see them`);
	return ["## outline", ...rows];
}
/**
* Take a head and a tail from a body, cutting on line boundaries where possible.
*
* The line numbers are what the caller reports back, so they have to be true: a
* cut backs up to the previous newline, and only a single line larger than the
* whole budget is clipped inside itself (there is no boundary to back up to).
* @param lines - the body's lines.
* @param totalChars - the body's character length.
* @returns the excerpt and the ranges it covers.
*/
function excerptBody(lines, totalChars) {
	const totalLines = lines.length;
	let headEnd = 0;
	let headChars = 0;
	let headClipped = false;
	for (const line of lines) {
		if (headEnd > 0 && headChars + 1 + line.length > BODY_HEAD_LIMIT) break;
		if (headEnd === 0 && line.length > BODY_HEAD_LIMIT) {
			headClipped = true;
			headEnd = 1;
			break;
		}
		headChars += headEnd === 0 ? line.length : 1 + line.length;
		headEnd += 1;
		if (headChars >= BODY_HEAD_LIMIT) break;
	}
	let tailStart = totalLines;
	let tailChars = 0;
	let tailClipped = false;
	for (let index = totalLines - 1; index >= 0; index--) {
		const line = lines[index] ?? "";
		if (index < totalLines - 1 && tailChars + 1 + line.length > BODY_TAIL_LIMIT) break;
		if (index === totalLines - 1 && line.length > BODY_TAIL_LIMIT) {
			tailClipped = true;
			tailStart = index + 1;
			break;
		}
		tailChars += index === totalLines - 1 ? line.length : 1 + line.length;
		tailStart = index + 1;
		if (tailChars >= BODY_TAIL_LIMIT) break;
	}
	const head = headClipped ? clipHead(lines[0] ?? "", BODY_HEAD_LIMIT) : lines.slice(0, headEnd).join("\n");
	const tail = tailClipped ? clipTail(lines[totalLines - 1] ?? "", BODY_TAIL_LIMIT) : lines.slice(tailStart - 1).join("\n");
	return {
		head,
		tail,
		headEndLine: headEnd,
		tailStartLine: tailStart,
		headClipped,
		tailClipped,
		omitted: Math.max(0, totalChars - head.length - tail.length),
		totalLines
	};
}
/**
* Name what an excerpt left out, in the units the outline and offsets use.
* @param excerpt - the excerpt.
* @returns the one-line marker that sits between head and tail.
*/
function elisionMarker(excerpt) {
	if (excerpt.headEndLine >= excerpt.tailStartLine) return `… ${excerpt.omitted} characters elided inside body line ${excerpt.headEndLine} …`;
	if (excerpt.headClipped || excerpt.tailClipped) return `… ${excerpt.omitted} characters elided (from body line ${excerpt.headEndLine} to body line ${excerpt.tailStartLine}) …`;
	return `… ${excerpt.omitted} characters elided (body lines ${excerpt.headEndLine + 1}-${excerpt.tailStartLine - 1}) …`;
}
/** Pad a non-negative integer to two digits. */
function two(value) {
	return String(value).padStart(2, "0");
}
/**
* Render an instant as ISO 8601 with the machine's UTC offset.
*
* `toISOString()` writes `…Z`, which is unambiguous but forces every reader in
* UTC+8 to add eight hours in their head — and the ledger's readers are the
* agents and the humans on this machine, not a fleet spread across zones. An
* explicit offset (`+08:00`) parses exactly as well and is readable as written;
* because the offset travels with each stamp, a ledger written on two machines
* in different zones still says what each clock meant.
* @param ms - instant in epoch milliseconds.
* @returns the stamp, e.g. `2026-11-06T09:29:31.908+08:00`.
*/
function formatTime(ms) {
	const date = new Date(ms);
	const offset = -date.getTimezoneOffset();
	const sign = offset < 0 ? "-" : "+";
	const absolute = Math.abs(offset);
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, "0")}${sign}${two(Math.floor(absolute / 60))}:${two(absolute % 60)}`;
}
/**
* Serialize one report for model-facing output.
* @param front - the digest.
* @param created - the instant the report was opened, when the path records it.
* @returns the one-line digest.
*/
function renderFrontLine(front, created) {
	const parts = [
		`${front.report} [${front.status}] ${front.subject}`,
		`from=${front.from}`,
		`to=${front.to.length === 0 ? "-" : front.to.join(",")}`,
		`cc=${front.cc.length === 0 ? "-" : front.cc.join(",")}`,
		`authors=${front.authors.join(",")}`,
		`hops=${front.hops}`,
		`reads=${front.reads}`,
		`updated=${formatTime(front.updated)}`,
		...created === void 0 ? [] : [`created=${formatTime(created)}`]
	];
	if (front.task !== void 0) parts.push(`task=${front.task}`);
	if (front.attention !== void 0) parts.push(`attention=${JSON.stringify(front.attention.question)}@${front.attention.by}`);
	if (front.worktree !== void 0) parts.push(`worktree=${worktreeLabel(front.worktree)}@${front.worktree.path}`);
	if (front.parent !== void 0) parts.push(`parent=${front.parent}`);
	if (front.children.length > 0) parts.push(`children=${front.children.join(",")}`);
	if (front.last !== void 0) parts.push(`last=${front.last.action}@${front.last.actor}`);
	return parts.join(" | ");
}
/**
* One line counting hops by action, in the canonical action order.
*
* This is the statistics exit the digest split made necessary: "how much of this
* path is reads" used to be answerable only by reading the JSONL by hand — and
* because reading through the tool records a read, doing that measurement changed
* the thing measured. A tally rendered from the same hop stream costs nothing and
* leaves the ledger alone.
* @param hops - the report's complete transfer path.
* @returns the counting line.
*/
function tallyHops(hops) {
	const counts = /* @__PURE__ */ new Map();
	for (const hop of hops) counts.set(hop.action, (counts.get(hop.action) ?? 0) + 1);
	const parts = HOP_ACTIONS.filter((action) => counts.has(action)).map((action) => `${action} ${counts.get(action) ?? 0}`);
	return `${hops.length} hop(s): ${parts.join(", ")}`;
}
/**
* Derive the route projection from the authoritative hop stream.
*
* Two of these fields exist to answer questions the hop stream alone answers too
* expensively, and both are deliberately narrower than "the last thing recorded":
*
*  - `hops` counts every recorded event, because its job is to certify that the
*    full path exists and how long it is;
*  - `reads` counts the subset that were reads, because a read is an audit fact
*    rather than a causal act, and folding it into the work signal left readers
*    subtracting by hand (the exact cost this field removes);
*  - `last` is the most recent **causal** hop. It answers "where is this now", and
*    somebody looking at a report does not move it — with reads included, 12 of 67
*    reports on this machine showed `last=read@…`, i.e. a glance masqueraded as
*    activity.
*/
function projectRoute(hops) {
	const authors = [];
	const to = [];
	const cc = [];
	for (const hop of hops) {
		if (hop.action === "authored" || hop.action === "contributed") {
			if (!authors.includes(hop.actor)) authors.push(hop.actor);
		}
		if (hop.action === "sent" || hop.action === "forwarded") {
			for (const target of hop.to) if (!to.includes(target)) to.push(target);
		}
		if (hop.action === "cc" || hop.action === "copied") {
			for (const target of hop.to) if (!cc.includes(target)) cc.push(target);
		}
		if (hop.action === "transferred") {
			for (const target of hop.to) if (!to.includes(target)) to.push(target);
		}
	}
	let reads = 0;
	let tail;
	let attentionIndex = -1;
	let closedIndex = -1;
	for (const [index, hop] of hops.entries()) {
		if (hop.action === "closed") closedIndex = index;
		if (hop.action === "attention") attentionIndex = index;
		if (hop.action === "read") {
			reads += 1;
			continue;
		}
		tail = hop;
	}
	const asked = attentionIndex > closedIndex ? hops[attentionIndex] : void 0;
	const attention = asked?.question === void 0 ? void 0 : {
		question: asked.question,
		...asked.options === void 0 ? {} : { options: asked.options },
		by: asked.actor,
		at: asked.at
	};
	return {
		to,
		cc,
		authors,
		hops: hops.length,
		reads,
		attention,
		...tail === void 0 ? {} : { last: {
			at: tail.at,
			action: tail.action,
			actor: tail.actor
		} }
	};
}
/**
* One digest's derived projection, rendered for comparison and for a dry run.
*
* Every field `projectRoute` produces is part of the comparison, not just the
* counters: a definition change can move `to`, `cc` or `authors` while leaving
* `hops`/`reads`/`last` untouched, and a counters-only equality check would
* report such a report as in agreement and never repair it. `last.at` is
* included for the same reason — it is derived too, so a hand-edited timestamp
* is drift rather than history.
* @param front - a digest, or the projection computed from a hop stream.
* @returns one line naming every derived field, so a dry run reads like the
* real thing.
*/
function digestProjection(front) {
	const ids = (list) => list.length === 0 ? "-" : list.join(",");
	const last = front.last === void 0 ? "-" : `${front.last.action}@${front.last.actor}@${front.last.at}`;
	const attention = front.attention === void 0 ? "-" : `${front.attention.question}@${front.attention.by}@${front.attention.at}`;
	return `to=${ids(front.to)} cc=${ids(front.cc)} authors=${ids(front.authors)} hops=${front.hops} reads=${front.reads} last=${last} attention=${attention}`;
}
/** Why a digest cannot be rebuilt, when its transfer path is gone. */
const MISSING_PATH = "its transfer path is missing, so the digest cannot be rebuilt from it";
/**
* Why a digest cannot be rebuilt, when the path file exists but holds no hop.
*
* A crash between opening the sidecar and writing the first hop leaves a zero-byte
* file; a truncated or unreadable file looks the same to `readHops`. That is not a
* new report with an empty history — the digest still says how many hops it had —
* and projecting an empty path over it would erase the recipients and co-authors
* that are the only remaining record of where the report went.
*/
const EMPTY_PATH = "its transfer path is empty or unreadable, so the digest cannot be rebuilt from it";
/** The report service. */
var ReportService = class ReportService {
	#host;
	#locks = /* @__PURE__ */ new Map();
	/** When the service reads the clock; injectable so retry timing is testable. */
	#now;
	/**
	* Delivery trouble per recipient, in memory only.
	*
	* Deliberately not persisted: what must survive a restart is the owed
	* hand-off, which the hop stream already carries. "When may we try again" is
	* scheduling, not ledger history — losing it just retries sooner.
	*/
	#deliveryFailures = /* @__PURE__ */ new Map();
	/**
	* Mutexes keyed by shared git directory, for decisions that span reports.
	*
	* A per-report mutex cannot serialize two *different* reports racing for one
	* branch, and claiming a working tree is exactly that decision. The key is the
	* repository rather than a checkout, because a branch is held by a repository
	* — keying by path would leave two checkouts of one repository mutually
	* invisible, which is the race the lock exists to stop. Their order is fixed;
	* see {@link ReportService.lease}.
	*/
	#repoLocks = /* @__PURE__ */ new Map();
	/**
	* Outstanding-report text per addressed session, keyed by session id.
	*
	* `PromptContext.text` is synchronous and runs on every assembly, so the
	* ledger cannot be read there. This is a snapshot, never the source of truth:
	* DSH re-materializes the snapshot as durable user-role context when it
	* changes or after compaction removes it; we only refresh the text after a
	* ledger mutation (and once at load).
	*/
	#outstandingTexts = /* @__PURE__ */ new Map();
	/** Whether a refresh is already waiting in the microtask queue. */
	#outstandingRefreshQueued = false;
	/** Serializes refreshes so an older scan can never overwrite a newer snapshot. */
	#outstandingRefreshChain = Promise.resolve();
	/** Whether automatic prompt-context snapshots are enabled for this service. */
	#outstandingEnabled;
	/**
	* @param host - host capabilities (agent lookup, display names).
	* @param options - `now` overrides the clock used for retry scheduling.
	*/
	constructor(host, options = {}) {
		this.#host = host;
		this.#now = options.now ?? Date.now;
		this.#outstandingEnabled = options.outstandingContext !== false;
	}
	/** Whether delivery to one recipient may be attempted now. */
	#deliveryDue(target) {
		const failure = this.#deliveryFailures.get(target);
		return failure === void 0 || failure.nextAttemptAt <= this.#now();
	}
	/**
	* Record one successful delivery, clearing any backoff.
	*
	* A recovery after the warning threshold is logged too: an operator who saw
	* the problem needs to see it end, or the warning teaches them to ignore it.
	*/
	#deliverySucceeded(target) {
		const previous = this.#deliveryFailures.get(target);
		if (previous === void 0) return;
		this.#deliveryFailures.delete(target);
		if (previous.warned) this.#host.warn?.(`report-ledger: delivery to ${target} recovered after ${previous.attempts} failed attempt(s)`);
	}
	/**
	* Record one failed delivery and schedule the next attempt.
	*
	* The delay doubles from {@link DELIVERY_RETRY_BASE_MS} to
	* {@link DELIVERY_RETRY_MAX_MS}. The first threshold crossing is logged once;
	* later failures stay visible in `report_check` instead of filling the log.
	*/
	#deliveryFailed(target, error) {
		const previous = this.#deliveryFailures.get(target);
		const attempts = (previous?.attempts ?? 0) + 1;
		const delay = Math.min(DELIVERY_RETRY_MAX_MS, DELIVERY_RETRY_BASE_MS * 2 ** Math.min(attempts - 1, 5));
		const failure = {
			attempts,
			nextAttemptAt: this.#now() + delay,
			lastError: error,
			warned: previous?.warned ?? false
		};
		this.#deliveryFailures.set(target, failure);
		if (!failure.warned && attempts >= DELIVERY_FAILURES_BEFORE_WARN) {
			failure.warned = true;
			this.#host.warn?.(`report-ledger: delivery to ${target} has failed ${attempts} times in a row; next attempt in ${Math.round(delay / 1e3)}s. Last error: ${error}`);
		}
	}
	/** Run one task under a key's mutex. */
	async #serialize(map, key, work) {
		const next = (map.get(key) ?? Promise.resolve()).then(work, work);
		map.set(key, next.then(() => void 0, () => void 0));
		return next;
	}
	/** Run one mutation under the report's mutex. */
	async #withLock(report, work) {
		return await this.#serialize(this.#locks, report, work);
	}
	/** Run one decision under the repository's mutex. */
	async #withRepoLock(key, work) {
		return await this.#serialize(this.#repoLocks, key, work);
	}
	/** Append one hop, then refresh the derived digest fields. */
	async #record(report, hop, options = {}) {
		const current = await readReport(report);
		const damage = current === void 0 ? void 0 : await this.#routeDamage(report, current.front);
		if (damage !== void 0) throw new Error(`report-ledger: ${report} — ${damage}. Refusing to rewrite the report from an empty history. Restore or repair the .route.jsonl file first.`);
		await appendHop(report, hop);
		const front = await this.#sync(report, options);
		if (OUTSTANDING_HOPS.has(hop.action)) this.#scheduleOutstandingRefresh();
		return front;
	}
	/**
	* Recompute the per-session outstanding-report snapshot after a quiet
	* microtask. Only hops that can change the owed set queue a scan; a body read
	* or a lease hop no longer walks the whole ledger.
	*/
	#scheduleOutstandingRefresh() {
		if (!this.#outstandingEnabled || this.#outstandingRefreshQueued) return;
		this.#outstandingRefreshQueued = true;
		queueMicrotask(() => {
			this.#outstandingRefreshQueued = false;
			if (!this.#outstandingEnabled) return;
			this.refreshOutstandingNotices().catch((error) => {
				this.#host.warn?.(`report-ledger: outstanding-report context refresh failed: ${String(error)}`);
			});
		});
	}
	/**
	* Decide whether a report's transfer path can be trusted for a rewrite.
	* @param report - report identifier.
	* @param front - its digest, which records how many hops should exist.
	* @returns why the path is damaged, or `undefined` when it is usable.
	*/
	async #routeDamage(report, front) {
		if (front.hops === 0) return void 0;
		if (!existsSync(routePath(report))) return MISSING_PATH;
		return (await readHops(report)).length === 0 ? EMPTY_PATH : void 0;
	}
	/**
	* Recompute the derived front-matter fields from the hop stream.
	* @param report - report identifier.
	* @param options - `touch: false` keeps the digest's `updated` stamp, for an
	* administrative hop that must not make a concluded report look active again.
	*/
	async #sync(report, options = {}) {
		const current = await readReport(report);
		if (current === void 0) throw new Error(`report-ledger: report ${report} does not exist`);
		const projected = projectRoute(await readHops(report));
		const front = {
			...current.front,
			...projected,
			updated: options.touch === false ? current.front.updated : Date.now()
		};
		await writeReport({
			front,
			body: current.body
		}, report);
		return front;
	}
	/** Read one report or throw a model-legible error. */
	async #load(report) {
		const found = await readReport(report);
		if (found === void 0) throw new Error(`report-ledger: no report ${JSON.stringify(report)} in the ledger`);
		return found;
	}
	/** Deliver a digest and record one arrival hop per recipient that received it. */
	async #deliver(front, targets, mode, actor, respectBackoff = false) {
		const hops = await readHops(front.report);
		const ids = {};
		for (const target of new Set(targets)) ids[target] = deliveryId(front.report, hops, target);
		const outcomes = [];
		const failures = [];
		for (const target of new Set(targets)) {
			if (respectBackoff && !this.#deliveryDue(target)) continue;
			try {
				const results = await deliver(this.#host, front, reportPath(front.report), [target], mode, ids);
				outcomes.push(...results);
				if (results.some((result) => result.status === "delivered")) this.#deliverySucceeded(target);
				else if (results.some((result) => result.status === "queued")) this.#deliveryFailures.delete(target);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				failures.push(`${target} (${message})`);
				this.#deliveryFailed(target, message);
			}
		}
		const arrivals = outcomes.filter((outcome) => outcome.status === "delivered");
		if (arrivals.length > 0) {
			let durable = true;
			try {
				await this.#host.flushSessionPersistence?.();
			} catch (error) {
				durable = false;
				const message = `session persistence flush failed: ${error instanceof Error ? error.message : String(error)}`;
				failures.push(message);
				for (const arrival of arrivals) this.#deliveryFailed(arrival.targetId, message);
			}
			if (durable) {
				const at = Date.now();
				for (const arrival of arrivals) await appendHop(front.report, {
					at,
					actor,
					action: "delivered",
					to: [arrival.targetId],
					note: arrival.recovered === true ? `${mode} (recovered)` : mode
				});
				await this.#sync(front.report);
			}
		}
		if (failures.length > 0) {
			const delivered = arrivals.map((arrival) => arrival.targetId).join(", ") || "nobody";
			throw new Error(`report-ledger: delivered to ${delivered}; failed for ${failures.join("; ")}. The failures remain pending and will be retried by the delivery sweep.`);
		}
		return outcomes;
	}
	/**
	* Create a report and optionally hand it to its first recipients.
	* @param input - authoring input.
	* @returns the created digest and any immediate delivery outcomes.
	*/
	async author(input) {
		const subject = oneLineSubject(input.subject);
		if (subject === "") throw new Error("report-ledger: report_author requires a non-empty subject");
		const to = cleanTargets(input.to ?? [], "report_author");
		const cc = cleanTargets(input.cc ?? [], "report_author");
		const allocated = input.reportId === void 0;
		const report = input.reportId ?? await allocateId();
		const now = Date.now();
		try {
			if (!isValidReportId(report)) throw new Error(`report-ledger: ${JSON.stringify(report)} is not a usable report id (expected the form R-0001)`);
			const fromName = await this.#host.describe(input.actor);
			await writeReport({
				front: {
					report,
					subject,
					status: "open",
					from: input.actor,
					...fromName === void 0 ? {} : { fromName },
					to: [],
					cc: [],
					authors: [],
					created: now,
					updated: now,
					children: [],
					artifacts: [...input.artifacts ?? []],
					hops: 0,
					reads: 0,
					...input.parent === void 0 ? {} : { parent: input.parent },
					...input.task === void 0 ? {} : { task: input.task },
					...input.worktree === void 0 ? {} : { worktree: input.worktree }
				},
				body: input.body
			}, report);
		} catch (error) {
			if (allocated) await discardUnwrittenId(report);
			throw error;
		}
		await this.#record(report, {
			at: now,
			actor: input.actor,
			action: "authored",
			to: []
		});
		if (input.worktree !== void 0) await this.#record(report, {
			at: Date.now(),
			actor: input.actor,
			action: "leased",
			to: [],
			note: `${input.worktree.branch ?? "(detached HEAD)"} @ ${input.worktree.path}`
		});
		if (input.parent !== void 0) {
			if (await readReport(input.parent) !== void 0) await this.#withLock(input.parent, async () => {
				const latest = await this.#load(input.parent);
				const children = latest.front.children.includes(report) ? latest.front.children : [...latest.front.children, report];
				await writeReport({
					front: {
						...latest.front,
						children,
						updated: Date.now()
					},
					body: latest.body
				}, input.parent);
			});
		}
		let outcomes = [];
		if (to.length > 0) {
			const sent = await this.#record(report, {
				at: Date.now(),
				actor: input.actor,
				action: "sent",
				to
			});
			outcomes = await this.#deliver(sent, to, "wakeup", input.actor);
		}
		const copies = [...new Set(cc.filter((target) => !to.includes(target)))];
		if (copies.length > 0) {
			const copied = await this.#record(report, {
				at: Date.now(),
				actor: input.actor,
				action: "cc",
				to: copies
			});
			outcomes = [...outcomes, ...await this.#deliver(copied, copies, "quiet", input.actor)];
		}
		return {
			front: (await this.#load(report)).front,
			outcomes
		};
	}
	/**
	* Decide whether one session owns a report.
	*
	* Owning is what lets an agent conclude the matter *or* correct what it says —
	* a recipient may do neither. `from` is accepted alongside `authors` because a
	* hand-edited ledger could in principle carry the originator without the
	* matching hop, and refusing the obvious owner would strand the report.
	* @param front - the report digest.
	* @param actor - the session asserting ownership.
	* @returns true when the actor owns the report.
	*/
	static owns(front, actor) {
		return actor === front.from || front.authors.includes(actor);
	}
	/**
	* Throw unless the actor owns the report.
	*
	* Correcting, concluding and claiming a checkout are all the owner's acts, and
	* they are refused the same way — by naming who may do it instead. A refusal
	* that only says "no" makes the model guess; naming the authors turns it into
	* a hand-off.
	*
	* The gerund is passed rather than derived, because the derivation is wrong:
	* `close` + `ing` is not a word, and a refusal that reads like a bug invites a
	* model to route around it.
	* @param front - the report's digest.
	* @param actor - the session attempting the act.
	* @param verb - the act, in the imperative, for the sentence.
	* @param gerund - the same act as a noun phrase.
	*/
	#assertOwner(front, actor, verb, gerund) {
		if (ReportService.owns(front, actor)) return;
		const owners = [.../* @__PURE__ */ new Set([front.from, ...front.authors])];
		throw new Error(`report-ledger: ${actor} may not ${verb} ${front.report} — ${gerund} is the owner's act, not a reader's. Ask one of its authors to do it: ${owners.join(", ")}`);
	}
	/**
	* Throw unless the actor holds the report as an originator, author or recipient.
	*
	* A receipt says "the one this was handed to has it", and a sender reads it as
	* the delivery having landed. Listing and reading are open to every session, so
	* without this check any agent that merely saw a row could acknowledge on
	* behalf of a recipient that never received anything — closing the sender's
	* loop on a hand-off that did not land. Carbon copies are recipients too: a
	* quiet copy is still a copy, and it is the one who may confirm it.
	* @param front - the report's digest.
	* @param actor - the session attempting to acknowledge.
	* @throws when the actor is none of the above.
	*/
	#assertRecipient(front, actor) {
		const recipients = [.../* @__PURE__ */ new Set([
			front.from,
			...front.authors,
			...front.to,
			...front.cc
		])];
		if (recipients.includes(actor)) return;
		throw new Error(`report-ledger: ${actor} may not acknowledge ${front.report} — a receipt is a recipient's confirmation, not a bystander's. ` + (recipients.length === 0 ? "It has not been addressed to anyone yet." : `It was addressed to: ${recipients.join(", ")}`));
	}
	/**
	* Throw unless the actor takes part in the report.
	*
	* A question is something a participant asks or withdraws; a bystander who
	* merely saw the listing may not put words in the collaboration's mouth.
	* @param front - the report digest.
	* @param actor - the session attempting the act.
	* @param verb - the act, in the imperative, for the sentence.
	* @param gerund - the same act as a noun phrase.
	* @throws when the actor is not an originator, author, or recipient.
	*/
	#assertParticipant(front, actor, verb, gerund) {
		const participants = /* @__PURE__ */ new Set([
			front.from,
			...front.authors,
			...front.to,
			...front.cc
		]);
		if (participants.has(actor)) return;
		throw new Error(`report-ledger: ${actor} may not ${verb} ${front.report} — ${gerund} is a participant's act, not a bystander's. It involves: ${[...participants].join(", ")}`);
	}
	/**
	* Return a closed report to life because fresh activity arrived.
	*
	* `closed` is a state, not a lock. If someone contributes to, sends, copies, or
	* forwards a closed report, the matter is demonstrably live again — so the
	* transition is recorded and the status goes back to `open`. Without this a
	* prematurely closed report would silently swallow later work, which is the
	* worst possible failure for a ledger whose whole point is traceability.
	* @param report - report identifier.
	* @param actor - the session whose activity reopened it.
	*/
	async #reopenIfClosed(report, actor) {
		if ((await this.#load(report)).front.status !== "closed") return;
		await this.#record(report, {
			at: Date.now(),
			actor,
			action: "reopened",
			to: []
		});
		const fresh = await this.#load(report);
		await writeReport({
			front: {
				...fresh.front,
				status: "open",
				updated: Date.now()
			},
			body: fresh.body
		}, report);
	}
	/**
	* Append a co-author's contribution to an existing report.
	* @param report - report identifier.
	* @param actor - contributing session id.
	* @param body - the contribution text.
	* @param note - optional hop note.
	* @returns the refreshed digest.
	*/
	async contribute(report, actor, body, note) {
		const text = body.trim();
		if (text === "") throw new Error("report-ledger: report_contribute requires non-empty content");
		const header = `\n\n---\n\n### contribution by ${await this.#host.describe(actor) ?? actor} at ${formatTime(Date.now())}\n\n`;
		return this.#withLock(report, async () => {
			await this.#load(report);
			await this.#reopenIfClosed(report, actor);
			await appendReportBody(report, `${header}${text}\n`);
			return {
				front: await this.#record(report, {
					at: Date.now(),
					actor,
					action: "contributed",
					to: [],
					...note === void 0 ? {} : { note }
				}),
				outcomes: []
			};
		});
	}
	/**
	* Address a report to recipients and wake them.
	* @param report - report identifier.
	* @param actor - sending session id.
	* @param targets - recipient session ids.
	* @param note - optional hop note.
	* @returns the refreshed digest and delivery outcomes.
	*/
	async send(report, actor, targets, note) {
		const cleaned = cleanTargets(targets, "report_send");
		if (cleaned.length === 0) throw new Error("report-ledger: report_send requires at least one recipient");
		return this.#withLock(report, async () => {
			await this.#load(report);
			await this.#reopenIfClosed(report, actor);
			const front = await this.#record(report, {
				at: Date.now(),
				actor,
				action: "sent",
				to: cleaned,
				...note === void 0 ? {} : { note }
			});
			const outcomes = await this.#deliver(front, cleaned, "wakeup", actor);
			return {
				front: (await this.#load(report)).front,
				outcomes
			};
		});
	}
	/**
	* Move one unpaid hand-off from the session that owes it to another.
	*
	* This is the one gap a hand-off cannot close by itself. A delivery to a session
	* that will never come back stays owed forever — pending is derived from the
	* audit trail, and nothing in it can be unsaid. A transfer is how the ledger
	* records the truthful alternative: the obligation still exists, it is owed by
	* someone else now. It is deliberately NOT recorded as an arrival, so no reader
	* can mistake it for "delivered".
	*
	* Authority is narrower than sending, and for a reason. An owner may move an
	* outstanding hand-off (it is the report's dispatch to direct), and the session
	* that is currently owed it may hand its own obligation on (it is the party that
	* cannot discharge it). Neither may pre-empt a delivery that already arrived.
	* @param report - report identifier.
	* @param actor - acting session id.
	* @param from - the session that currently owes the hand-off.
	* @param to - the session that takes it over.
	* @param note - optional hop note.
	* @returns the refreshed digest and delivery outcomes.
	*/
	async transfer(report, actor, from, to, note) {
		if (from.trim() === "" || to.trim() === "") throw new Error("report-ledger: a transfer needs both sessions");
		if (from === to) throw new Error("report-ledger: a transfer to the same session would not move anything");
		return this.#withLock(report, async () => {
			const current = await this.#load(report);
			const hops = await readHops(report);
			const owed = pendingTargets(hops);
			if (!owed.includes(from)) throw new Error(`report-ledger: ${report} owes nothing to ${from}; a transfer moves an outstanding hand-off, and the sessions still owed it are: ${owed.length === 0 ? "(none)" : owed.join(", ")}`);
			if (!ReportService.owns(current.front, actor) && actor !== from) throw new Error(`report-ledger: ${actor} may not transfer ${report}'s hand-off from ${from} — moving it is either the owner's act or the act of the session that owes it`);
			const mode = pendingMode(hops, from);
			await this.#reopenIfClosed(report, actor);
			const front = await this.#record(report, {
				at: Date.now(),
				actor,
				action: "transferred",
				from,
				to: [to],
				...note === void 0 ? {} : { note }
			});
			const outcomes = await this.#deliver(front, [to], mode, actor);
			return {
				front: (await this.#load(report)).front,
				outcomes
			};
		});
	}
	/**
	* Copy a report to recipients without waking them.
	* @param report - report identifier.
	* @param actor - copying session id.
	* @param targets - carbon-copy recipient session ids.
	* @param note - optional hop note.
	* @returns the refreshed digest and delivery outcomes.
	*/
	async carbonCopy(report, actor, targets, note) {
		const cleaned = cleanTargets(targets, "report_cc");
		if (cleaned.length === 0) throw new Error("report-ledger: report_cc requires at least one recipient");
		return this.#withLock(report, async () => {
			await this.#load(report);
			await this.#reopenIfClosed(report, actor);
			const front = await this.#record(report, {
				at: Date.now(),
				actor,
				action: "cc",
				to: cleaned,
				...note === void 0 ? {} : { note }
			});
			const outcomes = await this.#deliver(front, cleaned, "quiet", actor);
			return {
				front: (await this.#load(report)).front,
				outcomes
			};
		});
	}
	/**
	* Pass a report onward, or duplicate it as evidence for another report.
	*
	* A forward keeps the original authorship and appends the new hand-off; a copy
	* records the duplication so the audit trail shows where copies of a report
	* live.
	* @param report - report identifier.
	* @param actor - acting session id.
	* @param targets - recipient session ids.
	* @param mode - `forward` (addressed onward transfer) or `copy` (duplication).
	* @param note - optional hop note.
	* @returns the refreshed digest and delivery outcomes.
	*/
	async forward(report, actor, targets, mode, note) {
		const cleaned = cleanTargets(targets, "report_forward");
		if (cleaned.length === 0) throw new Error("report-ledger: report_forward requires at least one target");
		return this.#withLock(report, async () => {
			await this.#load(report);
			await this.#reopenIfClosed(report, actor);
			const front = await this.#record(report, {
				at: Date.now(),
				actor,
				action: mode === "copy" ? "copied" : "forwarded",
				to: cleaned,
				...note === void 0 ? {} : { note }
			});
			const outcomes = await this.#deliver(front, cleaned, mode === "copy" ? "quiet" : "wakeup", actor);
			return {
				front: (await this.#load(report)).front,
				outcomes
			};
		});
	}
	/**
	* Read a report's digest, body, and complete transfer path.
	*
	* The body has three possible shapes: whole (a small body), a head-and-tail
	* excerpt with a derived outline (a body over the inline limit), or an explicit
	* line window when `offset`/`limit` is given. See {@link #renderBody}.
	* @param report - report identifier.
	* @param actor - reading session id.
	* @param options - optional body window; omitted means the default view.
	* @returns the model-facing rendering.
	*/
	async read(report, actor, options = {}) {
		const { offset, limit } = options;
		if (offset !== void 0 && (!Number.isInteger(offset) || offset < 1)) throw new Error("report-ledger: report_read offset must be a positive integer (a body line)");
		if (limit !== void 0 && (!Number.isInteger(limit) || limit < 1)) throw new Error("report-ledger: report_read limit must be a positive integer (body lines)");
		return await this.#withLock(report, async () => {
			const found = await this.#load(report);
			const hops = await readHops(report);
			const readHop = {
				at: Date.now(),
				actor,
				action: "read",
				to: []
			};
			const recorded = await this.#record(report, readHop, { touch: false });
			const pathHops = [...hops, readHop];
			const created = hops.find((hop) => hop.action === "authored")?.at;
			const tally = tallyHops(pathHops);
			const path = reportPath(report);
			const view = await this.#renderBody(report, found.body.trim(), offset, limit);
			const route = pathHops.length === 0 ? "  (no hops recorded)" : pathHops.map((hop) => {
				const targets = hop.to.length === 0 ? "" : ` -> ${hop.to.join(",")}`;
				const note = hop.note === void 0 ? "" : `  # ${hop.note}`;
				return `  ${formatTime(hop.at)}  ${hop.action.padEnd(11)} by ${hop.actor}${targets}${note}`;
			}).join("\n");
			const pending = pendingTargets(hops);
			const worktree = found.front.worktree;
			const lease = worktree === void 0 ? [] : [`lease=${leaseState(hops)} ${worktree.branch ?? "(detached HEAD)"} @ ${worktree.path} (${worktree.allocated === true ? "allocated by the ledger" : "adopted"})`];
			return [
				renderFrontLine(recorded, created),
				...lease,
				`body=${path}`,
				"",
				"## transfer path",
				tally,
				route,
				...pending.length === 0 ? [] : ["", `## still pending delivery to: ${pending.join(", ")}`],
				"",
				...view
			].join("\n");
		});
	}
	/**
	* Render the `## body` section of one read.
	*
	* Three shapes, each answering a different question:
	*
	*  - **whole**: a small body is simply shown. An outline on top of it would be
	*    context spent on a table of contents the reader can see in place.
	*  - **head and tail**: a body over the inline limit is shown from both ends,
	*    with a derived outline and an elision marker naming the line range left
	*    out. The tail is the half that matters — a running collaboration appends
	*    its newest sections at the end, and a head-only excerpt hid exactly those.
	*  - **window**: `offset`/`limit` return a slice by body line. Slicing costs
	*    nothing extra because the body is already in memory.
	*
	* The raw-file line of body line N is `bodyStartLine + N - 1` (the body is the
	* document minus its front matter, and trimming only removes blank lines at the
	* two ends), so a reader that prefers the plain `read` tool is given an exact
	* line rather than an estimate. That lookup opens the file, so it is only paid
	* for when the view is partial and the pointer is actually emitted.
	* @param report - the report id, for the raw-file pointer.
	* @param body - the trimmed body.
	* @param offset - 1-based body line to start at, when a window was asked for.
	* @param limit - body lines to return, when a window was asked for.
	* @returns the section lines.
	*/
	async #renderBody(report, body, offset, limit) {
		const lines = body === "" ? [] : body.split("\n");
		const total = lines.length;
		if (offset !== void 0 || limit !== void 0) {
			if (total === 0) return ["## body (empty)"];
			const from = offset ?? 1;
			if (from > total) return [`## body (no body line ${from}; the body has ${total} line(s))`, `The last body line is ${total}; omit offset for the default view, or ask for report_read offset=${total}.`];
			const lastWanted = Math.min(from + Math.min(limit ?? BODY_WINDOW_DEFAULT_LINES, BODY_WINDOW_MAX_LINES) - 1, total);
			let end = from - 1;
			let chars = 0;
			while (end < lastWanted) {
				const line = lines[end] ?? "";
				const added = end === from - 1 ? line.length : line.length + 1;
				if (end > from - 1 && chars + added > BODY_WINDOW_MAX_CHARS) break;
				chars += added;
				end += 1;
				if (chars >= BODY_WINDOW_MAX_CHARS) break;
			}
			let text = lines.slice(from - 1, end).join("\n");
			let clipped = false;
			if (text.length > BODY_WINDOW_MAX_CHARS) {
				text = clipHead(text, BODY_WINDOW_MAX_CHARS);
				clipped = true;
			}
			const section = [`## body (body lines ${from}-${end} of ${total})`, text];
			if (clipped) section.push("", `Body line ${from} alone is longer than one window (${(lines[from - 1] ?? "").length} characters); only its first ${BODY_WINDOW_MAX_CHARS} are shown. Open the raw file ${reportPath(report)} for the rest.`);
			else if (end < total) {
				const next = end + 1;
				const bodyStart = await bodyStartLine(report);
				const raw = bodyStart === void 0 ? "" : ` (raw file line ${bodyStart + next - 1})`;
				section.push("", `… ${total - end} body line(s) follow; continue with report_read offset=${next}${raw} …`);
			}
			return section;
		}
		if (body.length <= BODY_INLINE_LIMIT) return ["## body", body];
		const excerpt = excerptBody(lines, body.length);
		const section = [];
		const outline = outlineOf(lines);
		if (outline.length > 0) section.push(...renderOutline(outline), "");
		section.push(`## body (head and tail of ${total} body lines)`, excerpt.head, "", elisionMarker(excerpt), "", excerpt.tail);
		const bodyStart = await bodyStartLine(report);
		const middleStart = excerpt.headClipped ? excerpt.headEndLine : excerpt.headEndLine + 1;
		section.push("", `Window the body with report_read offset=${middleStart} (limit in lines, default ${BODY_WINDOW_DEFAULT_LINES}); the omitted middle starts there, and the outline above numbers every section.` + (bodyStart === void 0 ? "" : ` In the raw file, body line 1 is document line ${bodyStart}.`));
		return section;
	}
	/**
	* List report digests, optionally filtered to ones touching one session.
	* @param filter - listing filter.
	* @returns one row per matching report, newest first.
	*/
	async list(filter = {}) {
		const all = await listReports();
		const session = filter.session;
		const task = filter.task?.trim().toLowerCase();
		const worktree = filter.worktree?.trim().toLowerCase();
		const matching = all.filter((front) => {
			if (filter.status !== void 0 && front.status !== filter.status) return false;
			if (task !== void 0 && task !== "" && !(front.task ?? "").toLowerCase().includes(task)) return false;
			if (worktree !== void 0 && worktree !== "") {
				if (front.worktree === void 0) return false;
				if (!`${front.worktree.branch ?? ""} ${front.worktree.path}`.toLowerCase().includes(worktree)) return false;
			}
			if (filter.attention === true && front.attention === void 0) return false;
			if (session === void 0) return true;
			return front.from === session || front.to.includes(session) || front.cc.includes(session) || front.authors.includes(session);
		});
		const limit = filter.limit === void 0 || filter.limit <= 0 ? 50 : Math.min(filter.limit, 200);
		return matching.slice(0, limit).map(toDigestRow);
	}
	/**
	* List one thread: the root of the line a report belongs to, plus every
	* descendant, as digests.
	*
	* The ledger's tree is written from both ends — a report records `parent`, its
	* parent records `children` — so the index is built from both directions. A
	* hand edit that leaves the two sides disagreeing then still yields a complete
	* tree instead of half of one, and a cycle makes the walk stop rather than
	* hang. The walk goes up to the root first: a caller usually reaches a thread
	* from one of its middle reports (an id in context, a task label), and a
	* listing that started there would show a fragment.
	* @param report - a report anywhere in the line.
	* @returns the tree, or `undefined` when the report is not in the ledger.
	*/
	async thread(report) {
		const all = await listReports();
		const byId = new Map(all.map((front) => [front.report, front]));
		if (!byId.has(report)) return void 0;
		const childrenOf = /* @__PURE__ */ new Map();
		const addChild = (parent, child) => {
			const children = childrenOf.get(parent) ?? [];
			if (!children.includes(child)) children.push(child);
			childrenOf.set(parent, children);
		};
		for (const front of all) for (const child of front.children) addChild(front.report, child);
		for (const front of all) if (front.parent !== void 0 && byId.has(front.parent)) addChild(front.parent, front.report);
		let root = report;
		const seen = /* @__PURE__ */ new Set([root]);
		let note;
		for (;;) {
			const parent = byId.get(root)?.parent;
			if (parent === void 0) break;
			if (!byId.has(parent)) {
				note ??= `parent ${parent} is not in the ledger`;
				break;
			}
			if (seen.has(parent)) break;
			seen.add(parent);
			root = parent;
		}
		const rows = [];
		const visited = /* @__PURE__ */ new Set();
		const stack = [{
			id: root,
			depth: 0
		}];
		while (stack.length > 0 && rows.length < THREAD_MAX_ROWS) {
			const { id, depth } = stack.pop();
			if (visited.has(id)) {
				note ??= `a parent/children cycle was cut at ${id}`;
				continue;
			}
			const front = byId.get(id);
			if (front === void 0) {
				note ??= `listed child ${id} is missing from the ledger`;
				continue;
			}
			visited.add(id);
			rows.push({
				depth,
				row: toDigestRow(front),
				anchor: id === report
			});
			if (depth >= THREAD_MAX_DEPTH) {
				note ??= `nesting deeper than ${THREAD_MAX_DEPTH} was not followed`;
				continue;
			}
			const children = childrenOf.get(id) ?? [];
			for (let index = children.length - 1; index >= 0; index -= 1) stack.push({
				id: children[index],
				depth: depth + 1
			});
		}
		if (rows.length >= THREAD_MAX_ROWS && stack.length > 0) note = `listing stopped after ${THREAD_MAX_ROWS} reports`;
		return {
			root,
			rows,
			...note === void 0 ? {} : { note }
		};
	}
	/**
	* Mark a report acknowledged by one recipient.
	* @param report - report identifier.
	* @param actor - acknowledging session id.
	* @param note - optional note.
	* @returns the refreshed digest.
	*/
	async acknowledge(report, actor, note) {
		return this.#withLock(report, async () => {
			const current = await this.#load(report);
			this.#assertRecipient(current.front, actor);
			const front = await this.#record(report, {
				at: Date.now(),
				actor,
				action: "acked",
				to: [],
				...note === void 0 ? {} : { note }
			});
			if (current.front.status === "open") await writeReport({
				front: {
					...front,
					status: "acked",
					updated: Date.now()
				},
				body: current.body
			}, report);
			return {
				front: (await this.#load(report)).front,
				outcomes: []
			};
		});
	}
	/**
	* Ask or withdraw the one question a report is waiting on.
	*
	* A question is derived state, not a lock: the report may keep moving, and a
	* later conclusion withdraws it without erasing it from the path. Asking on a
	* concluded report reopens it (the matter is demonstrably live again); a
	* withdrawal is only meaningful while a question is open.
	* @param report - report identifier.
	* @param actor - the participant asking or withdrawing.
	* @param input - the question and its optional answer choices; an omitted
	* question means "withdraw the open one".
	* @returns the refreshed digest.
	*/
	async attention(report, actor, input) {
		const raw = input.question;
		const question = raw === void 0 ? void 0 : oneLineSubject(raw);
		if (question === "") throw new Error("report-ledger: report_attention needs a non-empty question; omit it to withdraw the open one");
		if (question !== void 0 && question.length > ATTENTION_MAX_QUESTION_CHARS) throw new Error(`report-ledger: the question is longer than ${ATTENTION_MAX_QUESTION_CHARS} characters`);
		if (question === void 0 && (input.options?.length ?? 0) > 0) throw new Error("report-ledger: answer options need a question; omit both to withdraw");
		const options = [...new Set((input.options ?? []).map((option) => option.trim()).filter((option) => option !== ""))];
		if (options.length > ATTENTION_MAX_OPTIONS) throw new Error(`report-ledger: at most ${ATTENTION_MAX_OPTIONS} answer options are supported`);
		for (const option of options) if (option.length > ATTENTION_MAX_OPTION_CHARS) throw new Error(`report-ledger: option ${JSON.stringify(option)} is longer than ${ATTENTION_MAX_OPTION_CHARS} characters`);
		return await this.#withLock(report, async () => {
			const current = await this.#load(report);
			this.#assertParticipant(current.front, actor, "ask or withdraw a question on", "asking or withdrawing a question");
			if (question === void 0 && current.front.attention === void 0) throw new Error(`report-ledger: ${report} has no open question to withdraw`);
			if (question !== void 0) await this.#reopenIfClosed(report, actor);
			return {
				front: await this.#record(report, {
					at: Date.now(),
					actor,
					action: "attention",
					to: [],
					...question === void 0 ? { note: "question withdrawn" } : {
						question,
						...options.length === 0 ? {} : { options }
					}
				}),
				outcomes: []
			};
		});
	}
	/**
	* Conclude a report: the owner's act, recorded as a hop.
	*
	* Deliberately idempotent — a second close records another hop rather than
	* failing, because "someone tried to close this again" is itself useful history.
	* Reopening is not a separate tool: any later contribution, send, copy, or
	* forward brings a closed report back to `open` on its own.
	* @param report - report identifier.
	* @param actor - the session concluding it.
	* @param note - optional note.
	* @param options - what to do with a bound working tree on disk.
	* @returns the refreshed digest, and what happened to the working tree.
	* @throws when the actor is neither the originator nor a co-author.
	*/
	async close(report, actor, note, options = {}) {
		return this.#withLock(report, async () => {
			const current = await this.#load(report);
			this.#assertOwner(current.front, actor, "close", "closing");
			const hops = await readHops(report);
			if (!hops.some((hop) => hop.action === "contributed") && (note ?? "").trim() === "") throw new Error(`report-ledger: ${report} has no contribution and this close carries no note, so the ending would record nothing. Say what was done and how it was verified, or why nothing was written (e.g. "nothing was done: superseded by R-0007").`);
			const binding = current.front.worktree;
			let outcome;
			if (binding !== void 0) if (options.worktree !== "remove-if-clean") {
				const warning = await this.#checkoutWarning(binding);
				outcome = warning === void 0 ? { action: "kept" } : {
					action: "kept",
					warning
				};
			} else {
				const refusal = await this.#removalRefusal(report, binding);
				if (refusal !== void 0) outcome = {
					action: "refused",
					detail: refusal
				};
				else {
					const repo = await resolveRepo(binding.path);
					if (repo === void 0) outcome = {
						action: "refused",
						detail: `${binding.path} is no longer inside a git repository`
					};
					else {
						const ignored = await ignoredPathCount(binding.path) ?? 0;
						const removed = await removeWorktree(repo, binding.path);
						outcome = removed.ok ? {
							action: "removed",
							...ignored === 0 ? {} : { warning: `removed ${ignored} ignored path(s); git status does not count ignored files as uncommitted, but the removal deletes them` }
						} : {
							action: "refused",
							detail: removed.stderr.trim()
						};
					}
				}
			}
			const disposition = outcome === void 0 ? void 0 : outcome.action === "removed" ? "working tree removed" : outcome.action === "kept" ? "working tree kept" : `working tree kept: ${outcome.detail ?? "removal refused"}`;
			if (outcome?.action === "removed") await this.#record(report, {
				at: Date.now(),
				actor,
				action: "reclaimed",
				to: [],
				note: `checkout ${binding?.path ?? ""} removed at the owner's request`
			});
			if (binding !== void 0 && leaseState(hops) === "held") await this.#record(report, {
				at: Date.now(),
				actor,
				action: "released",
				to: [],
				note: "released by closing the report"
			});
			const closedNote = [
				note,
				disposition,
				outcome?.warning === void 0 ? void 0 : `warning: ${outcome.warning}`
			].filter((part) => part !== void 0 && part !== "").join("; ");
			await this.#record(report, {
				at: Date.now(),
				actor,
				action: "closed",
				to: [],
				...closedNote === "" ? {} : { note: closedNote }
			});
			const fresh = await this.#load(report);
			await writeReport({
				front: {
					...fresh.front,
					status: "closed",
					updated: Date.now()
				},
				body: fresh.body
			}, report);
			return {
				front: (await this.#load(report)).front,
				outcomes: [],
				...outcome === void 0 ? {} : { worktree: outcome }
			};
		});
	}
	/**
	* Claim a working tree for a report.
	*
	* The decision runs under two mutexes, outer first: the working tree's,
	* because two reports racing for one branch is exactly what a per-report mutex
	* cannot see, and then the report's, because writing the digest still races
	* other mutations of the same report. Only this method nests them —
	* {@link ReportService.release} takes the report lock alone, since giving a
	* claim up needs no atomicity against the filesystem — so the order is fixed
	* and cannot form the cycle that would deadlock.
	*
	* Re-claiming is allowed and is how a binding is refreshed (a new head, a
	* corrected path): the report already holding it is skipped by the referee, so
	* refreshing needs no release first. It is still recorded, because the audit
	* is the product.
	* @param report - report identifier.
	* @param actor - the claiming session; must own the report.
	* @param binding - the working tree to claim.
	* @returns the refreshed digest.
	* @throws when git or the ledger refuses the claim.
	*/
	async lease(report, actor, binding) {
		const repo = await resolveRepo(binding.path) ?? (binding.repo === void 0 ? void 0 : await resolveRepo(binding.repo));
		const key = compareKey(repo?.commonDir ?? binding.path);
		return await this.#withRepoLock(key, async () => await this.#withLock(report, async () => {
			const current = await this.#load(report);
			this.#assertOwner(current.front, actor, "lease", "leasing");
			if (current.front.status === "closed") throw new Error(`report-ledger: ${report} is closed, so it cannot acquire a working-tree claim. Reopen it with a contribution or report_amend first, or author a new report for the checkout.`);
			const verdict = await evaluateLease({
				binding,
				repo,
				report,
				digests: await listReports(),
				hopsOf: async (id) => await readHops(id)
			});
			if (verdict.kind === "refused") throw new Error(`report-ledger: ${verdict.refusal.message}`);
			const claim = verdict.binding;
			await writeReport({
				front: {
					...current.front,
					worktree: claim,
					updated: Date.now()
				},
				body: current.body
			}, report);
			return {
				front: await this.#record(report, {
					at: Date.now(),
					actor,
					action: "leased",
					to: [],
					note: `${claim.branch ?? "(detached HEAD)"} @ ${claim.path}`
				}),
				outcomes: []
			};
		}));
	}
	/**
	* Give up a report's claim on its working tree, without touching the disk.
	*
	* The binding stays in the digest on purpose. A checkout kept on disk must
	* remain traceable to the report that made it — otherwise the ledger forgets
	* which working trees it is responsible for, and a later cleanup could not
	* tell its own from a stranger's. What ended is the claim, and the hop stream
	* is where that is recorded.
	* @param report - report identifier.
	* @param actor - the releasing session; must own the report.
	* @param note - optional note.
	* @returns the refreshed digest.
	* @throws when the report holds nothing, or the actor is not an owner.
	*/
	async release(report, actor, note) {
		return await this.#withLock(report, async () => {
			const current = await this.#load(report);
			this.#assertOwner(current.front, actor, "release", "releasing");
			if (current.front.worktree === void 0) throw new Error(`report-ledger: ${report} is not bound to a working tree, so there is nothing to release`);
			if (leaseState(await readHops(report)) !== "held") throw new Error(`report-ledger: ${report} does not currently hold its working tree, so there is nothing to release (a claim is released once; closing a report releases it too)`);
			const warning = await this.#checkoutWarning(current.front.worktree);
			const releaseNote = [note, warning === void 0 ? void 0 : `warning: ${warning}`].filter((part) => part !== void 0 && part !== "").join("; ");
			return {
				front: await this.#record(report, {
					at: Date.now(),
					actor,
					action: "released",
					to: [],
					...releaseNote === "" ? {} : { note: releaseNote }
				}),
				outcomes: [],
				...warning === void 0 ? {} : { warning }
			};
		});
	}
	/**
	* Create the working tree a report is about to be given, and clear room for it.
	*
	* Separate from {@link ReportService.lease} because it runs *before* the
	* report exists: a working tree's name is derived from the report id, and the
	* caller needs the checkout's path to hand a peer its working directory. So
	* the order is claim the id, provision the checkout, then author — and this is
	* the middle step.
	*
	* Runs under the repository mutex, because the budget it consults and the
	* branch it takes are both repository-wide facts that two concurrent
	* allocations would otherwise read at the same moment.
	* @param input - what to provision, and for whom.
	* @returns the binding to record, plus what housekeeping happened.
	* @throws when a gate refuses the allocation or git cannot create the tree.
	*/
	async prepareWorktree(input) {
		return await this.#withRepoLock(compareKey(input.repo.commonDir), async () => {
			const plan = await planAllocation({
				report: input.report,
				subject: input.subject,
				repo: input.repo,
				digests: await listReports(),
				hopsOf: async (id) => await readHops(id),
				isLive: (sessionId) => this.#host.getAgent(sessionId) !== void 0
			}, input.settings);
			if ("kind" in plan) throw new Error(`report-ledger: ${plan.message}`);
			for (const gone of plan.stale) await this.#recordVanished(input.actor, gone);
			const created = await this.#createWorktree(input.repo, plan.binding, input.base, input.settings.relativePaths);
			if (!created.ok) throw new Error(`report-ledger: ${created.reason}`);
			const head = await headOf(plan.binding.path);
			return {
				binding: {
					...plan.binding,
					...head === void 0 ? {} : { head }
				},
				retained: plan.retained,
				stale: plan.stale
			};
		});
	}
	/**
	* Attach the linked working tree, recovering from a branch left by a crash.
	*
	* A previous attempt can have created the branch and then failed before the
	* checkout existed, which leaves `-b` permanently refused on that name. Falling
	* back to checking the existing branch out is what makes the retry work rather
	* than dead-end, and it cannot take a live claim: git still refuses a branch
	* another working tree holds.
	*/
	async #createWorktree(repo, binding, base, relativePaths) {
		const first = await addWorktree({
			repo,
			path: binding.path,
			branch: binding.branch,
			base,
			relativePaths
		});
		if (first.ok) return { ok: true };
		if (classifyGitRefusal(first.stderr) !== "branch-exists") return {
			ok: false,
			reason: `could not create a working tree at ${binding.path}: ${first.stderr.trim()}`
		};
		const retry = await addWorktree({
			repo,
			path: binding.path,
			branch: binding.branch,
			checkoutExisting: true,
			relativePaths
		});
		if (retry.ok) return { ok: true };
		return {
			ok: false,
			reason: `the branch ${binding.branch} already existed and could not be checked out at ${binding.path}: ${retry.stderr.trim()}`
		};
	}
	/**
	* Record that a checkout the ledger believed it owned has already vanished.
	*
	* Nothing is removed — there is nothing left to remove — so this exists purely
	* because leaving the belief in place is not free: the binding would be
	* re-examined as a reclamation candidate on every later allocation, and a
	* candidate whose directory is missing fails the cleanliness check, so it
	* would be reported as having uncommitted changes. That sentence is wrong, and
	* it is the kind of wrong that sends a reader looking for work nobody left.
	*
	* The hop is administrative, recorded with `touch: false` for the same reason
	* a reclamation is: a vanished checkout is not a concluded report becoming
	* active again.
	*/
	/**
	* Why this report may not delete its checkout, if it may not.
	*
	* `remove-if-clean` is an explicit, destructive request, so the two safety
	* rails the docs promise are checked here rather than in the tool: only a
	* ledger-allocated checkout is removable, and no *other* live report may hold
	* the same directory. Git's cleanliness check is not enough on its own: a
	* checkout with only ignored files is clean, and removing it deletes them.
	*/
	async #removalRefusal(report, binding) {
		if (binding.allocated !== true) return `${binding.path} was not allocated by the ledger; only ledger-allocated checkouts can be removed`;
		for (const front of await listReports()) {
			if (front.report === report || front.status === "closed") continue;
			if (front.worktree === void 0 || !samePath(front.worktree.path, binding.path)) continue;
			if (leaseState(await readHops(front.report)) === "held") return `${binding.path} is still held by ${front.report}; release it there before removing this checkout`;
		}
	}
	/**
	* What is at risk if a checkout is kept while its report stops being live work.
	*
	* Closing is the point where attention moves away, so this is the last cheap
	* moment to say that the kept directory holds work that exists nowhere else
	* (uncommitted changes) or on a branch the main worktree does not contain.
	* It never refuses the close: refusing would trap a report whose owner cannot
	* clean up, and the warning is recorded in the closed hop so it stays visible.
	*/
	async #checkoutWarning(binding) {
		if (await resolveRepo(binding.path) === void 0) return `${binding.path} is no longer inside a git repository; its kept checkout cannot be verified`;
		if (await headOf(binding.path) === void 0) return `${binding.path} is no longer a readable checkout; its kept directory cannot be verified`;
		if (!await isWorktreeClean(binding.path)) return `${binding.path} has uncommitted changes; closing keeps a checkout whose work exists in no commit`;
		if (binding.branch === void 0) return void 0;
		const unmerged = await unmergedCommitCount(binding.path, binding.branch);
		if (unmerged === void 0 || unmerged.count === 0) return void 0;
		return `branch '${binding.branch}' has ${unmerged.count} commit(s) not merged into '${unmerged.base}'; the kept checkout at ${binding.path} will be orphaned until it is merged or removed`;
	}
	async #recordVanished(actor, gone) {
		await this.#withLock(gone.report, async () => {
			if (!reportExists(gone.report)) return;
			await this.#record(gone.report, {
				at: Date.now(),
				actor,
				action: "reclaimed",
				to: [],
				note: gone.detail === void 0 ? `checkout ${gone.path} was already gone; nothing to remove` : `checkout ${gone.path} ${gone.detail}; nothing to remove`
			}, { touch: false });
		});
	}
	/**
	* Undo a provisioning that a later step could not use.
	*
	* Deliberately without a force flag: a checkout that something has already
	* modified refuses to go, and it should — the failure that triggered the
	* rollback is not a licence to discard work. The caller is told whether the
	* cleanup happened rather than being left to assume it did.
	* @param binding - the binding whose checkout should go.
	* @returns true when the checkout was removed.
	*/
	async discardWorktree(binding) {
		const repo = await resolveRepo(binding.path);
		if (repo === void 0) return false;
		return (await removeWorktree(repo, binding.path)).ok;
	}
	/**
	* Claim an id and provision a working tree for a report that does not exist yet.
	*
	* The two halves of a checkout's identity are circular: its branch and
	* directory are named after the report, and the caller needs its path *before*
	* the report is authored — a peer has to be created in it. This breaks the
	* circle by claiming the id first, and gives the claim back if provisioning
	* fails, so a failure does not burn a number.
	* @param input - what to provision, and for whom.
	* @returns the claimed id and the provisioned checkout.
	* @throws when the session has no directory, is not in a repository, is in one
	* with no commit, or a gate refuses the allocation.
	*/
	async provision(input) {
		const cwd = this.#host.selfCwd?.(input.actor);
		if (cwd === void 0) throw new Error(`report-ledger: cannot allocate a working tree for ${input.actor} — the session has no working directory, so there is no repository to allocate one in`);
		const repo = await resolveRepo(cwd);
		if (repo === void 0) throw new Error(`report-ledger: ${cwd} is not inside a git repository, so there is no repository to allocate a working tree in`);
		const base = await headOf(cwd);
		if (base === void 0) throw new Error(`report-ledger: ${cwd} has no commit yet, so there is nothing to branch a working tree from`);
		const report = await allocateId();
		try {
			return {
				report,
				prepared: await this.prepareWorktree({
					report,
					subject: input.subject,
					actor: input.actor,
					repo,
					base,
					settings: input.settings
				})
			};
		} catch (error) {
			await discardUnwrittenId(report);
			throw error;
		}
	}
	/**
	* Undo a provisioning whose report never got authored.
	*
	* A step after provisioning can fail — a peer that cannot be created, an
	* authoring error — and without this the caller would leave a checkout and a
	* burned number behind. Both halves are best-effort and reported rather than
	* assumed: a checkout refuses to go once anything has touched it, and that
	* refusal is the correct outcome, not an error to swallow.
	* @param provisioned - what {@link ReportService.provision} returned.
	* @returns what was actually undone.
	*/
	async rollbackProvision(provisioned) {
		return {
			worktree: await this.discardWorktree(provisioned.prepared.binding),
			id: await discardUnwrittenId(provisioned.report)
		};
	}
	/**
	* Correct a report: the digest fields and/or the body, as the owner's act.
	*
	* The tension this resolves is real. A ledger's value comes from history being
	* append-only, so an agent that could silently rewrite the record would destroy
	* the thing the ledger is for. But an agent that cannot correct a wrong subject
	* has only bad options: author a new report and lose the transfer path, or leave
	* the error standing. So corrections are **recorded, never silent**:
	*
	*  - digest fields (`subject`, `task`, `artifacts`) are current state and are
	*    replaced, with the hop carrying the old and new values verbatim;
	*  - the body is a record of what people *said*, so by default an amendment
	*    **appends** a new section instead of rewriting anyone's words;
	*  - replacing the body outright is possible but must be asked for explicitly
	*    (`replaceBody`), and the hop records that it happened — a later reader is
	*    told the text was rewritten and by whom, rather than being misled.
	*
	* Recipients and co-authorship can never be edited here: they are derived from
	* the hop stream, so the only way to change them is to append another hop.
	* @param report - report identifier.
	* @param actor - the correcting session.
	* @param patch - the fields to change.
	* @returns the refreshed digest.
	* @throws when the actor does not own the report, or the patch changes nothing.
	*/
	async amend(report, actor, patch) {
		return this.#withLock(report, async () => {
			const current = await this.#load(report);
			if (!ReportService.owns(current.front, actor)) {
				const owners = [.../* @__PURE__ */ new Set([current.front.from, ...current.front.authors])];
				throw new Error(`report-ledger: ${actor} may not amend ${report} — correcting a report is its owner's act. Ask one of its authors to amend it: ${owners.join(", ")}`);
			}
			const changes = [];
			const next = {};
			if (patch.subject !== void 0) {
				const subject = oneLineSubject(patch.subject);
				if (subject === "") throw new Error("report-ledger: an amendment cannot blank the subject");
				if (subject !== current.front.subject) {
					next.subject = subject;
					changes.push(`subject ${JSON.stringify(current.front.subject)} -> ${JSON.stringify(subject)}`);
				}
			}
			if (patch.task !== void 0) {
				const task = patch.task.trim();
				const before = current.front.task;
				if (task !== (before ?? "")) {
					next.task = task;
					changes.push(`task ${JSON.stringify(before ?? "")} -> ${JSON.stringify(task)}`);
				}
			}
			if (patch.artifacts !== void 0) {
				const before = current.front.artifacts;
				const after = patch.artifacts.map((entry) => entry.trim()).filter((entry) => entry !== "");
				if (before.join("\n") !== after.join("\n")) {
					next.artifacts = after;
					changes.push(`artifacts ${before.length} -> ${after.length}`);
				}
			}
			const replacingBody = patch.replaceBody === true;
			if (patch.body !== void 0) {
				if (patch.body.trim() === "") throw new Error("report-ledger: an amendment cannot send an empty body");
				changes.push(replacingBody ? "body replaced" : "body amended (appended)");
			} else if (replacingBody) throw new Error("report-ledger: replaceBody was set without a body");
			if (changes.length === 0) throw new Error(`report-ledger: nothing to amend on ${report} — the provided values already match`);
			const amendmentName = patch.body !== void 0 ? await this.#host.describe(actor) : void 0;
			await this.#reopenIfClosed(report, actor);
			if (patch.body !== void 0) if (replacingBody) await writeReport({
				front: (await this.#load(report)).front,
				body: patch.body
			}, report);
			else await appendReportBody(report, `${`\n\n---\n\n### amendment by ${amendmentName ?? actor} at ${formatTime(Date.now())}\n\n`}${patch.body.trim()}\n`);
			if (next.subject !== void 0 || next.task !== void 0 || next.artifacts !== void 0) {
				const base = await this.#load(report);
				const { task: previousTask, ...rest } = base.front;
				const task = next.task === void 0 ? previousTask : next.task === "" ? void 0 : next.task;
				await writeReport({
					front: {
						...rest,
						...next.subject === void 0 ? {} : { subject: next.subject },
						...next.artifacts === void 0 ? {} : { artifacts: next.artifacts },
						updated: Date.now(),
						...task === void 0 ? {} : { task }
					},
					body: base.body
				}, report);
			}
			const summary = [...changes, ...patch.note === void 0 ? [] : [patch.note]].join("; ");
			return {
				front: await this.#record(report, {
					at: Date.now(),
					actor,
					action: "amended",
					to: [],
					note: summary
				}),
				outcomes: []
			};
		});
	}
	/**
	* The hand-offs the ledger still owes one session.
	*
	* Derived from the hop stream, like every other pending answer, so it can
	* neither invent an obligation nor lose one to a half-written digest. The
	* digest prefilter is the same one a handover uses: only a report that names
	* the session can owe it anything, so the scan stays proportional to that
	* session's collaboration instead of to the whole ledger.
	*
	* This is the question a wake has to ask first. Resuming a session with
	* nothing owed loads a partner, spends its context on an empty inbox, and
	* demonstrates nothing — the answer here is what turns that into a refusal the
	* caller can act on instead of a silent no-op.
	* @param session - the session that may be owed a delivery.
	* @returns the outstanding hand-offs, oldest report first, with their wake policy.
	*/
	async pendingFor(session) {
		const target = session.trim();
		if (target === "") return [];
		const pending = [];
		for (const front of await listReports()) {
			if (!mentions(front, target)) continue;
			const hops = await readHops(front.report);
			if (!pendingTargets(hops).includes(target)) continue;
			pending.push({
				report: front.report,
				status: front.status,
				mode: pendingMode(hops, target)
			});
		}
		return pending;
	}
	/**
	* Rebuild digests' derived fields from their hop streams.
	*
	* The front matter is a cache of `projectRoute`, so it can only be as current
	* as the report's last mutation. That is harmless while the projection's meaning
	* never changes — and it is exactly why adding a derived field needs a pass: a
	* digest written before `reads` existed would report zero reads until something
	* else touched it, which reads like "nobody ever opened this" rather than "this
	* document predates the field". The same pass is what makes a future change of
	* the projection's *definition* safe to ship: rewrite every digest once, under
	* the new rule, instead of living with two meanings at the same time.
	*
	* Runs under each report's own writer lock and re-derives from a fresh read
	* inside it, so a mutation that landed during the scan is never undone by a
	* stale rewrite. `updated` is deliberately not touched: making a stale digest
	* honest is not activity, and stamping it would reorder every listing. A report
	* whose transfer path has gone missing is skipped rather than rewritten — that
	* is the same damage guard {@link ReportService}#record applies, for the same
	* reason: rebuilding from an empty history would erase its recipients. A dry
	* run reports the same skip, so a read-only check can tell "stale but
	* repairable" from "damaged".
	* @param options - `dryRun` reports what would change without writing;
	* `report` limits the pass to one report (an unknown id answers nothing).
	* @returns one record per report in scope.
	*/
	async repairDigests(options = {}) {
		const repairs = [];
		const targets = [];
		if (options.report === void 0) for (const id of await listReportIds()) {
			let digest;
			try {
				digest = await readDigestOf(id);
			} catch (error) {
				repairs.push({
					report: id,
					changed: false,
					stored: "",
					derived: "",
					skipped: `the document could not be read: ${error instanceof Error ? error.message : String(error)}`
				});
				continue;
			}
			if (digest === void 0) {
				repairs.push({
					report: id,
					changed: false,
					stored: "",
					derived: "",
					skipped: "the document exists but its digest could not be parsed"
				});
				continue;
			}
			targets.push({
				...digest,
				report: id
			});
		}
		else {
			let digest;
			try {
				digest = await readDigestOf(options.report);
			} catch (error) {
				return [{
					report: options.report,
					changed: false,
					stored: "",
					derived: "",
					skipped: `the document could not be read: ${error instanceof Error ? error.message : String(error)}`
				}];
			}
			if (digest === void 0) {
				if (existsSync(reportPath(options.report))) return [{
					report: options.report,
					changed: false,
					stored: "",
					derived: "",
					skipped: "the document exists but its digest could not be parsed"
				}];
				return repairs;
			}
			targets.push({
				...digest,
				report: options.report
			});
		}
		for (const digest of targets) {
			const report = digest.report;
			const stored = digestProjection(digest);
			let hops;
			try {
				hops = await readHops(report);
			} catch (error) {
				repairs.push({
					report,
					changed: false,
					stored,
					derived: "",
					skipped: `its transfer path could not be read: ${error instanceof Error ? error.message : String(error)}`
				});
				continue;
			}
			const derived = digestProjection(projectRoute(hops));
			if (stored === derived) {
				repairs.push({
					report,
					changed: false,
					stored,
					derived
				});
				continue;
			}
			const unrepairable = digest.hops > 0 ? !existsSync(routePath(report)) ? MISSING_PATH : hops.length === 0 ? EMPTY_PATH : void 0 : void 0;
			if (options.dryRun === true) {
				repairs.push({
					report,
					changed: true,
					stored,
					derived,
					...unrepairable === void 0 ? {} : { skipped: unrepairable }
				});
				continue;
			}
			const skipped = await this.#withLock(report, async () => {
				const current = await readReport(report);
				if (current === void 0) return "it disappeared while the sweep was running";
				const damage = await this.#routeDamage(report, current.front);
				if (damage !== void 0) return damage;
				const fresh = projectRoute(await readHops(report));
				if (digestProjection(fresh) === digestProjection(current.front)) return void 0;
				await writeReport({
					front: {
						...current.front,
						...fresh
					},
					body: current.body
				}, report);
			});
			repairs.push({
				report,
				changed: true,
				stored,
				derived,
				...skipped === void 0 ? {} : { skipped }
			});
		}
		return repairs;
	}
	/**
	* Report what became of every digest a live report handed out.
	*
	* Read-only and deliberately separate from the digest check: the digest check
	* compares the ledger with itself, while this compares the ledger with the
	* recipients' own session logs. The interesting rows are the ones the ledger
	* alone cannot see — a digest still in an inbox that no step has taken, or an
	* arrival the ledger recorded that the session has no trace of.
	* @param filter - limit the scan to one report.
	* @returns one row per recipient, plus whether consumption could be verified.
	*/
	async deliveryDiagnostics(filter = {}) {
		let fronts;
		if (filter.report === void 0) fronts = await listReports();
		else {
			const single = await readReport(filter.report);
			fronts = single === void 0 ? [] : [single.front];
		}
		const rows = [];
		for (const front of fronts) {
			const hops = await readHops(front.report);
			const pending = new Set(pendingTargets(hops));
			const projected = projectRoute(hops);
			const recipients = [.../* @__PURE__ */ new Set([...projected.to, ...projected.cc])];
			if (recipients.length === 0) continue;
			if (front.status === "closed" && pending.size === 0) continue;
			const acked = new Set(hops.filter((hop) => hop.action === "acked").map((hop) => hop.actor));
			for (const target of recipients) {
				const owed = pending.has(target);
				if (!owed && acked.has(target)) continue;
				const messageId = deliveryId(front.report, hops, target);
				const state = this.#host.deliveryState === void 0 ? "unknown" : await this.#host.deliveryState(target, messageId);
				const failure = state === "absent" ? void 0 : this.#deliveryFailures.get(target);
				rows.push({
					report: front.report,
					status: front.status,
					target,
					pending: owed,
					state,
					...failure === void 0 ? {} : { failing: {
						attempts: failure.attempts,
						nextAttemptAt: failure.nextAttemptAt,
						lastError: failure.lastError
					} }
				});
			}
		}
		return {
			rows,
			reports: new Set(rows.map((row) => row.report)).size,
			persistence: this.#host.deliveryState !== void 0
		};
	}
	/** Whether any recipient currently has a failed delivery awaiting retry. */
	hasDeliveryTrouble() {
		return this.#deliveryFailures.size > 0;
	}
	/**
	* Retry hand-offs to recipients that failed while staying resident.
	*
	* This is the only path that retries without a fresh `agent/created`: a
	* transient host-boundary failure against a session that never left would
	* otherwise wait for the next restart. Backoff lives in this service, so the
	* sweep may run more often than an individual recipient is retried.
	*
	* Failures for recipients that are no longer resident are forgotten first: the
	* hand-off is still owed, but retrying is the job of the explicit flush that a
	* return triggers, not of a sweep that can never reach it.
	* @throws an `AggregateError` when any report failed, as {@link flushSessions} does.
	*/
	async retryFailedDeliveries() {
		if (this.#deliveryFailures.size === 0) return;
		for (const target of [...this.#deliveryFailures.keys()]) if (this.#host.getAgent(target) === void 0) this.#deliveryFailures.delete(target);
		const targets = [...this.#deliveryFailures.keys()];
		if (targets.length === 0) return;
		await this.flushSessions(targets, { respectBackoff: true });
	}
	/**
	* Deliver every held hand-off owed to one session that just became resident.
	* @param sessionId - the session that became resident.
	* @returns the deliveries that succeeded.
	*/
	async flushForAgent(sessionId) {
		return await this.flushSessions([sessionId]);
	}
	/**
	* Recompute the outstanding-report text every addressed session gets as
	* dynamic prompt context (`ctx.systemPrompt.context`).
	*
	* A fresh context has no memory of a hand-off delivered before it existed,
	* and a listing shows it a ledger that says nothing about *this* agent. Naming
	* the reports gives the model its first thing to act on, instead of an empty
	* catalogue. The snapshot is then kept current by the prompt assembly itself:
	* the host materializes it as durable user-role context and re-records it
	* after compaction removed it.
	*
	* Rules, unchanged from the old injected notice:
	*  - only ADDRESSED recipients (a CC is context, not a debt);
	*  - only open reports with no receipt from that session and not authored by it;
	*  - nothing at all when nothing is owed.
	*
	* A snapshot, not a ledger fact: no hop, no delivery. The text is refreshed
	* after ledger mutations and once at load; the synchronous reader below
	* never does I/O.
	*/
	async refreshOutstandingNotices() {
		const next = this.#outstandingRefreshChain.then(() => this.#scanOutstandingNotices());
		this.#outstandingRefreshChain = next.then(() => void 0, () => void 0);
		await next;
	}
	/** One serialized snapshot scan. */
	async #scanOutstandingNotices() {
		const owedBySession = /* @__PURE__ */ new Map();
		for (const front of await listReports()) {
			if (front.status === "closed") continue;
			const targets = [...new Set(front.to)].filter((target) => target !== front.from && !front.authors.includes(target));
			if (targets.length === 0) continue;
			const hops = await readHops(front.report);
			let closedByPath = false;
			for (const hop of hops) if (hop.action === "closed") closedByPath = true;
			else if (hop.action === "reopened") closedByPath = false;
			if (closedByPath) continue;
			for (const target of targets) {
				if (hops.some((hop) => hop.actor === target && (hop.action === "acked" || hop.action === "closed"))) continue;
				const owed = owedBySession.get(target) ?? [];
				owed.push({
					report: front.report,
					subject: front.subject,
					from: front.from,
					...front.fromName === void 0 ? {} : { fromName: front.fromName },
					at: front.created
				});
				owedBySession.set(target, owed);
			}
		}
		const texts = /* @__PURE__ */ new Map();
		for (const [sessionId, owed] of owedBySession) {
			owed.sort((a, b) => a.at - b.at);
			const shown = owed.slice(0, NOTICE_MAX_REPORTS);
			const listed = shown.map((entry) => {
				const name = entry.fromName ?? entry.from;
				return `${entry.report}「${entry.subject}」来自 ${name}（${formatTime(entry.at)}）`;
			});
			const rest = owed.length > shown.length ? `；另有 ${owed.length - shown.length} 份没有列出` : "";
			texts.set(sessionId, `[report-ledger] 你是 ${sessionId}。有 ${owed.length} 份主送给你、还没有回执的汇报：${listed.join("、")}${rest}。先 report_read 读正文，再用 report_ack 回执或 report_contribute 写结论；这件事做完了就 report_close。`);
		}
		this.#outstandingTexts = texts;
	}
	/**
	* The cached outstanding-report context for one session. Synchronous by
	* contract: prompt context providers run during assembly, so this only reads
	* the snapshot `refreshOutstandingNotices` produced.
	* @param sessionId - session whose context is being assembled.
	* @returns the text to contribute, or `''` when nothing is owed.
	*/
	outstandingNotice(sessionId) {
		return this.#outstandingTexts.get(sessionId) ?? "";
	}
	/**
	* Deliver every held hand-off owed to any of these sessions, in one ledger pass.
	*
	* The pass is shared on purpose. A delivery sweep used to be per session: the
	* pump ran for each resident session at load and for each session created
	* afterwards, and every run walked the whole ledger reading each document and
	* each transfer path. That is `sessions × reports` file reads — on a twenty
	* session, two hundred report ledger, eight thousand opens for work that is
	* entirely about a handful of owed hand-offs. Reading the ledger once and
	* answering for every waiting session costs one walk no matter how many of them
	* there are.
	*
	* Correctness is unchanged, and deliberately so:
	*
	*  - pending is still derived from the hop stream and nothing else, so a
	*    hand-edited or half-written document cannot invent or lose an obligation;
	*  - each report is still delivered under its own writer lock, and the hop
	*    stream is re-read inside that lock, so a hand-off answered between the scan
	*    and the delivery is not delivered twice;
	*  - each report still fails in isolation, because `agent/created` fires once
	*    and one malformed record must not abandon every later hand-off.
	* @param sessions - the sessions that just became resident.
	* @param options - `respectBackoff` skips recipients whose retry is not due yet.
	* @returns the deliveries that succeeded.
	* @throws an `AggregateError` when any report failed, naming how many.
	*/
	async flushSessions(sessions, options = {}) {
		const wanted = new Set(sessions.filter((session) => session !== ""));
		const outcomes = [];
		if (wanted.size === 0) return outcomes;
		const errors = [];
		for (const digest of await listReports()) {
			const report = digest.report;
			try {
				if (pendingTargets(await readHops(report)).filter((target) => wanted.has(target)).length === 0) continue;
				await this.#withLock(report, async () => {
					const current = await readReport(report);
					if (current === void 0) return;
					const hops = await readHops(report);
					const still = pendingTargets(hops).filter((target) => wanted.has(target));
					if (still.length === 0) return;
					const wake = still.filter((target) => pendingMode(hops, target) === "wakeup");
					const quiet = still.filter((target) => pendingMode(hops, target) === "quiet");
					if (wake.length > 0) outcomes.push(...await this.#deliver(current.front, wake, "wakeup", "report-ledger", options.respectBackoff === true));
					if (quiet.length > 0) outcomes.push(...await this.#deliver(current.front, quiet, "quiet", "report-ledger", options.respectBackoff === true));
				});
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length > 0) throw new AggregateError(errors, `report-ledger: deferred delivery for ${wanted.size} session(s) failed for ${errors.length} report(s)`);
		return outcomes;
	}
};
/**
* Project one digest to a listing row.
*
* Shared by the flat listing and the thread listing so the two can never drift:
* a field added to one and forgotten in the other would make the same report
* read differently depending on how it was looked at.
* @param front - the digest.
* @returns the row.
*/
function toDigestRow(front) {
	return {
		report: front.report,
		status: front.status,
		subject: front.subject,
		from: front.from,
		to: front.to,
		cc: front.cc,
		authors: front.authors,
		hops: front.hops,
		reads: front.reads,
		...front.task === void 0 ? {} : { task: front.task },
		...front.attention === void 0 ? {} : { attention: {
			question: front.attention.question,
			by: front.attention.by
		} },
		...front.worktree === void 0 ? {} : { worktree: worktreeLabel(front.worktree) },
		...front.last === void 0 ? {} : { last: `${front.last.action}@${front.last.actor}` },
		updated: front.updated
	};
}
/** Render one digest row for model-facing listing output. */
function renderRow(row) {
	const last = row.last === void 0 ? "-" : row.last;
	const task = row.task === void 0 ? "" : ` task=${row.task}`;
	const worktree = row.worktree === void 0 ? "" : ` wt=${row.worktree}`;
	const attention = row.attention === void 0 ? "" : ` attention=${JSON.stringify(row.attention.question)}@${row.attention.by}`;
	return `${row.report} [${row.status}] ${row.subject}${task}${worktree}${attention} | from=${row.from} to=${row.to.length === 0 ? "-" : row.to.join(",")} cc=${row.cc.length === 0 ? "-" : row.cc.join(",")} authors=${row.authors.length} hops=${row.hops} reads=${row.reads} last=${last}`;
}
/**
* Render one thread row: a digest indented by its depth, plus whether it is the
* report the caller asked about.
*
* Deliberately shorter than {@link renderRow}: a thread answers "is this line
* finished, who holds which part, what happened last", and every field outside
* that is paid once per row. The flat listing stays the place for the full row.
* @param entry - the thread row.
* @returns the rendered line.
*/
function renderThreadRow(entry) {
	const last = entry.row.last === void 0 ? "-" : entry.row.last;
	const task = entry.row.task === void 0 ? "" : ` task=${entry.row.task}`;
	const attention = entry.row.attention === void 0 ? "" : " attention";
	const anchor = entry.anchor ? "  <- requested" : "";
	return `${"  ".repeat(entry.depth)}${entry.row.report} [${entry.row.status}] ${entry.row.subject}${task}${attention} | from=${entry.row.from} hops=${entry.row.hops} last=${last}${anchor}`;
}
/**
* Collect the checkouts a set of reports is bound to.
*
* Only a report that carries a binding costs a hop read, so a ledger with no
* working trees in play pays one pass over the digests and nothing more.
* @param reports - the report digests in play.
* @param readHops - read one report's hops.
* @returns one lane per bound report.
*/
async function worktreeLanes(reports, readHops) {
	const lanes = [];
	for (const front of reports) {
		const binding = front.worktree;
		if (binding === void 0) continue;
		lanes.push({
			report: front.report,
			path: binding.path,
			...binding.branch === void 0 ? {} : { branch: binding.branch },
			allocated: binding.allocated === true,
			state: leaseState(await readHops(front.report))
		});
	}
	return lanes.sort((left, right) => (left.branch ?? left.path).localeCompare(right.branch ?? right.path) || left.report.localeCompare(right.report));
}
/**
* Build the subtree rooted at one session.
*
* A record is included only when its parent chain reaches the root, so a session
* from an unrelated tree can never leak into the view. Cycles and orphaned
* records are dropped rather than followed.
* @param records - every known session record.
* @param root - the requested root session id.
* @param titles - resolved display titles, keyed by session id.
* @returns the subtree in DFS pre-order.
*/
function buildSubtree(records, root, titles = /* @__PURE__ */ new Map()) {
	const byId = /* @__PURE__ */ new Map();
	const children = /* @__PURE__ */ new Map();
	for (const record of records) {
		const id = record.header?.id;
		if (typeof id !== "string" || id === "") continue;
		byId.set(id, record);
		const parent = record.header.parentSession;
		if (typeof parent === "string" && parent !== "") {
			const bucket = children.get(parent);
			if (bucket === void 0) children.set(parent, [record]);
			else bucket.push(record);
		}
	}
	if (!byId.has(root)) return [];
	for (const bucket of children.values()) bucket.sort((left, right) => {
		return (left.header.createdAt ?? 0) - (right.header.createdAt ?? 0) || left.header.id.localeCompare(right.header.id);
	});
	const nodes = [];
	const visited = /* @__PURE__ */ new Set();
	const walk = (id, depth) => {
		if (visited.has(id)) return;
		visited.add(id);
		const record = byId.get(id);
		if (record === void 0) return;
		nodes.push(sessionNode(record, depth, titles.get(id), true));
		for (const child of children.get(id) ?? []) walk(child.header.id, depth + 1);
	};
	walk(root, 0);
	return nodes;
}
/**
* Turn one record into a renderable node.
*
* The single place the node's field set is decided, so the subtree and the global
* listing cannot drift: a field added for one and forgotten for the other would
* be a silently missing column rather than an error.
* @param record - the session record.
* @param depth - depth to render at.
* @param title - resolved display title, if any.
* @param withParent - whether the node keeps its parent link. A global payload
*   drops it: the parent is another frame at depth 0, so a link would describe a
*   hierarchy the payload deliberately does not have.
* @returns the node.
*/
function sessionNode(record, depth, title, withParent) {
	const header = record.header;
	return {
		id: header.id,
		depth,
		delegated: header.origin === "subagent" || (header.delegationDepth ?? 0) > 0,
		live: record.live === true,
		...withParent && typeof header.parentSession === "string" && header.parentSession !== "" ? { parentId: header.parentSession } : {},
		...title === void 0 ? {} : { title },
		...typeof header.agentPreset === "string" ? { agentPreset: header.agentPreset } : {},
		...typeof header.cwd === "string" && header.cwd !== "" ? { cwd: header.cwd } : {},
		...typeof header.createdAt === "number" ? { createdAt: header.createdAt } : {}
	};
}
/**
* Keep the reports that touch any session in the subtree.
*
* A report is relevant when the subtree participates anywhere in its transfer
* path — as origin, addressee, copy, or co-author. Reports from unrelated trees
* are excluded, which is what makes the view a collaboration ledger rather than
* a global dump.
* @param reports - every report digest in the ledger.
* @param subtree - the subtree nodes.
* @returns the relevant digests, most recently updated first.
*/
function reportsForSubtree(reports, subtree) {
	const members = new Set(subtree.map((node) => node.id));
	return newestFirst(reports.filter((front) => front.from !== void 0 && (members.has(front.from) || front.to.some((id) => members.has(id)) || front.cc.some((id) => members.has(id)) || front.authors.some((id) => members.has(id)))));
}
/**
* The ledger's listing order: newest activity first, report id as the tie-break.
*
* Shared by the tree and the global listing so the two cannot sort the same
* ledger differently — a reader switching scope should see the same order.
* @param reports - the digests to order.
* @returns a new, ordered array.
*/
function newestFirst(reports) {
	return [...reports].sort((left, right) => right.updated - left.updated || right.report.localeCompare(left.report));
}
/**
* Attach resolved titles to subtree nodes.
* @param nodes - nodes built without titles.
* @param titles - resolved display titles, keyed by session id.
* @returns the nodes with titles where one was found.
*/
function withTitles(nodes, titles) {
	return nodes.map((node) => {
		const title = titles.get(node.id);
		return title === void 0 ? node : {
			...node,
			title
		};
	});
}
/**
* Assemble the payload for one root session, or for the whole ledger.
*
* Titles are resolved only for the sessions that survive the subtree walk: on a
* long-lived deployment the session corpus is far larger than one collaboration,
* and a title is cosmetic while the tree is not.
* @param deps - data sources.
* @param root - the requested root session id; ignored when `scope` is `all`.
* @param scope - which slice of the ledger to assemble; `tree` by default.
* @returns the payload; `sessions` is empty when the root is unknown.
*/
async function buildTimeline(deps, root, scope = "tree") {
	const allReports = await deps.listReports();
	if (scope === "all") return await buildGlobalTimeline(deps, allReports);
	const records = await deps.listSessionRecords();
	const byId = new Map(records.map((record) => [record.header.id, record]));
	let treeRoot = root;
	const seen = /* @__PURE__ */ new Set();
	while (byId.has(treeRoot) && !seen.has(treeRoot)) {
		seen.add(treeRoot);
		const parent = byId.get(treeRoot)?.header.parentSession;
		if (parent === void 0 || parent === treeRoot || !byId.has(parent)) break;
		treeRoot = parent;
	}
	const base = buildSubtree(records, treeRoot);
	const known = new Set(base.map((node) => node.id));
	const mentioned = /* @__PURE__ */ new Set();
	for (const front of reportsForSubtree(allReports, base)) for (const id of [
		front.from,
		...front.to,
		...front.cc,
		...front.authors
	]) if (id !== void 0 && !known.has(id) && byId.has(id)) mentioned.add(id);
	const baseDepth = base.reduce((max, node) => Math.max(max, node.depth), 0);
	const extra = [...mentioned].sort().flatMap((id) => {
		const record = byId.get(id);
		if (record === void 0) return [];
		return [sessionNode(record, baseDepth + 1, void 0, true)];
	});
	const bare = [...base, ...extra];
	const sessions = withTitles(bare, bare.length === 0 ? /* @__PURE__ */ new Map() : await deps.readTitles(bare.map((node) => node.id)));
	const reports = reportsForSubtree(allReports, sessions);
	const worktrees = await worktreeLanes(reports, deps.readHops);
	return {
		scope: "tree",
		root: treeRoot,
		generatedAt: Date.now(),
		sessions,
		reports,
		worktrees
	};
}
/**
* Assemble the whole-ledger payload.
*
* The tree view answers "what happened in this collaboration"; this one answers
* "what is in the ledger", with no session subtree to anchor it. Two consequences
* follow, and both are deliberate:
*
*  - **Every report is listed.** A report it cannot resolve a session for is not
*    dropped: the ledger holds it, so the reader gets it. That is also what keeps
*    a report whose session was deleted from disappearing with its session.
*  - **Sessions are framed only when the ledger mentions them.** Listing every
*    session the harness knows would bury 68 reports under 264 empty frames; a
*    session earns a frame by participating in some report.
*
* The root is {@link ALL_SCOPE_ROOT}: there is no real root, and the canvas
* compares ids against it (so it must not accidentally equal a session id).
* @param deps - data sources.
* @param allReports - every digest, already read.
* @returns the global payload.
*/
async function buildGlobalTimeline(deps, allReports) {
	const records = await deps.listSessionRecords();
	const byId = new Map(records.map((record) => [record.header.id, record]));
	const reports = newestFirst(allReports);
	const members = /* @__PURE__ */ new Set();
	for (const front of reports) for (const id of [
		front.from,
		...front.to,
		...front.cc,
		...front.authors
	]) if (id !== void 0 && byId.has(id)) members.add(id);
	const nodes = [...members].flatMap((id) => {
		const record = byId.get(id);
		return record === void 0 ? [] : [record];
	}).sort((left, right) => (left.header.createdAt ?? 0) - (right.header.createdAt ?? 0) || left.header.id.localeCompare(right.header.id)).map((record) => sessionNode(record, 0, void 0, false));
	const sessions = withTitles(nodes, nodes.length === 0 ? /* @__PURE__ */ new Map() : await deps.readTitles(nodes.map((node) => node.id)));
	const worktrees = await worktreeLanes(reports, deps.readHops);
	return {
		scope: "all",
		root: "*",
		generatedAt: Date.now(),
		sessions,
		reports,
		worktrees
	};
}
//#endregion
//#region src/report/tools.ts
/**
* The model-facing tools of the report ledger.
*
* Eighteen tools are registered by default and nineteen when the worktree
* feature is on: author, co-author, address, copy, forward, read, list, check,
* acknowledge, amend, close and release, plus discovery (peer_list), creation
* (peer_start) and revival (peer_wake) — and report_lease, which exists only with
* the feature.
* `report_transfer` and `report_handover` are the retirement half: a hand-off that
* would otherwise stay owed forever, and the act of moving a departing session's
* assets to a successor. Most report_* tools record a hop, so the transfer path is
* a by-product of normal use; `report_check` is the read-only exception.
*
* @module dsh-report-ledger/report/tools
*/
/**
* The `worktree` parameter a tool advertises, or nothing at all.
*
* With the feature off the parameter does not exist, so a model cannot ask for
* something the deployment will not do. That is a better answer than a parameter
* that is always refused, and it keeps the promise that a deployment which does
* not want working trees pays nothing for them.
* @param runtime - the resolved feature state.
* @param description - what the parameter does, for this tool.
* @returns the parameter map to spread into a tool's parameters.
*/
function worktreeParam(runtime, description) {
	return runtime.enabled ? { worktree: {
		type: "boolean",
		description
	} } : {};
}
/** Provision a checkout, or explain that this deployment does not offer one. */
async function requireWorktree(runtime, service, input) {
	if (!runtime.enabled) throw new Error("report-ledger: this deployment has not enabled git worktree support, so no checkout can be allocated (the composition row sets worktree.enabled)");
	return await service.provision({
		subject: input.subject,
		actor: input.actor,
		settings: runtime.settings
	});
}
/**
* The lines describing a checkout that was just provisioned.
*
* The sharing sentence is not boilerplate. "Its own checkout" reads naturally as
* "its own environment", and the difference becomes real the moment an agent
* installs a hook or changes a setting — both of which reach every other
* checkout, because only the working directory and index are private.
* @param prepared - what provisioning produced.
* @returns the lines to append to the tool output.
*/
function renderProvision(prepared) {
	const lines = [`worktree=${prepared.binding.path} branch=${prepared.binding.branch}`];
	for (const gone of prepared.stale) lines.push(`recorded that ${gone.report}'s checkout at ${gone.path} was already gone — nothing to remove`);
	lines.push("private: working directory and index. shared: config, hooks, the object store, and everything outside the checkouts.");
	return lines;
}
/** The line describing what a mutation did with a checkout on disk. */
function renderWorktreeOutcome(outcome, canRemove) {
	if (outcome === void 0) return void 0;
	if (outcome.action === "removed") return outcome.warning === void 0 ? "working tree removed" : `working tree removed\nwarning: ${outcome.warning}`;
	if (outcome.action === "kept") {
		const base = canRemove ? "working tree kept (close with worktree:\"remove-if-clean\" to remove it)" : "working tree kept";
		return outcome.warning === void 0 ? base : `${base}\nwarning: ${outcome.warning}`;
	}
	return `working tree NOT removed — git refused: ${outcome.detail ?? "unknown reason"}`;
}
/**
* Read every report that could concern one session, with its route.
*
* The digest decides which reports can matter ({@link mentions}); the hop stream
* decides what of it is still owed or held. Reading hops for the whole ledger
* would make a handover proportional to the ledger's history rather than to the
* assets being handed over.
* @param session - the session whose assets are wanted.
* @returns its owned open reports, the checkouts among them, and what it is owed.
*/
async function assetsFor(session) {
	const pieces = [];
	for (const front of await listReports()) {
		if (!mentions(front, session)) continue;
		pieces.push({
			front,
			hops: await readHops(front.report)
		});
	}
	return assetsOf(pieces, session);
}
/** The message of a thrown value, for a report line. */
function reasonOf(error) {
	return error instanceof Error ? error.message : String(error);
}
/**
* One line per asset a handover left untouched, so the caller is never told a
* partial success was complete.
* @param problems - collected failure lines.
* @returns the rendering, or undefined when there were none.
*/
function renderProblems(problems) {
	if (problems.length === 0) return void 0;
	return `problems (${problems.length}):\n${problems.map((line) => `  ${line}`).join("\n")}`;
}
/** Every tool's output is one compact text rendering of its canonical string value. */
const stringOutput = {
	schema: { type: "string" },
	render: (_args, value) => [{
		type: "text",
		text: String(value)
	}]
};
/**
* Read the acting session from a tool execution.
*
* A report is always authored by a session, so a call without an owning agent
* is rejected rather than attributed to nobody.
* @param exec - the tool run context.
* @returns the acting session id.
*/
function actorOf(exec) {
	const agent = exec.agent;
	if (agent === void 0 || typeof agent.id !== "string" || agent.id === "") throw new Error("report-ledger: this tool needs an owning agent session");
	return agent.id;
}
/** Render a mutation result as a compact model-facing report. */
function renderMutation(front, outcomes, prepared) {
	const lines = [`${front.report} [${front.status}] ${front.subject}`, `authors=${front.authors.join(",")} to=${front.to.length === 0 ? "-" : front.to.join(",")} cc=${front.cc.length === 0 ? "-" : front.cc.join(",")} hops=${front.hops} reads=${front.reads}`];
	if (outcomes.length > 0) {
		const delivered = outcomes.filter((outcome) => outcome.status === "delivered").map((outcome) => outcome.targetId);
		const queued = outcomes.filter((outcome) => outcome.status === "queued").map((outcome) => outcome.targetId);
		if (delivered.length > 0) lines.push(`delivered to: ${delivered.join(", ")}`);
		if (queued.length > 0) lines.push(`held for absent recipient (delivered automatically when it becomes resident): ${queued.join(", ")}`);
	}
	if (prepared !== void 0) lines.push(...renderProvision(prepared));
	return lines.join("\n");
}
/** One line of explanation per observed delivery state. */
const DELIVERY_STATE_LABEL = {
	absent: "recipient not resident; the hand-off is still held",
	inbox: "arrived in the inbox, but no step has taken it",
	taken: "entered the recipient's history",
	stranded: "the ledger recorded an arrival the session has no trace of",
	unknown: "the host cannot verify consumption"
};
/**
* Render the read-only delivery diagnostic.
*
* The states that need a human are listed by report and recipient; `taken` and
* `absent` are summed, because one is the healthy end and the other is an
* ordinary wait, and a listing that repeats them buries the two that are neither.
* @param result - the scan.
* @returns lines to append to the check output.
*/
function renderDeliveryDiagnostics(result) {
	const lines = [];
	if (!result.persistence) lines.push("delivery: this host composes no session persistence, so consumption cannot be verified; a delivered hop is still the only arrival record the ledger has");
	if (result.rows.length === 0) {
		lines.push("delivery: no hand-off is outstanding or unacknowledged on the reports scanned");
		return lines;
	}
	const byState = {
		absent: [],
		inbox: [],
		taken: [],
		stranded: [],
		unknown: []
	};
	for (const row of result.rows) byState[row.state].push(row);
	lines.push(`delivery: ${result.rows.length} hand-off(s) across ${result.reports} report(s)`);
	for (const state of [
		"stranded",
		"inbox",
		"unknown",
		"taken",
		"absent"
	]) {
		const rows = byState[state];
		if (rows.length === 0) continue;
		lines.push(`  ${state} ${rows.length} — ${DELIVERY_STATE_LABEL[state]}`);
		if (state === "taken" || state === "absent") continue;
		const detailed = rows.filter((row) => row.failing === void 0);
		for (const row of detailed.slice(0, 12)) lines.push(`    ${row.report} -> ${row.target}${row.pending ? " (still owed)" : ""}`);
		if (detailed.length > 12) lines.push(`    … and ${detailed.length - 12} more`);
	}
	const failing = result.rows.filter((row) => row.failing !== void 0);
	if (failing.length > 0) {
		lines.push(`  failing ${failing.length} — a delivery attempt failed at the host boundary; automatic retries back off up to a minute`);
		for (const row of failing.slice(0, 12)) {
			const failure = row.failing;
			if (failure === void 0) continue;
			const wait = Math.max(0, Math.round((failure.nextAttemptAt - Date.now()) / 1e3));
			lines.push(`    ${row.report} -> ${row.target}: ${failure.attempts} failure(s), next retry in ~${wait}s — ${failure.lastError}`);
		}
		if (failing.length > 12) lines.push(`    … and ${failing.length - 12} more`);
	}
	return lines;
}
/** Derive a concise report subject from a task description. */
function subjectFrom(task, name) {
	const firstLine = task.split("\n").find((line) => line.trim() !== "")?.trim() ?? task.trim();
	const trimmed = firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine;
	return name === void 0 ? trimmed : `${name}: ${trimmed}`;
}
/**
* Render what was observed about a peer's first turn.
*
* A delivery certifies one thing only: the digest reached a live agent. It says
* nothing about whether a turn opened, and a turn that dies at step 1 — an
* unresolvable prompt variable, no model route, no composition — leaves exactly
* the same `delivered` hop and the same `live` roster row as a peer that is hard
* at work. This line is the difference between those two, and it exists because
* the difference cost a real caller a long, silent wait.
* @param receipt - the observation, or `undefined` when the host could not make one.
* @param windowMs - the observation window the receipt was bounded by.
* @returns one line for the tool output, or `undefined` when there is nothing to say.
*/
function describeReceipt(receipt, windowMs) {
	if (receipt === void 0) return void 0;
	if (receipt.kind === "running") return `the peer's first turn is running (observed for ${windowMs} ms after the assignment landed)`;
	if (receipt.kind === "failed") return `⚠ the peer's first turn FAILED before doing any work: ${receipt.error ?? receipt.reason ?? "unknown error"}`;
	if (receipt.kind === "unstarted") return "⚠ the assignment is in the peer's inbox but no turn opened — nothing is working on it";
	if (receipt.reason === "completed") return `the peer's first turn completed within ${windowMs} ms — read the report for its answer`;
	return `the peer's first turn ended within ${windowMs} ms (${receipt.reason ?? "settled"}) — nothing is working on it now`;
}
/**
* Render where the new peer landed in the workspace browser.
*
* This is the group the caller will find the peer under, so it is worth one
* line: a peer with no group is not broken, but an agent that goes looking for
* it in the wrong place — or a human who never sees it appear at all — is
* looking at a bookkeeping fact this line states in advance. `no-workspace`
* covers both "this deployment has no groups" and "this directory is not a
* registered workspace", which is why it is phrased as an absence rather than a
* problem; only a failed registration is flagged, and it names the reason.
* @param registration - what the host reported, or `undefined` when the host
* implements no registration at all.
* @returns one line for the tool output, or `undefined` when there is nothing to say.
*/
function renderWorkspace(registration) {
	if (registration === void 0) return void 0;
	if (registration.outcome === "registered") return `workspace group: ${registration.workspace ?? "registered"}`;
	if (registration.outcome === "failed") return `⚠ the peer was created but could not be listed under its workspace: ${registration.warning ?? "unknown error"}`;
}
/**
* Render the permission state the new peer inherited.
*
* One line, and deliberately not a warning: inheriting is the correct behaviour
* and the line exists to be checkable, not alarming. It earns its place because
* the failure it exposes is otherwise invisible from the caller's side — a peer
* pinned to the deployment default answers every question correctly except the
* one about authority, and the first symptom is an approval prompt in a session
* nobody is watching. Reporting the inherited knobs here makes that visible in
* the transcript the agent and the human already read.
* @param permission - what the host captured, or `undefined` when it captured nothing.
* @returns one line for the tool output, or `undefined` when there is nothing to say.
*/
function renderPeerPermission(permission) {
	if (permission === void 0) return void 0;
	const parts = [
		permission.sandbox === void 0 ? void 0 : `sandbox=${permission.sandbox}`,
		permission.approval === void 0 ? void 0 : `approval=${permission.approval}`,
		permission.preset === void 0 ? void 0 : `preset=${permission.preset}`
	].filter((part) => part !== void 0);
	if (parts.length === 0) return void 0;
	return `permissions inherited from this session: ${parts.join(", ")}`;
}
/**
* Start a peer whose task is an existing report.
*
* The alternative to authoring an assignment stub, and it exists because the stub
* duplicates a report the caller already wrote: one collaboration where each
* implementation line had its own report produced four assignment reports whose
* only content was "here is the report you should read". Handing the report over
* directly says the same thing in one hop, and — the part the old workaround could
* not express at all — the peer starts in **that report's checkout** instead of in
* the caller's directory.
*
* The peer contract travels in the hop note, never in the body. The body is
* somebody else's report: contributing to it would make the caller a co-author and
* therefore an owner (able to close and amend it), while the note is part of the
* transfer path every recipient reads on `report_read`. A peer that is handed a
* report is still told what it is and how to answer, without quietly acquiring
* authority over the report it was given.
* @param deps - the peer and report services.
* @param input - the caller, the report to hand over, the task, and an optional display name.
* @returns the model-facing account of what was started.
*/
async function startPeerOnReport(deps, input) {
	const existing = await readReport(input.target);
	if (existing === void 0) throw new Error(`report-ledger: ${input.target} does not exist, so there is nothing to hand over`);
	if (existing.front.status === "closed") throw new Error(`report-ledger: ${input.target} is closed, and addressing it would reopen it. Contribute to it first so the reopen is deliberate, or hand over a report that is still open`);
	const cwd = existing.front.worktree?.path;
	const started = await deps.peers.start(input.actor, {
		task: input.task,
		...input.name === void 0 ? {} : { name: input.name },
		title: input.name ?? existing.front.subject,
		...cwd === void 0 ? {} : { cwd }
	});
	const note = [
		`由 ${input.actor} 开启的同伴会话：你有自己的生命周期，是同伴而不是下属。`,
		...cwd === void 0 ? [] : [`你的工作目录是这份汇报绑定的检出：${cwd}；独立的是工作目录与索引，config、hooks、对象库与其它检出共享。`],
		"要回复或继续这个话题，用 report_contribute 追加到本汇报——它会成为我们之间的线程。",
		`先做：${input.task}`
	].join(" ");
	let delivered;
	try {
		delivered = await deps.service.send(input.target, input.actor, [started.sessionId], note);
	} catch (error) {
		throw new Error(`report-ledger: peer ${started.sessionId} exists, but ${input.target} could not be addressed to it (${reasonOf(error)}). The assignment was NOT delivered — hand it over with report_send (report="${input.target}", to=["${started.sessionId}"]).`);
	}
	let receipt;
	try {
		receipt = describeReceipt(await deps.peers.receipt(started.sessionId, DEFAULT_RECEIPT_MS), DEFAULT_RECEIPT_MS);
	} catch (error) {
		receipt = `⚠ could not observe the peer's first turn: ${reasonOf(error)}`;
	}
	return [
		`opened peer ${started.sessionId}${started.name === void 0 ? "" : ` (name=${started.name})`}`,
		started.title === void 0 ? "" : `session title: ${started.title}`,
		started.cwd === void 0 ? "" : `cwd=${started.cwd}`,
		renderPeerPermission(started.permission),
		`peers you have started: ${started.started}`,
		`assignment: ${input.target} — handed over as it is; nothing new was authored`,
		renderMutation(delivered.front, delivered.outcomes),
		receipt === void 0 ? "" : receipt,
		renderWorkspace(started.workspace),
		`Address this peer later with report_send / report_cc to=${started.sessionId}, or see everyone with peer_list.`
	].filter((line) => line !== "").join("\n");
}
/**
* Register the report and peer tools on the tools registry.
* @param ctx - the plugin context (`tools` injected).
* @param service - the report service backing the tools.
* @param peers - the peer service backing discovery and creation.
* @param worktree - resolved working-tree deployment support.
* @param footprint - deployment footprint; `occasional` registers only the basic
*   report loop and omits advanced lifecycle, peer and worktree tools.
* @returns a disposer removing every registration.
*/
function registerReportTools(ctx, service, peers, worktree, footprint = "full") {
	const disposers = [];
	const occasional = footprint === "occasional";
	const register = (definition) => {
		if (occasional && !OCCASIONAL_TOOLS.includes(definition.name)) return () => {};
		return ctx.tools.register(definition);
	};
	disposers.push(register(defineTool({
		name: "report_author",
		description: occasional ? "Use this when the work you hand to another session spans turns — the recipient must acknowledge it, take over, or someone must be able to trace it later: write the report first, then delegate with `subagent`, taking the recipient session id from `peer_list` or the session context. For a one-shot sub-task whose result you just need back, `subagent` alone is the right tool and no report is needed. A report carries a front-matter digest (subject, recipients, authors, hop count) that travels cheaply, while its body stays in the ledger and is opened on demand. Use this instead of a bare message whenever the content should still be findable later: a long task, a hand-off to a teammate, a status the requester will want to trace. `to` addresses recipients (they are woken); `cc` copies them quietly. Set `parent` to the report you are answering so the two are linked." : "Use this when the work you hand to another session spans turns — the recipient must acknowledge it, take over, or someone must be able to trace it later: write the report first, then delegate with `subagent` / `peer_start`, taking recipient ids from `peer_list`. For a one-shot sub-task whose result you just need back, `subagent` alone is the right tool and no report is needed. A report carries a front-matter digest (subject, recipients, authors, hop count) that travels cheaply, while its body stays in the ledger and is opened on demand. Use this instead of a bare message whenever the content should still be findable later: a long task, a hand-off to a teammate, a status the requester will want to trace. `to` addresses recipients (they are woken); `cc` copies them quietly. Set `parent` to the report you are answering so the two are linked.",
		parameters: {
			subject: {
				type: "string",
				required: true,
				description: "One line naming what this report is about."
			},
			body: {
				type: "string",
				required: true,
				description: "The report content — findings, decisions, evidence, and what you need next."
			},
			to: {
				type: "array",
				items: { type: "string" },
				description: "Session ids to address. They are woken if resident, otherwise the hand-off is held and delivered when they return."
			},
			cc: {
				type: "array",
				items: { type: "string" },
				description: "Session ids to copy quietly: they receive the digest as context without being woken."
			},
			task: {
				type: "string",
				description: "Label grouping the reports of one collaboration."
			},
			artifacts: {
				type: "array",
				items: { type: "string" },
				description: "Paths, commits, or report ids this report refers to."
			},
			parent: {
				type: "string",
				description: "Report id this one answers, linking it into the thread."
			},
			...worktreeParam(worktree, "Allocate this report its own git checkout, on a branch named after the report. Only the working directory and index are private; config, hooks and the object store are shared with every other checkout.")
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const actor = actorOf(exec);
			const provisioned = input.worktree === true ? await requireWorktree(worktree, service, {
				subject: input.subject,
				actor
			}) : void 0;
			try {
				const result = await service.author({
					subject: input.subject,
					body: input.body,
					actor,
					...input.to === void 0 ? {} : { to: input.to },
					...input.cc === void 0 ? {} : { cc: input.cc },
					...input.task === void 0 ? {} : { task: input.task },
					...input.artifacts === void 0 ? {} : { artifacts: input.artifacts },
					...input.parent === void 0 ? {} : { parent: input.parent },
					...provisioned === void 0 ? {} : {
						reportId: provisioned.report,
						worktree: provisioned.prepared.binding
					}
				});
				return renderMutation(result.front, result.outcomes, provisioned?.prepared);
			} catch (error) {
				if (provisioned !== void 0) await service.rollbackProvision(provisioned);
				throw error;
			}
		}
	})));
	disposers.push(register(defineTool({
		name: "report_contribute",
		description: "Use this when a report already exists — someone else opened it, or you opened it earlier — and you need to add a section of your own. Every round of a multi-round discussion belongs here: each contributor appends without overwriting the others, and the contribution is recorded as a hop so the path shows who wrote what and when. Open a new report only for a milestone that starts a new stage.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to contribute to, e.g. R-0007."
			},
			body: {
				type: "string",
				required: true,
				description: "Your section of the report."
			},
			note: {
				type: "string",
				description: "Short note recorded on the hop."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.contribute(input.report, actorOf(exec), input.body, input.note);
			return renderMutation(result.front, result.outcomes);
		}
	})));
	disposers.push(register(defineTool({
		name: "report_send",
		description: "Use this when an existing report must reach more agents and wake them — reporting upward to the agent that asked for it, or dispatching downward to one that must act on it. A recipient that is not currently resident is not an error: the hand-off is held in the ledger and delivered automatically when that session becomes resident again.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to send."
			},
			to: {
				type: "array",
				required: true,
				items: { type: "string" },
				description: "Session ids to address."
			},
			note: {
				type: "string",
				description: "Short note recorded on the hop, e.g. why it is being sent now."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.send(input.report, actorOf(exec), input.to, input.note);
			return renderMutation(result.front, result.outcomes);
		}
	})));
	disposers.push(register(defineTool({
		name: "report_cc",
		description: "Copy a report to further recipients without waking them. Use it to keep a peer, a sibling agent, or an upstream owner informed about work they are not being asked to act on. The copy is recorded on the transfer path, so the ledger always shows who holds a copy of what.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to copy."
			},
			cc: {
				type: "array",
				required: true,
				items: { type: "string" },
				description: "Session ids to copy."
			},
			note: {
				type: "string",
				description: "Short note recorded on the hop."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.carbonCopy(input.report, actorOf(exec), input.cc, input.note);
			return renderMutation(result.front, result.outcomes);
		}
	})));
	disposers.push(register(defineTool({
		name: "report_forward",
		description: "Pass an existing report onward to another agent, or duplicate it into another thread. `mode: \"forward\"` addresses the new recipients and wakes them, keeping the original author and history intact; `mode: \"copy\"` records a duplication to recipients who should hold it as reference without being woken. Both record the onward hop, so the full route including copies stays auditable.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to pass on."
			},
			to: {
				type: "array",
				required: true,
				items: { type: "string" },
				description: "Session ids to forward or copy to."
			},
			mode: {
				type: "string",
				required: true,
				enum: ["forward", "copy"],
				description: "forward = addressed onward transfer (wakes); copy = duplication as reference (quiet)."
			},
			note: {
				type: "string",
				description: "Short note recorded on the hop."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.forward(input.report, actorOf(exec), input.to, input.mode, input.note);
			return renderMutation(result.front, result.outcomes);
		}
	})));
	disposers.push(register(defineTool({
		name: "report_read",
		description: "Use this when a digest told you a report exists and you need the substance before acting — never act on a digest alone. Read one report: its digest, its COMPLETE transfer path (every hop with actor and time, any recipient the report is still owed to, and who holds a copy), and its body. A body over 8000 characters comes back as a head-and-tail excerpt with a derived outline (line-numbered headings, newest sections included) instead of a head that hides them; pass offset/limit to fetch any range by body line, which is the unit the outline prints. Reading is itself recorded — as a `read` hop, counted in `reads` as well as in `hops`; a look is an audit fact and not activity, so the work signal is `hops - reads` and `last` never lands on a glance. The path opens with a per-action tally, so \"how much of this was reading\" never needs a pass over the ledger by hand.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to read, e.g. R-0007."
			},
			offset: {
				type: "integer",
				description: "Body line to start at (1-based, counted inside the body — the lines the outline prints). Omit for the default view: the whole body, or a head-and-tail excerpt when it is long."
			},
			limit: {
				type: "integer",
				description: "Body lines to return, default 120, capped at 400 (and 20000 characters)."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			return service.read(input.report, actorOf(exec), {
				...input.offset === void 0 ? {} : { offset: input.offset },
				...input.limit === void 0 ? {} : { limit: input.limit }
			});
		}
	})));
	disposers.push(register(defineTool({
		name: "report_list",
		description: "Use this when you need a report id, or to check whether another session is already working on the same thing (filter by `task` or `worktree`) before you start. It lists report digests only — no bodies — so it is the cheap way to survey a long-running collaboration. Filter by `session` to see every report that touches one agent (authored, addressed, copied, or contributed to), by `status`, or by `task` to pull up one collaboration across every session it touched. The task label is matched case-insensitively and partially, so \"payments\" finds \"payments-rework\". `worktree` matches a working tree the report is or was bound to, by branch or path — a binding outlives a release, so this includes former leases. `attention: true` keeps only reports with an open question (someone is waiting on an answer). Pass `thread` with a report id instead to list the report's whole line — the root found by following `parent`, then every descendant by `children` — indented, with the requested report marked; that is the one call that answers \"is this piece of work finished as a whole\". `thread` is a selector, not a filter: call it alone. Use the listing to find the report id you need before reading it, or to check what a teammate is still waiting on.",
		parameters: {
			session: {
				type: "string",
				description: "Only reports touching this session id."
			},
			status: {
				type: "string",
				enum: [
					"open",
					"acked",
					"closed"
				],
				description: "Only reports in this state."
			},
			task: {
				type: "string",
				description: "Only reports carrying this collaboration label (partial match, case-insensitive)."
			},
			worktree: {
				type: "string",
				description: "Only reports bound to a working tree whose branch or path contains this text (partial match, case-insensitive)."
			},
			attention: {
				type: "boolean",
				description: "Only reports with an open question waiting for an answer."
			},
			thread: {
				type: "string",
				description: "Report id anywhere in a line: list its root and every descendant as an indented tree. Cannot be combined with session/status/task/worktree/attention/limit."
			},
			limit: {
				type: "integer",
				description: "Maximum rows (default 50, capped at 200). Not used with thread."
			}
		},
		output: stringOutput,
		execute: async (args) => {
			const input = args;
			if (input.thread !== void 0) {
				const anchor = input.thread.trim();
				if (anchor === "") return "report_list: thread= needs a report id";
				if (input.session !== void 0 || input.status !== void 0 || input.task !== void 0 || input.worktree !== void 0 || input.attention !== void 0 || input.limit !== void 0) return "report_list: thread= is a selector, not another filter — call it alone to see one line as a tree; use session/status/task/worktree/attention to filter across lines";
				const listing = await service.thread(anchor);
				if (listing === void 0) return `no report ${JSON.stringify(anchor)} in the ledger`;
				const where = listing.root === anchor ? "" : `; requested from ${anchor}`;
				const lines = [`thread ${listing.root} (${listing.rows.length} report(s)${where})`, ...listing.rows.map(renderThreadRow)];
				if (listing.note !== void 0) lines.push(`note: ${listing.note}`);
				return lines.join("\n");
			}
			const rows = await service.list({
				...input.session === void 0 ? {} : { session: input.session },
				...input.status === void 0 ? {} : { status: input.status },
				...input.task === void 0 ? {} : { task: input.task },
				...input.worktree === void 0 ? {} : { worktree: input.worktree },
				...input.attention === void 0 ? {} : { attention: input.attention },
				...input.limit === void 0 ? {} : { limit: input.limit }
			});
			if (rows.length === 0) {
				if (input.worktree !== void 0 && input.worktree.trim() !== "") return `no reports are bound to a working tree matching ${JSON.stringify(input.worktree)}`;
				if (input.attention === true) return "no report has an open question waiting for an answer";
				return input.task === void 0 ? "no reports match" : `no reports carry a task matching ${JSON.stringify(input.task)}`;
			}
			const lines = [`${rows.length} report(s):`, ...rows.map(renderRow)];
			const taskFilter = input.task?.trim();
			if (taskFilter !== void 0 && taskFilter !== "") {
				let open = 0;
				let acked = 0;
				let closed = 0;
				for (const row of rows) if (row.status === "open") open += 1;
				else if (row.status === "acked") acked += 1;
				else if (row.status === "closed") closed += 1;
				lines.push(`task ${JSON.stringify(taskFilter)}: ${open} open, ${acked} acked, ${closed} closed`);
			}
			return lines.join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "report_check",
		description: "Check whether each report's digest still agrees with its transfer path — read-only: nothing is written and no hop is recorded. The front matter is a cache of the append-only path, so a crash between a hop and the digest rewrite, a hand edit, or a version that changed what the digest derives can leave a report whose counters, recipients or co-authors no longer match its history. Omit `report` to sweep the whole ledger (one stat plus one sidecar read per report); pass it to check one. Each disagreement is printed as `stored -> derived`; a record that cannot be parsed or read is reported as `could not be checked` rather than silently omitted. `status` is state, not a projection of the transfer path (an ack after a close does not reopen), so this check does not compare it. `delivery: true` adds a second, read-only pass over the recipients' own inboxes and session histories: absent (not resident, still held), inbox (arrived but no step has taken it), taken (in the history), stranded (the ledger recorded an arrival the session has no trace of), or unknown (no session persistence to verify with); a recipient whose delivery keeps failing at the host boundary is also listed as `failing`, with its attempt count, next retry and last error. Repair is deliberately NOT a tool: a sweep rewrites every digest, so it stays with the human who can see whether the ledger is being written right now (`pnpm repair`, optionally `--dry-run`).",
		parameters: {
			report: {
				type: "string",
				description: "Check this report only. Omit to sweep the whole ledger."
			},
			delivery: {
				type: "boolean",
				description: "Also report what became of each hand-off, from the recipients' inboxes and session histories. Read-only; needs session persistence to verify consumption."
			}
		},
		output: stringOutput,
		execute: async (args) => {
			const input = args;
			const repairs = await service.repairDigests({
				dryRun: true,
				...input.report === void 0 ? {} : { report: input.report }
			});
			if (input.report !== void 0 && repairs.length === 0) return `no report ${JSON.stringify(input.report)} in the ledger`;
			const lines = [];
			const stale = repairs.filter((repair) => repair.changed);
			const skipped = repairs.filter((repair) => repair.skipped !== void 0);
			if (stale.length === 0 && skipped.length === 0) lines.push(`${repairs.length} report(s) checked; every digest agrees with its transfer path`);
			else {
				lines.push(`${repairs.length} report(s) checked;`);
				if (stale.length > 0) lines.push(`${stale.length} digest(s) disagree with their transfer path:`);
				lines.push(...stale.map((repair) => [`  ${repair.report}  ${repair.stored}  ->  ${repair.derived}`, ...repair.skipped === void 0 ? [] : [`    left alone: ${repair.skipped}`]].join("\n")));
				if (skipped.length > 0) {
					lines.push(`${skipped.length} record(s) could not be checked:`);
					lines.push(...skipped.map((repair) => `  ${repair.report}  ${repair.skipped ?? "skipped"}`));
				}
				if (stale.some((repair) => repair.skipped === void 0)) lines.push("repair with `pnpm repair` (optionally --dry-run).");
			}
			if (input.delivery === true) lines.push(...renderDeliveryDiagnostics(await service.deliveryDiagnostics(input.report === void 0 ? {} : { report: input.report })));
			return lines.join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "report_ack",
		description: "Use this when you receive a report and want the sender to see that it landed — acknowledged, with an optional note — while the matter is still running. The hop is added to the transfer path and the report moves to `acked`, so the sender sees the loop closed rather than guessing whether the hand-off landed. This is not a conclusion: that is report_close.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to acknowledge."
			},
			note: {
				type: "string",
				description: "What you are doing about it, or why no action is needed."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.acknowledge(input.report, actorOf(exec), input.note);
			return renderMutation(result.front, result.outcomes);
		}
	})));
	disposers.push(register(defineTool({
		name: "report_attention",
		description: "Ask or withdraw the one question a report is waiting on — \"方案 A 还是 B\", \"这段能不能合并\", \"谁负责 X\". Any participant may do it (originator, co-author, addressed or copied recipient); a bystander may not. The question is derived state, not a lock: the report may keep moving, `report_list({ attention: true })` finds open ones, and closing the report withdraws it automatically (the question stays in the transfer path). Asking on a closed report reopens it. Omit `question` to withdraw the open one; supply `options` only when the asker wants to name the acceptable answers.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to put the question on."
			},
			question: {
				type: "string",
				description: "The one-line question. Omit (alone) to withdraw the open one."
			},
			options: {
				type: "array",
				items: { type: "string" },
				description: "Answer choices, at most 8. Only meaningful with a question."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.attention(input.report, actorOf(exec), {
				...input.question === void 0 ? {} : { question: input.question },
				...input.options === void 0 ? {} : { options: input.options }
			});
			const lines = [renderMutation(result.front, result.outcomes)];
			const attention = result.front.attention;
			lines.push(attention === void 0 ? "no open question" : `waiting on an answer from anyone: ${attention.question}` + (attention.options === void 0 ? "" : ` (options: ${attention.options.join(" | ")})`));
			return lines.join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "report_close",
		description: "Use this when the matter is actually finished and the ledger should stop treating it as live work. Closing is the OWNER's act, not a reader's: only the agent that opened the report or one of its co-authors may close it, and a refusal names who to ask. A report that never received a contribution cannot be closed without a note: the ending has to say what was done and how it was verified, or why nothing was written, because a silent close is exactly where work disappears. This is different from acknowledging: report_ack says \"I have taken this in\" while the matter is still running. Closing is not a lock — if anyone later contributes to, sends, copies, forwards, or amends a closed report it reopens automatically and records that, so a prematurely closed report can never silently swallow new work.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to close."
			},
			note: {
				type: "string",
				description: "Why it is finished, or what concluded it. Recorded on the hop."
			},
			...worktree.enabled ? { worktree: {
				type: "string",
				enum: ["keep", "remove-if-clean"],
				description: "What to do with a bound git checkout. keep (the default) leaves it exactly as it is; remove-if-clean deletes it only if it has no uncommitted work (ignored files and empty untracked directories are still deleted; the result names how many), and reports git's refusal otherwise."
			} } : {}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.close(input.report, actorOf(exec), input.note, { worktree: input.worktree ?? worktree.onClose });
			return [
				renderMutation(result.front, result.outcomes),
				renderWorktreeOutcome(result.worktree, worktree.enabled),
				"closed — a later contribution, send, copy, forward or amendment reopens it automatically; a receipt does not"
			].filter((line) => line !== void 0).join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "report_release",
		description: "Hand back a report's claim on its git checkout without concluding the report. Use it when the work in that checkout is done but the conversation is not: the checkout stays on disk exactly as you left it, and the claim — which is what stops another agent from taking the same branch — ends. A claim is released once; closing a report releases it too, so this is only needed while the report stays open.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id whose checkout claim should end."
			},
			note: {
				type: "string",
				description: "Why the claim is being handed back. Recorded on the hop."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			let result;
			try {
				result = await service.release(input.report, actorOf(exec), input.note);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				const aboutBinding = message.includes("not bound to a working tree") || message.includes("does not currently hold");
				if (!worktree.enabled && aboutBinding) throw new Error(`${message} — note: this deployment has not enabled git worktree support (the composition row sets worktree.enabled), so no report here can hold a checkout and there is nothing to release`);
				throw error;
			}
			const binding = result.front.worktree;
			return [
				renderMutation(result.front, result.outcomes),
				binding === void 0 ? "claim released" : `claim released; the checkout at ${binding.path} is untouched and stays traceable to ${result.front.report}`,
				...result.warning === void 0 ? [] : [`warning: ${result.warning}`]
			].join("\n");
		}
	})));
	if (worktree.enabled) disposers.push(register(defineTool({
		name: "report_lease",
		description: "Claim an EXISTING git checkout for a report — the counterpart to report_release. Use it to pick up a checkout that already exists: one a human made, one a previous report left behind, or one a report released earlier. A branch is held by exactly one live report at a time, so a competing claim is refused and the refusal names the holder and its authors. The branch is read from the checkout itself, so pass one only to require it.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id that will hold the checkout. Only its owners may claim on its behalf."
			},
			path: {
				type: "string",
				required: true,
				description: "Absolute path of the checkout to claim."
			},
			branch: {
				type: "string",
				description: "The branch the checkout must be on. Omit to take whichever branch it is really on."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.lease(input.report, actorOf(exec), {
				path: input.path,
				...input.branch === void 0 ? {} : { branch: input.branch }
			});
			const binding = result.front.worktree;
			return [renderMutation(result.front, result.outcomes), binding === void 0 ? "claimed" : `claimed ${binding.branch ?? "(detached HEAD)"} at ${binding.path}${binding.head === void 0 ? "" : ` @ ${binding.head.slice(0, 12)}`}`].join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "report_transfer",
		description: "Move one hand-off the ledger is still holding from the session that owes it to another session. Use it when a recipient will never come back and the obligation must not sit unpaid forever: the delivery is still owed afterwards, just by someone else, and the transfer is recorded as a hop so the path shows both the session that handed it on and the one that took it. It is NOT itself an arrival: it moves the obligation, and the delivery is then attempted for the new holder (held if that session is absent). It does not invent an obligation that the path does not already hold. Authority: the report's owners, or the session that is currently owed the hand-off (nobody else can pre-empt a delivery that already arrived).",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id whose outstanding hand-off should move."
			},
			from: {
				type: "string",
				required: true,
				description: "The session that currently owes the hand-off — the one listed as still owed."
			},
			to: {
				type: "string",
				required: true,
				description: "The session that takes the obligation over."
			},
			note: {
				type: "string",
				description: "Short note recorded on the hop, e.g. why it is being moved."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.transfer(input.report, actorOf(exec), input.from, input.to, input.note);
			const arrived = result.outcomes.some((outcome) => outcome.status === "delivered");
			return [renderMutation(result.front, result.outcomes), arrived ? `moved ${input.report}'s hand-off: ${input.from} no longer owes it, ${input.to} does — the transfer hop is not an arrival; the delivery above is a separate, recorded arrival` : `moved ${input.report}'s hand-off: ${input.from} no longer owes it, ${input.to} does — nobody has received it yet; the transfer hop is not an arrival`].join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "report_handover",
		description: "Hand a session's ledger assets to a successor, as one recorded act, when that session is retiring or has already gone. It first enumerates what the session holds — open reports it owns, checkouts its ownership is keeping alive, and hand-offs it was addressed with but never received — then moves what it can and reports exactly what it left. Two modes, chosen by who calls it: when SOURCE is the caller, the departing session performs the handover (it may close the reports it lists in `close`, transfer every unpaid hand-off, and release its checkout claims; the successor then claims or continues). When SOURCE is another session, the caller is the successor taking over: it becomes a co-author of each of that session's open reports — co-authorship is the only way authority is acquired here, and it is always a recorded hop — and then moves the unpaid hand-offs it can. Either way it records one `task: handover` report listing what was found and what was done, so a retirement is a fact in the ledger rather than an absence. Checkouts are never deleted: a released claim leaves the directory on disk exactly as it was.",
		parameters: {
			successor: {
				type: "string",
				required: true,
				description: "Session id that takes the assets over."
			},
			source: {
				type: "string",
				description: "Session being retired; defaults to the caller. Pass it to take over a session that is already gone."
			},
			close: {
				type: "array",
				items: { type: "string" },
				description: "Report ids the departing session concludes as finished (retire mode only). Anything not listed stays open for the successor."
			},
			checkouts: {
				type: "string",
				enum: ["release", "keep"],
				description: "What a retiring session does with the checkouts it still holds. release (the default) frees the branch so the successor can claim it; keep leaves the claim in place. The directory is never removed either way."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const actor = actorOf(exec);
			const successor = input.successor.trim();
			if (successor === "") throw new Error("report-ledger: report_handover needs a successor session id");
			const source = input.source?.trim() ?? actor;
			if (source === "") throw new Error("report-ledger: report_handover needs a source session id");
			if (successor === source) throw new Error("report-ledger: a handover needs two sessions — the one handing over and the one taking over");
			const retiring = source === actor;
			const assets = await assetsFor(source);
			const done = [];
			const problems = [];
			const warnings = [];
			const closedNow = /* @__PURE__ */ new Set();
			if (retiring) {
				for (const id of input.close ?? []) try {
					const closed = await service.close(id, actor, `closed during a handover to ${successor}`);
					closedNow.add(id);
					done.push(`closed ${id}`);
					if (closed.worktree?.warning !== void 0) warnings.push(`${id}: ${closed.worktree.warning}`);
				} catch (error) {
					problems.push(`could not close ${id}: ${reasonOf(error)}`);
				}
				for (const owed of assets.owed) {
					if (closedNow.has(owed.report)) {
						problems.push(`${owed.report} was closed in this handover but still owes a delivery to ${source}; moving it would reopen the report, so it was left untouched — use report_transfer by hand if it is really unfinished`);
						continue;
					}
					if (owed.status === "closed") {
						problems.push(`${owed.report} is closed but still owes a delivery to ${source}; moving it would reopen the report — decide that by hand with report_transfer if it is really unfinished`);
						continue;
					}
					try {
						await service.transfer(owed.report, actor, source, successor, `handover: ${source} -> ${successor}`);
						done.push(`moved ${owed.report}'s unpaid hand-off to ${successor}`);
					} catch (error) {
						problems.push(`could not move ${owed.report}'s hand-off: ${reasonOf(error)}`);
					}
				}
				if ((input.checkouts ?? "release") === "release") for (const id of assets.checkouts) {
					if (closedNow.has(id)) continue;
					try {
						const released = await service.release(id, actor, "claim released during a handover");
						done.push(`released ${id}'s claim (the checkout stays on disk for ${successor} to claim)`);
						if (released.warning !== void 0) warnings.push(`${id}: ${released.warning}`);
					} catch (error) {
						problems.push(`could not release ${id}'s claim: ${reasonOf(error)}`);
					}
				}
			} else {
				for (const id of assets.owned) try {
					await service.contribute(id, actor, `### handover\n\n${source} is being retired. ${actor} takes this report over.`, `handover: ${source} -> ${actor}`);
					done.push(`became a co-author of ${id}`);
				} catch (error) {
					problems.push(`could not take over ${id}: ${reasonOf(error)}`);
				}
				for (const owed of assets.owed) {
					if (owed.status === "closed") {
						problems.push(`${owed.report} is closed but still owes a delivery to ${source}; transferring it would reopen the report, so it was left for its owners to decide`);
						continue;
					}
					try {
						await service.transfer(owed.report, actor, source, actor, `handover: ${source} -> ${actor}`);
						done.push(`moved ${owed.report}'s unpaid hand-off to ${actor}`);
					} catch (error) {
						problems.push(`could not move ${owed.report}'s hand-off: ${reasonOf(error)}`);
					}
				}
			}
			const after = await assetsFor(source);
			const left = [];
			for (const id of after.owned) {
				if (closedNow.has(id)) continue;
				left.push(retiring ? `${id} stays open; ${successor} must contribute to it before it can close or amend it` : `${id} is co-owned by ${actor} now; close it when the work is finished`);
			}
			if (after.checkouts.length > 0) left.push(`still holding a claim: ${after.checkouts.join(", ")} — ${retiring ? "left in place on purpose (checkouts:\"keep\")" : "release it with report_release, or report_lease it to keep working in that checkout"}`);
			if (after.owed.length > 0) left.push(`still owed to ${source}: ${after.owed.map((owed) => owed.report).join(", ")}`);
			const subject = `handover ${source} -> ${successor}`;
			const body = [
				"## handover",
				"",
				`- from: ${source}`,
				`- to: ${successor}`,
				`- mode: ${retiring ? "retire — the departing session performed the handover" : "takeover — the successor performed it"}`,
				`- run by: ${actor}`,
				"",
				"### assets found",
				`- open reports it owned: ${assets.owned.length === 0 ? "(none)" : assets.owned.join(", ")}`,
				`- checkouts it was holding: ${assets.checkouts.length === 0 ? "(none)" : assets.checkouts.join(", ")}`,
				`- hand-offs it never received: ${assets.owed.length === 0 ? "(none)" : assets.owed.map((owed) => `${owed.report} (${owed.status})`).join(", ")}`,
				"",
				"### performed",
				...done.length === 0 ? ["- nothing needed moving"] : done.map((line) => `- ${line}`),
				"",
				"### left for the successor",
				...left.length === 0 ? ["- nothing"] : left.map((line) => `- ${line}`),
				...warnings.length === 0 ? [] : [
					"",
					"### warnings",
					...warnings.map((line) => `- ${line}`)
				],
				...problems.length === 0 ? [] : [
					"",
					"### problems",
					...problems.map((line) => `- ${line}`)
				]
			].join("\n");
			let recorded;
			try {
				recorded = (await service.author({
					subject,
					body,
					actor,
					...retiring ? { to: [successor] } : {},
					task: "handover",
					artifacts: [.../* @__PURE__ */ new Set([
						...assets.owned,
						...assets.owed.map((owed) => owed.report),
						...assets.checkouts
					])]
				})).front.report;
			} catch (error) {
				problems.push(`the handover itself could not be recorded: ${reasonOf(error)}`);
			}
			return [
				`handover ${source} -> ${successor} (${retiring ? "retire" : "takeover"})`,
				`assets: ${assets.owned.length} open report(s), ${assets.checkouts.length} checkout claim(s), ${assets.owed.length} unpaid hand-off(s)`,
				done.length === 0 ? "moved: nothing" : `moved (${done.length}):\n${done.map((line) => `  ${line}`).join("\n")}`,
				left.length === 0 ? "left: nothing" : `left (${left.length}):\n${left.map((line) => `  ${line}`).join("\n")}`,
				warnings.length === 0 ? void 0 : `warnings (${warnings.length}):\n${warnings.map((line) => `  ${line}`).join("\n")}`,
				renderProblems(problems),
				recorded === void 0 ? "NOT recorded: no handover report was written" : `recorded: ${recorded} (task "handover")`
			].filter((line) => line !== void 0).join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "report_amend",
		description: "Correct a report you own — fix a wrong subject, retag the collaboration, or amend the body — instead of opening a replacement report and losing the original transfer path. Correcting is the OWNER's act: only the originator or a co-author may amend, and a refusal names who to ask. What can change is deliberately narrow. The digest fields (subject, task, artifacts) are current state and are replaced, with the hop recording the old and new values verbatim. The body is a record of what agents actually said, so by default your text is APPENDED as an amendment section rather than rewriting anyone's words; set replace_body: true to rewrite it outright, and the hop records that you did. Recipients, co-authorship, and thread links can never be edited here — they come from the transfer path itself, so the only way to change them is another send/cc/contribute. Amending a closed report reopens it. Amending with values that already match is refused rather than reported as a successful no-op, so the record never gains an empty correction.",
		parameters: {
			report: {
				type: "string",
				required: true,
				description: "Report id to correct."
			},
			subject: {
				type: "string",
				description: "Replacement subject. An empty value is refused, since a report must keep a title."
			},
			task: {
				type: "string",
				description: "Replacement collaboration label; an empty value clears the label."
			},
			artifacts: {
				type: "array",
				items: { type: "string" },
				description: "Replacement artifact list — the WHOLE list, not additions to it."
			},
			body: {
				type: "string",
				description: "New body text: appended as an amendment section, or used to replace the body when replace_body is true."
			},
			replace_body: {
				type: "boolean",
				description: "Rewrite the body instead of appending. Requires body, and is recorded on the hop so later readers know the text was rewritten."
			},
			note: {
				type: "string",
				description: "Extra note appended to the recorded change summary."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const result = await service.amend(input.report, actorOf(exec), {
				...input.subject === void 0 ? {} : { subject: input.subject },
				...input.task === void 0 ? {} : { task: input.task },
				...input.artifacts === void 0 ? {} : { artifacts: input.artifacts },
				...input.body === void 0 ? {} : { body: input.body },
				...input.replace_body === void 0 ? {} : { replaceBody: input.replace_body },
				...input.note === void 0 ? {} : { note: input.note }
			});
			return `${renderMutation(result.front, result.outcomes)}\nthe correction is recorded as a hop; changed digest fields carry their before and after values verbatim`;
		}
	})));
	disposers.push(register(defineTool({
		name: "peer_list",
		description: "List the agents you can work with, and how each one relates to you: your parent and ancestors, the agents you delegated to, your siblings, the peers you started, and the agents the ledger shows you have exchanged reports with. Each row tells you whether that agent is resident right now — a resident one receives a report immediately, an absent one has the hand-off held for it. Use this to find the session id you need before addressing a report, instead of guessing or giving up because you do not know who is around.",
		parameters: {
			scope: {
				type: "string",
				enum: [
					"related",
					"live",
					"all"
				],
				description: "related (default) = lineage, peers you started, and ledger contacts; live = every agent resident right now, whatever the relation; all = every known session."
			},
			limit: {
				type: "integer",
				description: "Maximum rows (default 40, capped at 200)."
			}
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const rows = await peers.roster(actorOf(exec), {
				...input.scope === void 0 ? {} : { scope: input.scope },
				...input.limit === void 0 ? {} : { limit: input.limit }
			});
			if (rows.length === 0) return "no agents match; nothing to address yet";
			return [`${rows.length} agent(s):`, ...rows.map((row) => {
				const parts = [
					`${row.relation.padEnd(10)}`,
					row.live ? "live   " : "absent ",
					row.sessionId,
					`reports=${row.reports}`
				];
				if (row.name !== void 0) parts.push(`name=${row.name}`);
				if (row.title !== void 0) parts.push(`title=${row.title}`);
				if (row.depth !== void 0) parts.push(`depth=${row.depth}`);
				return parts.join(" ");
			})].join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "peer_start",
		description: "Use this when the work needs a partner that outlives this turn — a peer, not a subordinate: a root session with its own lifecycle. For a bounded subtask, delegate with `subagent` instead. A peer can keep its own context across days, so it is the right move when the work is long-running or when a task should not be nested under you. This creates the session, records that you started it (which is what later lets you address it directly), and hands it the task as a REPORT — so the assignment is durable and traceable, and the peer can answer by contributing to that same report. Pass `report` to hand over a report you already wrote instead: nothing new is authored, and the peer starts in that report's checkout when it has one — the alternative to the duplicate assignment stub. Pass `parent` to hang a new assignment report under an existing one. It also names the session it creates — after `name`, or after the assignment subject when no name was given — because the harness titles sessions from human prompts only, and without this the peer would stay untitled in the session list. The peer inherits your composition, model route, and current permission state (sandbox mode, approval policy, preset), and the output reports the permission state it actually got. The output also reports what became of the peer's first turn (running, already ended, or failed): a delivered digest proves only that the peer is resident, never that work started. Do not use this as a cheaper subagent. It only creates; it cannot wake an existing session (that is peer_wake).",
		parameters: {
			task: {
				type: "string",
				required: true,
				description: "What this peer is for and what it should do first. It becomes the opening report body, or the task line of the hand-off when `report` is given."
			},
			name: {
				type: "string",
				description: "Optional short display name for the peer (60 characters or fewer). It is also the session title the session list shows; without one the assignment subject is used instead."
			},
			report: {
				type: "string",
				description: "Hand this existing report over as the peer's assignment instead of authoring a new one. The peer is addressed to it (one `sent` hop) and starts in its checkout when it has one; a closed report is refused, because addressing it would reopen it."
			},
			parent: {
				type: "string",
				description: "When a new assignment report is authored, hang it under this report id — a tree instead of a thread. Ignored when `report` is given, and the two together are refused."
			},
			...worktreeParam(worktree, "Give the peer its own git checkout, on a branch named after the assignment report, and start it there instead of in your directory. Only the working directory and index are private; config, hooks and the object store are shared with every other checkout.")
		},
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const actor = actorOf(exec);
			const name = input.name?.trim() || void 0;
			const target = input.report?.trim() || void 0;
			const parent = input.parent?.trim() || void 0;
			if (target !== void 0 && parent !== void 0) throw new Error("report-ledger: peer_start takes either `report` (hand an existing report over) or `parent` (hang the new assignment under one), never both — a report that already exists is not a new tree node");
			if (target !== void 0) {
				if (input.worktree === true) throw new Error(`report-ledger: ${target} already decides its own checkout — the peer starts in it when it has one. To give it one, author the report with worktree:true (or claim a checkout with report_lease) and then hand it over without worktree`);
				return await startPeerOnReport({
					peers,
					service
				}, {
					actor,
					target,
					task: input.task,
					...name === void 0 ? {} : { name }
				});
			}
			const subject = subjectFrom(input.task, name);
			const provisioned = input.worktree === true ? await requireWorktree(worktree, service, {
				subject,
				actor
			}) : void 0;
			let started;
			try {
				started = await peers.start(actor, {
					task: input.task,
					...name === void 0 ? {} : { name },
					title: name ?? subject,
					...provisioned === void 0 ? {} : { cwd: provisioned.prepared.binding.path }
				});
			} catch (error) {
				const peerExists = error?.peerCreated === true;
				if (provisioned !== void 0 && !peerExists) await service.rollbackProvision(provisioned);
				throw error;
			}
			let result;
			try {
				result = await service.author({
					subject,
					body: [
						`本会话由 ${actor} 开启，你是它的**同伴**而非下属：你有自己的生命周期，会比这一轮活得更久。`,
						...provisioned === void 0 ? [] : [
							"",
							`你的工作目录是一个**独立的 git 检出**：${provisioned.prepared.binding.path}（分支 ${provisioned.prepared.binding.branch}）。`,
							"独立的是工作目录与索引；config、hooks、对象库与其它检出共享，所以装 hook 或改配置会影响所有检出。"
						],
						"",
						`要回复或继续这个话题，用 report_contribute 追加到本汇报——它会成为我们之间的线程；需要直接交代新事情时用 report_author 并 to=[${actor}]。`,
						"",
						"## 任务",
						input.task
					].join("\n"),
					actor,
					to: [started.sessionId],
					task: started.name,
					...parent === void 0 ? {} : { parent },
					...provisioned === void 0 ? {} : {
						reportId: provisioned.report,
						worktree: provisioned.prepared.binding
					}
				});
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				throw new Error(`report-ledger: peer ${started.sessionId} exists, but its assignment report could not be written (${reason}). The assignment was NOT delivered. The peer is alive and counted against this session's lifetime peer budget; assign it later by authoring a report with report_author and sending it with report_send (to=${started.sessionId}).` + (provisioned === void 0 ? "" : ` Its checkout at ${provisioned.prepared.binding.path} was kept rather than rolled back: a report can adopt it later with report_lease.`));
			}
			let receipt;
			try {
				receipt = describeReceipt(await peers.receipt(started.sessionId, DEFAULT_RECEIPT_MS), DEFAULT_RECEIPT_MS);
			} catch (error) {
				receipt = `⚠ could not observe the peer's first turn: ${error instanceof Error ? error.message : String(error)}`;
			}
			return [
				`opened peer ${started.sessionId}${started.name === void 0 ? "" : ` (name=${started.name})`}`,
				started.title === void 0 ? "" : `session title: ${started.title}`,
				started.cwd === void 0 ? "" : `cwd=${started.cwd}`,
				renderPeerPermission(started.permission),
				`peers you have started: ${started.started}`,
				`assignment report: ${result.front.report}`,
				...provisioned === void 0 ? [] : renderProvision(provisioned.prepared),
				renderMutation(result.front, result.outcomes),
				receipt === void 0 ? "" : receipt,
				renderWorkspace(started.workspace),
				`Address this peer later with report_send / report_cc to=${started.sessionId}, or see everyone with peer_list.`
			].filter((line) => line !== "").join("\n");
		}
	})));
	disposers.push(register(defineTool({
		name: "peer_wake",
		description: "Use this when a peer you started has gone non-resident while the ledger still owes it a hand-off: the session is resumed through the host, then every held hand-off is delivered, so the work continues instead of sitting in a durable inbox until someone opens that session by hand. Only the session that started the peer may wake it (peer_list shows the ones you started), and the wake spends no peer budget. It refuses when nothing is owed — loading a partner to deliver nothing spends its context and demonstrates nothing — and when the resume itself fails it says so instead of queueing silently: the hand-offs stay owed, and report_transfer / report_handover are how to take them over.",
		parameters: { session: {
			type: "string",
			required: true,
			description: "Session id of the peer to wake — the id peer_list shows for a peer you started."
		} },
		output: stringOutput,
		execute: async (args, exec) => {
			const input = args;
			const actor = actorOf(exec);
			const target = input.session.trim();
			const found = await peers.wake(actor, target, { resume: false });
			const owed = await service.pendingFor(target);
			if (owed.length === 0) throw new Error(`report-ledger: nothing is owed to ${target}, so a wake would load a session with nothing to do. ` + (found.resident ? "It is resident already, so report_send addresses it directly." : "Address it with report_send first — the hand-off is held until it is resident again — or leave it absent."));
			const woke = found.resident ? found : await peers.wake(actor, target);
			await peers.ensureTitle(actor, target);
			const outcomes = await service.flushForAgent(target);
			const left = await service.pendingFor(target);
			const leftIds = new Set(left.map((one) => one.report));
			const delivered = owed.map((one) => one.report).filter((report) => !leftIds.has(report));
			const asked = owed.some((one) => one.mode === "wakeup");
			const gone = outcomes.filter((outcome) => outcome.status === "queued").map((outcome) => outcome.targetId);
			let receipt;
			if (asked) try {
				receipt = describeReceipt(await peers.receipt(target, DEFAULT_RECEIPT_MS), DEFAULT_RECEIPT_MS);
			} catch (error) {
				receipt = `⚠ could not observe the peer's first turn: ${reasonOf(error)}`;
			}
			return [
				woke.resumed ? `woke ${target}${woke.name === void 0 ? "" : ` (name=${woke.name})`}: it was not resident, and the host resumed it` : `${target}${woke.name === void 0 ? "" : ` (name=${woke.name})`}: already resident, so there was nothing to resume`,
				delivered.length === 0 ? `the ledger owed it ${owed.length} hand-off(s), but none of them landed` : `delivered (${delivered.length}): ${delivered.join(", ")}`,
				...left.length === 0 ? [] : [`still held (${left.length}): ${left.map((one) => one.report).join(", ")} — the delivery did not land`],
				...gone.length === 0 ? [] : [`⚠ the session was gone again before its delivery: ${gone.join(", ")}`],
				...asked ? [receipt] : ["the held hand-off was a carbon copy, so no turn was opened — a quiet copy does not wake anyone"],
				"waking spends no peer budget; address it later with report_send or report_cc"
			].filter((line) => line !== void 0).join("\n");
		}
	})));
	return () => {
		for (const dispose of disposers.splice(0)) dispose();
	};
}
//#endregion
//#region src/index.ts
/**
* Host half of dsh-report-ledger — runs in the DSH host process.
*
* Loaded from the profile composition through the `report-ledger` row in
* cordis.patch.yml. It wires four things into the running harness:
*
*  1. the report service, which owns the durable ledger under
*     `$DSH_HOME/report-ledger`;
*  2. the model-facing tools: fifteen `report_*` rows (sixteen once the
*     worktree feature is enabled) plus `peer_list` / `peer_start` / `peer_wake`;
*  3. the delivery pump — when a session becomes resident again, every hand-off
*     the ledger is still holding for it is delivered, and one deferred sweep
*     does the same for sessions that were already resident when this row
*     loaded. That is the durable mailbox the delegation seam documents as
*     missing;
*  4. three read-only HTTP endpoints the browser tab reads — the session
*     timeline, one report's detail, and the working-tree maintenance view —
*     registered on the harness web server when one is mounted (the headless
*     profile has none, and the plugin stays fully functional without them).
*
* It also registers each peer it starts with the workspace registry, when the
* deployment composes one. That is bookkeeping rather than a fifth feature, and
* it is described where it lives: {@link PeerHost.attachToWorkspace}.
*
* Every adapter from an untyped harness service into this plugin's own shapes
* lives here, so the rest of the plugin never touches a live harness object.
*
* @module dsh-report-ledger
*/
/** The three host services this half cannot work without. */
const inject = [
	"tools",
	"systemPrompt",
	"agents"
];
/** The value `permissionPresets.current()` returns when the effective knobs match no configured preset. */
const CUSTOM_PRESET = "custom";
/**
* Capture the permission state a peer should inherit from its starter.
*
* Called synchronously before creation, for the same reason the harness captures
* delegated policy before the child's first await: a switch the starter makes
* afterwards belongs to the starter's future, not to this peer. Nothing here
* consults the harness's event vocabulary directly — the three optional services
* already fold each session's log, and asking them is what keeps the answer
* identical to the one the starter's own tools resolve at execution time.
* @param ctx - the host capabilities, for the optional policy services.
* @param session - the starter's live session.
* @returns the fields worth inheriting; empty when no service is composed.
*/
function captureInheritedPermission(ctx, session) {
	const presets = ctx.get("permissionPresets");
	const sandboxPolicy = ctx.get("sandboxPolicy");
	const approval = ctx.get("approval");
	const preset = presets?.current(session);
	const sandbox = sandboxPolicy?.resolve({ session })?.mode;
	const policy = approval?.effectivePolicy(session);
	return {
		...typeof preset === "string" && preset !== "" && preset !== CUSTOM_PRESET ? { preset } : {},
		...typeof sandbox === "string" && sandbox !== "" ? { sandbox } : {},
		...typeof policy === "string" && policy !== "" ? { approval: policy } : {}
	};
}
/**
* Record an inherited permission state on the peer's unpublished log.
*
* `source: 'delegation'` is the harness's own marker for exactly this fact — a
* policy the session did not choose for itself — so a cold read of the peer's log
* can tell an inherited mode from one the user later picked in that session, and
* a later switch in the peer still wins because it is simply a later event.
*
* The preset identity is written LAST and separately: the permission service's
* own pinning pass runs after this window, fills any knob this run could not
* capture, and derives the identity itself when none was inherited. Writing ours
* first means that pass has something to reconcile against rather than a blank.
* @param created - the unpublished agent, when the harness handed one over.
* @param inherited - the captured state.
* @returns true when there was something to write and a log to write it to.
*/
function appendInheritedPermission(created, inherited) {
	const log = created?.session;
	if (log === void 0 || typeof log.append !== "function") return false;
	const write = (type, data) => {
		log.append(type, data);
	};
	if (inherited.sandbox !== void 0) write("sandbox/mode", {
		mode: inherited.sandbox,
		source: "delegation"
	});
	if (inherited.approval !== void 0) write("approval/policy", {
		policy: inherited.approval,
		source: "delegation"
	});
	if (inherited.preset !== void 0) write("permission/preset", { preset: inherited.preset });
	return true;
}
/**
* The producer name written into a title this plugin gives a session.
*
* The title service's source vocabulary has three values, and only one of them
* tells the truth here: `user` would claim a human typed the name (and would pin
* the title against any later automatic revision), `fallback` would claim the
* service's own first-human-message rule produced it from a message this session
* does not have. `provider` says what actually happened — a producer generated
* this title — and the id names which producer.
*/
const SESSION_TITLE_PROVIDER = "plugin:report-ledger";
/** The log-only title event this plugin writes; declared by the harness's title package. */
const SESSION_TITLE_EVENT = "session/title";
/**
* Append one title snapshot to a session log.
*
* The empty citation list is deliberate: no `user/message` was read to derive this
* title, and the title service documents an empty list as exactly that — a title
* with no human input behind it.
* @param log - the session log, when one is reachable.
* @param title - the already-normalized title text.
* @returns whether the event was written.
*/
function writeSessionTitle(log, title) {
	if (log === void 0 || typeof log.append !== "function") return false;
	log.append(SESSION_TITLE_EVENT, {
		title,
		messageSeqs: [],
		source: {
			kind: "provider",
			provider: SESSION_TITLE_PROVIDER
		}
	});
	return true;
}
/**
* Write the peer's session title onto its unpublished log.
*
* The peer's session would otherwise stay forever untitled, and the reason is a
* property of the harness rather than an oversight here: the title service derives
* titles only from `user/message` events whose source is `user`, while a peer's
* first message is this plugin's assignment (`source.kind:
* 'plugin:report-ledger'`) and no human ever types into the session. The sidebar
* would then show the localized "untitled" row for a session its starter has just
* opened — the one session the caller cannot find again by name.
*
* Written in the same creation window as the inherited permission state, for the
* same reason: it belongs to the peer's first stored snapshot. The text arrives
* already normalized by the peer service, because the service that would normally
* normalize a session title cannot derive this one at all.
* @param created - the unpublished agent, when the harness handed one over.
* @param title - the normalized title, or `undefined` when there is nothing to write.
* @returns true when a title was requested and there was a log to write it to.
*/
function appendPeerTitle(created, title) {
	if (title === void 0) return false;
	return writeSessionTitle(created?.session, title);
}
/** One human-readable token from a Session-controller failure. */
function sessionErrorText(error) {
	if (error !== null && typeof error === "object") {
		const fields = error;
		const code = typeof fields.code === "string" ? fields.code : void 0;
		const message = typeof fields.message === "string" ? fields.message : void 0;
		if (code !== void 0 && message !== void 0 && message !== "") return message === code ? code : `${code}: ${message}`;
		if (code !== void 0) return code;
		if (message !== void 0) return message;
	}
	return String(error);
}
/**
* Read one string field off an untyped record.
* @param source - the record.
* @param key - field name.
* @returns the value when it is a non-empty string.
*/
function str(source, key) {
	const value = source[key];
	return typeof value === "string" && value !== "" ? value : void 0;
}
/**
* Extract only the header fields the timeline renders.
*
* The session query returns live harness records; copying them wholesale would
* both break the leaf-field rule and drag unrelated state into the browser.
* @param entry - one raw session record.
* @returns the structural record, or `undefined` when it has no usable id.
*/
function toSessionRecord(entry) {
	if (entry === null || typeof entry !== "object") return void 0;
	const record = entry;
	const header = record.header;
	if (header === null || typeof header !== "object") return void 0;
	const fields = header;
	const id = str(fields, "id");
	if (id === void 0) return void 0;
	const parentSession = str(fields, "parentSession");
	const origin = str(fields, "origin");
	const agentPreset = str(fields, "agentPreset");
	const cwd = str(fields, "cwd");
	return {
		header: {
			id,
			...parentSession === void 0 ? {} : { parentSession },
			...origin === void 0 ? {} : { origin },
			...agentPreset === void 0 ? {} : { agentPreset },
			...cwd === void 0 ? {} : { cwd },
			...typeof fields.createdAt === "number" ? { createdAt: fields.createdAt } : {},
			...typeof fields.delegationDepth === "number" ? { delegationDepth: fields.delegationDepth } : {}
		},
		live: record.live === true
	};
}
/**
* Resolve the model route a peer is created with.
*
* This is the difference between a peer that works and a peer that dies silently:
* an agent with no route cannot resolve `{{model}}` while its prompt is
* assembled, so its first turn ends at step 1 with an `error` reason — before a
* single tool call, which is why the ledger's `delivered` and the roster's `live`
* both stay perfectly green while nothing whatsoever happens.
*
* The starter's live route is the right source, in the same order the harness's
* own delegation uses: the session's request header records the route actually in
* force after request-time selection, creation options are the fallback before
* the first request, and only a starter carrying neither falls through to the
* deployment default. When even that is absent the peer is refused rather than
* created doomed.
*
* Reasoning effort follows the harness rule exactly rather than the looser
* `??` chain the other fields use: a request header that is present but names no
* effort means the effort is ABSENT (the model resolves its own default), not
* "reuse whatever the creation options remember". That difference is not
* cosmetic — after the starter switches to a model whose route carries no
* effort, a peer handed the stale one starts on a route it cannot use, and it
* dies at its first request while the ledger still reports a successful
* hand-off. See `parentAgentOptionsForDelegation` in `@deepseek-ai/dsh-subagent`.
* @param caller - the live starter agent, when it is resident.
* @param fallback - the deployment default model service, when it is mounted.
* @returns the route fields to pass as creation options.
* @throws when no source can name a provider and model.
*/
function peerRoute(caller, fallback) {
	const fromHeader = caller?.session.requestHeader()?.config;
	const created = caller?.options;
	const selection = fallback?.currentSelection();
	const provider = fromHeader?.provider ?? created?.provider ?? selection?.provider;
	const model = fromHeader?.model ?? created?.model ?? selection?.model;
	if (provider === void 0 || model === void 0) throw new Error("report-ledger: cannot start a peer — no model route could be resolved for it. The starting session carries no provider/model and this deployment exposes no default model selection, so the peer would be created unable to assemble a prompt (its first turn would fail).");
	const reasoningEffort = fromHeader === void 0 ? created?.reasoningEffort ?? selection?.reasoningEffort : fromHeader.reasoningEffort;
	return {
		provider,
		model,
		...reasoningEffort === void 0 ? {} : { reasoningEffort },
		...created?.maxTokens === void 0 ? {} : { maxTokens: created.maxTokens }
	};
}
/**
* Whether a session's log already records an opened turn.
* @param session - the live session.
* @returns true when at least one `turn/start` was appended.
*/
function hasOpenedTurn(session) {
	return session.snapshotEvents().some((event) => event !== null && typeof event === "object" && event.type === "turn/start");
}
/**
* Read the last turn's stop reason out of a session log.
* @param session - the live session.
* @returns the reason kind and, for an error, its message.
*/
function lastTurnReason(session) {
	const events = session.snapshotEvents();
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event === null || typeof event !== "object") continue;
		const record = event;
		if (record.type !== "turn/end") continue;
		const data = record.data;
		if (data === null || typeof data !== "object") return {};
		const reason = data.reason;
		if (reason === null || typeof reason !== "object") return {};
		const fields = reason;
		const error = fields.error;
		const message = error === null || typeof error !== "object" ? void 0 : str(error, "message");
		return {
			...typeof fields.kind === "string" ? { kind: fields.kind } : {},
			...message === void 0 ? {} : { message }
		};
	}
	return {};
}
/**
* Wait for one agent to reach quiescence, bounded.
*
* The bound is what makes the answer usable: a peer that opened a turn and is
* still working after it elapses is reported as running, while a turn that dies
* (the silent failure mode this exists to expose) settles in milliseconds. The
* timer is an observation window only — it is unref'd, so it can never be a
* reason for the host to stay alive.
* @param agent - the agent to observe.
* @param timeoutMs - the window length.
* @returns true when quiescence came first, false when the window closed first.
*/
function settledWithin(agent, timeoutMs) {
	return new Promise((resolve) => {
		let finished = false;
		const finish = (settled) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			resolve(settled);
		};
		const timer = setTimeout(() => {
			finish(false);
		}, Math.max(timeoutMs, 0));
		timer.unref?.();
		agent.whenIdle().then(() => {
			finish(true);
		}, () => {
			finish(true);
		});
	});
}
/**
* How long one session-corpus listing is reused before it is read again.
*
* Long enough to cover the browser's poll interval (ten seconds, see
* `POLL_INTERVAL_MS` in the client half), because a window shorter than the
* cadence it is meant to serve can never hit: every poll would pay a full
* directory walk plus a frame read per session log, which is what the tab was
* doing. Freshness does not come from this number — `agent/created` invalidates
* outright, and everything that changes independently of the corpus (the report
* digests, the transfer paths, the lanes) is still read fresh on every request.
* A session created by ANOTHER process is the only thing that can be this late.
*/
const SESSION_LISTING_TTL_MS = 15e3;
/**
* How often the delivery pump retries a hand-off that failed at the host boundary.
*
* The service owns the per-recipient backoff, so this cadence only decides how
* promptly a due retry is noticed; it is not an attempt rate. A sweep runs only
* while {@link ReportService.hasDeliveryTrouble} is true.
*/
/** Fallback context order for hosts without getContextOrder (0.3 uses PLUGIN_CLIS + 1, i.e. 221). */
const NOTICE_CONTEXT_ORDER = 300;
const DELIVERY_RETRY_SWEEP_MS = 3e4;
/**
* How long a title answered by the expensive path is reused, found or not.
*
* The cheap faces answer most reads, so this only bounds the deployments and the
* sessions the projection cache cannot serve — and there the difference between
* remembering and not remembering is a full log decode per poll. Negative answers
* are cached for the same reason: a session with no title is otherwise the worst
* case, not the best one.
*/
const TITLE_FALLBACK_TTL_MS = 6e4;
/**
* Wall-clock budget one request may spend decoding logs to find titles.
*
* The titles are decoration; the tree, the digests and the lanes are the view. A
* request that spends whole seconds on decoration is a view that never arrives,
* so the expensive path is bounded rather than trusted to be fast.
*/
const TITLE_FALLBACK_DEADLINE_MS = 2e3;
/**
* How many sessions one request may send down the expensive title path.
*
* A count cap on top of the deadline because the deadline is enforced per call:
* without this, a tree of fifty titles the projection cache cannot serve would
* still issue one batch of fifty.
*/
const TITLE_FALLBACK_MAX_IDS = 8;
/** How many fallback title answers are remembered before the oldest is dropped. */
const TITLE_FALLBACK_ENTRIES = 2048;
/**
* Digest ids already seen per session.
*
* Keyed by the plugin context so a re-mount starts clean, and bounded by the
* number of sessions that ever received a report. It stores ids only — never
* message text — because its only job is to answer "was this hand-off already
* taken?" without reading a session log twice.
*/
const digestIdCaches = /* @__PURE__ */ new WeakMap();
/** The cache map for one plugin context. */
function digestIdCache(ctx) {
	let cache = digestIdCaches.get(ctx);
	if (cache === void 0) {
		cache = /* @__PURE__ */ new Map();
		digestIdCaches.set(ctx, cache);
	}
	return cache;
}
/**
* Every digest id in one session's persisted history, or `undefined` when the
* deployment composes no session persistence (or the log cannot be read).
*
* Scanned once per session and then maintained by `session/event`, because the
* alternative — reading a full log on every delivery probe — would make the
* crash-recovery path the most expensive thing in the plugin.
* @param ctx - the plugin context.
* @param sessionId - the session whose history is scanned.
* @returns the ids, or `undefined` when consumption cannot be verified.
*/
async function digestIdsOf(ctx, sessionId) {
	const persistence = ctx.get("sessionPersistence");
	if (persistence?.open === void 0) return void 0;
	const cache = digestIdCache(ctx);
	let entry = cache.get(sessionId);
	if (entry === void 0) {
		const created = { ids: /* @__PURE__ */ new Set() };
		cache.set(sessionId, created);
		entry = created;
	}
	const record = entry;
	if (record.loading === void 0) record.loading = (async () => {
		await persistence.flush?.();
		const handle = await persistence.open(sessionId, "read");
		try {
			for (let offset = 0;;) {
				const { events } = await handle.read(offset, 512);
				if (events.length === 0) break;
				for (const event of events) {
					if (event.type !== "user/message") continue;
					const id = event.data?.id;
					if (typeof id === "string" && isDeliveryId(id)) record.ids.add(id);
				}
				offset += events.length;
			}
		} finally {
			await handle.close();
		}
	})().catch((error) => {
		cache.delete(sessionId);
		throw error;
	});
	try {
		await record.loading;
	} catch {
		return;
	}
	return record.ids;
}
/** Remember one digest id the moment it enters a session's history. */
function rememberDigestId(ctx, sessionId, messageId) {
	digestIdCaches.get(ctx)?.get(sessionId)?.ids.add(messageId);
}
/** Drop a session's cached ids, so the next probe rescans its log. */
function forgetDigestIds(ctx, sessionId) {
	digestIdCaches.get(ctx)?.delete(sessionId);
}
/**
* What the recipient's own inbox and history say about one digest.
*
* `absent` is not an error — the session is simply not resident and the hand-off
* is still held. `stranded` is the one state that is always a defect: the ledger
* recorded an arrival that the recipient has no trace of.
* @param ctx - the plugin context.
* @param sessionId - recipient session id.
* @param messageId - the hand-off's stable message id.
* @returns the observed state, or `unknown` without session persistence.
*/
async function deliveryStateOf(ctx, sessionId, messageId) {
	const agent = ctx.agents.get(sessionId);
	if (agent === void 0) return "absent";
	if ([...agent.inbox.nextTurn, ...agent.inbox.nextStep].some((message) => String(message.id) === messageId)) return "inbox";
	const history = await digestIdsOf(ctx, sessionId);
	if (history === void 0) return "unknown";
	return history.has(messageId) ? "taken" : "stranded";
}
/**
* Build every host capability this plugin consumes.
*
* Agent lookup goes through `ctx.agents`, and delivery uses the `Agent`'s own
* `steer`/`inject` entries. Those entries take a message and no authority, which
* is what lets a report reach a carbon-copy peer that the adjacency-checked
* delegation path would refuse.
* @param ctx - the plugin context.
* @returns the host capability bundle.
*/
function buildHost(ctx) {
	const sessionQuery = () => ctx.get("sessionQuery");
	const titleFace = () => ctx.get("sessionTitle");
	const projectionReader = () => ctx.get("sessionProjections");
	let listingCache;
	let listingPending;
	let listingGeneration = 0;
	let headerById = /* @__PURE__ */ new Map();
	const readListing = async () => {
		const query = sessionQuery();
		if (query === void 0 || query.listSessions === void 0) return [];
		const list = query.listSessions.bind(query);
		const cached = listingCache;
		if (cached !== void 0 && Date.now() - cached.at < SESSION_LISTING_TTL_MS) return [...cached.records];
		const pending = listingPending;
		if (pending !== void 0) return [...await pending];
		const generation = listingGeneration;
		const started = (async () => {
			try {
				const raw = await list();
				const records = [];
				const headers = /* @__PURE__ */ new Map();
				for (const entry of raw) {
					const record = toSessionRecord(entry);
					if (record === void 0) continue;
					records.push(record);
					const header = entry?.header;
					if (header !== void 0 && header !== null) headers.set(record.header.id, header);
				}
				if (generation === listingGeneration) {
					listingCache = {
						at: Date.now(),
						records
					};
					headerById = headers;
				}
				return records;
			} finally {
				if (generation === listingGeneration) listingPending = void 0;
			}
		})();
		listingPending = started;
		return [...await started];
	};
	/**
	* Ask the projection cache for one session's title.
	*
	* `undefined` means the cache could not answer — no row for this lifecycle, no
	* cache at all — and the caller has to fall back. An empty object means it did
	* answer, and the answer is "this session has no title yet": that is a real
	* fact worth having, because the alternative is decoding a log to learn it.
	* @param cache - the projection cache service.
	* @param header - the listed session's raw header.
	* @returns the answer, when there was one.
	*/
	const cachedTitle = (reader, header) => {
		let block;
		try {
			block = reader.getProjectionsFromCache?.(header, ["title"], { acceptLowerFormatVersion: true });
		} catch {
			block = void 0;
		}
		if (block?.values === void 0) return void 0;
		const value = block.values["title"];
		return typeof value === "string" && value !== "" ? { title: value } : {};
	};
	/** Titles answered by {@link readTitleSnapshots}, both found and not. */
	const titleMemo = /* @__PURE__ */ new Map();
	/** Remember one expensive answer, keeping the map inside its budget. */
	const rememberTitle = (id, title) => {
		titleMemo.delete(id);
		titleMemo.set(id, title === void 0 ? { at: Date.now() } : {
			at: Date.now(),
			title
		});
		for (const key of titleMemo.keys()) {
			if (titleMemo.size <= TITLE_FALLBACK_ENTRIES) break;
			titleMemo.delete(key);
		}
	};
	/**
	* Read display titles for a set of sessions.
	*
	* The order of the four attempts below is the whole of this function, and it is
	* a cost order, not a preference order:
	*
	*  1. **A resident session** answers from `sessionTitle` — a synchronous fold of
	*     the live projection state. Never worth decoding a log for.
	*  2. **`sessionProjections.getProjectionsFromCache`** answers from its stored
	*     checkpoints using the header the listing just returned. Zero I/O, and the
	*     row is a checkpoint of this very session's `title` projection, so it is
	*     possibly stale by a checkpoint and never wrong — the same answer the
	*     product's own session list shows for that row.
	*  3. **A remembered answer** from the last time the expensive path ran, inside
	*     {@link TITLE_FALLBACK_TTL_MS}. Negative answers count: without them the
	*     sessions the cache cannot serve are re-decoded on every poll.
	*  4. **`readTitleSnapshots`** for what is left, capped in count, bounded in
	*     wall-clock, and remembered whatever it returns.
	*
	* Measured on this machine, step 4 is the difference between a timeline request
	* that answers in a fraction of a second and one that answers in eighteen: the
	* harness resolves a non-resident session for that call by decoding its complete
	* stored log, which is 389 ms to 1.3 s per session and was 5.1 s for one
	* thirteen-session tree offline. It is what the previous version of this
	* function did for every session on every poll, which is why the tab took longer
	* to load than the browser's own timeout patience.
	* @param ids - session ids to resolve.
	* @returns a title per session that has one.
	*/
	const readTitles = async (ids) => {
		const titles = /* @__PURE__ */ new Map();
		const wanted = [...new Set(ids)];
		if (wanted.length === 0) return titles;
		const live = titleFace();
		const reader = projectionReader();
		const pending = [];
		const needHeader = [];
		for (const id of wanted) {
			const session = ctx.agents.get(id)?.session;
			if (session !== void 0 && live !== void 0) {
				try {
					const snapshot = live.get(session);
					const title = snapshot === void 0 ? void 0 : snapshot.title;
					if (typeof title === "string" && title !== "") titles.set(id, title);
				} catch {}
				continue;
			}
			needHeader.push(id);
		}
		if (needHeader.length > 0 && reader !== void 0) {
			try {
				await readListing();
			} catch {}
			for (const id of needHeader) {
				const header = headerById.get(id);
				const answered = header === void 0 ? void 0 : cachedTitle(reader, header);
				if (answered === void 0) {
					pending.push(id);
					continue;
				}
				if (answered.title !== void 0) titles.set(id, answered.title);
			}
		} else pending.push(...needHeader);
		const now = Date.now();
		const expired = [];
		for (const id of pending) {
			const memo = titleMemo.get(id);
			if (memo !== void 0 && now - memo.at < TITLE_FALLBACK_TTL_MS) {
				if (memo.title !== void 0) titles.set(id, memo.title);
				continue;
			}
			expired.push(id);
		}
		const query = sessionQuery();
		if (expired.length === 0 || query?.readTitleSnapshots === void 0) return titles;
		const batch = expired.slice(0, TITLE_FALLBACK_MAX_IDS);
		try {
			const signal = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(TITLE_FALLBACK_DEADLINE_MS) : void 0;
			const results = await query.readTitleSnapshots(batch, signal);
			const answered = /* @__PURE__ */ new Set();
			for (const result of results) {
				if (result === null || typeof result !== "object") continue;
				const entry = result;
				if (entry.status !== "fulfilled" || typeof entry.sessionId !== "string") continue;
				const snapshot = entry.value?.title;
				const title = snapshot === void 0 ? void 0 : str(snapshot, "title");
				answered.add(entry.sessionId);
				if (title !== void 0) titles.set(entry.sessionId, title);
				rememberTitle(entry.sessionId, title);
			}
			for (const id of batch) if (!answered.has(id)) rememberTitle(id);
		} catch {
			for (const id of batch) rememberTitle(id);
		}
		return titles;
	};
	return {
		getAgent(sessionId) {
			const agent = ctx.agents.get(sessionId);
			if (agent === void 0) return void 0;
			return {
				id: String(agent.id),
				steer: (message) => {
					agent.steer(message);
				},
				inject: (message) => {
					agent.inject(message);
				}
			};
		},
		async holds(sessionId, messageId) {
			const state = await deliveryStateOf(ctx, sessionId, messageId);
			return state === "inbox" || state === "taken";
		},
		async flushSessionPersistence() {
			await ctx.get("sessionPersistence")?.flush?.();
		},
		deliveryState(sessionId, messageId) {
			return deliveryStateOf(ctx, sessionId, messageId);
		},
		warn(message) {
			ctx.logger?.warn?.(message);
		},
		async describe(sessionId) {
			return (await readTitles([sessionId])).get(sessionId);
		},
		selfCwd(sessionId) {
			const cwd = (ctx.agents.get(sessionId)?.session?.header)?.cwd;
			return typeof cwd === "string" && cwd !== "" ? cwd : void 0;
		},
		readTitles,
		listSessionRecords: readListing,
		invalidateSessionListing() {
			listingGeneration += 1;
			listingCache = void 0;
			listingPending = void 0;
			headerById = /* @__PURE__ */ new Map();
		}
	};
}
/** Read one report's full detail for the tab's expanded panel. */
async function readDetail(id) {
	const found = await readReport(id);
	if (found === void 0) return void 0;
	const hops = await readHops(id);
	return {
		front: found.front,
		hops,
		pending: pendingTargets(hops),
		body: found.body,
		path: reportPath(id)
	};
}
/**
* Build the peer-management capabilities from the running context.
*
* Peer creation is the only place this plugin adds a live agent, so it is the
* only place that needs an authority story: the tool's visibility is the outer
* gate, {@link Config.maxPeersPerAgent} bounds the blast radius, the peer
* inherits the caller's own working directory (so it cannot be pointed at an
* unrelated tree), and every creation is attributed in the roster log.
*
* It is also the only place that must supply what a fresh agent cannot supply
* itself. A root session is born with no composition and no model route:
*
*  - **Composition.** The peer joins the starter's standing preset
*    (`composeFrom`), which is a bind to the SAME generation the starter runs —
*    not a re-resolution of the preset by id, so a preset edited or deleted since
*    cannot hand the peer a different world than its starter's. A deployment with
*    no roster yields no join and no error, exactly like a delegated child.
*  - **Route.** The peer inherits the starter's provider/model/reasoning effort.
*    Without it, prompt assembly cannot resolve `{{model}}` and every turn of the
*    peer dies at step 1 before its first tool call.
*  - **Preset identity.** The joined preset is recorded in the durable session
*    header, so a cold read of the peer's log rebuilds the composition it
*    actually ran under instead of the deployment default.
*  - **Permissions.** The peer inherits the starter's effective sandbox mode,
*    approval policy, and permission-preset identity, written onto its own log
*    with the harness's `source: 'delegation'` marker. This is the part that does
*    NOT happen by itself and is easy to miss, because its absence is silent:
*    without it a peer is pinned to the deployment's default preset, so a peer
*    started by a fully-permissive session still asks the user to approve what
*    that session could already do — and a peer started by a read-only session is
*    more powerful than its starter. Inheriting is also what keeps the peer a
*    peer rather than a subordinate: the state lands in the peer's own log, so
*    the user can inspect it and switch it in that session afterwards.
*
* It is also, on a deployment that composes a workspace registry, the only place
* that can put the new peer into a workspace group — see
* {@link PeerHost.attachToWorkspace} for why no other layer can: the registry's
* history bootstrap runs once, long before this peer exists, and creation
* metadata has no workspace field to name it with.
*
* `confirmPeer` closes the other half of the same problem: a peer that turns out
* to be unable to run must be visible to the agent that just started it, rather
* than reported as a successful hand-off.
* @param ctx - the host capabilities this bundle reaches for.
* @param host - the session-reading bundle.
* @returns the peer host capability.
*/
function buildPeerHost(ctx, host) {
	const presets = () => ctx.get("agentPresets");
	const defaultModel = () => ctx.get("agentDefaultModel");
	/** In-flight cold resumes by session id: concurrent wakes share one attempt. */
	const resumeInFlight = /* @__PURE__ */ new Map();
	const resumePeerNow = async (input) => {
		let controllerFailure;
		const controller = ctx.get("sessionController");
		if (controller !== void 0 && typeof controller.resolveAgent === "function") try {
			const resolved = await controller.resolveAgent(input.sessionId);
			if (resolved.agent !== void 0) return { id: String(resolved.agent.id) };
			controllerFailure = sessionErrorText(resolved.error ?? "no agent");
		} catch (error) {
			controllerFailure = sessionErrorText(error);
		}
		const starter = ctx.agents.get(input.startedBy);
		if (starter === void 0) throw new Error(`the session that started it (${input.startedBy}) is no longer resident, so the peer has no composition and no model route to be resumed under` + (controllerFailure === void 0 ? "" : ` (session controller: ${controllerFailure})`));
		const resume = ctx.agents.resume;
		if (typeof resume !== "function") throw new Error("this harness build exposes no agent-resume entry (ctx.agents.resume), so a non-resident session cannot be loaded");
		if (ctx.get("sessionPersistence") === void 0) throw new Error("this deployment composes no session persistence, so a non-resident session cannot be loaded from disk");
		const handle = await resume.call(ctx.agents, {
			resumeSessionId: input.sessionId,
			agentOptions: peerRoute(starter, defaultModel()),
			setup: (agentCtx) => {
				presets()?.composeFrom(agentCtx, starter.ctx);
			}
		});
		return { id: String(handle.agent.id) };
	};
	return {
		selfCwd(sessionId) {
			const cwd = ((ctx.agents.get(sessionId)?.session)?.header)?.cwd;
			return typeof cwd === "string" && cwd !== "" ? cwd : void 0;
		},
		liveIds() {
			const ids = /* @__PURE__ */ new Set();
			for (const agent of ctx.agents.list()) ids.add(String(agent.id));
			return ids;
		},
		listSessionRecords: () => host.listSessionRecords(),
		readTitles: (ids) => host.readTitles(ids),
		listReports: () => listReports(),
		async createPeer(input) {
			const caller = ctx.agents.get(input.startedBy);
			if (caller === void 0) throw new Error(`report-ledger: cannot start a peer from ${input.startedBy} — the starting session is not resident, so the peer has no composition and no model route to inherit`);
			const agentOptions = peerRoute(caller, defaultModel());
			const inherited = captureInheritedPermission(ctx, caller.session);
			const agentPreset = presets()?.composedPreset(caller.ctx);
			const meta = {
				...input.cwd === void 0 ? {} : { cwd: input.cwd },
				...agentPreset === void 0 ? {} : { agentPreset }
			};
			const handle = await ctx.agents.create({
				sessionId: input.sessionId,
				...Object.keys(meta).length === 0 ? {} : { meta },
				agentOptions,
				setup: (agentCtx, created) => {
					presets()?.composeFrom(agentCtx, caller.ctx);
					if (!appendInheritedPermission(created, inherited) && Object.keys(inherited).length > 0) ctx.logger?.warn?.(`report-ledger: peer ${input.sessionId} could not inherit ${JSON.stringify(inherited)} from ${input.startedBy} — the harness handed no unpublished session to setup(); the peer runs on its own creation-time preset instead`);
					if (!appendPeerTitle(created, input.title) && input.title !== void 0) ctx.logger?.warn?.(`report-ledger: peer ${input.sessionId} could not be titled "${input.title}" — the harness handed no unpublished session to setup(), so the session starts untitled and can be renamed in the GUI instead`);
				}
			});
			return {
				id: String(handle.agent.id),
				steer: (message) => {
					handle.agent.steer(message);
				},
				...Object.keys(inherited).length === 0 ? {} : { permission: inherited }
			};
		},
		/**
		* Name a peer session that has no title yet, keeping any title it has.
		*
		* The two answers only the host can give are both here: whether the session is
		* resident at all (an absent one has no log to append to), and whether it
		* already carries a title. The second one is a hard rule, not a heuristic —
		* whatever produced that title outranks the name its starter gave it: a human
		* rename in the GUI, the harness's own first-prompt title after somebody typed
		* in the session, or an earlier run of this plugin. A later event would win over
		* all of them by being later, which is exactly the overwrite this check prevents.
		* @param input - the session to name, and the title to write when it has none.
		* @returns whether a title was written.
		*/
		nameSession(input) {
			const agent = ctx.agents.get(input.sessionId);
			if (agent === void 0) return false;
			const current = ctx.get("sessionTitle")?.get(agent.session);
			if (typeof current?.title === "string" && current.title !== "") return false;
			return writeSessionTitle(agent.session, input.title);
		},
		/**
		* Load a peer back into this process.
		*
		* The mirror of `createPeer`, and it exists because nothing else in the plugin
		* can do this: a hand-off is delivered by `steer` to a live agent, so an absent
		* peer is unreachable until something loads its session. `ctx.agents.resume`
		* is that something, and it carries the same composition obligation — the
		* resumed agent is a fresh root agent, so without the starter's live preset and
		* route its very first turn dies at step 1, silently.
		*
		* Deliberately missing from the setup callback: permission inheritance. The
		* state was captured onto the peer's own log at creation and a warm resume
		* restores it from there. Re-capturing the starter's current state on every
		* wake would overwrite whatever the peer switched to since — which is exactly
		* the difference this plugin draws between inheriting and pinning.
		*
		* Each precondition is stated rather than left to fail deeper: an unresolvable
		* `ctx.agents.resume`, a deployment with no persistence, and a starter that is
		* no longer resident all produce the same outer symptom (a peer that never
		* comes back), and naming which one it was is the difference between a fixable
		* report and a retry loop.
		* @param input - the persisted session, and the live starter to compose it from.
		* @returns the resumed session id.
		*/
		resumePeer(input) {
			const key = input.sessionId;
			const pending = resumeInFlight.get(key);
			if (pending !== void 0) return pending;
			const started = resumePeerNow(input).finally(() => {
				resumeInFlight.delete(key);
			});
			resumeInFlight.set(key, started);
			return started;
		},
		/**
		* Put the new peer into the workspace group that owns its directory.
		*
		* This exists because nothing else does it. A session enters a workspace's
		* accounting at exactly one of two moments: the one-time history bootstrap,
		* which the registry runs only while its own `initialized` marker is false and
		* which therefore never sees a session created afterwards, or an attach
		* performed at creation by a caller that named a workspace. A GUI-created
		* session takes the second route. A peer cannot: `ctx.agents.create()` takes
		* creation metadata — `cwd`, `agentPreset` — and no workspace identity, so the
		* peer's directory matches a registered workspace while its id is absent from
		* that workspace's `sessionIds`. The browser groups by that accounting, not by
		* the directory, so such a peer sits under the ungrouped bucket for the rest
		* of its life.
		*
		* Registration is best-effort in three distinct senses, and each maps to one
		* outcome: no registry means no groups exist to join (`no-workspace`); no
		* registration owns the directory — a peer started in a fresh checkout or a
		* temporary directory — is legitimate and also `no-workspace`; an attempt that
		* throws is `failed` and carried back as a warning. Only the last is a defect,
		* and none of the three is allowed to break peer creation: a partner that
		* exists but is listed in the wrong bucket is still a working partner, while a
		* refused peer is no partner at all.
		* @param input - the peer session, and the directory it was created with.
		* @returns the outcome, as the report rather than as a throw.
		*/
		async attachToWorkspace(input) {
			const registry = ctx.get("workspaceRegistry");
			if (registry === void 0) return { outcome: "no-workspace" };
			if (input.cwd === void 0) return { outcome: "no-workspace" };
			try {
				const workspace = await registry.resolveByPath(await realpathNormalize(input.cwd));
				if (workspace === void 0) return { outcome: "no-workspace" };
				await workspace.attachSession(input.sessionId);
				return {
					outcome: "registered",
					workspace: workspace.title
				};
			} catch (error) {
				const warning = error instanceof Error ? error.message : String(error);
				ctx.logger?.warn?.(`report-ledger: peer ${input.sessionId} could not be registered with its workspace: ${warning}`);
				return {
					outcome: "failed",
					warning
				};
			}
		},
		async confirmPeer(sessionId, timeoutMs) {
			const agent = ctx.agents.get(sessionId);
			if (agent === void 0) return void 0;
			if (!hasOpenedTurn(agent.session)) return { kind: "unstarted" };
			if (!await settledWithin(agent, timeoutMs)) return { kind: "running" };
			const reason = lastTurnReason(agent.session);
			if (reason.kind === "error") return {
				kind: "failed",
				reason: "error",
				...reason.message === void 0 ? {} : { error: reason.message }
			};
			return {
				kind: "settled",
				...reason.kind === void 0 ? {} : { reason: reason.kind }
			};
		}
	};
}
/**
* One mounted-instance slot per composition root; see {@link claimInstanceSlot}.
*
* The WeakMap key is the Cordis root context (`ctx.root`), not the process: two rows
* of this package in one composition share that root and must not both mount, while
* two independent roots in one process (tests, an embedded harness) are unrelated
* compositions and may each mount their own instance.
*/
const LIVE_INSTANCES = Symbol.for("dsh-report-ledger.liveInstances");
/** How often a row waiting for the single-instance slot retries, in milliseconds. */
const INSTANCE_WAIT_MS = 250;
/**
* Claim the one mounted-instance slot for this composition, registering its release
* on unload.
*
* A profile can compose two rows of this package — the release row and the
* developer-mode row (see `cordis.patch.yml`) — and the Plugins page can switch
* them independently. Two instances would each own a mutex table for the same
* ledger files, which the single-writer invariant does not cover: the README's
* single-process assumption stops at *two processes*, and in-process duplicates
* are worse than the last-writer-wins case those two would get.
*
* The slot lives on `globalThis` rather than in module scope so it survives a
* module eviction: HMR disposes the old fiber and imports the module again, and a
* module-local counter would be reset to zero by the import while the disposer
* that decrements it still refers to the old copy. It also keeps the add-on
* bundle's separately inlined copy of this function and the release copy looking at
* the same table — hence a `Symbol.for` key.
*
* A test fixture passes a plain object instead of a Cordis context; with no `root`
* to share, the context object itself is the key, so each fixture is its own
* composition.
* @param ctx - the plugin context, used to release the slot on unload.
* @returns whether the slot was free and is now held by this fiber.
*/
function claimInstanceSlot(ctx) {
	const scope = globalThis;
	const slots = scope[LIVE_INSTANCES] ?? (scope[LIVE_INSTANCES] = /* @__PURE__ */ new WeakMap());
	const key = ctx[Context.root] ?? ctx;
	if ((slots.get(key) ?? 0) > 0) return false;
	slots.set(key, 1);
	ctx.effect(() => () => {
		slots.set(key, Math.max(0, (slots.get(key) ?? 1) - 1));
	}, "report-ledger: single instance");
	return true;
}
/**
* The service name a mounted host half is published under.
*
* Additive plugins — the developer-mode bundle in this checkout — mount on top of
* the host rather than providing a second one, so they need a stable way to reach
* the live services. Publishing them through the Cordis registry is what makes
* that compositional instead of structural:
*
*  - the service appears only while a host half is mounted, and disappears with
*    the fiber that provided it, so an additive row's `inject` list unloads it
*    automatically when the release row is switched off;
*  - no row needs to know which other row mounted the host, and no coordinator
*    has to hand the halves around.
*
* The name is exported rather than duplicated as a string literal so the two
* packages cannot drift.
*/
const HOST_SERVICE = "reportLedger";
/**
* Run `mount` once this composition has no other mounted host half, queueing otherwise.
*
* A second *host* row waits instead of throwing: a rejected activation is not
* retried by a recomposition that does not touch its own row, which would leave
* two rows enabled and neither mounted. Waiting makes the switch self-healing in
* either click order. Additive rows (developer mode) never come through here —
* they consume the published {@link HOST_SERVICE} instead of mounting a host.
* @param ctx - the plugin context, used to release the slot and to cancel a wait.
* @param mount - the half to mount once the slot is free.
*/
function mountWhenFree(ctx, mount) {
	if (claimInstanceSlot(ctx)) {
		mount();
		return;
	}
	ctx.logger?.warn?.("report-ledger: another row of report-ledger is already mounted; this row waits until it is disabled (keep exactly one of the release and developer-mode rows on).");
	const timer = setInterval(() => {
		if (!claimInstanceSlot(ctx)) return;
		clearInterval(timer);
		mount();
	}, INSTANCE_WAIT_MS);
	ctx.effect(() => () => clearInterval(timer), "report-ledger: wait for the single-instance slot");
}
/**
* Apply the host half: the release plugin's entry point.
* @param ctx - the plugin context (`tools`, `systemPrompt`, `agents` injected).
* @param config - resolved plugin config from the composition row.
*/
function apply(ctx, config) {
	mountWhenFree(ctx, () => {
		mountHost(ctx, config);
	});
}
/**
* Whether the agent's live subagent tree has native Agent Teams enabled.
*
* The host service is read on every prompt assembly, so toggling Team mode
* reaches the next assembly without a plugin reload or a second event cache.
* Missing services, diagnostics without an agent, roots that are gone and a
* throwing provider all degrade to the standalone ledger contract. Prompt
* assembly must never fail because this optional integration is unavailable.
* @param ctx - plugin context used to read the optional service.
* @param context - the host's assembly context.
* @returns true only when the host positively reports Team mode for this agent.
*/
function teamsEnabledFor(ctx, context) {
	try {
		const agent = context?.agent;
		if (agent === void 0 || agent === null) return false;
		const teams = ctx.get("agentTeams");
		return typeof teams?.isEnabled === "function" && teams.isEnabled(agent) === true;
	} catch {
		return false;
	}
}
/**
* Mount the host half — services, model tools, the delivery pump, the read endpoints
* and the prompt sections — and hand the live services back.
*
* Developer mode is deliberately NOT part of this function: it lives in the add-on
* bundle under `dev/bundle/`, which calls this function and installs its own tools on
* the returned services. A release artifact therefore carries no developer-mode code
* at all, and an installed package has no roster to enable it with.
* @param ctx - the plugin context (`tools`, `systemPrompt`, `agents` injected).
* @param config - resolved plugin config from the composition row.
* @returns the live services, for a caller that mounts an extension on top.
*/
function mountHost(ctx, config) {
	const worktree = resolveWorktree(config?.worktree);
	const footprint = resolveFootprint(config?.footprint, worktree.enabled);
	const host = buildHost(ctx);
	const service = new ReportService(host, { outstandingContext: config?.announceToAgent !== false });
	const peers = new PeerService(buildPeerHost(ctx, host), config?.maxPeersPerAgent ?? 8);
	const half = {
		service,
		peers
	};
	if (typeof ctx.provide === "function") ctx.provide(HOST_SERVICE, half);
	if ((config?.worktree)?.reclaim !== void 0) ctx.logger?.warn?.("report-ledger: worktree.reclaim is no longer supported and is ignored; checkouts are only removed by an explicit close with remove-if-clean.");
	ctx.effect(() => registerReportTools(ctx, service, peers, worktree, footprint), "report-ledger: model tools");
	ctx.on("agent/created", (payload) => {
		const sessionId = String(payload?.agent?.id ?? "");
		if (sessionId === "") return void 0;
		forgetDigestIds(ctx, sessionId);
		host.invalidateSessionListing?.();
		service.flushForAgent(sessionId).catch((error) => {
			ctx.logger?.warn?.(`report-ledger: deferred delivery to ${sessionId} failed: ${String(error)}`);
		});
	});
	ctx.on("session/event", (session, event) => {
		if (event.type !== "user/message") return;
		const messageId = String(event.data.id);
		if (isDeliveryId(messageId)) rememberDigestId(ctx, String(session.id), messageId);
	});
	ctx.inject(["webServer"], (scoped) => {
		const webServer = scoped.get("webServer");
		if (webServer === void 0) return;
		const deps = {
			timeline: async (scope, root) => buildTimeline({
				listSessionRecords: () => host.listSessionRecords(),
				readTitles: (ids) => host.readTitles(ids),
				listReports: () => listReports(),
				readHops: (report) => readHops(report)
			}, root, scope),
			report: readDetail,
			worktrees: async () => buildWorktreeReport({
				listReports: () => listReports(),
				readHops: (report) => readHops(report)
			}, worktree.settings, worktree.enabled),
			log: (message) => {
				ctx.logger?.warn?.(message);
			}
		};
		scoped.effect(() => {
			const registered = [];
			try {
				registered.push(webServer.register({
					kind: "exact",
					path: REPORT_PATH,
					auth: "required",
					handler: createReportHandler(deps)
				}));
				registered.push(webServer.register({
					kind: "exact",
					path: TIMELINE_PATH,
					auth: "required",
					handler: createTimelineHandler(deps)
				}));
				registered.push(webServer.register({
					kind: "exact",
					path: WORKTREES_PATH,
					auth: "required",
					handler: createWorktreesHandler(deps)
				}));
			} catch (error) {
				for (const dispose of registered.reverse()) dispose();
				throw error;
			}
			return () => {
				for (const dispose of registered.reverse()) dispose();
			};
		}, "report-ledger: read endpoints");
	});
	queueMicrotask(() => {
		if ((config?.announceToAgent ?? true) !== false) service.refreshOutstandingNotices().catch((error) => {
			ctx.logger?.warn?.(`report-ledger: outstanding-report context refresh failed: ${String(error)}`);
		});
		let live;
		try {
			live = ctx.agents.list();
		} catch (error) {
			ctx.logger?.warn?.(`report-ledger: catch-up sweep could not list live sessions: ${String(error)}`);
			return;
		}
		const sessions = [];
		for (const agent of live) {
			const sessionId = String(agent.id ?? "");
			if (sessionId !== "") sessions.push(sessionId);
		}
		if (sessions.length === 0) return;
		service.flushSessions(sessions).catch((error) => {
			ctx.logger?.warn?.(`report-ledger: catch-up delivery failed: ${String(error)}`);
		});
	});
	ctx.effect(() => {
		let running = false;
		const retry = () => {
			if (running || !service.hasDeliveryTrouble()) return;
			running = true;
			service.retryFailedDeliveries().catch(() => {}).finally(() => {
				running = false;
			});
		};
		const timer = setInterval(retry, DELIVERY_RETRY_SWEEP_MS);
		timer.unref?.();
		return () => {
			clearInterval(timer);
		};
	}, "report-ledger: delivery retry sweep");
	if ((config?.announceToAgent ?? true) === false) return half;
	const protocolOrder = typeof ctx.systemPrompt.getSectionOrder === "function" ? ctx.systemPrompt.getSectionOrder("TOOL_REPORT") : 200;
	const partnershipOrder = protocolOrder + 1;
	ctx.effect(() => ctx.systemPrompt.section({
		name: "plugin:report-ledger",
		order: protocolOrder,
		text: (context) => protocolText(worktree.enabled, {
			footprint,
			teams: teamsEnabledFor(ctx, context)
		})
	}), "report-ledger: protocol section");
	ctx.effect(() => ctx.systemPrompt.section({
		name: "plugin:report-ledger:partnership",
		order: partnershipOrder,
		text: (context) => partnershipText(context, {
			footprint,
			teams: teamsEnabledFor(ctx, context)
		})
	}), "report-ledger: partnership section");
	const outstandingContextOrder = typeof ctx.systemPrompt.getContextOrder === "function" ? ctx.systemPrompt.getContextOrder("PLUGIN_CLIS") + 1 : NOTICE_CONTEXT_ORDER;
	ctx.effect(() => ctx.systemPrompt.context({
		name: "plugin:report-ledger:outstanding",
		order: outstandingContextOrder,
		interpolate: false,
		text: (context) => {
			try {
				const session = context;
				const id = session.session?.id ?? session.agent?.session?.id;
				return id === void 0 || id === null ? "" : service.outstandingNotice(String(id));
			} catch {
				return "";
			}
		}
	}), "report-ledger: outstanding-report context");
	return half;
}
//#endregion
export { HOST_SERVICE, appendInheritedPermission, appendPeerTitle, apply, buildPeerHost, captureInheritedPermission, inject, mountHost, mountWhenFree };
