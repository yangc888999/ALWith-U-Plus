import type { EditorController, EditorWorkspaceController } from "@alwith/module-editor"

const PREPARE_TIMEOUT_MS = 6_000

function withTimeout<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), PREPARE_TIMEOUT_MS)
    })
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/** Desktop selectFile policy: one transient preview; double-click and edits pin it. */
export function createTreeOpener(
  editor: EditorController,
  prepare: (path: string) => Promise<string | null> = (path) => Promise.resolve(path),
  tabs?: EditorWorkspaceController
): {
  open: (path: string, pinned?: boolean) => Promise<void>
  dispose: () => void
} {
  let preview: string | null = editor.getSnapshot().documents.find((document) => !document.pinned)?.id ?? null
  let pending: Promise<void> = Promise.resolve()
  let generation = 0
  let disposed = false
  const unsubscribe = editor.subscribe(() => {
    preview = editor.getSnapshot().documents.find((document) => !document.pinned && !document.dirty)?.id ?? null
  })
  return {
    open(path, pinned = false) {
      const request = ++generation
      // Start resolution immediately so a slow first selection cannot keep later clicks waiting
      // before their own file lookup has even begun.
      const prepared = withTimeout(
        prepare(path),
        "FILE_OPEN_TIMEOUT: the selected file did not finish opening in time"
      )
      const open = async (): Promise<void> => {
        const destination = await prepared
        // A later click supersedes this transient open even if the first prepare/read was slower.
        // A pinned request is explicit intent (double-click), so it still has to finish and pin.
        if ((!pinned && request !== generation) || disposed) return
        if (destination === null) return
        path = destination
        const existing = editor.getSnapshot().documents.find((doc) => doc.path === path)
        const previous = tabs?.getSnapshot().tabs.at(-1)?.kind === "new" ? null : preview
        let document: { id: string }
        try {
          document = await editor.open(path)
          // A slow open must not steal the tab from a newer tree selection. A pinned older request
          // still records the pin, but leaves activation to the newer selection.
          if (request !== generation || disposed) {
            if (pinned && !disposed) editor.pin(document.id)
            return
          }
          // `open` may return a document that was already open in a background tab without
          // bringing it forward. A tree click always means "show this file", so activate it
          // explicitly; otherwise the preview keeps the previous tab and the click looks dead.
          editor.activate(document.id)
        } catch (error) {
          // Closing the panel cancels the open in flight and the editor reports it as a failure.
          // Nothing is broken and there is no surface left to tell, so this one is not an error.
          if (disposed) return
          throw error
        }
        if (pinned) {
          editor.pin(document.id)
          if (preview === document.id) preview = null
          return
        }
        if (existing) return
        if (previous !== null && preview === previous) {
          const old = editor.getSnapshot().documents.find((doc) => doc.id === previous)
          if (old && !old.pinned && !old.dirty && !old.saving) {
            tabs?.reorder(document.id, previous)
            await editor.requestClose(previous)
          }
        }
      }
      // Both branches run the next user action; each returned rejection is still reported by the caller.
      pending = pending.then(open, open)
      return pending
    },
    dispose() {
      disposed = true
      unsubscribe()
    }
  }
}
