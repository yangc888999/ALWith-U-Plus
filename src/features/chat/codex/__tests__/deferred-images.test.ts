import { applyUpdate, createSession, isImage, type MessageItem } from "@alwith/api"
import { expect, test } from "vitest"

import { deferHistoricalImages, RECENT_IMAGE_TURNS, resolveDeferredImage } from "../deferred-images"

function sessionWithImages(): ReturnType<typeof createSession> {
  let session = createSession("image-history", "/tmp/image-history")
  for (let turn = 1; turn <= RECENT_IMAGE_TURNS + 1; turn += 1) {
    session = applyUpdate(session, {
      sessionUpdate: "user_message",
      messageId: `user-${turn}`,
      content: [
        { type: "text", text: `Question ${turn}` },
        { type: "image", mimeType: "image/png", data: `image-${turn}` }
      ]
    })
    session = applyUpdate(session, {
      sessionUpdate: "agent_message_chunk",
      messageId: `assistant-${turn}`,
      content: { type: "text", text: `Answer ${turn}` }
    })
  }
  return session
}

test("keeps the latest three turns as real images and defers older images", () => {
  const session = sessionWithImages()
  const display = deferHistoricalImages(session.items, session.id)
  const userItems = display.filter(
    (item): item is MessageItem & { kind: "user" } => item.kind === "user"
  )

  expect(userItems).toHaveLength(RECENT_IMAGE_TURNS + 1)
  expect(userItems[0]!.content[1]).toMatchObject({ type: "image", data: expect.stringContaining("alwith-deferred-image") })
  expect(userItems[1]!.content[1]).toMatchObject({ type: "image", data: "image-2" })
  expect(userItems.at(-1)!.content[1]).toMatchObject({ type: "image", data: "image-4" })
})
test("resolves a deferred image only when the display layer opens it", () => {
  const session = sessionWithImages()
  const display = deferHistoricalImages(session.items, session.id)
  const firstUser = display.find((item) => item.kind === "user")
  if (firstUser === undefined || firstUser.kind !== "user") throw new Error("user image is missing")
  const image = firstUser.content[1]

  if (image === undefined || !isImage(image)) throw new Error("deferred image is missing")
  expect(resolveDeferredImage(image.data)).toBe("data:image/png;base64,image-1")
  expect(resolveDeferredImage("data:image/png;base64,already-loaded")).toBe("data:image/png;base64,already-loaded")
})

test("does not alter the Codex-owned session items", () => {
  const session = sessionWithImages()
  const original = session.items.find((item) => item.kind === "user")
  deferHistoricalImages(session.items, session.id)
  const current = session.items.find((item) => item.kind === "user")

  expect(current).toBe(original)
  if (current === undefined || current.kind !== "user") throw new Error("user image is missing")
  expect(current.content[1]).toMatchObject({ type: "image", data: "image-1" })
})
