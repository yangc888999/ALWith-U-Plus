/**
 * Runtime feature switches for the cross-vendor work.
 *
 * Deliberately local and boring: these are user-visible rollback switches, not a remote flag
 * service. `crossVendorSwitch` is the emergency brake for the whole route; the narrower switches
 * let P2/P3 ship independently. Every flag defaults on so the feature the user asked for is real
 * on a fresh install, and the settings card can turn any piece off without a restart.
 */
export const FEATURE_FLAG_KEY = "alwith:feature-flags"

export type FeatureFlag =
  | "crossVendorSwitch"
  | "crossVendorContext"
  | "parallelCandidates"
  | "observability"
  | "repairAudit"

export type FeatureFlags = Record<FeatureFlag, boolean>

const DEFAULTS: FeatureFlags = {
  crossVendorSwitch: true,
  crossVendorContext: true,
  parallelCandidates: true,
  observability: true,
  repairAudit: true
}

const listeners = new Set<() => void>()
let cache: FeatureFlags | null = null

function read(): FeatureFlags {
  if (cache !== null) return cache
  try {
    const raw = localStorage.getItem(FEATURE_FLAG_KEY)
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return (cache = { ...DEFAULTS })
    const entry = parsed as Record<string, unknown>
    cache = {
      crossVendorSwitch: entry.crossVendorSwitch !== false,
      crossVendorContext: entry.crossVendorContext !== false,
      parallelCandidates: entry.parallelCandidates !== false,
      observability: entry.observability !== false,
      repairAudit: entry.repairAudit !== false
    }
  } catch {
    // Storage can be unavailable in a private webview. Defaults are the useful behavior.
    cache = { ...DEFAULTS }
  }
  return cache
}

export function featureFlags(): FeatureFlags {
  return read()
}

export function featureEnabled(flag: FeatureFlag): boolean {
  return read()[flag]
}

export function setFeatureFlag(flag: FeatureFlag, value: boolean): void {
  const next = { ...read(), [flag]: value }
  cache = next
  try {
    localStorage.setItem(FEATURE_FLAG_KEY, JSON.stringify(next))
  } catch {
    // Keep the in-memory value for this launch.
  }
  for (const listener of listeners) listener()
}

export function subscribeFeatureFlags(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Test-only reset; production code never needs to forget the user's choices. */
export function resetFeatureFlagsForTest(): void {
  cache = null
  listeners.clear()
}
