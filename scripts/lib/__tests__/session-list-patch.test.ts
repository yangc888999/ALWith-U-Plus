import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  patchSessionHoverDismiss,
  patchSessionRenameAction
} from "../session-list-patch"
import { SESSION_RENAME_EVENT } from "../../../src/lib/session-list-events.ts"

const root = join(import.meta.dir, "../../../node_modules/@alwith/module-chat/dist")

test("session rename leaves the hover lifecycle and opens the host dialog", () => {
  const source = readFileSync(join(root, "chunk-npjw8dm5.js"), "utf8")
  const patched = patchSessionRenameAction(source)
  expect(patched).toContain(SESSION_RENAME_EVENT)
  expect(patched).toContain("sessionId:e.sessionId")
  expect(patched).not.toContain('m&&n(H,{icon:n(x,{}),label:c("sessionList.rename"),onClick:()=>l(!0)})')
  expect(patched).toContain('n(H,{icon:n(x,{}),label:c("sessionList.rename")')
})

test("session hover cards close after the pointer leaves their popup", () => {
  const source = readFileSync(join(root, "chunk-n3raktzz.js"), "utf8")
  const patched = patchSessionHoverDismiss(source)
  expect(patched).toContain("__alwithSessionHoverClose")
  expect(patched).toContain("onMouseLeave")
  expect(patched).toContain("onClick:()=>t(!1)")
  expect(patched).toContain("setTimeout(()=>t(!1),160)")
})

test("both session-list patches fail closed", () => {
  expect(() => patchSessionRenameAction("changed")).toThrow("anchor")
  expect(() => patchSessionHoverDismiss("changed")).toThrow("anchor")
})
