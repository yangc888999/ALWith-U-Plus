import * as opener from "@tauri-apps/plugin-opener"
import { act, fireEvent, render, waitFor, within } from "@testing-library/react"
import { toast } from "sonner"
import { afterEach, expect, test, vi } from "vitest"

import { openPathInApp } from "@/lib/open-with-app"

import * as files from "../../file-actions"

vi.mock("@/lib/open-with-app", () => ({
  readAppsInfo: async () => [{ name: "Preview", bundle_id: "com.apple.Preview", icon: null }],
  openPathInApp: vi.fn().mockResolvedValue(undefined)
}))
vi.mock("@tauri-apps/plugin-opener", async (importOriginal) => ({ ...(await importOriginal<object>()) }))
const invoke = vi.hoisted(() => vi.fn(async () => "/tmp/materialized.png"))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
const writeImage = vi.hoisted(() => vi.fn(async () => {}))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeImage }))

import { initI18n } from "@/lib/i18n"

import { ImageLightbox, openImageLightbox } from "../image-lightbox"

await initI18n("en")
const mounted: Array<ReturnType<typeof render>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  await act(() => {
    return Promise.try(() => {
      for (const view of mounted.splice(0)) view.unmount()
    })
  })
})

test("image previews expose a visible close button and still close with Escape", async () => {
  const view = render(
    <>
      <button type="button" onClick={() => openImageLightbox("data:image/png;base64,test", "Portrait")}>
        Preview
      </button>
      <ImageLightbox />
    </>
  )
  mounted.push(view)
  fireEvent.click(view.getByRole("button", { name: "Preview" }))
  const dialog = view.getByRole("dialog")
  expect(dialog.className).not.toContain("w-screen")
  expect(dialog.className).not.toContain("h-dvh")
  expect(dialog.querySelector("img")?.alt).toBe("Portrait")
  const close = within(dialog).getByRole("button", { name: "Close preview" })
  expect(close.querySelector("svg")).not.toBeNull()
  expect(close.textContent).toContain("Close preview")
  fireEvent.click(close)
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull())
  fireEvent.click(view.getByRole("button", { name: "Preview" }))
  fireEvent.keyDown(view.getByRole("dialog"), { key: "Escape" })
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull())
}, 15_000)

test("preview toolbar zooms, downloads the original and opens its local path", async () => {
  const download = vi.spyOn(files, "downloadChatFile").mockResolvedValue(true)
  const open = vi.spyOn(opener, "openPath").mockResolvedValue()
  const view = render(<ImageLightbox />)
  mounted.push(view)
  act(() => openImageLightbox("data:image/png;base64,aGVsbG8=", "Portrait", "/tmp/portrait.png"))
  const dialog = view.getByRole("dialog")
  fireEvent.click(within(dialog).getByRole("button", { name: "Zoom" }))
  fireEvent.click(view.getByRole("menuitemradio", { name: "200%" }))
  const image = dialog.querySelector("img") as HTMLImageElement
  Object.defineProperties(image, { naturalWidth: { value: 600 }, naturalHeight: { value: 400 } })
  fireEvent.load(image)
  expect(image.style.width).toBe("1200px")
  fireEvent.click(within(dialog).getByRole("button", { name: "Download portrait.png" }))
  await waitFor(() => expect(download).toHaveBeenCalledWith("/tmp/portrait.png", "aGVsbG8="))
  fireEvent.click(within(dialog).getByRole("button", { name: "Open" }))
  await waitFor(() => expect(open).toHaveBeenCalledWith("/tmp/portrait.png"))
  fireEvent.click(within(dialog).getByRole("button", { name: "Open with" }))
  fireEvent.click(await view.findByRole("menuitem", { name: "Preview" }))
  await waitFor(() => expect(openPathInApp).toHaveBeenCalledWith("com.apple.Preview", "/tmp/portrait.png"))
  expect(within(dialog).queryByRole("button", { name: "Open in side panel" })).toBeNull()
})

test("a local source path in the title still enables Open", async () => {
  const open = vi.spyOn(opener, "openPath").mockResolvedValue()
  const view = render(<ImageLightbox />)
  mounted.push(view)
  act(() => openImageLightbox("data:image/png;base64,aGVsbG8=", "/tmp/report.html"))
  const dialog = view.getByRole("dialog")
  expect(within(dialog).getByRole("button", { name: "Open" })).not.toBeDisabled()
  fireEvent.click(within(dialog).getByRole("button", { name: "Open" }))
  await waitFor(() => expect(open).toHaveBeenCalledWith("/tmp/report.html"))
  expect(within(dialog).queryByRole("button", { name: "Open in side panel" })).toBeNull()
})

test.each([
  { width: 600, height: 2400, fittedWidth: 117, fittedHeight: 468 },
  { width: 2400, height: 600, fittedWidth: 768, fittedHeight: 192 }
])("fit mode contains $width × $height images and keeps manual zoom scrollable", ({ width, height, fittedWidth, fittedHeight }) => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500)
  const view = render(<ImageLightbox />)
  mounted.push(view)
  act(() => openImageLightbox("data:image/png;base64,aGVsbG8=", "Portrait"))
  const dialog = view.getByRole("dialog")
  const viewport = dialog.querySelector('[data-image-mode="fit"]')
  expect(viewport).not.toBeNull()
  expect(viewport?.className).toContain("overflow-hidden")
  const image = dialog.querySelector("img") as HTMLImageElement
  Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } })
  fireEvent.load(image)
  expect(image.style.width).toBe(`${fittedWidth}px`)
  expect(image.style.height).toBe(`${fittedHeight}px`)
  fireEvent.click(within(dialog).getByRole("button", { name: "Zoom" }))
  fireEvent.click(view.getByRole("menuitemradio", { name: "Fit width" }))
  expect(dialog.querySelector('[data-image-mode="width"]')?.className).toContain("overflow-auto")
  expect(image.style.maxWidth).toBe(`${width}px`)
  fireEvent.click(within(dialog).getByRole("button", { name: "Zoom" }))
  fireEvent.click(view.getByRole("menuitemradio", { name: "200%" }))
  expect(dialog.querySelector('[data-image-mode="zoom"]')?.className).toContain("overflow-auto")
  expect(image.style.width).toBe(`${width * 2}px`)
})

test("failed file actions report the error and keep the preview usable", async () => {
  vi.spyOn(files, "downloadChatFile").mockRejectedValue(new Error("Disk full"))
  const error = vi.spyOn(toast, "error").mockImplementation(() => "error")
  const view = render(<ImageLightbox />)
  mounted.push(view)
  act(() => openImageLightbox("data:image/png;base64,aGVsbG8=", "Portrait", "/tmp/portrait.png"))
  fireEvent.click(view.getByRole("button", { name: "Download portrait.png" }))
  await waitFor(() => expect(error).toHaveBeenCalledWith("Disk full"))
  expect(view.getByRole("dialog")).toBeDefined()
  fireEvent.click(view.getByRole("button", { name: "Close preview" }))
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull())
})

test("inline-only images materialize a local file, allow copy, and reset zoom", async () => {
  const view = render(<ImageLightbox />)
  mounted.push(view)
  act(() => openImageLightbox("data:image/png;base64,aGVsbG8=", "Inline"))
  expect(view.getByRole("button", { name: "Open" })).not.toBeDisabled()
  expect(view.queryByRole("button", { name: "Open in side panel" })).toBeNull()
  fireEvent.click(view.getByRole("button", { name: "Zoom" }))
  fireEvent.click(view.getByRole("menuitemradio", { name: "200%" }))
  act(() => openImageLightbox("data:image/png;base64,bmV4dA==", "Next"))
  expect(view.getByRole("button", { name: "Zoom" }).textContent).toContain("Fit")
  fireEvent.click(view.getByRole("button", { name: "Close preview" }))
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull())
})


test("history images open through a materialized cache file and copy from the image context menu", async () => {
  const open = vi.spyOn(opener, "openPath").mockResolvedValue()
  const view = render(<ImageLightbox />)
  mounted.push(view)
  act(() => openImageLightbox("data:image/png;base64,aGVsbG8=", "image.png"))
  fireEvent.click(view.getByRole("button", { name: "Open" }))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("chat_write_image_attachment", expect.any(Object)))
  await waitFor(() => expect(open).toHaveBeenCalledWith("/tmp/materialized.png"))
  fireEvent.contextMenu(view.getByRole("dialog").querySelector("img")!)
  fireEvent.click(view.getByRole("menuitem", { name: "Copy image" }))
  await waitFor(() => expect(writeImage).toHaveBeenCalled())
})
