import { modelDisplayId } from "@/lib/model-identity"
import { modelShortLabel, modelTriggerLabel } from "@/lib/model-options"

/**
 * Codex puts the chosen effort inside the model id it records on each turn
 * (`gpt-6.2-sol[high]`). The bracket suffix is routing metadata, not part of the model name;
 * rendering it verbatim produced the long `gpt-6.2-sol[high]` badge under answers.
 */
const MODEL_ID_WITH_EFFORT = /^([^[]+?)(?:\[([^\]]+)\])?$/

export function splitModelEffort(raw: string): { modelId: string; effort: string | null } {
  const value = raw.trim()
  const match = MODEL_ID_WITH_EFFORT.exec(value)
  if (match === null) return { modelId: value, effort: null }
  return {
    modelId: (match[1] ?? value).trim(),
    effort: match[2]?.trim() || null
  }
}

/**
 * Friendly label for the per-answer model badge. It follows the same compact-name contract as the
 * composer trigger, so the same model never reads as `6.2 Sol` in one place and
 * `gpt-6.2-sol[high]` in another.
 */
export function modelBadgeLabel(raw: string, lookup: (id: string) => string | null = () => null): string {
  const { modelId } = splitModelEffort(raw)
  const label = lookup(modelId) ?? modelDisplayId(modelId)
  return modelTriggerLabel({ label, shortLabel: modelShortLabel(modelId, label) })
}
