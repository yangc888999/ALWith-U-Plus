import { beginProjectMemoryCompression, snapshotProjectMemory } from "./project-memory"

/**
 * "整理历史记录": archive `memory.md` into `history.md`, then compact the conversation.
 *
 * The archive owns the file only while it copies: `snapshotProjectMemory` is the same routine the
 * memory compression uses, so the first run copies `memory.md` and later runs append only the turn
 * blocks that `history.md` does not already contain, verbatim. A failed archive aborts the
 * compaction — compacting first would destroy the only copy of the pre-compaction text.
 */
export async function tidyHistory(
  root: string | null | undefined,
  compact: () => Promise<void>
): Promise<void> {
  if (root) {
    const release = await beginProjectMemoryCompression(root)
    try {
      await snapshotProjectMemory(root)
    } finally {
      release()
    }
  }
  await compact()
}