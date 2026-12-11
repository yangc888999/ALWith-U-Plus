import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const boundary = vi.hoisted(() => ({
  request: vi.fn(),
  writeText: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  loading: vi.fn(() => "copy-toast"),
  invoke: vi.fn().mockResolvedValue(null)
}))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: boundary.writeText }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: boundary.invoke }))
vi.mock("../controller", () => ({ drive: { request: boundary.request, getSnapshot: () => ({ snapshot: { webBaseUrl: "https://web.test" } }) } }))
vi.mock("@alwith/module-drive/react", () => ({
  useDriveSelector: (_controller: unknown, select: (state: unknown) => unknown) =>
    select({
      snapshot: {
        running: true,
        baseUrl: "https://drive.test",
        webBaseUrl: "https://web.test",
        localRoot: "/drive",
        roots: []
      }
    }),
  isPinned: () => false,
  togglePinned: vi.fn()
}))
vi.mock("@alwith/module-drive/content", () => ({
  resolveDriveRoot: () => ({ root: { canWrite: true } }),
  resolveCondenseScope: () => ({ scopePath: "file.txt" }),
  driveFileDeepLink: () => "alwith://file/42",
  driveFileWebUrl: () => "https://web.test/file/42"
}))
vi.mock("../pinned", () => ({ useDrivePins: () => [], saveDrivePins: vi.fn() }))
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" } }) }))
vi.mock("sonner", () => ({ toast: { error: boundary.error, success: boundary.success, loading: boundary.loading } }))
vi.mock("@/components/ui/context-menu", () => ({
  ContextMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
  ContextMenuSub: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ContextMenuSubTrigger: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  ContextMenuSubContent: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))
import { DriveLinkActions, DriveTreeActions } from "../tree-actions"

function Actions(props: {
  path: string
  isDirectory: boolean
  onSharing: (path: string) => void
  onCondense: (scope: never) => void
  onMove: (path: string, kind: "file" | "directory") => void
  onPublish: (path: string, kind: "file" | "directory") => void
  saveDocument: (path: string) => Promise<void>
}) {
  return (
    <>
      <DriveTreeActions {...(props as Parameters<typeof DriveTreeActions>[0])} />
      <DriveLinkActions path={props.path} isDirectory={props.isDirectory} />
    </>
  )
}

beforeEach(() => {
  boundary.invoke.mockResolvedValue(null)
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

for (const [label, url] of [
  ["Copy web link", "https://web.test/file/42"],
  ["Copy desktop link", "alwith-u://file/42"]
]) {
  test(`${label} uses the system clipboard after awaiting a remote id`, async () => {
    boundary.request.mockImplementation(async () => {
      await Promise.resolve()
      return { type: "id", data: "42" }
    })
    boundary.writeText.mockResolvedValue(undefined)
    const browserWrite = vi.fn().mockRejectedValue(new Error("User activation expired"))
    vi.stubGlobal("navigator", { clipboard: { writeText: browserWrite } })
    render(
      <Actions
        path="/drive/file.txt"
        isDirectory={false}
        onSharing={vi.fn()}
        onCondense={vi.fn()}
        onMove={vi.fn()}
        onPublish={vi.fn()}
        saveDocument={vi.fn()}
      />
    )
    fireEvent.click(screen.getByText(label))
    await waitFor(() => expect(boundary.writeText).toHaveBeenCalledWith(url))
    expect(browserWrite).not.toHaveBeenCalled()
    await waitFor(() => expect(boundary.success).toHaveBeenCalledWith("Link copied", { id: "copy-toast" }))
  })
}

test("a synced file copies from the local index without calling Drive", async () => {
  boundary.invoke.mockResolvedValue({
    syncState: "synced",
    remoteFileId: "301760",
    webBaseUrl: "https://yup-knowledge-web.finture.id",
    webBaseUrlSource: "profile"
  })
  boundary.writeText.mockResolvedValue(undefined)
  render(
    <Actions
      path="/drive/file.txt"
      isDirectory={false}
      onSharing={vi.fn()}
      onCondense={vi.fn()}
      onMove={vi.fn()}
      onPublish={vi.fn()}
      saveDocument={vi.fn()}
    />
  )
  fireEvent.click(screen.getByText("Copy web link"))
  await waitFor(() =>
    expect(boundary.writeText).toHaveBeenCalledWith("https://yup-knowledge-web.finture.id/file/301760")
  )
  expect(boundary.request).not.toHaveBeenCalled()
})

test("waits for an in-flight upload before copying a link", async () => {
  let remoteLookups = 0
  boundary.request.mockImplementation(async (request: { type: string }) => {
    if (request.type === "fileRemoteId") {
      remoteLookups += 1
      return { type: "id", data: remoteLookups === 1 ? null : "42" }
    }
    if (request.type === "file")
      return { type: "file", data: { state: "pending", projectId: "p1", path: "/drive/file.txt" } }
    if (request.type === "syncProject") return { type: "done" }
    throw new Error(`unexpected ${request.type}`)
  })
  boundary.writeText.mockResolvedValue(undefined)
  render(
    <Actions
      path="/drive/file.txt"
      isDirectory={false}
      onSharing={vi.fn()}
      onCondense={vi.fn()}
      onMove={vi.fn()}
      onPublish={vi.fn()}
      saveDocument={vi.fn()}
    />
  )
  fireEvent.click(screen.getByText("Copy web link"))
  await waitFor(() => expect(boundary.writeText).toHaveBeenCalledWith("https://web.test/file/42"), { timeout: 3000 })
  expect(remoteLookups).toBeGreaterThanOrEqual(2)
})

test("a system clipboard failure is shown to the user", async () => {
  boundary.request.mockResolvedValue({ type: "id", data: "42" })
  boundary.writeText.mockRejectedValue(new Error("Clipboard unavailable"))
  render(
    <Actions
      path="/drive/file.txt"
      isDirectory={false}
      onSharing={vi.fn()}
      onCondense={vi.fn()}
      onMove={vi.fn()}
      onPublish={vi.fn()}
      saveDocument={vi.fn()}
    />
  )
  fireEvent.click(screen.getByText("Copy web link"))
  await waitFor(() => expect(boundary.error).toHaveBeenCalledWith("Clipboard unavailable", { id: "copy-toast" }))
})


test("a denied system clipboard falls back to the browser clipboard", async () => {
  boundary.request.mockResolvedValue({ type: "id", data: "42" })
  boundary.writeText.mockRejectedValue(new Error("not allowed"))
  const browserWrite = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal("navigator", { clipboard: { writeText: browserWrite } })
  render(
    <Actions
      path="/drive/file.txt"
      isDirectory={false}
      onSharing={vi.fn()}
      onCondense={vi.fn()}
      onMove={vi.fn()}
      onPublish={vi.fn()}
      saveDocument={vi.fn()}
    />
  )
  fireEvent.click(screen.getByText("Copy web link"))
  await waitFor(() => expect(browserWrite).toHaveBeenCalledWith("https://web.test/file/42"))
  expect(boundary.error).not.toHaveBeenCalled()
  expect(boundary.success).toHaveBeenCalled()
})

test("publishing retains the cloud placeholder path until confirmation", () => {
  const publish = vi.fn()
  render(
    <Actions
      path="/drive/file.txt.yupcloud"
      isDirectory={false}
      onSharing={vi.fn()}
      onCondense={vi.fn()}
      onMove={vi.fn()}
      onPublish={publish}
      saveDocument={vi.fn()}
    />
  )
  fireEvent.click(screen.getByText("Publish to…"))
  expect(publish).toHaveBeenCalledWith("/drive/file.txt.yupcloud", "file")
})
