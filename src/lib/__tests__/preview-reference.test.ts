import { describe, expect, test } from "vitest"
import type { Session } from "@alwith/api"

import { compactPreviewReference, compactPreviewReferences, parsePreviewReference } from "../preview-reference"

const NOTE =
  "【当前预览文档】2611_PL交易月报分析_261202_v1.0.html\n/Users/flyme/Documents/report/2611_PL交易月报分析_261202_v1.0.html\n（下面这条消息针对预览中打开的该文档/内容）"

function userItem(id: string, blocks: { type: string; text?: string }[]): Session["items"][number] {
  return { kind: "user", id, content: blocks } as unknown as Session["items"][number]
}

describe("preview reference", () => {
  test("reads the title and the full path out of the injected block", () => {
    expect(parsePreviewReference(NOTE)).toEqual({
      title: "2611_PL交易月报分析_261202_v1.0.html",
      path: "/Users/flyme/Documents/report/2611_PL交易月报分析_261202_v1.0.html"
    })
    expect(parsePreviewReference("普通消息")).toBeNull()
  })

  test("compacts the reference to one line without the path", () => {
    expect(compactPreviewReference(NOTE)).toBe("引用文档 · 2611_PL交易月报分析_261202_v1.0.html")
    expect(compactPreviewReference("继续")).toBe("继续")
  })

  test("rewrites only the reference block and keeps the user's text", () => {
    const items = [userItem("u1", [{ type: "text", text: NOTE }, { type: "text", text: "继续" }])]

    const compacted = compactPreviewReferences(items)

    expect(compacted[0]).not.toBe(items[0])
    expect(compacted[0]).toMatchObject({
      content: [{ type: "text", text: "引用文档 · 2611_PL交易月报分析_261202_v1.0.html" }, { type: "text", text: "继续" }]
    })
  })

  test("returns the same array when no message carries a reference", () => {
    const items = [userItem("u1", [{ type: "text", text: "普通消息" }])]
    expect(compactPreviewReferences(items)).toBe(items)
  })
})