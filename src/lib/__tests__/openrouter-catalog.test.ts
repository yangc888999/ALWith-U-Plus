import { expect, test } from "vitest"

import { isOpenRouterFree, parseOpenRouterCatalog } from "../openrouter-catalog"

const zero = { prompt: "0", completion: "0" }

test("the public catalog sorts by exact creation time and ignores expired or non-chat rows", () => {
  const data = [
    { id: "first", pricing: zero, created: 1234 },
    { id: "second", pricing: zero, created: 1235 },
    { id: "expired", pricing: zero, created: 1236, expiration_date: "2026-12-11" },
    { id: "still-live", pricing: zero, created: 1237, expiration_date: "2026-12-15" },
    { id: "music", pricing: zero, created: 1238, architecture: { output_modalities: ["audio"] } },
    { id: "unknown-date", pricing: zero }
  ]
  expect(parseOpenRouterCatalog(JSON.stringify({ data, total_count: 6, links: { next: null } }), "2026-12-12")
    .map((row) => row.id)).toEqual(["still-live", "second", "first", "unknown-date"])
})

test("only explicit zero prices qualify, including zero-price ids without a suffix", () => {
  expect(isOpenRouterFree({ id: "openrouter/free", pricing: { prompt: "0.00", completion: 0 } })).toBe(true)
  for (const prompt of [undefined, null, "", false, "no", -1, "-0", "1", "1e-500"]) {
    expect(isOpenRouterFree({ id: "vendor/claimed:free", pricing: { prompt, completion: "0" } })).toBe(false)
  }
  expect(isOpenRouterFree({ id: "vendor/extra:free", pricing: { ...zero, request: "1" } })).toBe(false)
  expect(isOpenRouterFree({ id: "music", pricing: zero, architecture: { output_modalities: ["text", "audio"] } })).toBe(false)
})

test("an empty, malformed, duplicated or paginated response is never authoritative", () => {
  const row = { id: "vendor/one:free", pricing: zero }
  for (const body of [{}, { data: [] }, { data: [row, row] }, { data: [{ id: row.id }] },
    { data: [row], total_count: 5 }, { data: [row], links: { next: "/next" } }]) {
    expect(() => parseOpenRouterCatalog(JSON.stringify(body))).toThrow()
  }
})
