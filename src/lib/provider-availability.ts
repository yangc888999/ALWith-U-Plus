// Which configured models the provider's latest catalog no longer lists.
//
// The daily free-model watch can only flag models it has seen before, so a model that was already
// retired before this install (or before the watch was added) would otherwise stay in the list
// forever. `更新模型列表` compares the fetched catalog with the saved rows and records the gap here.
// This is deliberately separate from the saved provider config: a partial or temporary catalog
// response must never delete a model the user configured, it only marks it as missing.
const KEY_PREFIX = "alwith:provider-unavailable/"
const listeners = new Set<() => void>()
const NO_IDS: readonly string[] = Object.freeze([])
const memo = new Map<string, { signature: string; ids: readonly string[] }>()

const keyOf = (providerId: string): string => `${KEY_PREFIX}${providerId}`

function read(providerId: string): readonly string[] {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(keyOf(providerId))
  } catch {
    return NO_IDS
  }
  const signature = raw ?? "\u0000"
  const hit = memo.get(providerId)
  if (hit !== undefined && hit.signature === signature) return hit.ids
  let ids: readonly string[] = NO_IDS
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.every((id) => typeof id === "string")) ids = Object.freeze([...new Set(parsed)])
    } catch {
      /* A corrupt marker is the same as no marker. */
    }
  }
  memo.set(providerId, { signature, ids })
  return ids
}

function publish(): void {
  for (const listener of listeners) listener()
}

/** Ids saved for this provider that the latest catalog fetch did not return. */
export function getUnavailableModels(providerId: string): readonly string[] {
  return read(providerId)
}

/** Replace the marker with the latest comparison; passing an empty list clears it. */
export function markUnavailableModels(providerId: string, ids: readonly string[]): void {
  const next = [...new Set(ids.filter((id) => id.trim() !== ""))].sort()
  try {
    if (next.length === 0) localStorage.removeItem(keyOf(providerId))
    else localStorage.setItem(keyOf(providerId), JSON.stringify(next))
  } catch {
    return
  }
  publish()
}

export function subscribeUnavailableModels(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key.startsWith(KEY_PREFIX)) listener()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}
