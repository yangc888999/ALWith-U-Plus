import { describe, expect, test } from "vitest"

import { ACCENT_PRESETS, normalizeAccentId } from "../accent-store"

describe("accent presets", () => {
  test("the picker keeps only the restrained work presets", () => {
    expect(ACCENT_PRESETS.map((preset) => preset.id)).toEqual(["elegant-black", "snow-white", "yup-red", "emerald"])
  })

  test("every swatch declares legible ink instead of relying on the theme foreground", () => {
    expect(ACCENT_PRESETS.map((preset) => [preset.id, preset.ink])).toEqual([
      ["elegant-black", "#ffffff"],
      ["snow-white", "#1a1d24"],
      ["yup-red", "#1a1d24"],
      ["emerald", "#1a1d24"]
    ])
  })

  test("unknown presets migrate to the restrained default", () => {
    expect(normalizeAccentId("linen-gray")).toBe("emerald")
    expect(normalizeAccentId("warm-brown")).toBe("emerald")
    expect(normalizeAccentId("invalid")).toBe("emerald")
    expect(normalizeAccentId("emerald")).toBe("emerald")
    expect(normalizeAccentId("sky-blue")).toBe("emerald")
    expect(normalizeAccentId("yup-red")).toBe("yup-red")
  })
})
