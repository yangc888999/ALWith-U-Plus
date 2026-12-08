import { afterEach, expect, test, vi } from "vitest"

import {
  FEATURE_FLAG_KEY,
  featureEnabled,
  featureFlags,
  resetFeatureFlagsForTest,
  setFeatureFlag,
  subscribeFeatureFlags
} from "../feature-flags"

afterEach(() => {
  localStorage.removeItem(FEATURE_FLAG_KEY)
  resetFeatureFlagsForTest()
})

test("all flags default on and can be disabled independently", () => {
  expect(featureFlags()).toEqual({
    crossVendorSwitch: true,
    crossVendorContext: true,
    parallelCandidates: true,
    observability: true,
    repairAudit: true
  })
  setFeatureFlag("parallelCandidates", false)
  expect(featureEnabled("parallelCandidates")).toBe(false)
  expect(featureEnabled("crossVendorSwitch")).toBe(true)
})

test("subscriptions fire once per change and survive a malformed store reset", () => {
  const seen = vi.fn()
  const stop = subscribeFeatureFlags(seen)
  setFeatureFlag("observability", false)
  expect(seen).toHaveBeenCalledTimes(1)
  stop()
  setFeatureFlag("observability", true)
  expect(seen).toHaveBeenCalledTimes(1)
  localStorage.setItem(FEATURE_FLAG_KEY, "{bad")
  resetFeatureFlagsForTest()
  expect(featureFlags().observability).toBe(true)
})
