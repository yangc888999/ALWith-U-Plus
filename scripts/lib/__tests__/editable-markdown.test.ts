import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { EDITABLE_MARKDOWN_BYTES, patchEditableMarkdownThreshold } from "../editable-markdown"

const source = readFileSync(
  join(import.meta.dir, "../../../node_modules/@alwith/module-editor/dist/previews/markdown.js"),
  "utf8"
)

test("Markdown keeps editing up to the editor controller's 16 MiB limit", () => {
  const patched = patchEditableMarkdownThreshold(source)
  expect(patched).toContain(`>=${EDITABLE_MARKDOWN_BYTES}&&k!==`)
  expect(patched).not.toContain(">=1048576&&k!==")
})

test("the editable Markdown threshold patch fails closed when the dependency changes", () => {
  expect(() => patchEditableMarkdownThreshold("unexpected bundle")).toThrow("anchor")
})
