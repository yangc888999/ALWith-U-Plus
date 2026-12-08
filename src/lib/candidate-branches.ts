/**
 * The ids of hidden candidate forks.
 *
 * `state.drafts` is in-memory only, while a fork is a real Codex thread. Persisting the ids keeps
 * an interrupted comparison from surfacing as ordinary sidebar rows after a restart; the next
 * promotion/discard removes the marker. This is a UI visibility ledger, not conversation state.
 */
export const CANDIDATE_BRANCHES_KEY = "alwith:candidate-branches-v1"

function read(): string[] {
  try {
    const raw = localStorage.getItem(CANDIDATE_BRANCHES_KEY)
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []
  } catch {
    return []
  }
}

function write(ids: string[]): void {
  try {
    localStorage.setItem(CANDIDATE_BRANCHES_KEY, JSON.stringify([...new Set(ids)]))
  } catch {
    // Visibility is best effort; the in-memory set still hides the fork for this launch.
  }
}

export function loadCandidateIds(): string[] {
  return read()
}

export function rememberCandidateId(id: string): void {
  write([...read(), id])
}

export function forgetCandidateId(id: string): void {
  write(read().filter((entry) => entry !== id))
}

export function clearCandidateIds(): void {
  write([])
}
