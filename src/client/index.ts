/**
 * Browser half of dsh-report-ledger — runs inside the dsh web GUI.
 *
 * The shell serves the built `lib/client.js` from /plugins/dsh-report-ledger/client.js
 * and evaluates it as a closure-factory artifact, so this module's `require` is
 * answered by the loader's frozen module table (react, cordis, the slot
 * services) and every other dependency is inlined by the build.
 *
 * It contributes exactly one thing: a `conversation.view` entry, which the
 * conversation shell projects as a tab beside the shipped Chat and Trajectory
 * views. A fresh id is used rather than an existing one, so nothing shipped is
 * replaced.
 *
 * @module dsh-report-ledger/client
 */

import { createElement } from 'react'
import { ReportsView, type Translate } from './ReportsView.tsx'
import { en, zh } from './locales.ts'
import { installStyles } from './styles.ts'
import { installSidebarTab, type ScopedContext } from './sidebar-tab.ts'
import { createPathOpener } from './path-opener.ts'

/** Locale namespace this plugin owns. */
const NS = 'report-ledger'

/** Tab key. Distinct from the shipped `chat` / `trajectory` cells. */
const VIEW_ID = 'report-ledger'

/** Position after the shipped views (`chat` 0, `trajectory` 10). */
const VIEW_ORDER = 20

/** Minimal structural face of the client slot service. */
interface SlotsService {
  inject(key: string, callback: () => () => void): () => void
  register(options: Record<string, unknown>, component: (props: never) => unknown): () => void
}

/** Minimal structural face of the client locale service. */
interface LocaleService {
  register(ns: string, dicts: { zh: unknown; en: unknown }): () => void
  bind(ns: string): Translate
}

/**
 * Minimal structural face of the client plugin context.
 *
 * Deliberately local rather than imported: the client runtime's published types
 * live in packages seeded into the shell bundle, which are not part of a
 * third-party plugin's resolvable dependency set (and one of them is not even
 * installed here). The declarations below describe only the shape the
 * registration uses; the host-side declarations remain the source of truth for
 * the wire.
 */
interface ClientContext {
  slots: SlotsService
  locale: LocaleService
  effect(callback: () => (() => void) | void, label?: string): () => void
  get(name: string): unknown
  /**
   * Run a contribution once a service exists — and again if it comes back.
   *
   * The one form that is both optional (a missing service does not park this
   * fiber) and late (a service published after this plugin still reaches it):
   * `get` alone reads too early, and a key on `inject` above makes it a
   * requirement whose absence is a white page rather than a missing tab. See
   * client/sidebar-tab.ts for the case that needs it.
   */
  inject(keys: readonly string[], callback: (scoped: ScopedContext) => void): () => void
}

/** The slot and locale services must be mounted before this half can contribute. */
export const inject = ['slots', 'locale']

/**
 * Apply the browser half.
 * @param ctx - the client plugin context (`slots`, `locale` injected).
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'report-ledger: dictionaries')

  // Layout helpers the shell cannot know about — see client/styles.ts. Registered
  // as an effect so cordis_stop/undefine takes the sheet down with the plugin.
  ctx.effect(() => installStyles(), 'report-ledger: adapter styles')

  const t = ctx.locale.bind(NS)

  // The host desktop's file verbs, resolved per gesture: the Remote service is
  // published (and replaced) on the client root, and reading it once at apply
  // time would miss a host that mounts it later. `ctx.get` is the optional read
  // the plugin already uses for the sidebar registry; a host without the Remote
  // simply has no native controls on the ledger path. DSH 0.3 moved the verbs
  // to `remote.desktopFiles`; older 0.2 hosts still expose `remote.session`.
  const opener = () => createPathOpener(ctx.get('remote.desktopFiles'), ctx.get('remote.session'))

  // The right column is optional twice over — a host may not mount it at all, and
  // this one publishes its tab registry after this plugin in the same boot — so
  // the contribution hangs off `ctx.inject`, not the `inject` list above.
  installSidebarTab(ctx, t)

  // The view owns the transcript area only. The shell renders its composer below
  // every conversation view — `conversation.view` has no composer-visibility
  // dimension — so the tab always shows the composer. The one wholesale
  // replacement is the `conversation.composer` chain (the approval/question
  // mechanism); using it to hide the composer is off-label and would cost the
  // tab its input, stop button, and docks, so it stays undone until the shell
  // exposes a per-view switch (a known limitation of the current shell).
  ctx.slots.inject('conversation.view', () => ctx.slots.register(
    {
      name: 'conversation.view',
      id: VIEW_ID,
      order: VIEW_ORDER,
      // A thunk is re-read on every projection, so the tab label follows the
      // active locale without re-registering.
      label: () => t('view.tab'),
      locale: NS,
    },
    (props: Record<string, unknown>) => createElement(ReportsView, { ...props, t, opener } as never) as never,
  ))
}
