import { fireEvent, render } from "@testing-library/react"
import { afterEach, expect, test } from "vitest"

import { getActivePreview, setActivePreview } from "@/lib/active-preview"

import { ActivePreviewChip } from "../active-preview-chip"

const document = { path: "/tmp/report.md", title: "report.md", root: "/tmp", sessionId: "report" }

afterEach(() => setActivePreview(null))

test("clicking the X clears the reference", () => {
  setActivePreview(document)
  const view = render(<ActivePreviewChip sessionId="report" />)
  // The chip renders one button: the clear affordance.
  fireEvent.click(view.getByRole("button"))
  expect(getActivePreview()).toBeNull()
})

test("double-clicking the chip clears the reference", () => {
  setActivePreview(document)
  const view = render(<ActivePreviewChip sessionId="report" />)
  fireEvent.doubleClick(view.getByRole("button").parentElement as HTMLElement)
  expect(getActivePreview()).toBeNull()
})

test("renders nothing without an active document", () => {
  const view = render(<ActivePreviewChip sessionId="report" />)
  expect(view.container.innerHTML).toBe("")
})

test("a different conversation never shows the active file reference", () => {
  setActivePreview(document)
  const view = render(<ActivePreviewChip sessionId="other" />)
  expect(view.container.innerHTML).toBe("")
})
