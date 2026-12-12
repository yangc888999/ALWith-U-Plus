import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { patchAdapter } from "../adapter-patch"
import { patchRuntimeRouting } from "../adapter-patch-runtime"
import { patchVendorAdapter } from "../adapter-patch-vendor"

const vendor = readFileSync(join(import.meta.dir, "../../../vendor/codex-acp-v2-0.7.105.mjs"), "utf8")

test("the compatibility adapter entry point stages the exact vendor patch set", () => {
  const expected = patchVendorAdapter(patchRuntimeRouting(vendor))
  expect(patchAdapter(vendor)).toBe(expected)
  expect(expected).toContain('"_codex/session_rename"')
  expect(expected).toContain('"_codex/session_retract"')
  expect(expected).toContain("REPLAY_MAX_ITEMS = 2000")
})

test("the compatibility entry point fails closed for an unexpected bundle", () => {
  expect(() => patchAdapter("unexpected bundle")).toThrow("anchor")
})
