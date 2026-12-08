import type { Session } from "@alwith/api"
import { codexTurnId } from "@nyssance/codex-acp-v2/client"
import { Columns3Icon, XIcon } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { ModelOptionsSelect } from "@/components/model-options/model-options-select"
import type { CandidateResult } from "@/agent/client"
import { client } from "@/lib/client"
import { describeError } from "@/lib/error-text"
import { useSessionModelOptions } from "@/lib/use-model-options"

function lastUserText(session: Session): string {
  for (let index = session.items.length - 1; index >= 0; index -= 1) {
    const item = session.items[index]
    if (item?.kind === "user") return item.content.map((block) => (block.type === "text" ? block.text : "")).join("").trim()
  }
  return ""
}

function checkpointTurn(session: Session): string | undefined {
  for (let index = session.items.length - 1; index >= 0; index -= 1) {
    const turn = codexTurnId(session.items[index]?._meta)
    if (turn !== null) return turn
  }
  return undefined
}

/**
 * Runs the same checkpoint on two or three models as hidden forks.
 *
 * The source transcript and its latest turn are never touched: only the selected fork is promoted
 * into the sidebar, and every other candidate is deleted. The dialog is intentionally outside the
 * composer/send path so a comparison never becomes a normal chat message by accident.
 */
export function CandidateCompareDialog({
  session,
  open,
  onOpenChange
}: {
  session: Session
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const options = useSessionModelOptions(session.configOptions)
  const live = useMemo(() => options.options.filter((option) => option.available), [options.options])
  const defaults = live.slice(0, 2).map((option) => option.id)
  const [models, setModels] = useState<string[]>(defaults)
  const [prompt, setPrompt] = useState(() => lastUserText(session))
  // Provider options can arrive after the dialog mounts (the snapshot loads asynchronously).
  // Fill the two slots once, without overwriting a choice the reader already made.
  useEffect(() => {
    setModels((current) => {
      const next = current.filter((model) => model !== "" && options.options.some((option) => option.id === model))
      if (next.length >= 2) return next
      const fill = live.map((option) => option.id).filter((id) => !next.includes(id))
      return [...next, ...fill].slice(0, 2)
    })
  }, [live, options.options])
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<CandidateResult[]>([])
  const canRun = !busy && models.filter((model) => model !== "").length >= 2 && prompt.trim() !== ""
  const canClose = !busy

  const labelFor = useMemo(() => {
    const map = new Map(options.options.map((option) => [option.id, option.label]))
    return (model: string): string => map.get(model) ?? model
  }, [options.options])

  const run = async (): Promise<void> => {
    if (!canRun) return
    setBusy(true)
    setResults([])
    try {
      const next = await client.runCandidateBranches(
        session.id,
        session.cwd,
        checkpointTurn(session),
        [{ type: "text", text: prompt.trim() }],
        models.filter((model) => model !== "")
      )
      setResults(next)
    } catch (error) {
      toast.error(describeError(error))
    } finally {
      setBusy(false)
    }
  }

  const choose = (result: CandidateResult): void => {
    if (result.id === null) return
    try {
      client.promoteCandidate(result.id)
      void client.discardCandidates(results.flatMap((entry) => (entry.id !== null && entry.id !== result.id ? [entry.id] : [])))
      toast.success(t("chat.parallelKept", { model: labelFor(result.model) }))
      onOpenChange(false)
    } catch (error) {
      toast.error(describeError(error))
    }
  }

  const discardAll = (): void => {
    void client.discardCandidates(results.flatMap((entry) => (entry.id === null ? [] : [entry.id])))
    setResults([])
  }

  return (
    <Dialog open={open} onOpenChange={(next) => canClose && onOpenChange(next)}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Columns3Icon className="size-4" aria-hidden="true" />
            {t("chat.parallelTitle")}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <p className="text-xs text-muted-foreground">{t("chat.parallelDesc")}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {[0, 1].map((index) => (
              <label key={index} className="grid gap-1 text-xs">
                <span className="text-muted-foreground">{t("chat.parallelModel", { count: index + 1 })}</span>
                <ModelOptionsSelect
                  result={options}
                  value={models[index] ?? live[index]?.id ?? ""}
                  onValueChange={(value) =>
                    setModels((current) => {
                      const next = [...current]
                      next[index] = value
                      return next
                    })
                  }
                  disabled={busy}
                  emptyLabel={t("chat.parallelNoModels")}
                />
              </label>
            ))}
          </div>
          {live.length < 2 && <p className="text-xs text-destructive">{t("chat.parallelNeedsTwo")}</p>}
          <label className="grid gap-1 text-xs">
            <span className="text-muted-foreground">{t("chat.parallelPrompt")}</span>
            <Textarea
              value={prompt}
              disabled={busy}
              onChange={(event) => setPrompt(event.target.value)}
              rows={3}
              aria-label={t("chat.parallelPrompt")}
            />
          </label>
          {results.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {results.map((result) => (
                <div key={result.model} className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{labelFor(result.model)}</span>
                    <span className="shrink-0 text-muted-foreground">{Math.round(result.durationMs / 1000)}s</span>
                  </div>
                  {result.error !== null ? (
                    <p className="text-destructive">{result.error}</p>
                  ) : (
                    <p className="max-h-48 overflow-y-auto whitespace-pre-wrap">{result.text}</p>
                  )}
                  <div className="mt-auto flex items-center justify-between gap-2 text-muted-foreground">
                    <span>{result.usage ? `${result.usage.totalTokens} tokens` : "—"}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant={result.error === null ? "default" : "outline"}
                      disabled={result.id === null || busy}
                      onClick={() => choose(result)}
                    >
                      {t("chat.parallelKeep")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          {results.length > 0 && (
            <Button type="button" variant="ghost" disabled={busy} onClick={discardAll}>
              <XIcon className="size-3.5" aria-hidden="true" />
              {t("chat.parallelDiscardAll")}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={!canClose} onClick={() => onOpenChange(false)}>
            {t("actions.cancel")}
          </Button>
          <Button type="button" disabled={!canRun} onClick={() => void run()}>
            {busy ? t("chat.parallelRunning") : t("chat.parallelRun")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
