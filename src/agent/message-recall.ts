import { textOf, type MessageItem, type Session } from "@alwith/api"
import { codexTurnId } from "@nyssance/codex-acp-v2/client"

export type MessageRecallStatus =
  | { kind: "ready"; message: MessageItem; turnId: string }
  | { kind: "responded" }
  | { kind: "waiting" }
  | { kind: "unavailable" }

/** A stable identity for a user bubble while its local id is being acknowledged by the engine. */
export type MessageRecallAnchor = { id: string; userIndex: number; text: string; images: number }

function fingerprint(message: MessageItem): { text: string; images: number } {
  return { text: textOf(message.content).trim(), images: message.content.filter((block) => block.type === "image").length }
}

function userMessages(session: Session): Array<{ item: MessageItem; index: number }> {
  return session.items.flatMap((item, index) => (item.kind === "user" ? [{ item, index }] : []))
}

function isModelNotice(item: Session["items"][number]): boolean {
  const meta = item._meta?.codex
  return typeof meta === "object" && meta !== null && (meta as { notice?: unknown }).notice === true
}

function locateUserMessage(
  session: Session,
  messageId?: string,
  anchor?: MessageRecallAnchor
): { item: MessageItem; index: number } | undefined {
  if (messageId === undefined) return userMessages(session).at(-1)
  const users = userMessages(session)
  const direct = users.find((entry) => entry.item.id === messageId)
  if (direct !== undefined || anchor === undefined) return direct
  const candidate = users[anchor.userIndex]
  if (candidate === undefined) return undefined
  const current = fingerprint(candidate.item)
  return current.text === anchor.text && current.images === anchor.images ? candidate : undefined
}

/** Captures the selected bubble before an unacknowledged local id can be replaced by the server id. */
export function messageRecallAnchor(session: Session, messageId?: string): MessageRecallAnchor | null {
  const located = locateUserMessage(session, messageId)
  if (located === undefined) return null
  const userIndex = userMessages(session).findIndex((entry) => entry.index === located.index)
  const stable = fingerprint(located.item)
  return { id: located.item.id, userIndex, ...stable }
}

/** Why a selected message can or cannot be recalled. */
export function messageRecallStatus(
  session: Session,
  messageId?: string,
  anchor?: MessageRecallAnchor
): MessageRecallStatus {
  if (session.readOnly) return { kind: "unavailable" }
  const located = locateUserMessage(session, messageId, anchor)
  if (located === undefined || located.item.kind !== "user") return { kind: "unavailable" }
  // A reader may send more than one message before the model starts. Every one of those messages
  // remains recallable: the relevant boundary is the first non-user item, not whether this is the
  // latest user bubble. Thought, tool and assistant records all mean the model has started work.
  if (session.items.slice(located.index + 1).some((item) => item.kind !== "user" && !isModelNotice(item)))
    return { kind: "responded" }
  // Everything except an actual model response is a synchronization state. The caller waits for
  // the replay/acknowledgement instead of rejecting the recall outright.
  const turnId = codexTurnId(located.item._meta)
  if (session.restoring || located.item.echo === "pending" || turnId === null) return { kind: "waiting" }
  return { kind: "ready", message: located.item, turnId }
}

export function messageRecallTarget(
  session: Session,
  messageId?: string
): { message: MessageItem; turnId: string } | null {
  const status = messageRecallStatus(session, messageId)
  return status.kind === "ready" ? { message: status.message, turnId: status.turnId } : null
}
