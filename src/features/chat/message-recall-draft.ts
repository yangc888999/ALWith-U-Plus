import type { MessageItem } from "@alwith/api"
import { type ComposerDraft, drafts, importDraft } from "@alwith/module-chat/conversation"

const listeners = new Set<(sessionId: string) => void>()

export function hasRecallDraft(sessionId: string): boolean {
  const draft = drafts.get(sessionId)
  return !!draft && (draft.text.length > 0 || draft.attachments.length > 0 || draft.mentions.length > 0)
}

export function subscribeRecalledDraft(listener: (sessionId: string) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function recalledMessageDraft(message: MessageItem): ComposerDraft {
  const draft: ComposerDraft = { text: "", attachments: [], mentions: [], modelId: null }
  for (const [index, block] of message.content.entries()) {
    if (block.type === "text" && typeof block.text === "string") {
      draft.text += block.text
      continue
    }
    let url: string
    let mediaType: string
    let filename: string
    if (block.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string") {
      url = `data:${block.mimeType};base64,${block.data}`
      mediaType = block.mimeType
      filename = `recalled-image-${index + 1}`
    } else if (block.type === "resource_link" && typeof block.uri === "string" && /^(file|https?):/.test(block.uri)) {
      url = block.uri
      mediaType = typeof block.mimeType === "string" ? block.mimeType : "application/octet-stream"
      filename = typeof block.name === "string" ? block.name : "recalled-file"
    } else if (block.type === "resource" && typeof block.resource === "object" && block.resource !== null) {
      const resource = block.resource as { text?: unknown; blob?: unknown; mimeType?: unknown; uri?: unknown }
      mediaType = typeof resource.mimeType === "string" ? resource.mimeType : "text/plain"
      if (typeof resource.text === "string")
        url = `data:${mediaType};charset=utf-8,${encodeURIComponent(resource.text)}`
      else if (typeof resource.blob === "string") url = `data:${mediaType};base64,${resource.blob}`
      else throw new Error("Unsupported recalled attachment")
      filename = typeof resource.uri === "string" ? resource.uri.split("/").at(-1) || "recalled-file" : "recalled-file"
    } else {
      throw new Error("Unsupported recalled message content")
    }
    draft.attachments.push({
      id: `recalled-${message.id}-${index}`,
      type: "file",
      url,
      mediaType,
      filename,
      ...(url.startsWith("file://") ? { sourcePath: decodeURIComponent(new URL(url).pathname) } : {})
    })
  }
  if (!draft.text.trim() && draft.attachments.length === 0) throw new Error("Empty recalled message")
  return draft
}

export function restoreRecalledDraft(sessionId: string, recalled: ComposerDraft): void {
  const current = drafts.get(sessionId)
  importDraft(sessionId, {
    ...recalled,
    text: [recalled.text, current?.text ?? ""].filter(Boolean).join("\n\n"),
    attachments: [...recalled.attachments, ...(current?.attachments ?? [])],
    mentions: [...new Set([...recalled.mentions, ...(current?.mentions ?? [])])],
    modelId: current?.modelId ?? recalled.modelId
  })
  for (const listener of listeners) listener(sessionId)
}
