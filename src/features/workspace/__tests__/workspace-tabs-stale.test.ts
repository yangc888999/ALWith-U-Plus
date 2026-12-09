import { createEditorWorkspace } from "@alwith/module-editor"
import { expect, test } from "vitest"

test("a tab whose document vanished can still be closed", async () => {
  let documents: Array<{ id: string; path: string; pinned: boolean }> = [{ id: "doc-1", path: "/a.md", pinned: true }]
  const editor = {
    getSnapshot: () => ({ documents, activeId: documents[0]?.id ?? null, selectionRevision: 0 }),
    subscribe: () => () => {},
    activate: () => {},
    pin: () => {},
    requestClose: async () => true
  }
  const tabs = createEditorWorkspace(editor as never, {
    tabs: [{ kind: "file", path: "/a.md" }],
    activeIndex: 0
  })
  const id = tabs.getSnapshot().tabs[0]?.id
  expect(id).toBeDefined()
  // The document disappears while its tab stays behind (stale workspace-session).
  documents = []
  await expect(tabs.requestClose(id!)).resolves.toBe(true)
  expect(tabs.getSnapshot().tabs.some((tab) => tab.id === id)).toBe(false)
  tabs.dispose()
})
