import { fireEvent, render, screen } from "@testing-library/react"
import { beforeAll, expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"

vi.mock("../codex-provider-section", () => ({ CodexAccountPanel: () => <div>ChatGPT account panel</div> }))
vi.mock("../antigravity-plan-card", () => ({
  AntigravityPlanCard: ({ embedded }: { embedded?: boolean }) => (
    <div>Antigravity account panel {String(embedded)}</div>
  )
}))
vi.mock("../claude-provider-card", () => ({ ClaudeProviderCard: () => <div>Claude account panel</div> }))

import { MembershipSection } from "../membership-section"

beforeAll(() => initI18n("en"))

test("membership groups active subscription routes without reviving standalone Gemini", () => {
  render(<MembershipSection />)
  expect(screen.getByText("Membership")).toBeVisible()
  const chatgpt = screen.getByRole("tab", { name: "ChatGPT" })
  const antigravity = screen.getByRole("tab", { name: "Antigravity" })
  expect(chatgpt).toHaveAttribute("aria-selected", "true")
  expect(screen.getByText("ChatGPT account panel")).toBeVisible()

  fireEvent.click(antigravity)
  expect(antigravity).toHaveAttribute("aria-selected", "true")
  expect(screen.getByText("Antigravity account panel true")).toBeVisible()

  expect(screen.queryByRole("tab", { name: "Gemini" })).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole("tab", { name: "Claude" }))
  expect(screen.getByText("Claude account panel")).toBeVisible()
})
