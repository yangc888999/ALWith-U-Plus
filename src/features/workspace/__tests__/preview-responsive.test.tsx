import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"

import { saveWorkspaceLayout } from "../layout-preferences"
import { PreviewSurface } from "../preview-surface"

const callbacks = vi.hoisted(() => ({
  visible: null as null | ((index: number, visible: boolean) => void),
  drag: null as null | ((sizes: number[]) => void)
}))
vi.mock("allotment", async () => {
  const { forwardRef, useImperativeHandle } = await import("react")
  const Root = forwardRef(
    (
      {
        children,
        onVisibleChange,
        onDragEnd
      }: {
        children: ReactNode
        onVisibleChange: typeof callbacks.visible
        onDragEnd: typeof callbacks.drag
      },
      ref
    ) => {
      useImperativeHandle(ref, () => ({ resize: () => {} }))
      callbacks.visible = onVisibleChange
      callbacks.drag = onDragEnd
      return <div>{children}</div>
    }
  )
  return {
    Allotment: Object.assign(Root, {
      Pane: ({ children, visible = true }: { children: ReactNode; visible?: boolean }) =>
        visible ? <div>{children}</div> : null
    }),
    LayoutPriority: { High: 2 }
  }
})
vi.mock("../use-workspace-layout", () => ({ useWorkspaceLayout: () => ({ treeRatio: 0.12, previewRatio: 0.3 }) }))
vi.mock("../layout-preferences", async (original) => ({
  ...(await original<typeof import("../layout-preferences")>()),
  saveWorkspaceLayout: vi.fn()
}))
await initI18n("en")

let width = 420
let resize: () => void = () => {}
beforeEach(() => {
  width = 420
  vi.mocked(saveWorkspaceLayout).mockClear()
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("file-workspace-preview-surface") ? width : 0
  })
  vi.stubGlobal(
    "ResizeObserver",
    class {
    private callback: () => void
    constructor(callback: () => void) { this.callback = callback }
      observe(node: HTMLElement) {
        if (node.classList.contains("file-workspace-preview-surface")) resize = this.callback
      }
      disconnect() {}
      unobserve() {}
    }
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function surface(onTreeVisibleChange = vi.fn()) {
  return (
    <PreviewSurface
      treeVisible
      onTreeVisibleChange={onTreeVisibleChange}
      tree={<button>notes.md</button>}
      editor={({ trailing }) => (
        <div>
          {trailing}
          <textarea aria-label="Document" defaultValue="Keep this edit" />
        </div>
      )}
    />
  )
}

test("a narrow preview gives the editor its width and opens files in a drawer", async () => {
  const visible = vi.fn()
  const view = render(surface(visible))
  expect(view.container.querySelector("[data-tree-mode]")).toHaveAttribute("data-tree-mode", "drawer")
  expect(screen.queryByRole("button", { name: "notes.md" })).toBeNull()
  expect(screen.getByTestId("tree-toggle")).toHaveAttribute("aria-expanded", "false")
  fireEvent.click(screen.getByTestId("tree-toggle"))
  expect(await screen.findByRole("dialog", { name: "Files" })).toBeVisible()
  expect(screen.getByRole("button", { name: "notes.md" })).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.getByRole("textbox", { name: "Document" })).toHaveValue("Keep this edit")
  expect(visible).not.toHaveBeenCalled()
})

test("automatic reflow does not persist a collapsed tree or overwrite saved layout ratios", () => {
  const visible = vi.fn()
  const view = render(surface(visible))
  act(() => {
    callbacks.visible?.(1, false)
    callbacks.drag?.([180, 240])
  })
  expect(visible).not.toHaveBeenCalled()
  expect(saveWorkspaceLayout).not.toHaveBeenCalled()
  act(() => {
    width = 900
    resize()
  })
  expect(view.container.querySelector("[data-tree-mode]")).toHaveAttribute("data-tree-mode", "docked")
  expect(screen.getByRole("button", { name: "notes.md" })).toBeVisible()
  expect(screen.getByRole("textbox", { name: "Document" })).toHaveValue("Keep this edit")
  expect(saveWorkspaceLayout).not.toHaveBeenCalled()
})
