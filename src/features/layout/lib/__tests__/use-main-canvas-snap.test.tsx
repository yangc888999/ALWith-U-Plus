import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

/**
 * A collapsed sidebar changes the CSS width of every column. Geometry arithmetic alone used to
 * translate the chat screen a sidebar-width too far, leaving a blank strip on the right (2026-11-18
 * resolution report). Snap positions must come from the rendered slides, as a carousel measures
 * them, so the conversation always lands flush with the viewport.
 */
vi.mock("@/lib/trackpad-preference", () => ({ useThreeFingerSwipeEnabled: () => false }))
vi.mock("@/bindings", () => ({
  events: { "trackpad-gesture": { listen: vi.fn(() => Promise.resolve(() => {})) } }
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))

import i18n, { initI18n } from "@/lib/i18n"

import { useMainCanvas } from "../use-main-canvas"

await initI18n("en")

let chatOffsetLeft = 1513 // the shared sidebar's left edge = leading = 1672 - 159
let viewportWidth = 1672

function Harness({ pinned, railSpace }: { pinned: boolean; railSpace?: number }) {
  const canvas = useMainCanvas("main", pinned, undefined, false, railSpace)
  return (
    <div ref={canvas.ref} data-testid="root" data-rail-show={pinned ? undefined : ""}>
      <div ref={canvas.navigationRef} />
      <div className="main-screen-track" style={canvas.trackStyle} data-testid="track">
        <div className="main-screen-leading" data-snap-region="leading" />
        <div className="main-sidebar-shell" data-snap-region="chat" />
        <div className="main-screen-content">
          <div data-snap-region="preview" />
        </div>
      </div>
      <button type="button" onClick={() => {
        canvas.context.setWorkspace({ chat: 1100, preview: 900, visible: true, maximized: false })
        canvas.context.navigate("preview")
      }}>Open preview</button>
      <output aria-label="Canvas budget">{canvas.context.budget}</output>
    </div>
  )
}

beforeEach(() => {
  chatOffsetLeft = 1513
  viewportWidth = 1672
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => viewportWidth)
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => 159)
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    // The sidebar sits at the track's inline padding (leading); the content column starts after it.
    if (this.classList.contains("main-sidebar-shell")) return chatOffsetLeft
    if (this.dataset.snapRegion === "preview") return 2300
    return 0
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

test("the chat snap uses the rendered content position, not the geometry estimate", async () => {
  render(<Harness pinned />)
  await waitFor(() => expect(screen.getByTestId("track").style.transform).toContain("-1513px"))
})

test("RTL snaps measure from the right edge of the slide", async () => {
  await i18n.changeLanguage("ar")
  try {
    chatOffsetLeft = 100
    render(<Harness pinned />)
    await waitFor(() => expect(screen.getByTestId("track").style.transform).toContain("(1413px,"))
  } finally {
    cleanup()
    await i18n.changeLanguage("en")
  }
})

test("after collapsing the sidebar the snap follows the new DOM position with no blank strip", async () => {
  const view = render(<Harness pinned />)
  await waitFor(() => expect(screen.getByTestId("track").style.transform).toContain("-1513px"))
  // The sidebar collapses: geometry would say stops[1] = full viewport (1672), but the content
  // column still starts at 1513. The translate must follow the DOM, else 159px stays blank.
  chatOffsetLeft = 1513
  view.rerender(<Harness pinned={false} />)
  await waitFor(() => expect(screen.getByTestId("track").style.transform).toContain("-1513px"))
  expect(screen.getByTestId("track").style.transform).not.toContain("-1672px")
})

test("the collapsed preview offset and content budget both follow the measured rail width", async () => {
  const view = render(<Harness pinned={false} railSpace={80} />)
  fireEvent.click(screen.getByRole("button", { name: "Open preview" }))
  await waitFor(() => expect(screen.getByTestId("track").style.transform).toContain("-2220px"))
  expect(screen.getByLabelText("Canvas budget")).toHaveTextContent("1592")

  view.rerender(<Harness pinned={false} railSpace={64} />)
  await waitFor(() => expect(screen.getByTestId("track").style.transform).toContain("-2236px"))
  expect(screen.getByLabelText("Canvas budget")).toHaveTextContent("1608")
})
