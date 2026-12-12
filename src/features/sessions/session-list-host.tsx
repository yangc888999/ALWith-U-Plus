import { type SessionListClient, type SessionListHost, SessionListProvider, useSessionListClient, useSessionListHost } from "@alwith/module-chat/session-list"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import type { SessionSummary } from "@/agent/client"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { client } from "@/lib/client"
import { SESSION_RENAME_EVENT } from "@/lib/session-list-events"

import { ProjectPathAction } from "./project-path-action"

function SessionPathAction({ cwd, onOpened }: { cwd: string; onOpened: () => void }) {
  return <ProjectPathAction cwd={cwd} onOpened={onOpened} appearance="session" />
}

type RenameRequest = { sessionId: string; title: string }

function SessionRenameDialog() {
  const { t } = useTranslation()
  const [request, setRequest] = useState<RenameRequest | null>(null)
  const [name, setName] = useState("")
  const [pending, setPending] = useState(false)
  const submitting = useRef(false)
  useEffect(() => {
    const open = (event: Event): void => {
      const detail = (event as CustomEvent<RenameRequest>).detail
      if (typeof detail?.sessionId !== "string") return
      setRequest(detail)
      setName(detail.title)
    }
    window.addEventListener(SESSION_RENAME_EVENT, open)
    return () => window.removeEventListener(SESSION_RENAME_EVENT, open)
  }, [])
  const submit = async (): Promise<void> => {
    const title = name.trim()
    if (request === null || title === "" || submitting.current) return
    submitting.current = true
    setPending(true)
    try {
      await client.renameSession(request.sessionId, title)
      setRequest(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      submitting.current = false
      setPending(false)
    }
  }
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !submitting.current) setRequest(null)
      }}
    >
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("sidebar.rename")}</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            aria-label={t("sidebar.rename")}
            value={name}
            disabled={pending}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={() => setRequest(null)}>
              {t("actions.cancel")}
            </Button>
            <Button type="submit" disabled={pending || name.trim() === ""}>
              {t("sidebar.rename")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The vendored list titles its own groups; the quick-chat group is U's 会话 section, whose hover
 * card already uses `sidebar.quickChats`. Answering that one key from the app bundle keeps the
 * group header and its popover title saying the same thing.
 */
const APP_STRING_KEYS: Readonly<Record<string, string>> = { "sessionList.quickChats": "sidebar.quickChats" }

/** Limit this list's projection without removing conversations from search, activity or the client. */
export function SessionListRows({ rows, children }: { rows: SessionSummary[]; children: ReactNode }) {
  const host = useSessionListHost()
  const source = useSessionListClient()
  const scoped = useMemo<SessionListClient>(() => {
    const initial = { ...source.store.getInitialState(), sessionList: rows }
    let previous: SessionListClient["state"] | undefined
    let snapshot: SessionListClient["state"] | undefined
    const project = (state: SessionListClient["state"]): SessionListClient["state"] => {
      if (state === previous && snapshot !== undefined) return snapshot
      previous = state
      snapshot = { ...state, sessionList: rows }
      return snapshot
    }
    return {
      ...source,
      get state() {
        return project(source.state)
      },
      store: {
        ...source.store,
        getState: () => project(source.store.getState()),
        getInitialState: () => initial,
        subscribe: (notify) => source.store.subscribe((state, before) => notify(project(state), { ...before, sessionList: rows }))
      }
    }
  }, [source, rows])
  return <SessionListProvider host={host} client={scoped}>{children}</SessionListProvider>
}

/** U's strings, toasts and folder action for `@alwith/module-chat`'s session list, over the app's client. */
export function SessionListHostProvider({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation()
  const language = i18n.language
  const listClient = useMemo<SessionListClient>(
    () => ({
      store: client.store,
      get state() {
        return client.state
      },
      listSessions: (options) => client.listSessions(options),
      listArchived: (options) => client.listArchived(options),
      renameSession: (id, name) => client.renameSession(id, name),
      fork: (id, cwd) => client.fork(id, cwd),
      archive: (id) => client.archive(id),
      unarchive: (id) => client.unarchive(id),
      delete: (id) => client.delete(id),
      // A row's stop button is a reader gesture on an existing chat, not a delete: reopen the
      // chat when it is the one on screen so it is immediately ready for another message.
      stopSession: (id) => client.stopSessionAndReopen(id),
      activityReply: (id) => client.activityReply(id),
      projectPath: (cwd) => client.projectPath(cwd)
    }),
    []
  )
  const host = useMemo(
    () =>
      ({
        t: (key, values) => {
          const appKey = APP_STRING_KEYS[key]
          if (appKey !== undefined) return i18n.t(appKey)
          return i18n.t(key, { ...values, ns: "alwithChat" })
        },
        i18n: { language },
        PathAction: SessionPathAction,
        reportError: (error) => toast.error(error instanceof Error ? error.message : String(error))
      }) satisfies SessionListHost,
    [i18n, language]
  )
  return (
    <SessionListProvider host={host} client={listClient}>
      {children}
      <SessionRenameDialog />
    </SessionListProvider>
  )
}
