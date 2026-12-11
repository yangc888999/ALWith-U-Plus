import { expect, test, vi } from "vitest"

import { DeadlineExceededError, withDeadline } from "../with-deadline"

test("resolves before the deadline", async () => {
  await expect(withDeadline(Promise.resolve("ok"), 100, "test")).resolves.toBe("ok")
})

test("rejects a pending request at the deadline", async () => {
  vi.useFakeTimers()
  try {
    const pending = withDeadline(new Promise<string>(() => {}), 50, "settings auth")
    const assertion = expect(pending).rejects.toBeInstanceOf(DeadlineExceededError)
    await vi.advanceTimersByTimeAsync(50)
    await assertion
  } finally {
    vi.useRealTimers()
  }
})
