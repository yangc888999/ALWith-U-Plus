/**
 * Local, bounded model-switch / retry ledger.
 *
 * It is deliberately not a telemetry SDK: no network, no identifiers beyond the local session id,
 * and a hard cap so a long-running install cannot grow it without bound. The Usage page uses it
 * for the switch success rate and the retry-cost estimate; clearing it is a user action.
 */
import { modelVendorId } from "@/lib/model-identity"

export const SWITCH_METRICS_KEY = "alwith:switch-metrics-v1"
const MAX_SWITCHES = 500
const MAX_RETRIES = 500

export type SwitchOutcome = "applied" | "parked" | "failed"

export type SwitchMetric = {
  at: number
  sessionId: string
  from: string
  to: string
  fromProvider: string
  toProvider: string
  outcome: SwitchOutcome
  durationMs: number
  error?: string
}

export type RetryMetric = {
  at: number
  sessionId?: string
  model: string
  provider: string
  kind: "retrying" | "stalled"
  attempt: number
  requestId?: string
}

export type SwitchMetrics = { switches: SwitchMetric[]; retries: RetryMetric[] }

const listeners = new Set<() => void>()
let cache: SwitchMetrics | null = null

function read(): SwitchMetrics {
  if (cache !== null) return cache
  try {
    const raw = localStorage.getItem(SWITCH_METRICS_KEY)
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return (cache = { switches: [], retries: [] })
    const entry = parsed as Partial<SwitchMetrics>
    cache = {
      switches: Array.isArray(entry.switches) ? entry.switches.slice(-MAX_SWITCHES) : [],
      retries: Array.isArray(entry.retries) ? entry.retries.slice(-MAX_RETRIES) : []
    }
  } catch {
    cache = { switches: [], retries: [] }
  }
  return cache
}

function write(next: SwitchMetrics): void {
  cache = {
    switches: next.switches.slice(-MAX_SWITCHES),
    retries: next.retries.slice(-MAX_RETRIES)
  }
  try {
    localStorage.setItem(SWITCH_METRICS_KEY, JSON.stringify(cache))
  } catch {
    // In-memory for this launch is still useful.
  }
  for (const listener of listeners) listener()
}

export function switchMetrics(): SwitchMetrics {
  return read()
}

export function recordSwitchMetric(
  event: Omit<SwitchMetric, "fromProvider" | "toProvider" | "at"> & { at?: number }
): void {
  write({
    ...read(),
    switches: [
      ...read().switches,
      {
        ...event,
        at: event.at ?? Date.now(),
        fromProvider: modelVendorId(event.from),
        toProvider: modelVendorId(event.to)
      }
    ]
  })
}

export function recordRetryMetric(event: Omit<RetryMetric, "provider" | "at"> & { at?: number }): void {
  write({
    ...read(),
    retries: [
      ...read().retries,
      { ...event, at: event.at ?? Date.now(), provider: modelVendorId(event.model) }
    ]
  })
}

export function clearSwitchMetrics(): void {
  write({ switches: [], retries: [] })
}

export function subscribeSwitchMetrics(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function resetSwitchMetricsForTest(): void {
  cache = null
  listeners.clear()
}
