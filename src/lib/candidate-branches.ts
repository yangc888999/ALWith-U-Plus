/**
 * Legacy ids of hidden parallel-comparison forks.
 *
 * The feature has been removed. Keep only enough state to delete branches left behind by an older
 * build once the engine connects; new code must never write this key.
 */
const CANDIDATE_BRANCHES_KEY = "alwith:candidate-branches-v1"

function read(): string[] {
  try {
    const raw = localStorage.getItem(CANDIDATE_BRANCHES_KEY)
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []
  } catch {
    return []
  }
}

export function loadCandidateIds(): string[] {
  return read()
}

export function clearCandidateIds(): void {
  try {
    localStorage.removeItem(CANDIDATE_BRANCHES_KEY)
  } catch {
    // Cleanup is best effort in storage-restricted webviews.
  }
}
