import { render } from "@testing-library/react"
import { expect, test } from "vitest"

import { OnlineBiGlyph } from "../feature-glyphs"

test("online BI uses a trend curve rather than the bar-chart dashboard glyph", () => {
  const view = render(<OnlineBiGlyph />)
  const glyph = view.container.querySelector('[data-feature-glyph="online-bi"]')
  if (glyph === null) throw new Error("Online BI glyph is missing")

  expect(glyph.querySelector("rect")).toBeNull()
  expect(glyph.querySelectorAll("path")).toHaveLength(2)
  expect(glyph.querySelectorAll("circle")).toHaveLength(4)
})
