import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { patchTreeClick } from "../file-tree-patch"

const source = readFileSync(
  join(import.meta.dir, "../../../node_modules/@alwith/module-file-tree/dist/chunk-z5cpz6ff.js"),
  "utf8"
)

test("plain file-tree rows do not cancel pointerdown before click", () => {
  const patched = patchTreeClick(source)
  expect(patched).not.toContain("o.preventDefault(),l.current?.focus")
  expect(patched).toContain("l.current?.focus({preventScroll:!0})")
  expect(() => patchTreeClick("changed")).toThrow("anchor")
})
