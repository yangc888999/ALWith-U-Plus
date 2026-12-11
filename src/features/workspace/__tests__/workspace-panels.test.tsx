import { cleanup, fireEvent, render } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, test, vi } from "vitest"

import { CanvasContext } from "@/features/layout/lib/canvas-context"
import { initI18n } from "@/lib/i18n"

import { PreviewSurface } from "../preview-surface"
import { WorkspacePanels } from "../workspace-panels"

await initI18n("en")
afterEach(() => {
  cleanup()
  localStorage.clear()
})

test("a closed preview lets the conversation fill the live column", () => {
  const view = render(
    <CanvasContext.Provider
      value={{
        viewportWidth: 1256,
        budget: 1000,
        selected: 1,
        split: false,
        moving: false,
        setWorkspace: vi.fn(),
        navigate: vi.fn(),
        setDividerDragging: vi.fn()
      }}
    >
      <WorkspacePanels
        visible={false}
        maximized={false}
        onVisibleChange={vi.fn()}
        onMaximizedChange={vi.fn()}
        chat={<div>Chat</div>}
        preview={<div>Preview</div>}
      />
    </CanvasContext.Provider>
  )
  // A numeric budget would hold the old pixel width while the window grows. `100%` follows the
  // live content column, so only the conversation changes width during a resize.
  expect(view.container.querySelector(".file-workspace-slide")).toHaveStyle({
    width: "100%"
  })
})

test("dragging past the minimum keeps the conversation visible", () => {
  const onVisibleChange = vi.fn()
  const setWorkspace = vi.fn()
  const view = render(
    <CanvasContext.Provider
      value={{
        viewportWidth: 1256,
        budget: 1000,
        selected: 1,
        split: false,
        moving: false,
        setWorkspace,
        navigate: vi.fn(),
        setDividerDragging: vi.fn()
      }}
    >
      <WorkspacePanels
        visible
        maximized={false}
        onVisibleChange={onVisibleChange}
        onMaximizedChange={vi.fn()}
        chat={<textarea defaultValue="Retained draft" />}
        preview={<div>Preview</div>}
      />
    </CanvasContext.Provider>
  )
  const divider = view.getByRole("separator")
  divider.setPointerCapture = vi.fn()
  fireEvent.pointerDown(divider, { button: 0, clientX: 500, pointerId: 1 })
  fireEvent.pointerMove(divider, { clientX: 650, pointerId: 1 })
  expect(setWorkspace).toHaveBeenLastCalledWith({
    chat: 470,
    preview: 530,
    visible: true,
    maximized: false
  })
  expect(onVisibleChange).not.toHaveBeenCalledWith(false)
  expect(view.getByRole("textbox")).toHaveValue("Retained draft")
  fireEvent.pointerMove(divider, { clientX: 550, pointerId: 1 })
  expect(setWorkspace).toHaveBeenLastCalledWith({
    chat: 370,
    preview: 630,
    visible: true,
    maximized: false
  })
  fireEvent.pointerUp(divider, { pointerId: 1 })
  // The preview can grow only until the conversation reaches its minimum width.
  for (let index = 0; index < 6; index++) fireEvent.keyDown(divider, { key: "ArrowLeft" })
  expect(setWorkspace).toHaveBeenLastCalledWith({
    chat: 320,
    preview: 680,
    visible: true,
    maximized: false
  })
  // A reverse resize reduces the preview one step while keeping chat above its floor.
  fireEvent.keyDown(divider, { key: "ArrowRight" })
  expect(setWorkspace).toHaveBeenLastCalledWith({
    chat: 340,
    preview: 660,
    visible: true,
    maximized: false
  })
})

test("navigation changes preserve a readable chat minimum", () => {
  const setWorkspace = vi.fn()
  const renderPanels = (budget: number) => (
    <CanvasContext.Provider
      value={{
        viewportWidth: 1256,
        budget,
        selected: 1,
        split: true,
        moving: false,
        setWorkspace,
        navigate: vi.fn(),
        setDividerDragging: vi.fn()
      }}
    >
      <WorkspacePanels
        visible
        maximized={false}
        onVisibleChange={vi.fn()}
        onMaximizedChange={vi.fn()}
        chat={<div>Chat</div>}
        preview={<div>Preview</div>}
      />
    </CanvasContext.Provider>
  )
  const view = render(renderPanels(1000))
  const divider = view.getByRole("separator")
  fireEvent.keyDown(divider, { key: "ArrowLeft" })
  expect(setWorkspace).toHaveBeenLastCalledWith({
    chat: 320,
    preview: 680,
    visible: true,
    maximized: false
  })
  view.rerender(renderPanels(1256))
  expect(setWorkspace).toHaveBeenLastCalledWith({
    chat: 320,
    preview: 936,
    visible: true,
    maximized: false
  })
  fireEvent.keyDown(divider, { key: "ArrowRight" })
  expect(setWorkspace).toHaveBeenLastCalledWith({
    chat: 340,
    preview: 916,
    visible: true,
    maximized: false
  })
})

test("dragging never hides the conversation or loses its draft", () => {
  function Fixture() {
    const [maximized, setMaximized] = useState(false)
    return (
      <CanvasContext.Provider
        value={{
          viewportWidth: 1256,
          budget: 1000,
          selected: 1,
          split: false,
          moving: false,
          setWorkspace: vi.fn(),
          navigate: vi.fn(),
          setDividerDragging: vi.fn()
        }}
      >
        <WorkspacePanels
          visible
          maximized={maximized}
          onVisibleChange={vi.fn()}
          onMaximizedChange={setMaximized}
          chat={<textarea defaultValue="Preserved draft" />}
          preview={<div>Preview</div>}
        />
      </CanvasContext.Provider>
    )
  }
  const view = render(<Fixture />)
  const divider = view.getByRole("separator")
  divider.setPointerCapture = vi.fn()
  fireEvent.pointerDown(divider, { button: 0, clientX: 500, pointerId: 1 })
  fireEvent.pointerMove(divider, { clientX: 250, pointerId: 1 })
  expect(view.getByRole("textbox")).toHaveValue("Preserved draft")
  expect(view.container.querySelector(".file-workspace-slide")).toHaveStyle({
    width: "320px"
  })
  expect(view.container.querySelector(".file-workspace-preview-slide")).toHaveStyle({ width: "680px" })
  fireEvent.pointerMove(divider, { clientX: 500, pointerId: 1 })
  expect(view.getByRole("textbox")).toHaveValue("Preserved draft")
  expect(view.container.querySelector(".file-workspace-slide")).not.toHaveStyle({ width: "0px" })
  fireEvent.pointerUp(divider, { pointerId: 1 })
})

test.each([-250, -150])("preview resizing %ipx keeps chat available", (delta) => {
  const setWorkspace = vi.fn()
  const navigate = vi.fn()
  function Fixture() {
    const [maximized, setMaximized] = useState(false)
    return (
      <CanvasContext.Provider
        value={{
          viewportWidth: 1256,
          budget: 1000,
          selected: 1,
          split: false,
          moving: false,
          setWorkspace,
          navigate,
          setDividerDragging: vi.fn()
        }}
      >
        <WorkspacePanels
          visible
          maximized={maximized}
          onVisibleChange={vi.fn()}
          onMaximizedChange={setMaximized}
          chat={<textarea defaultValue="Preserved draft" />}
          preview={
            <PreviewSurface
              tree={null}
              treeVisible={false}
              onTreeVisibleChange={vi.fn()}
              editor={({ trailing }) => (
                <div>
                  {trailing}
                  <input aria-label="Editor" defaultValue="Preserved edit" />
                </div>
              )}
            />
          }
        />
      </CanvasContext.Provider>
    )
  }
  const view = render(<Fixture />)
  const divider = view.getByRole("separator")
  divider.setPointerCapture = vi.fn()
  fireEvent.pointerDown(divider, { button: 0, clientX: 500, pointerId: 1 })
  fireEvent.pointerMove(divider, { clientX: 500 + delta, pointerId: 1 })
  // Real pointer streams continue after crossing the threshold.
  fireEvent.pointerMove(divider, {
    clientX: 500 + delta + Math.sign(delta),
    pointerId: 1
  })
  fireEvent.pointerUp(divider, { pointerId: 1 })
  expect(setWorkspace).toHaveBeenLastCalledWith({
    chat: 320,
    preview: 680,
    visible: true,
    maximized: false
  })
  expect(view.container.querySelector("textarea")).toHaveValue("Preserved draft")
  expect(view.getByRole("textbox", { name: "Editor" })).toHaveValue("Preserved edit")
  expect(navigate).toHaveBeenLastCalledWith("chat")
})
