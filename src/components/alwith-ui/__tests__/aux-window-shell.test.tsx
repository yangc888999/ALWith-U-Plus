import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"

import { AuxWindowShell } from "../aux-window-shell"

const viewport = vi.hoisted(() => ({ compact: false }))
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => viewport.compact }))
await initI18n("en")
afterEach(() => {
  cleanup()
  viewport.compact = false
})

test("wide auxiliary windows keep their persistent navigation", () => {
  render(
    <AuxWindowShell sidebar={<button>Account section</button>}>
      <input aria-label="Draft" />
    </AuxWindowShell>
  )
  expect(screen.getByRole("button", { name: "Account section" })).toBeVisible()
  expect(screen.queryByRole("button", { name: "Open page navigation" })).toBeNull()
})

test("narrow windows expose navigation in an accessible drawer without replacing the editor", async () => {
  viewport.compact = true
  const select = vi.fn()
  render(
    <AuxWindowShell sidebar={<button onClick={select}>Account section</button>}>
      <input aria-label="Draft" />
    </AuxWindowShell>
  )
  fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), { target: { value: "Keep this draft" } })
  expect(screen.queryByRole("button", { name: "Account section" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Open page navigation" }))
  expect(await screen.findByRole("dialog", { name: "Page navigation" })).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "Account section" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(select).toHaveBeenCalledOnce()
  expect(screen.getByRole("textbox", { name: "Draft" })).toHaveValue("Keep this draft")
})

test("resizing back to desktop closes the drawer and retains a single navigation tree", async () => {
  viewport.compact = true
  const content = <AuxWindowShell sidebar={<button>Account section</button>}>Content</AuxWindowShell>
  const view = render(content)
  fireEvent.click(screen.getByRole("button", { name: "Open page navigation" }))
  await screen.findByRole("dialog")
  viewport.compact = false
  view.rerender(<AuxWindowShell sidebar={<button>Account section</button>}>Content</AuxWindowShell>)
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(screen.getAllByRole("button", { name: "Account section" })).toHaveLength(1)
})
