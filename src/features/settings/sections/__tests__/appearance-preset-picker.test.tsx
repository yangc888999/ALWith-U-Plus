import { render, within } from "@testing-library/react"
import { expect, test } from "vitest"

import type { ResolvedTheme, Theme } from "@/components/theme-provider"
import type { AccentId } from "../../accent-store"
import { AppearancePresetPicker } from "../appearance-section"

function renderPicker(theme: Theme, resolvedTheme: ResolvedTheme, accent: AccentId = "snow-white") {
  const view = render(
    <AppearancePresetPicker theme={theme} resolvedTheme={resolvedTheme} accent={accent} onSelect={() => {}} />
  )
  return {
    container: view.container,
    buttons: within(view.container).getAllByRole("button")
  }
}

test("the picker exposes exactly five themes", () => {
  const { buttons } = renderPicker("light", "light")
  expect(buttons).toHaveLength(5)
  expect(buttons.every((button) => (button.textContent ?? "").trim().length > 0)).toBe(true)
})

test("a neutral accent selects the matching light/dark/system card", () => {
  expect(renderPicker("light", "light", "snow-white").buttons[0]).toHaveAttribute("aria-pressed", "true")
  expect(renderPicker("dark", "dark", "elegant-black").buttons[1]).toHaveAttribute("aria-pressed", "true")
  expect(renderPicker("system", "dark", "elegant-black").buttons[2]).toHaveAttribute("aria-pressed", "true")
})

test("brand accents are the sole selected card and keep the current appearance", () => {
  const dark = renderPicker("dark", "dark", "emerald")
  expect(dark.buttons[1]).toHaveAttribute("aria-pressed", "false")
  expect(dark.buttons[4]).toHaveAttribute("aria-pressed", "true")

  const light = renderPicker("light", "light", "yup-red")
  expect(light.buttons[0]).toHaveAttribute("aria-pressed", "false")
  expect(light.buttons[3]).toHaveAttribute("aria-pressed", "true")
})

test("the selected card carries the check badge", () => {
  const { buttons } = renderPicker("dark", "dark", "elegant-black")
  expect(buttons[1].querySelector("svg")).not.toBeNull()
  expect(buttons[1].querySelectorAll("svg")).toHaveLength(1)
  expect(buttons[0].querySelectorAll("svg")).toHaveLength(0)
})
