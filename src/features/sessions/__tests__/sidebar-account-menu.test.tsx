import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"

import { SidebarAccountMenu } from "../sidebar-account-menu"

vi.mock("@alwith/module-chat/session-list", () => ({
  useSidebarOverlay: () => {}
}))

vi.mock("@/features/profile/use-display-profile", () => ({
  useDisplayProfile: () => ({
    displayName: "Leo",
    email: "leo@example.com",
    initials: "L",
    avatarUrl: null
  })
}))

vi.mock("@/features/auth/store", () => ({
  logoutPlatform: vi.fn(async () => {})
}))

await initI18n("en")

afterEach(cleanup)

test("the account menu keeps profile, settings and sign out without a language submenu", async () => {
  render(<SidebarAccountMenu onOpenSettings={() => {}} />)

  fireEvent.click(screen.getByRole("button", { name: "Leo" }))
  expect(await screen.findByRole("menuitem", { name: "Edit profile" })).toBeInTheDocument()
  expect(screen.getByRole("menuitem", { name: /Settings/ })).toBeInTheDocument()
  expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument()
  expect(screen.queryByRole("menuitem", { name: "Language" })).toBeNull()
})
