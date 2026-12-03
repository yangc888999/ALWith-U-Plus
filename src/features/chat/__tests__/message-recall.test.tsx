import { applyUpdate, createSession } from "@alwith/api"
import { drafts } from "@alwith/module-chat/conversation"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { toast } from "sonner"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { client } from "@/lib/client"
import { initI18n } from "@/lib/i18n"

import { MessageRecall } from "../message-recall"

vi.mock("@/lib/client", async () => {
  const { createStore } = await import("zustand/vanilla")
  return { client: { store: createStore(() => ({ sessions: {}, connection: "ready" })), retractMessage: vi.fn() } }
})
vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
await initI18n("en")

function Harness({ messageId = "message", onBusyChange = vi.fn() }: { messageId?: string | null; onBusyChange?: (busy: boolean) => void }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open recall</button>
      <MessageRecall
        sessionId="recall"
        messageId={messageId}
        open={open}
        onOpenChange={setOpen}
        onBusyChange={onBusyChange}
      />
    </>
  )
}

beforeEach(() => {
  const session = applyUpdate(createSession("recall", "/tmp"), {
    sessionUpdate: "user_message",
    messageId: "message",
    content: [
      { type: "text", text: "Original request" },
      { type: "image", data: "aGVsbG8=", mimeType: "image/png" }
    ],
    _meta: { codex: { turnId: "turn" } }
  })
  client.store.setState({ sessions: { recall: { ...session, attached: true } }, connection: "ready" })
  vi.mocked(client.retractMessage).mockReset().mockResolvedValue({ replayed: true })
  vi.mocked(toast.error).mockClear()
  vi.mocked(toast.info).mockClear()
  vi.mocked(toast.success).mockClear()
  vi.mocked(toast.warning).mockClear()
})
afterEach(() => {
  cleanup()
  drafts.clear()
})

test("requires confirmation, then restores text and attachments", async () => {
  const busy = vi.fn()
  render(<Harness onBusyChange={busy} />)
  expect(client.retractMessage).not.toHaveBeenCalled()
  expect(screen.getByText(/Existing file changes/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "Recall and edit" }))
  await waitFor(() => expect(drafts.get("recall")?.text).toBe("Original request"))
  expect(drafts.get("recall")?.attachments).toHaveLength(1)
  expect(client.retractMessage).toHaveBeenCalledExactlyOnceWith("recall", "turn", "message")
  expect(busy.mock.calls).toEqual([[true], [false]])
})

test("cancel and existing drafts never invoke the destructive operation", async () => {
  render(<Harness onBusyChange={() => {}} />)
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(client.retractMessage).not.toHaveBeenCalled()
  drafts.set("recall", { text: "Unsent", attachments: [], mentions: [], modelId: null })
  fireEvent.click(screen.getByRole("button", { name: "Open recall" }))
  fireEvent.click(screen.getByRole("button", { name: "Recall and edit" }))
  expect(toast.error).toHaveBeenCalledWith("Save or clear the current draft before recalling a message.")
  expect(client.retractMessage).not.toHaveBeenCalled()
  expect(drafts.get("recall")?.text).toBe("Unsent")
})

test("a rejected recall does not manufacture a restored draft", async () => {
  vi.mocked(client.retractMessage).mockRejectedValue(new Error("backend refused"))
  render(<Harness onBusyChange={() => {}} />)
  fireEvent.click(screen.getByRole("button", { name: "Recall and edit" }))
  await waitFor(() => expect(toast.error).toHaveBeenCalled())
  expect(drafts.has("recall")).toBe(false)
  expect(client.store.getState().sessions.recall?.items).toHaveLength(1)
})

test("a confirmed recall still restores its draft when refresh fails", async () => {
  vi.mocked(client.retractMessage).mockResolvedValue({ replayed: false })
  render(<Harness onBusyChange={() => {}} />)
  fireEvent.click(screen.getByRole("button", { name: "Recall and edit" }))
  await waitFor(() => expect(drafts.get("recall")?.text).toBe("Original request"))
  expect(toast.warning).toHaveBeenCalled()
})

test("a reply that already started refuses recall with the model-busy toast", async () => {
  const session = client.store.getState().sessions.recall!
  client.store.setState({
    sessions: {
      recall: {
        ...session,
        items: [
          ...session.items,
          {
            id: "reply",
            at: 1,
            replayed: false,
            _meta: { codex: { turnId: "turn" } },
            kind: "assistant",
            content: [{ type: "text", text: "Working on it" }],
            echo: null
          }
        ]
      }
    }
  })
  render(<Harness onBusyChange={() => {}} />)
  fireEvent.click(screen.getByRole("button", { name: "Recall and edit" }))
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("The model is responding; this message can no longer be recalled.")
  )
  expect(client.retractMessage).not.toHaveBeenCalled()
})

test("waits for a restoring message and recalls it once the turn receipt arrives", async () => {
  const session = client.store.getState().sessions.recall!
  client.store.setState({ sessions: { recall: { ...session, restoring: true } } })
  render(<Harness onBusyChange={() => {}} />)
  fireEvent.click(screen.getByRole("button", { name: "Recall and edit" }))
  await waitFor(() => expect(toast.info).toHaveBeenCalledWith("The message is syncing; waiting for the confirmation needed to recall it…"))
  expect(client.retractMessage).not.toHaveBeenCalled()
  client.store.setState({ sessions: { recall: { ...session, restoring: false } } })
  await waitFor(() => expect(client.retractMessage).toHaveBeenCalledExactlyOnceWith("recall", "turn", "message"))
})

test("a late recall after leaving the chat restores only its original session", async () => {
  let complete!: (value: { replayed: boolean }) => void
  vi.mocked(client.retractMessage).mockReturnValue(
    new Promise((resolve) => {
      complete = resolve
    })
  )
  const view = render(<Harness onBusyChange={() => {}} />)
  fireEvent.click(screen.getByRole("button", { name: "Recall and edit" }))
  fireEvent.click(screen.getByRole("button", { name: "Recall and edit" }))
  expect(client.retractMessage).toHaveBeenCalledTimes(1)
  view.unmount()
  drafts.set("other", { text: "Keep this other draft", attachments: [], mentions: [], modelId: null })
  complete({ replayed: true })
  await waitFor(() => expect(drafts.get("recall")?.text).toBe("Original request"))
  expect(drafts.get("other")?.text).toBe("Keep this other draft")
})
