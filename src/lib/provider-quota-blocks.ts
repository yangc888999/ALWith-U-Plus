import { isEnterpriseModel } from "@/features/auth/enterprise-providers"

import { modelVendorId } from "./model-identity"

const STORAGE_KEY = "alwith.providerQuotaBlocks.v1"
const BLOCK_MS = 15 * 60_000

type Blocks = Record<string, number>
let cached: { at: number; blocks: Blocks } | null = null

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function read(): Blocks {
  if (cached !== null && Date.now() - cached.at < 1_000) return cached.blocks
  const raw = storage()?.getItem(STORAGE_KEY)
  if (raw === null || raw === undefined) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    const now = Date.now()
    const blocks = Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).flatMap(([provider, until]) =>
        typeof until === "number" && until > now ? [[provider, until]] : []
      )
    )
    cached = { at: Date.now(), blocks }
    return blocks
  } catch {
    return {}
  }
}

/** A 429/usage-limit refusal is provider-wide; another model on the same key will fail too. */
export function isProviderQuotaError(message: string): boolean {
  // OpenRouter's free endpoints share an upstream pool. A 429 from that pool names one model, and
  // blocking the whole provider would gray out paid models and the other free endpoints that still
  // answer. The same applies to its request-count window. Let the model picker stay usable.
  if (/(?:upstream_provider_shared_pool|temporarily rate-limited upstream|free-models-per-day)/i.test(message))
    return false
  return /(?:\b429\b|too many requests|exceeded retry limit|usage limit|quota exceeded|insufficient_quota|no available channel|channel not available|额度已用尽|额度不足|余额不足|请求太频繁)/i.test(
    message
  )
}

export function providerQuotaBlocked(model: string): boolean {
  return !isEnterpriseModel(model) && read()[modelVendorId(model)] !== undefined
}

export function markProviderQuotaBlocked(model: string, now = Date.now()): string | null {
  if (isEnterpriseModel(model)) return null
  const provider = modelVendorId(model)
  if (provider === "native") return null
  const blocks = read()
  blocks[provider] = now + BLOCK_MS
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(blocks))
    cached = { at: Date.now(), blocks }
  } catch {
    // A full/blocked storage must not break the turn; the picker still updates on next read.
  }
  return provider
}

export function clearProviderQuotaBlock(provider: string): void {
  const blocks = read()
  delete blocks[provider]
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(blocks))
    cached = { at: Date.now(), blocks }
  } catch {
    // best effort
  }
}
