/**
 * The Host desktop's file verbs, as a third-party plugin may reach them.
 *
 * The GUI's own "open in default app" split button belongs to the shell's
 * open-in-app plugin, and that plugin exposes the control only as **slot
 * contributions for its own cards** (`deliverables.file.actions`,
 * `sidebar.right.tab.document.actions`) — a third-party plugin can neither
 * import its component (the client bundle's purity gate rejects cross-plugin
 * value imports) nor render another package's slot (slots are rendered by their
 * hosts, and a view is a child, not a host). What *is* public is the Remote
 * those controls call, so this module asserts the same three verbs
 * structurally — the standing rule in this plugin: declare the shape we call,
 * and degrade to nothing when a host does not carry it.
 *
 * DSH 0.3 moved the verbs to the `remote.desktopFiles` namespace and renamed
 * them to `canOpen` / `applications` / `open`. Hosts on the 0.2 line still carry
 * `remote.session.canOpenWorkspacePath` and friends; both shapes are accepted,
 * with the 0.3 namespace preferred.
 *
 * @module dsh-report-ledger/client/path-opener
 */

/** One file handler the Host desktop reported for a path. */
export interface WorkspacePathApplication {
  readonly id: string
  readonly name: string
  /** Small inline icon (data URL), or null when the desktop reported none. */
  readonly icon: string | null
  /** Whether this is the operating system's default handler for the path. */
  readonly default?: boolean
}

/** What one gesture asks of the desktop. */
export type PathAction = 'open' | 'reveal'

/** The file verbs the ledger path row uses. */
export interface PathOpener {
  /** Whether the serving Host has a desktop that can take paths at all. */
  available(): Promise<boolean>
  /** Registered handlers for one path, in host menu order. `null` when the query failed. */
  applications(path: string, signal: AbortSignal): Promise<readonly WorkspacePathApplication[] | null>
  /** Hand one path to its default app, a named app, or the file manager. */
  open(path: string, action: PathAction, application?: string): Promise<boolean>
}

/** The carrier every Remote method resolves to; only the branch matters here. */
interface RemoteResultLike<T> {
  readonly ok: boolean
  readonly value?: T
}

/** The 0.3 slice: `remote.desktopFiles`. */
interface DesktopFilesRemoteLike {
  canOpen?(): Promise<RemoteResultLike<boolean>>
  applications?(
    request: { readonly path: string },
    signal?: AbortSignal,
  ): Promise<RemoteResultLike<readonly WorkspacePathApplication[]>>
  /**
   * The Host's own request shape: `action` names **only** `reveal`, and omitting
   * it is how "open in the default application" is said. Sending `action: 'open'`
   * fails the gateway's boundary validation, so {@link PathAction} is translated,
   * not passed on.
   */
  open?(
    request: { readonly path: string; readonly action?: 'reveal'; readonly application?: string },
    signal?: AbortSignal,
  ): Promise<RemoteResultLike<unknown>>
}

/** The older 0.2 slice: `remote.session`. */
interface SessionRemoteLike {
  canOpenWorkspacePath?(): Promise<RemoteResultLike<boolean>>
  workspacePathApplications?(
    request: { readonly path: string },
    signal?: AbortSignal,
  ): Promise<RemoteResultLike<readonly WorkspacePathApplication[]>>
  openWorkspacePath?(
    request: { readonly path: string; readonly action?: 'reveal'; readonly application?: string },
    signal?: AbortSignal,
  ): Promise<RemoteResultLike<unknown>>
}

/** Read a remote object without throwing on exotic values. */
function asObject(remote: unknown): Record<string, unknown> | undefined {
  return remote !== null && typeof remote === 'object' ? remote as Record<string, unknown> : undefined
}

/**
 * Wrap a desktop-files Remote (0.3+) or a legacy session Remote (0.2) in the
 * three verbs, when the host carries them.
 * @param remote - the `remote.desktopFiles` service, or whatever the context returned.
 * @param sessionRemote - the legacy `remote.session` service for 0.2 hosts.
 * @returns the opener, or `undefined` when this deployment has no such face.
 */
export function createPathOpener(remote: unknown, sessionRemote?: unknown): PathOpener | undefined {
  const modern = asObject(remote) as DesktopFilesRemoteLike | undefined
  if (modern !== undefined && typeof modern.canOpen === 'function' && typeof modern.open === 'function') {
    return {
      async available(): Promise<boolean> {
        const answer = await modern.canOpen?.()
        return answer?.ok === true && answer.value === true
      },
      async applications(path: string, signal: AbortSignal): Promise<readonly WorkspacePathApplication[] | null> {
        if (typeof modern.applications !== 'function') return null
        const answer = await modern.applications({ path }, signal)
        return answer?.ok === true && Array.isArray(answer.value) ? answer.value : null
      },
      async open(path: string, action: PathAction, application?: string): Promise<boolean> {
        const answer = await modern.open?.({
          path,
          // `reveal` is the only action the wire knows; a plain open is its absence.
          ...(action === 'reveal' ? { action: 'reveal' as const } : {}),
          ...(application === undefined ? {} : { application }),
        })
        return answer?.ok === true
      },
    }
  }

  // Compatibility path for DSH 0.2 hosts. The caller passes the legacy service
  // separately; a single legacy object is still accepted for existing fixtures.
  const legacy = asObject(sessionRemote === undefined ? remote : sessionRemote) as SessionRemoteLike | undefined
  if (legacy === undefined || typeof legacy.canOpenWorkspacePath !== 'function' || typeof legacy.openWorkspacePath !== 'function') {
    return undefined
  }
  return {
    async available(): Promise<boolean> {
      const answer = await legacy.canOpenWorkspacePath?.()
      return answer?.ok === true && answer.value === true
    },
    async applications(path: string, signal: AbortSignal): Promise<readonly WorkspacePathApplication[] | null> {
      if (typeof legacy.workspacePathApplications !== 'function') return null
      const answer = await legacy.workspacePathApplications({ path }, signal)
      return answer?.ok === true && Array.isArray(answer.value) ? answer.value : null
    },
    async open(path: string, action: PathAction, application?: string): Promise<boolean> {
      const answer = await legacy.openWorkspacePath?.({
        path,
        ...(action === 'reveal' ? { action: 'reveal' as const } : {}),
        ...(application === undefined ? {} : { application }),
      })
      return answer?.ok === true
    },
  }
}
