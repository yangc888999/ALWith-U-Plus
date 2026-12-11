import { expect, test } from "vitest"

import { modelBadgeLabel, splitModelEffort } from "../model-badge-label"

test("splits the effort suffix Codex records inside the model id", () => {
  expect(splitModelEffort("gpt-6.2-sol[high]")).toEqual({ modelId: "gpt-6.2-sol", effort: "high" })
  expect(splitModelEffort("gpt-6.2-sol")).toEqual({ modelId: "gpt-6.2-sol", effort: null })
})

test("uses the catalog's short name instead of the raw internal id", () => {
  const catalog = new Map([["gpt-6.2-sol", "6.2 Sol"]])
  expect(modelBadgeLabel("gpt-6.2-sol[high]", (id) => catalog.get(id) ?? null)).toBe("6.2 Sol")
})

test("falls back to the bundled short name when the live catalog has not loaded", () => {
  expect(modelBadgeLabel("gpt-6.2-sol[high]")).toBe("6.2 Sol")
  expect(modelBadgeLabel("gpt-6.2-astra[max]")).toBe("6.2 Astra")
})

test("compacts enterprise Deepseek names even without a catalog hit", () => {
  expect(modelBadgeLabel("gateway:qwen:deepseek-v4.1-flash-1017[max]")).toBe("4.1 Flash")
})
