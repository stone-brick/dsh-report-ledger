/**
 * Switching the conversation area to this plugin's report view.
 *
 * The shell exposes view selection in exactly one place: the `openView` prop it
 * hands to a mounted `conversation.view`. That is circular for us — the sidebar
 * canvas is not a view, and it needs the switch precisely when the report view is
 * **not** mounted. The per-session conversation store that actually holds the
 * selection is slot-private (`PropsStore<ConversationStore>`), and
 * `ctx.uiConversation` publishes registries and bindings but no view verb
 * (`binding(...).activate` activates an assembly target, not a tab).
 *
 * So this is the one honest way left: click the tab the shell rendered for us.
 * The label is the one we registered (`view.tab`), the hit is scoped to
 * `[role="tab"]`, and a label that is no longer on screen is a no-op rather than
 * an error — a host that hides the tab bar (fewer than two views) simply keeps
 * the request pending in the selection bridge.
 *
 * DSH 0.3 folds overflow tabs into the view row's More menu: only the visible
 * tabs keep `role="tab"`, and a folded view is rendered as a
 * `button[role="menuitem"]` inside the portal opened by the row's
 * `aria-haspopup="menu"` launcher. When the direct lookup misses, open that
 * launcher and click the exactly matching menu row (React may render the portal
 * a tick later, hence the short poll).
 *
 * This is a documented compromise, not a pattern to copy: the day the shell
 * exposes a select-view verb, this file goes away and nothing else changes.
 *
 * @module dsh-report-ledger/client/report-tab
 */

/** The view-row More launcher belonging to this conversation's tab strip. */
function findViewMenuLauncher(doc: Document): HTMLElement | undefined {
  for (const strip of Array.from(doc.querySelectorAll('[data-conversation-tabs]'))) {
    const container = strip.parentElement
    if (container === null || container === undefined) continue
    const candidate = container.querySelector('button[aria-haspopup="menu"]') as HTMLElement | null
    if (candidate !== null && typeof candidate.click === 'function') return candidate
  }
  return undefined
}

/** Click the folded view row whose visible label exactly matches. */
function clickFoldedView(doc: Document, label: string): boolean {
  for (const item of Array.from(doc.querySelectorAll('button[role="menuitem"]'))) {
    if ((item.textContent ?? '').trim() !== label) continue
    const clickable = item as HTMLElement
    if (typeof clickable.click !== 'function') continue
    clickable.click()
    return true
  }
  return false
}

/**
 * Bring the report view to the front, if the shell rendered a tab for it.
 * @param doc - the document to search (passed in so it can be faked in checks).
 * @param label - the view's label, as this plugin registered it.
 * @returns whether a tab was found. `true` also means "it is selected now",
 *   including when it already was; a folded view is opened through the More menu
 *   asynchronously after this returns `true`.
 */
export function activateReportTab(doc: Document | undefined, label: string): boolean {
  if (doc === undefined) return false
  const tabs = Array.from(doc.querySelectorAll('[role="tab"]'))
  const matches = tabs.filter((candidate) => (candidate.textContent ?? '').trim() === label)
  // Any selected match settles it: a second tab with the same label (two hosts,
  // or a stale one mid-unmount) must not be clicked on top of the selected one.
  if (matches.some((tab) => tab.getAttribute('aria-selected') === 'true')) return true
  const target = matches[0]
  if (target !== undefined) {
    const clickable = target as HTMLElement
    if (typeof clickable.click !== 'function') return false
    clickable.click()
    return true
  }
  // DSH 0.3: the view is folded into the More menu. Open the launcher first;
  // the menu content is a portal that may not exist until React commits.
  const more = findViewMenuLauncher(doc)
  if (more === undefined) return false
  more.click()
  if (clickFoldedView(doc, label)) return true
  let attempts = 0
  const timer = setInterval(() => {
    attempts += 1
    if (clickFoldedView(doc, label) || attempts >= 20) clearInterval(timer)
  }, 25)
  return true
}
