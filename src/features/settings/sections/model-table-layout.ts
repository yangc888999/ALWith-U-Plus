/**
 * Shared model-table tracks. Keep the six columns in this exact order everywhere:
 * reorder/selection, name, Effort, acceleration, enabled, delete. The model ID stays in the
 * expanded configuration. A scroll container owns the responsive fallback, so the table can
 * scroll instead of wrapping a model ID out of its own column.
 */
export const MODEL_TABLE_GRID =
  "grid grid-cols-[1.25rem_minmax(14rem,1fr)_7rem_3rem_3.25rem_2.5rem] items-center gap-x-3"

export const MODEL_TABLE_MIN_WIDTH = "min-w-[38rem]"
