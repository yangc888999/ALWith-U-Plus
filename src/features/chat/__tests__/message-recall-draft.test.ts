import type { MessageItem } from "@alwith/api"
import { drafts } from "@alwith/module-chat/conversation"
import { afterEach, expect, test, vi } from "vitest"

import { recalledMessageDraft, restoreRecalledDraft, subscribeRecalledDraft } from "../message-recall-draft"

const message: MessageItem = {
  id: "user",
  kind: "user",
  at: 1,
  replayed: false,
  echo: null,
  _meta: null,
  content: [
    { type: "text", text: "Original" },
    { type: "image", data: "aGVsbG8=", mimeType: "image/png" }
  ]
}
afterEach(() => drafts.clear())

test("restores text and images without fetching or sending them", () => {
  const draft = recalledMessageDraft(message)
  expect(draft.text).toBe("Original")
  expect(draft.attachments[0]).toMatchObject({
    type: "file",
    url: "data:image/png;base64,aGVsbG8=",
    mediaType: "image/png"
  })
})

test("restores file links and embedded resources", () => {
  const draft = recalledMessageDraft({
    ...message,
    content: [
      { type: "resource_link", uri: "file:///tmp/my%20report.pdf", name: "my report.pdf", mimeType: "application/pdf" },
      { type: "resource", resource: { uri: "file:///tmp/note.txt", text: "中文", mimeType: "text/plain" } }
    ]
  })
  expect(draft.attachments[0]?.sourcePath).toBe("/tmp/my report.pdf")
  expect(draft.attachments[1]?.url).toContain(encodeURIComponent("中文"))
})

test("rejects unsupported content instead of silently losing it", () => {
  expect(() =>
    recalledMessageDraft({ ...message, content: [{ type: "audio", data: "aGVsbG8=", mimeType: "audio/wav" }] })
  ).toThrow()
})

test("preserves a concurrent draft and notifies only the explicit session", () => {
  drafts.set("source", { text: "New draft", attachments: [], mentions: ["/note"], modelId: "selected" })
  drafts.set("other", { text: "Other", attachments: [], mentions: [], modelId: null })
  const listener = vi.fn()
  const unsubscribe = subscribeRecalledDraft(listener)
  restoreRecalledDraft("source", recalledMessageDraft(message))
  expect(drafts.get("source")).toMatchObject({
    text: "Original\n\nNew draft",
    mentions: ["/note"],
    modelId: "selected"
  })
  expect(drafts.get("other")?.text).toBe("Other")
  expect(listener).toHaveBeenCalledExactlyOnceWith("source")
  unsubscribe()
})
