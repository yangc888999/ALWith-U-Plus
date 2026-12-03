/**
 * The directory binding is the single source the layout, file tree, preview and composer read.
 * These cases pin the resolution order and the React #185-safe snapshot that the old scattered
 * `session?.cwd ?? lastDirectory` recomputation never had.
 */
import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@/bindings", () => ({
  commands: { quickChatDirectory: vi.fn(async () => "/Users/me/Documents/ALwith") },
  events: new Proxy({}, { get: () => ({ name: "stub" }) })
}))

import { primeQuickChatRoot } from "@/lib/quick-chat"

import {
  bindProjectDirectory,
  clearProjectDirectory,
  DRAFT_DIRECTORY_KEY,
  isGroupsRoot,
  projectDirectoryFor,
  resolveProjectDirectory,
  shouldOpenFourColumns,
  useBoundProjectDirectory
} from "../project-directory"

const MEETING = "/Users/me/Documents/ALWith/groups/定价会"
const GROUPS_ROOT = "/Users/me/Documents/ALWith/groups"

test("welcome drops only the draft project binding and not existing conversation directories", () => {
  bindProjectDirectory(DRAFT_DIRECTORY_KEY, "/projects/old-draft")
  bindProjectDirectory("retained-history", "/projects/history")
  const { result } = renderHook(() => useBoundProjectDirectory(DRAFT_DIRECTORY_KEY))
  expect(result.current?.directory).toBe("/projects/old-draft")
  act(() => clearProjectDirectory(DRAFT_DIRECTORY_KEY))
  expect(result.current).toBeNull()
  expect(resolveProjectDirectory({ sessionId: null, sessionCwd: null, lastDirectory: null }).directory).toBeNull()
  expect(projectDirectoryFor("retained-history")?.directory).toBe("/projects/history")
  act(() => clearProjectDirectory(DRAFT_DIRECTORY_KEY))
  expect(result.current).toBeNull()
})

beforeEach(() => {
  // Bindings are module-level; each case uses its own key so no case inherits another's setup.
})

test("an explicit binding wins over the session cwd and the last directory", () => {
  bindProjectDirectory("binding-wins", MEETING, "group-1")
  expect(
    resolveProjectDirectory({ sessionId: "binding-wins", sessionCwd: "/some/other/project", lastDirectory: "/last" })
  ).toEqual({ directory: MEETING, groupId: "group-1", reason: "group" })
})

test("a draft (sessionId === null) resolves through the draft binding", () => {
  bindProjectDirectory("__draft__", MEETING, "group-2")
  expect(resolveProjectDirectory({ sessionId: null, sessionCwd: null, lastDirectory: "/last" })).toEqual({
    directory: MEETING,
    groupId: "group-2",
    reason: "group"
  })
})

test("the Groups root is invalid whatever the on-disk case, a meeting folder is not", () => {
  expect(isGroupsRoot("/Users/me/Documents/ALWith/groups")).toBe(true)
  expect(isGroupsRoot("/Users/me/Documents/ALwith/groups/")).toBe(true)
  expect(isGroupsRoot("C:\\Users\\me\\Documents\\ALWITH\\groups\\")).toBe(true)
  expect(isGroupsRoot(MEETING)).toBe(false)
  expect(
    resolveProjectDirectory({
      sessionId: "root-check",
      sessionCwd: "/Users/me/Documents/ALwith/groups",
      lastDirectory: "/some/project"
    }).reason
  ).toBe("invalid")
})

test("a rejected binding keeps an invalid state instead of being silently dropped", () => {
  bindProjectDirectory("rejected", "/Users/me/Documents/ALWith/groups", "group-3")
  expect(projectDirectoryFor("rejected")).toBeNull()
  expect(resolveProjectDirectory({ sessionId: "rejected", sessionCwd: null, lastDirectory: "/some/project" })).toEqual({
    directory: null,
    groupId: "group-3",
    reason: "invalid"
  })
  bindProjectDirectory("rejected-empty", "", null)
  expect(resolveProjectDirectory({ sessionId: "rejected-empty", sessionCwd: null, lastDirectory: null }).reason).toBe(
    "invalid"
  )
})

test("a quick-chat directory is temporary and never falls through to a stale project", () => {
  expect(
    resolveProjectDirectory({
      sessionId: "quick-check",
      sessionCwd: "/Users/me/Documents/ALwith",
      lastDirectory: "/some/project"
    })
  ).toEqual({ directory: null, groupId: null, reason: "temporary" })
})

test("a conversation's own quick-chat folder is locatable; the root never is", async () => {
  await primeQuickChatRoot()
  const own = "/Users/me/Documents/ALwith/Chat/2026-11-22 10-00-00"
  expect(resolveProjectDirectory({ sessionId: "chat-own", sessionCwd: own, lastDirectory: "/other/project" })).toEqual({
    directory: own,
    groupId: null,
    reason: "temporary"
  })
  expect(shouldOpenFourColumns({ boundDirectory: null, sessionCwd: own, previewVisible: true })).toBe(false)
  expect(
    resolveProjectDirectory({
      sessionId: "chat-root",
      sessionCwd: "/Users/me/Documents/ALwith",
      lastDirectory: "/other/project"
    }).directory
  ).toBeNull()
  expect(
    shouldOpenFourColumns({ boundDirectory: null, sessionCwd: "/Users/me/Documents/ALwith", previewVisible: true })
  ).toBe(false)
})

test("an ordinary project falls back to sessionCwd, never to a stale lastDirectory", () => {
  expect(
    resolveProjectDirectory({ sessionId: "fallback-cwd", sessionCwd: "/projects/a", lastDirectory: "/projects/b" })
      .directory
  ).toBe("/projects/a")
  expect(
    resolveProjectDirectory({ sessionId: "fallback-last", sessionCwd: null, lastDirectory: "/projects/b" })
  ).toEqual({ directory: null, groupId: null, reason: "missing" })
})

test("with nothing bound and nothing known the reason is missing", () => {
  expect(resolveProjectDirectory({ sessionId: "empty-check", sessionCwd: null, lastDirectory: null })).toEqual({
    directory: null,
    groupId: null,
    reason: "missing"
  })
})

test("useSyncExternalStore sees one stable snapshot and only changes on a real rebind", () => {
  const { result, rerender } = renderHook(({ key }: { key: string }) => useBoundProjectDirectory(key), {
    initialProps: { key: "stable-snapshot" }
  })
  const before = result.current
  rerender({ key: "stable-snapshot" })
  expect(result.current).toBe(before)
  expect(projectDirectoryFor("stable-snapshot")).toBe(projectDirectoryFor("stable-snapshot"))
  act(() => bindProjectDirectory("stable-snapshot", "/projects/snapshot", null))
  expect(result.current).not.toBe(before)
  expect(result.current?.directory).toBe("/projects/snapshot")
  // A rebind with identical values does not publish a new snapshot.
  const rebound = result.current
  act(() => bindProjectDirectory("stable-snapshot", "/projects/snapshot", null))
  expect(result.current).toBe(rebound)
})

// Task #5 / ①: the hook used to read `projectDirectoryFor`, which hides rejected bindings. Writing
// an invalid directory therefore published no snapshot and the app kept rendering a stale surface.
// It must now publish the raw attempt so the repair state appears on the same frame.
test("an invalid binding publishes a snapshot and a healed rebind replaces it", () => {
  const { result } = renderHook(() => useBoundProjectDirectory("invalid-snapshot"))
  expect(result.current).toBeNull()
  act(() => bindProjectDirectory("invalid-snapshot", GROUPS_ROOT, "g1"))
  const invalid = result.current
  expect(invalid?.directory).toBe(GROUPS_ROOT)
  expect(invalid?.invalid).toBe(true)
  // The reader must still see `invalid`, not a silently valid project.
  expect(
    resolveProjectDirectory({ sessionId: "invalid-snapshot", sessionCwd: null, lastDirectory: "/projects/a" }).reason
  ).toBe("invalid")
  act(() => bindProjectDirectory("invalid-snapshot", MEETING, "g1"))
  expect(result.current).not.toBe(invalid)
  expect(result.current?.invalid).toBeUndefined()
  expect(result.current?.directory).toBe(MEETING)
  expect(projectDirectoryFor("invalid-snapshot")?.directory).toBe(MEETING)
})

// 2026-11-16 layout bug: a remembered `lastDirectory` used to make the home screen look like a
// project, springing the preview/file columns open and squeezing the chat composer into a sliver.
// Only an explicit folder pick for the current surface (or a session's own cwd) may open four —
// and even then the 显示预览栏 preference wins. `lastDirectory` is deliberately not an input here.
describe("shouldOpenFourColumns", () => {
  test("a first launch with nothing bound stays two columns", () => {
    expect(shouldOpenFourColumns({ boundDirectory: null, sessionCwd: null, previewVisible: true })).toBe(false)
  })

  test("a plain chat session with no explicit directory stays two columns", () => {
    expect(shouldOpenFourColumns({ boundDirectory: null, sessionCwd: null, previewVisible: true })).toBe(false)
  })

  test("an explicitly picked project opens four only when the preview preference is on", () => {
    const base = { boundDirectory: MEETING, sessionCwd: null }
    expect(shouldOpenFourColumns({ ...base, previewVisible: true })).toBe(true)
    expect(shouldOpenFourColumns({ ...base, previewVisible: false })).toBe(false)
  })

  test("a session's own cwd counts as an explicit project", () => {
    expect(shouldOpenFourColumns({ boundDirectory: null, sessionCwd: MEETING, previewVisible: true })).toBe(true)
  })

  test("temporary chats never open four; the quick-chat root and Groups root never do", async () => {
    await primeQuickChatRoot()
    const QUICK_CHAT_ROOT = "/Users/me/Documents/ALwith"
    expect(
      shouldOpenFourColumns({
        boundDirectory: `${QUICK_CHAT_ROOT}/26-11-16-22-54-03`,
        sessionCwd: null,
        previewVisible: true
      })
    ).toBe(false)
    expect(shouldOpenFourColumns({ boundDirectory: QUICK_CHAT_ROOT, sessionCwd: null, previewVisible: true })).toBe(
      false
    )
    expect(shouldOpenFourColumns({ boundDirectory: null, sessionCwd: GROUPS_ROOT, previewVisible: true })).toBe(false)
  })

  test("an invalid directory opens the pane regardless, so the repair hint is reachable", () => {
    expect(
      shouldOpenFourColumns({ boundDirectory: null, sessionCwd: null, previewVisible: false, invalidDirectory: true })
    ).toBe(true)
  })
})
