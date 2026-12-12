import { CodexActivityGroup } from "@alwith/module-chat/activity"
import { type ActivityHost, ActivityHostProvider } from "@alwith/module-chat/activity-host"
import type { ToolUseBlock } from "@alwith/module-chat/group-blocks"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { expect, waitFor, within } from "storybook/test"

import { Button } from "../../src/components/ui/button"
import { ImageLightbox, openImageGallery, openImageLightbox } from "../../src/features/chat/dialogs/image-lightbox"
import i18n from "../../src/lib/i18n"

const image = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">
    <rect width="320" height="180" fill="#888"/>
  </svg>`
)}`

function ImagePreviewExample() {
  return (
    <>
      <Button variant="outline" onClick={() => openImageLightbox(image, "Preview image")}>Preview image</Button>
      <ImageLightbox />
    </>
  )
}

const meta = { title: "Windows/Images", component: ImagePreviewExample } satisfies Meta<typeof ImagePreviewExample>
export default meta
type Story = StoryObj<typeof meta>

export const PreviewCloseButton: Story = {
  play: async ({ canvasElement, canvas, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole("button", { name: "Preview image" }))
    const dialog = await body.findByRole("dialog")
    const close = within(dialog).getByRole("button", { name: "Close preview" })
    await waitFor(async () => {
      const box = close.getBoundingClientRect()
      await expect(box.width).toBeGreaterThanOrEqual(24)
      await expect(box.height).toBe(box.width)
      await expect(close.closest("header")).toContainElement(close)
      await expect(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest("button")).toBe(close)
    })
    await userEvent.click(close)
    await waitFor(async () => expect(body.queryByRole("dialog")).toBeNull())
    await userEvent.click(canvas.getByRole("button", { name: "Preview image" }))
    await userEvent.keyboard("{Escape}")
    await waitFor(async () => expect(body.queryByRole("dialog")).toBeNull())
  }
}

const screenshot = (width: number, height: number) => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#8b9baf"/>
    <rect y="90%" width="100%" height="10%" fill="#42566e"/>
  </svg>`
)}`

export const LongScreenshotFitsAndScrolls: Story = {
  render: () => (
    <>
      <Button variant="outline" onClick={() => openImageGallery([
        { src: screenshot(1500, 7500), alt: "Tall screenshot" },
        { src: screenshot(5000, 400), alt: "Wide screenshot" }
      ], 0)}>Preview screenshots</Button>
      <ImageLightbox />
    </>
  ),
  play: async ({ canvasElement, canvas, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole("button", { name: "Preview screenshots" }))
    const dialog = await body.findByRole("dialog")
    const viewport = dialog.querySelector<HTMLElement>("[data-image-mode]")!
    const expectFit = async (name: string, width: number, height: number) => {
      await waitFor(async () => {
        const picture = within(dialog).getByRole<HTMLImageElement>("img", { name })
        await expect(picture.naturalHeight).toBe(height)
        const bounds = picture.closest("[data-image-mode]")!.getBoundingClientRect()
        const box = picture.getBoundingClientRect()
        await expect(box.width).toBeGreaterThan(0)
        await expect(box.width / box.height).toBeCloseTo(width / height, 1)
        await expect(box.left).toBeGreaterThanOrEqual(bounds.left)
        await expect(box.top).toBeGreaterThanOrEqual(bounds.top)
        await expect(box.right).toBeLessThanOrEqual(bounds.right)
        await expect(box.bottom).toBeLessThanOrEqual(bounds.bottom)
      })
    }
    await expectFit("Tall screenshot", 1500, 7500)
    await userEvent.click(within(dialog).getByRole("button", { name: "Zoom" }))
    await userEvent.click(await body.findByRole("menuitemradio", { name: "Fit width" }))
    await waitFor(async () => {
      await expect(viewport.scrollWidth).toBe(viewport.clientWidth)
      await expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight * 2)
    })
    viewport.scrollTop = viewport.scrollHeight
    const tall = within(dialog).getByRole("img", { name: "Tall screenshot" })
    await expect(tall.getBoundingClientRect().bottom).toBeLessThanOrEqual(viewport.getBoundingClientRect().bottom + 1)
    await userEvent.click(within(dialog).getByRole("button", { name: "Next image" }))
    await expectFit("Wide screenshot", 5000, 400)
    await userEvent.keyboard("{Escape}")
    await waitFor(async () => expect(body.queryByRole("dialog")).toBeNull())
  }
}

function ImageActivityExample() {
  const host: ActivityHost = {
    t: (key, values) => i18n.t(key, { ...values, ns: "alwithChat" }),
    i18n: { language: i18n.language },
    openLink: () => {},
    Markdown: ({ text }) => <p>{text}</p>,
    loadImage: () => Promise.resolve(image),
    openImageGallery
  }
  const blocks: ToolUseBlock[] = Array.from({ length: 12 }, (_, index) => ({
    type: "tool_use",
    id: `gallery-${index}`,
    name: "view_image",
    title: `View image screenshot-${index}.png`,
    kind: "read",
    status: "completed",
    content: [
      {
        type: "content",
        content: { type: "resource_link", uri: `/tmp/screenshot-${index}.png`, name: `screenshot-${index}.png` }
      }
    ],
    locations: [{ path: `/tmp/screenshot-${index}.png` }],
    rawInput: { path: `/tmp/screenshot-${index}.png` },
    rawOutput: null
  }))
  return (
    <>
      <ActivityHostProvider host={host}>
        <CodexActivityGroup blocks={blocks} />
      </ActivityHostProvider>
      <ImageLightbox />
    </>
  )
}

export const ImageViewGallery: Story = {
  render: () => <ImageActivityExample />,
  play: async ({ canvasElement, canvas, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole("button", { name: "Viewed 12 images" }))
    await waitFor(async () => expect(canvas.getAllByRole("img")).toHaveLength(12))
    const thumbnail = canvas.getAllByRole("img")[0]
    await expect(thumbnail.getBoundingClientRect().width).toBe(80)
    await expect(thumbnail.getBoundingClientRect().height).toBe(80)
    const strip = thumbnail.closest(".codex-image-thumbnails")!
    await expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth)
    await userEvent.click(canvas.getByRole("button", { name: "screenshot-0.png" }))
    const dialog = await body.findByRole("dialog")
    await userEvent.click(within(dialog).getByRole("button", { name: "Next image" }))
    await expect(within(dialog).getByRole("img")).toHaveAttribute("alt", "screenshot-1.png")
    await userEvent.keyboard("{ArrowLeft}")
    await expect(within(dialog).getByRole("img")).toHaveAttribute("alt", "screenshot-0.png")
    await userEvent.keyboard("{Escape}")
    await waitFor(async () => expect(body.queryByRole("dialog")).toBeNull())
  }
}
