import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { patchRuntimeRouting } from "../adapter-patch-runtime"
import { patchVendorAdapter } from "../adapter-patch-vendor"

const source = readFileSync(join(import.meta.dir, "../../../vendor/codex-acp-v2-0.7.105.mjs"), "utf8")
const patched = patchVendorAdapter(patchRuntimeRouting(source))

test("every gateway is registered under one shared runtime provider", () => {
  expect(patched).toContain("runtimeId: hints.runtimeId ?? hints.id")
  expect(patched).toContain("model_providers: { ...existing, [gateway.runtimeId ?? gateway.id]: entry }")
  expect(patched).toContain("runtimeIdForGateway(id)")
  expect(patched).toContain("hasRuntime(id)")
  expect(patched).toContain("normalizeRoutedModel(modelId)")
})

test("a resumed thread keeps the runtime and the gateway comes from the routed model", () => {
  expect(patched).toContain("this.providerCatalog.hasRuntime(thread.modelProvider)")
  expect(patched).toContain("gatewayId: this.providerCatalog.selectionProvider(threadModel)")
  expect(patched).toContain("runtimeIdFor(model) ?? this.codexAcpClient.providerCatalog.gatewayIdFor(model)")
})

test("the runtime patch is idempotent", () => {
  expect(patchRuntimeRouting(patched)).toBe(patched)
})
