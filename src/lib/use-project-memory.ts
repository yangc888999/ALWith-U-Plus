import { getCurrentWindow } from "@tauri-apps/api/window"
import { isTauri } from "@tauri-apps/api/core"
import { useEffect } from "react"
import { textOf, type Session } from "@alwith/api"

import { client } from "@/lib/client"
import { isAutomationSessionId } from "@/lib/automation-sessions"
import { groupByDirectory } from "@/lib/groups"
import i18n from "@/lib/i18n"
import { recordTurnInProjectMemory } from "@/lib/project-memory"

const WATERMARK_KEY = "alwith:project-memory-watermarks.v1"

function readWatermarks(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(WATERMARK_KEY) ?? "{}")
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === "number")
    )
  } catch {
    return {}
  }
}

function writeWatermarks(watermarks: Record<string, number>): void {
  try {
    localStorage.setItem(WATERMARK_KEY, JSON.stringify(watermarks))
  } catch {
    // Memory recording must survive a full or disabled localStorage.
  }
}

/**
 * Mirrors completed turns into each project's `memory.md`.
 *
 * The client store is the only place that observes every turn regardless of which surface (main
 * or floating chat) ran it, so the subscription lives here rather than in a chat component that
 * unmounts on session switches.
 *
 * Only the main window records: the floating chat mirrors the same store, so letting both write
 * produced two appends of one turn within milliseconds — the file lives in a synced project, and
 * that race is what generated `memory (冲突副本 …).md` copies. The native side additionally skips a
 * turn it already contains, so a replay or an interrupted relaunch stays idempotent.
 */
export function useProjectMemory(): void {
  useEffect(() => {
    if (isTauri() && getCurrentWindow().label !== "main") return
    const recorded = new Set<string>()
    let swept = false
    const watermarks = readWatermarks()
    const remember = (sessionId: string, at: number | undefined): void => {
      const next = Math.max(watermarks[sessionId] ?? 0, at ?? Date.now())
      if (next === watermarks[sessionId]) return
      watermarks[sessionId] = next
      writeWatermarks(watermarks)
    }

    // A group writes its own record (one section per round, with the moderator's conclusion); the
    // flat per-turn log is what made a group's memory.md unreadable. The discussion runner owns it.
    const worthRecording = (session: Pick<Session, "id" | "cwd"> & { items?: readonly unknown[] }): boolean => {
      if (groupByDirectory(session.cwd) !== null) return false
      // A scheduled monitor already persists its runs and Markdown output. Copying every run into
      // project memory added ~8KB per run and made compression archive scheduler noise.
      if (isAutomationSessionId(session.id)) return false
      // The compression instruction is maintenance, not project knowledge. Recording it made the
      // next compression archive its own prompt and answer, so memory grew while being compacted.
      const prompt = i18n.t("chat.compressMemoryPrompt").trim()
      const lastUser = [...(session.items ?? [])].reverse().find(
        (item): item is { kind: "user"; content: unknown } =>
          typeof item === "object" && item !== null && (item as { kind?: unknown }).kind === "user"
      )
      return (
        lastUser === undefined ||
        !textOf(lastUser.content as Parameters<typeof textOf>[0]).includes(prompt)
      )
    }

    // Startup sweep: a turn can finish while the app is quitting, and the restored session list
    // may already sit in "idle" — the transition watcher below never sees those. The sweep runs on
    // the first snapshot that actually carries sessions (the list loads after mount); the native
    // side skips a marker it already has, so re-handing a recorded turn is harmless.
    const sweep = (sessions: Record<string, unknown>): void => {
      if (swept || Object.keys(sessions).length === 0) return
      swept = true
      for (const session of Object.values(sessions)) {
        const candidate = session as { state?: string; id: string; items?: unknown[]; cwd: string }
        if (candidate.state !== "idle") continue
        if (!worthRecording(candidate)) continue
        const last = candidate.items?.at(-1) as { id?: string; at?: number } | undefined
        if (!last?.id) continue
        if (last.at !== undefined && last.at <= (watermarks[candidate.id] ?? 0)) continue
        const key = `${candidate.id}:${last.id}`
        recorded.add(key)
        void recordTurnInProjectMemory(candidate as unknown as Session)
          .then(() => remember(candidate.id, last.at))
          .catch(() => {
            // A failed native write must remain retryable on the next store snapshot. Advancing
            // the watermark here would make the turn look durable forever after a transient disk
            // or sync error.
            recorded.delete(key)
          })
      }
    }

    const unsubscribe = client.store.subscribe((state, previous) => {
      sweep(state.sessions as unknown as Record<string, unknown>)
      for (const [id, session] of Object.entries(state.sessions)) {
        const before = previous.sessions[id]
        // Only a turn that actually ended counts: running/requires_action -> idle.
        if (!before || before.state === "idle" || session.state !== "idle") continue
        if (!worthRecording(session)) continue
        const last = session.items.at(-1)
        if (!last || recorded.has(`${id}:${last.id}`)) continue
        if ("at" in last && typeof last.at === "number" && last.at <= (watermarks[id] ?? 0)) continue
        const key = `${id}:${last.id}`
        recorded.add(key)
        void recordTurnInProjectMemory(session)
          .then(() => remember(id, "at" in last ? last.at : undefined))
          .catch(() => {
            recorded.delete(key)
          })
      }
    })
    sweep(client.store.getState().sessions as unknown as Record<string, unknown>)
    return unsubscribe
  }, [])
}
