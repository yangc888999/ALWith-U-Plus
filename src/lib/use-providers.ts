import { useEffect, useState } from "react"
import { toast } from "sonner"

import { gatewayModelId, listenProviderSnapshots, type ProviderSnapshot } from "./providers"
import { modelFastModeChoiceFor, setModelFastMode } from "./model-fast-mode"

/** Imported profiles say which models support Fast; seed the per-model switch only when the reader
 *  has never made an explicit choice, so a later "off" is not undone by the next snapshot. */
function seedImportedFastModes(snapshot: ProviderSnapshot): void {
  for (const provider of snapshot.customProviders ?? []) {
    for (const apiId of provider.fastModels ?? []) {
      const modelId = gatewayModelId(provider.id, apiId)
      if (modelFastModeChoiceFor(modelId) === null) setModelFastMode(modelId, true)
    }
  }
}

export function useProviders() {
  const [snapshot, setSnapshot] = useState<ProviderSnapshot | null>(null)
  useEffect(() => {
    let active = true
    const stop = listenProviderSnapshots(
      (value) => {
        if (active) {
          seedImportedFastModes(value)
          setSnapshot(value)
        }
      },
      (error) => {
        if (active) toast.error(String(error))
      }
    )
    void stop.catch((error: unknown) => {
      if (active) toast.error(String(error))
    })
    return () => {
      active = false
      void stop.then((fn) => fn()).catch(() => {})
    }
  }, [])
  return snapshot
}
