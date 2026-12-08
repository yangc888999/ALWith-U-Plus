import { describe, expect, test } from "vitest"

import { ACCENT_PRESETS, normalizeAccentId } from "../accent-store"

describe("accent presets", () => {
  test("the picker offers the five brand colours", () => {
    expect(ACCENT_PRESETS.map((preset) => preset.id)).toEqual(["yup-red", "emerald", "coral", "peach", "sky"])
  })

  test("every swatch declares legible ink instead of relying on the theme foreground", () => {
    expect(ACCENT_PRESETS.map((preset) => [preset.id, preset.ink])).toEqual([
      ["yup-red", "#ffffff"],
      ["emerald", "#061e19"],
      ["coral", "#2a1206"],
      ["peach", "#2a1206"],
      ["sky", "#06182a"]
    ])
  })

  test("unknown and retired presets migrate to the brand default", () => {
    expect(normalizeAccentId("linen-gray")).toBe("yup-red")
    expect(normalizeAccentId("warm-brown")).toBe("yup-red")
    expect(normalizeAccentId("invalid")).toBe("yup-red")
    expect(normalizeAccentId("emerald")).toBe("emerald")
    expect(normalizeAccentId("snow-white")).toBe("yup-red")
    expect(normalizeAccentId("elegant-black")).toBe("yup-red")
    expect(normalizeAccentId("yup-red")).toBe("yup-red")
  })
})
