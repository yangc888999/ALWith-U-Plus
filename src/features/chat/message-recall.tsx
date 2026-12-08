import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog"
import {
  messageRecallAnchor,
  messageRecallStatus,
  type MessageRecallAnchor,
  type MessageRecallStatus
} from "@/agent/message-recall"
import { client } from "@/lib/client"
import { describeError } from "@/lib/error-text"
import type { Session } from "@alwith/api"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { useStore } from "zustand"

import { hasRecallDraft, recalledMessageDraft, restoreRecalledDraft } from "./message-recall-draft"

export function MessageRecall({
  sessionId,
  messageId,
  open,
  onOpenChange,
  onBusyChange
}: {
  sessionId: string
  messageId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onBusyChange: (busy: boolean) => void
}) {
  const session = useStore(client.store, (state) => state.sessions[sessionId])
  const connected = useStore(client.store, (state) => state.connection === "ready")
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const openRef = useRef(open)
  const anchor = useRef<MessageRecallAnchor | null>(null)
  const cancelWait = useRef<(() => void) | null>(null)
  const { t } = useTranslation()

  useEffect(() => {
    openRef.current = open
    if (open) return
    // Closing must always win, including while a recall is waiting for the engine to settle.
    // The previous guard left every close affordance (X, Esc, Cancel) inert once a retry hung,
    // which is exactly the frozen modal in the Feishu report.
    cancelWait.current?.()
    cancelWait.current = null
    setBusy(false)
  }, [open])

  useEffect(() => {
    anchor.current = session === undefined || messageId === null ? null : messageRecallAnchor(session, messageId)
  }, [messageId, session?.id])

  useEffect(() => () => cancelWait.current?.(), [])

  if (messageId === null) return null

  const waitForRecall = (): Promise<Extract<MessageRecallStatus, { kind: "ready" }>> =>
    new Promise((resolve, reject) => {
      let settled = false
      let lastSession: Session | undefined
      let timer: ReturnType<typeof setTimeout> | null = null
      let unsubscribe = (): void => {}
      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        if (timer !== null) clearTimeout(timer)
        unsubscribe()
        if (cancelWait.current === cancel) cancelWait.current = null
        action()
      }
      const cancel = (): void => finish(() => reject(new Error(t("chat.recallUnavailable"))))
      const check = (): void => {
        const current = client.store.getState().sessions[sessionId]
        if (lastSession !== undefined && current === lastSession) return
        lastSession = current
        if (current === undefined) {
          finish(() => reject(new Error(t("chat.recallUnavailable"))))
          return
        }
        const status = messageRecallStatus(current, messageId, anchor.current ?? undefined)
        if (status.kind === "ready") finish(() => resolve(status))
        else if (status.kind === "responded") finish(() => reject(new Error(t("chat.recallModelBusy"))))
        else if (status.kind === "unavailable" && !current.restoring)
          finish(() => reject(new Error(t("chat.recallUnavailable"))))
      }
      unsubscribe = client.store.subscribe(check)
      cancelWait.current = cancel
      timer = setTimeout(() => finish(() => reject(new Error(t("chat.recallSyncTimeout")))), 120_000)
      check()
    })

  const recall = async (): Promise<void> => {
    if (session === undefined || pending.current) return
    const initial = messageRecallStatus(session, messageId, anchor.current ?? undefined)
    if (initial.kind === "responded") {
      toast.error(t("chat.recallModelBusy"))
      onOpenChange(false)
      return
    }
    if (initial.kind === "unavailable") {
      toast.error(t("chat.recallUnavailable"))
      onOpenChange(false)
      return
    }
    if (hasRecallDraft(sessionId)) {
      toast.error(t("chat.recallDraftExists"))
      return
    }
    pending.current = true
    setBusy(true)
    onBusyChange(true)
    try {
      let status = initial
      if (status.kind === "waiting") {
        toast.info(t("chat.recallWaiting"))
        status = await waitForRecall()
      }
      let draft: ReturnType<typeof recalledMessageDraft>
      try {
        draft = recalledMessageDraft(status.message)
      } catch {
        toast.error(t("chat.recallUnsupported"))
        return
      }
      const result = await client.retractMessage(sessionId, status.turnId, status.message.id)
      if (!openRef.current) return
      restoreRecalledDraft(sessionId, draft)
      onOpenChange(false)
      if (result.replayed) toast.success(t("chat.recallSuccess"))
      else toast.warning(t("chat.recallRefreshFailed"))
    } catch (error) {
      if (!openRef.current) return
      toast.error(describeError(error))
      const message = error instanceof Error ? error.message : String(error)
      if (message === t("chat.recallModelBusy") || message === t("chat.recallUnavailable")) onOpenChange(false)
    } finally {
      pending.current = false
      setBusy(false)
      onBusyChange(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Closing is a user escape hatch, not part of the recall transaction. Never block it on
        // `pending`: a stalled engine request otherwise turns the modal into an unclosable overlay.
        if (!next) onOpenChange(false)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("chat.recall")}</DialogTitle>
          <DialogDescription>{t("chat.recallDescription")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("actions.cancel")}
          </Button>
          <Button disabled={busy || !connected} onClick={() => void recall()}>
            {t("chat.recallConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
