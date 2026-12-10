import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"
import { SESSION_RENAME_EVENT } from "@/lib/session-list-events"

import { SessionListHostProvider } from "../session-list-host"

const mocks = vi.hoisted(() => ({
  renameSession: vi.fn(async () => {})
}))

vi.mock("@alwith/module-chat/session-list", () => ({
  SessionListProvider: ({ children }: { children: React.ReactNode }) => children
}))

vi.mock("@/lib/client", () => ({
  client: { renameSession: mocks.renameSession }
}))

vi.mock("../project-path-action", () => ({
  ProjectPathAction: () => null
}))

await initI18n("en")

test("the session action channel opens a stable rename dialog and renames that session", async () => {
  render(
    <SessionListHostProvider>
      <div />
    </SessionListHostProvider>
  )

  act(() => {
    window.dispatchEvent(
      new CustomEvent(SESSION_RENAME_EVENT, {
        detail: { sessionId: "session-1", title: "Original title" }
      })
    )
  })

  const input = await screen.findByRole("textbox", { name: "Rename" })
  fireEvent.change(input, { target: { value: "Renamed from dialog" } })
  fireEvent.click(screen.getByRole("button", { name: "Rename" }))

  await waitFor(() => expect(mocks.renameSession).toHaveBeenCalledWith("session-1", "Renamed from dialog"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})
