import { beforeEach, expect, test } from "vitest"

import {
  clearProviderQuotaBlock,
  isProviderQuotaError,
  markProviderQuotaBlocked,
  providerQuotaBlocked
} from "../provider-quota-blocks"

beforeEach(() => {
  localStorage.clear()
})

test("429 and quota wrappers are provider-level refusals", () => {
  expect(isProviderQuotaError("exceeded retry limit, last status: 429 Too Many Requests")).toBe(true)
  expect(isProviderQuotaError("The provider returned HTTP 429")).toBe(true)
  expect(isProviderQuotaError("You have reached the usage limit")).toBe(true)
  expect(isProviderQuotaError("no available channel for model")).toBe(true)
  expect(isProviderQuotaError("stream disconnected before completion")).toBe(false)
  // A shared free pool refusal names one upstream, not the whole provider.
  expect(
    isProviderQuotaError(
      '{"error":{"message":"Provider returned error","metadata":{"limit_source":"upstream_provider_shared_pool"}}}'
    )
  ).toBe(false)
  expect(isProviderQuotaError("Rate limit exceeded: free-models-per-day")).toBe(false)
})

test("blocking one model blocks every sibling on the same provider only", () => {
  expect(markProviderQuotaBlocked("gateway:hakimi:claude-opus-5-5")).toBe("hakimi")
  expect(providerQuotaBlocked("gateway:hakimi:claude-sonnet-5-5")).toBe(true)
  expect(providerQuotaBlocked("gateway:qwen:deepseek-v4.1-flash-1017")).toBe(false)
  clearProviderQuotaBlock("hakimi")
  expect(providerQuotaBlocked("gateway:hakimi:claude-sonnet-5-5")).toBe(false)
})

test("enterprise quota errors do not disable models or reuse old stored quota blocks", () => {
  const model = "gateway:finture-enterprise:company"
  localStorage.setItem("alwith.providerQuotaBlocks.v1", JSON.stringify({ "finture-enterprise": Date.now() + 60_000 }))
  expect(markProviderQuotaBlocked(model)).toBeNull()
  expect(providerQuotaBlocked(model)).toBe(false)
})
