// The transcript's text menu is bound on the window in the capture phase, so it can see — and
// swallow — right-clicks meant for the app chrome. These two assertions are the contract: the chat
// body keeps the menu, the chrome around it must be left alone for its own component.
import { applyUpdate, createSession } from "@alwith/api"
import { fireEvent, render, screen } from "@testing-library/react"
import { toast } from "sonner"
import { expect, test, vi } from "vitest"

import { ThemeProvider } from "@/components/theme-provider"
import { client } from "@/lib/client"
import { initI18n } from "@/lib/i18n"

import { ChatView } from "../chat-view"
import { navigationSoundStore } from "../codex/navigation-sound-store"

vi.mock("../chat-actions-menu", () => ({ ChatActionsMenu: () => null }))
vi.mock("../composer", () => ({ ChatComposer: () => null }))
vi.mock("../dialogs/chat-search", () => ({ ChatSearch: () => null }))
vi.mock("../dialogs/image-lightbox", () => ({
  ImageLightbox: () => null,
  openImageLightbox: vi.fn(),
  openImageGallery: vi.fn()
}))
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {} }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))

await initI18n("en")
navigationSoundStore.setState({ soundMode: "none" })

function renderChat(withReply = false): HTMLElement {
  let session = applyUpdate(createSession("scope", "/tmp/scope"), {
    sessionUpdate: "user_message",
    messageId: "question",
    content: [{ type: "text", text: "Scoped question" }],
    _meta: { codex: { turnId: "turn" } }
  })
  if (withReply)
    session = applyUpdate(session, {
      sessionUpdate: "agent_message",
      messageId: "answer",
      content: [{ type: "text", text: "The model is answering" }],
      _meta: { codex: { turnId: "turn" } }
    })
  client.store.setState({ connection: "ready" })
  const view = render(
    <ThemeProvider>
      <ChatView session={{ ...session, attached: false }} onNewChat={() => {}} onDeleted={() => {}} />
    </ThemeProvider>
  )
  return view.getByText("Scoped question")
}

test("the transcript keeps its own text menu", () => {
  const message = renderChat()
  // fireEvent returns false when a handler called preventDefault — i.e. the menu took the click.
  expect(fireEvent.contextMenu(message, { button: 2 })).toBe(false)
})

test("right-clicking a waiting user message offers recall", () => {
  const message = renderChat()
  fireEvent.contextMenu(message, { button: 2 })
  fireEvent.click(screen.getByRole("menuitem", { name: "Recall message" }))
  expect(screen.getByRole("dialog", { name: "Recall message" })).toBeInTheDocument()
})

test("the recall dialog can always be dismissed with Cancel", () => {
  const message = renderChat()
  fireEvent.contextMenu(message, { button: 2 })
  fireEvent.click(screen.getByRole("menuitem", { name: "Recall message" }))
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("dialog", { name: "Recall message" })).toBeNull()
})

test("right-clicking a message whose reply started shows the model-busy toast", () => {
  const message = renderChat(true)
  fireEvent.contextMenu(message, { button: 2 })
  fireEvent.click(screen.getByRole("menuitem", { name: "Recall message" }))
  expect(toast.error).toHaveBeenCalledWith("The model is responding; this message can no longer be recalled.")
  expect(screen.queryByRole("dialog", { name: "Recall message" })).toBeNull()
})

test("right-clicks in the app chrome are left to that surface", () => {
  renderChat()
  // The left navigation rail and a session row both live outside the conversation. Opening the
  // transcript menu there is what used to hide the tree's and the sidebar's own menus.
  for (const className of ["leading-navigation", "session-list-content", "alwith-file-tree"]) {
    const surface = document.createElement("div")
    surface.className = className
    surface.textContent = "chrome"
    document.body.append(surface)
    expect(fireEvent.contextMenu(surface, { button: 2 })).toBe(true)
    surface.remove()
  }
})
