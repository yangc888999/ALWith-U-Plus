import { commands } from "@/bindings"

const URL = "https://openrouter.ai/api/v1/models"
const KEY = "alwith:openrouter/catalog-v1"

export type OpenRouterModel = {
  id: string
  name?: string
  context_length?: number
  created?: number
  pricing: Record<string, unknown>
  [key: string]: unknown
}

type Fact = { created: number }

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function price(value: unknown): number {
  if (typeof value === "number") return value
  if (typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    return Number(value)
  }
  return NaN
}

export function isOpenRouterFree(model: OpenRouterModel): boolean {
  // Zero token rates do not prove audio/image generation is free. Those are separate outputs
  // and can be billed per asset even when the public catalog shows zero prompt/completion rates.
  if (object(model.architecture) && Array.isArray(model.architecture.output_modalities) &&
      model.architecture.output_modalities.some((modality) => modality !== "text")) return false
  const zero = (value: unknown): boolean => value === 0 ||
    (typeof value === "string" && /^\+?(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?$/i.test(value.trim()))
  return zero(model.pricing.prompt) && zero(model.pricing.completion) && Object.values(model.pricing).every(zero)
}

/** Accept only a complete, unfiltered public catalog; an error page or a partial page is not a withdrawal. */
export function parseOpenRouterCatalog(body: string, today = new Date().toISOString().slice(0, 10)): OpenRouterModel[] {
  const payload: unknown = JSON.parse(body)
  if (!object(payload) || !Array.isArray(payload.data) || !payload.data.length ||
      (payload.total_count !== undefined && payload.total_count !== payload.data.length) ||
      (payload.links !== undefined && (!object(payload.links) || payload.links.next != null))) {
    throw new Error("OpenRouter returned an empty or incomplete model catalog")
  }
  const ids = new Set<string>()
  const rows: OpenRouterModel[] = []
  for (const row of payload.data as unknown[]) {
    if (!object(row) || typeof row.id !== "string" || !row.id.trim() || ids.has(row.id) ||
        !object(row.pricing) || !Number.isFinite(price(row.pricing.prompt)) || !Number.isFinite(price(row.pricing.completion))) {
      throw new Error("OpenRouter returned an invalid model catalog row")
    }
    ids.add(row.id)
    if (typeof row.expiration_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.expiration_date) &&
        row.expiration_date < today) continue
    if (object(row.architecture) && [row.architecture.input_modalities, row.architecture.output_modalities]
      .some((modalities) => Array.isArray(modalities) && !modalities.includes("text"))) continue
    rows.push({
      ...row,
      id: row.id,
      name: typeof row.name === "string" ? row.name : undefined,
      context_length: typeof row.context_length === "number" && row.context_length > 0 ? row.context_length : undefined,
      created: typeof row.created === "number" && row.created > 0 && row.created < 8.64e12 ? row.created : undefined,
      pricing: row.pricing
    })
  }
  if (!rows.length) throw new Error("OpenRouter returned no chat models")
  return rows.sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
}

const listeners = new Set<() => void>()
let cachedRaw: string | null | undefined
let facts: ReadonlyMap<string, Fact> | null = null

/** The last complete comparison, shared across the main and Settings windows. No saved rows are written here. */
export function getOpenRouterCatalogFacts(): ReadonlyMap<string, Fact> | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw !== cachedRaw) {
      cachedRaw = raw
      facts = null
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw)
        if (object(parsed) && Array.isArray(parsed.rows) && parsed.rows.length > 0 && parsed.rows.every((row: unknown) =>
          Array.isArray(row) && typeof row[0] === "string" && object(row[1]) && typeof row[1].created === "number"
        )) {
          facts = new Map(parsed.rows as Array<[string, Fact]>)
        }
      }
    }
  } catch {
    return null
  }
  return facts
}

export function subscribeOpenRouterCatalog(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === KEY || event.key === null) listener()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}

let inFlight: Promise<OpenRouterModel[]> | undefined

export function fetchOpenRouterCatalog(): Promise<OpenRouterModel[]> {
  if (inFlight) return inFlight
  const startedAt = Date.now()
  inFlight = commands.fetchText({ url: URL }).then((body) => {
    const models = parseOpenRouterCatalog(body)
    // An older request in another window must not overwrite fresher evidence.
    let previous: unknown
    try {
      previous = JSON.parse(localStorage.getItem(KEY) ?? "null")
    } catch {
      // A damaged cache must not block a successful manual refresh.
    }
    if (!object(previous) || typeof previous.startedAt !== "number" || previous.startedAt <= startedAt) {
      const rows = models.map((model) => [model.id, { created: model.created ?? 0 }])
      localStorage.setItem(KEY, JSON.stringify({ startedAt, rows }))
      for (const listener of listeners) listener()
    }
    return models
  }).finally(() => {
    inFlight = undefined
  })
  return inFlight
}
