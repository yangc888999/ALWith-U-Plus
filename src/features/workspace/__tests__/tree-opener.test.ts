import { describe, expect, test, vi } from "vitest"

import type { EditorController, EditorDocument, EditorSnapshot } from "@alwith/module-editor"

import { createTreeOpener } from "../tree-opener"

function document(id: string, path: string): EditorDocument {
  return {
    id,
    path,
    name: path.split("/").at(-1) ?? path,
    kind: "text",
    text: "",
    savedText: "",
    encoding: "utf8",
    bom: false,
    eol: "lf",
    dirty: false,
    saving: false,
    pinned: false,
    loading: false,
    loadError: null,
    contentRevision: 0
  } as unknown as EditorDocument
}

function fakeEditor() {
  const first = document("first", "/work/first.md")
  const second = document("second", "/work/second.md")
  let snapshot: EditorSnapshot = { documents: [first], activeId: first.id }
  const listeners = new Set<() => void>()
  const publish = (next: EditorSnapshot): void => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const editor = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    open: vi.fn(async (path: string) => {
      const existing = snapshot.documents.find((entry) => entry.path === path)
      if (existing) return existing
      publish({ documents: [...snapshot.documents, second], activeId: snapshot.activeId })
      return second
    }),
    activate: vi.fn((id: string) => publish({ ...snapshot, activeId: id })),
    pin: vi.fn(),
    requestClose: vi.fn().mockResolvedValue(true),
    reorder: vi.fn()
  } as unknown as EditorController
  return { editor, first, second }
}

describe("tree opener", () => {
  test("brings an already-open document to the front", async () => {
    const { editor, second } = fakeEditor()
    const opener = createTreeOpener(editor)
    await opener.open("/work/second.md")
    expect(editor.open).toHaveBeenCalledWith("/work/second.md")
    expect(editor.activate).toHaveBeenCalledWith(second.id)
    expect(editor.getSnapshot().activeId).toBe(second.id)
  })

  test("a dirty edited document stays open and does not block another file", async () => {
    const { editor, first, second } = fakeEditor()
    first.dirty = true
    first.pinned = true
    const opener = createTreeOpener(editor)
    await opener.open("/work/second.md")
    expect(editor.getSnapshot().activeId).toBe(second.id)
    expect(editor.requestClose).not.toHaveBeenCalledWith(first.id)
  })
})

describe("tree opener races", () => {
  test("a slow prepare cannot activate an older file after a newer selection", async () => {
    const { editor, second } = fakeEditor()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const prepare = vi.fn(async (path: string) => {
      if (path === "/work/first.md") await gate
      return path
    })
    const opener = createTreeOpener(editor, prepare)
    const first = opener.open("/work/first.md")
    const latest = opener.open("/work/second.md")
    release()
    await Promise.all([first, latest])
    expect(editor.getSnapshot().activeId).toBe(second.id)
    expect(editor.activate).toHaveBeenCalledWith(second.id)
  })

  test("a stalled preparation is bounded and cannot block the next click forever", async () => {
    vi.useFakeTimers()
    try {
      const { editor, second } = fakeEditor()
      const prepare = vi.fn((path: string) =>
        path === "/work/first.md" ? new Promise<string>(() => {}) : Promise.resolve(path)
      )
      const opener = createTreeOpener(editor, prepare)
      const first = opener.open("/work/first.md")
      const firstFailure = first.catch((error: unknown) => error)
      const latest = opener.open("/work/second.md")

      await vi.advanceTimersByTimeAsync(6_000)
      await expect(firstFailure).resolves.toMatchObject({ message: expect.stringContaining("FILE_OPEN_TIMEOUT") })
      await latest
      expect(editor.getSnapshot().activeId).toBe(second.id)
      expect(editor.activate).toHaveBeenCalledWith(second.id)
    } finally {
      vi.useRealTimers()
    }
  })

  test("a stalled editor read does not block the latest click", async () => {
    const { editor, first: firstDocument, second } = fakeEditor()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const originalOpen = editor.open
    editor.open = vi.fn(async (path: string) => {
      if (path === "/work/first.md") {
        await gate
        editor.activate(firstDocument.id)
        return firstDocument
      }
      return originalOpen(path)
    })
    const opener = createTreeOpener(editor)
    const firstOpen = opener.open("/work/first.md")
    const latest = opener.open("/work/second.md")
    await latest
    expect(editor.getSnapshot().activeId).toBe(second.id)
    release()
    await firstOpen
    expect(editor.getSnapshot().activeId).toBe(second.id)
  })
})
