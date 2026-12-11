import { beforeEach, expect, test, vi } from "vitest"

const { begin, snapshot } = vi.hoisted(() => ({
  begin: vi.fn(),
  snapshot: vi.fn()
}))

vi.mock("../project-memory", () => ({
  beginProjectMemoryCompression: begin,
  snapshotProjectMemory: snapshot
}))

const { tidyHistory } = await import("../tidy-history")

beforeEach(() => {
  begin.mockReset()
  snapshot.mockReset()
})

test("archives memory.md into history.md before compacting", async () => {
  const order: string[] = []
  begin.mockImplementation(async () => {
    order.push("gate")
    return () => order.push("release")
  })
  snapshot.mockImplementation(async () => {
    order.push("snapshot")
  })
  const compact = vi.fn(async () => {
    order.push("compact")
  })

  await tidyHistory("/project", compact)

  expect(order).toEqual(["gate", "snapshot", "release", "compact"])
  expect(begin).toHaveBeenCalledWith("/project")
  expect(snapshot).toHaveBeenCalledWith("/project")
})

test("a failed archive aborts the compaction and still releases the gate", async () => {
  const release = vi.fn()
  begin.mockResolvedValue(release)
  snapshot.mockRejectedValue(new Error("disk full"))
  const compact = vi.fn()

  await expect(tidyHistory("/project", compact)).rejects.toThrow("disk full")

  expect(release).toHaveBeenCalledTimes(1)
  expect(compact).not.toHaveBeenCalled()
})

test("a temporary chat has no project file and only compacts", async () => {
  const compact = vi.fn()

  await tidyHistory(null, compact)

  expect(begin).not.toHaveBeenCalled()
  expect(snapshot).not.toHaveBeenCalled()
  expect(compact).toHaveBeenCalledTimes(1)
})