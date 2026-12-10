import { readFileSync } from "node:fs"

import { render, within } from "@testing-library/react"
import { expect, test } from "vitest"

import type { Theme } from "@/components/theme-provider"
import type { AccentId } from "../../accent-store"
import { AccentPicker, AppearanceThemePicker } from "../appearance-section"

const css = readFileSync("src/features/settings/settings.css", "utf8")

function renderThemes(theme: Theme) {
  const view = render(<AppearanceThemePicker theme={theme} onSelect={() => {}} />)
  return { container: view.container, buttons: within(view.container).getAllByRole("button") }
}

function renderAccents(accent: AccentId) {
  const view = render(<AccentPicker accent={accent} onSelect={() => {}} />)
  return { container: view.container, buttons: within(view.container).getAllByRole("button") }
}

test("the appearance picker offers exactly light, dark and system", () => {
  const { buttons } = renderThemes("light")
  expect(buttons).toHaveLength(3)
  expect(buttons[0]).toHaveAttribute("aria-pressed", "true")
  expect(buttons[1]).toHaveAttribute("aria-pressed", "false")
  expect(buttons[2]).toHaveAttribute("aria-pressed", "false")
})

test("each appearance card reflects the stored theme without touching the accent", () => {
  expect(renderThemes("light").buttons[0]).toHaveAttribute("aria-pressed", "true")
  expect(renderThemes("dark").buttons[1]).toHaveAttribute("aria-pressed", "true")
  expect(renderThemes("system").buttons[2]).toHaveAttribute("aria-pressed", "true")
})

test("the accent picker offers the five brand colours", () => {
  const { buttons } = renderAccents("yup-red")
  expect(buttons).toHaveLength(5)
  expect(buttons[0]).toHaveAttribute("aria-pressed", "true")
})

test("only the stored accent is selected", () => {
  const { buttons } = renderAccents("sky")
  expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual([
    "false",
    "false",
    "false",
    "false",
    "true"
  ])
})

test("theme and accent choices use the compact settings layout instead of oversized preview cards", () => {
  const themes = renderThemes("light").container
  const accents = renderAccents("yup-red").container
  expect(themes.querySelector(".appearance-theme-grid")).not.toBeNull()
  expect(themes.querySelector(".appearance-mini-window")).not.toBeNull()
  expect(accents.querySelector(".appearance-accent-grid")).not.toBeNull()
  expect(css).toContain(".appearance-choice-layout")
  expect(css).toContain("aspect-ratio: 16 / 9")
  expect(css).not.toContain("aspect-[4/3]")
})

test("the selected option carries the check badge", () => {
  expect(renderThemes("dark").buttons[1].querySelectorAll("svg")).toHaveLength(1)
  expect(renderThemes("dark").buttons[0].querySelectorAll("svg")).toHaveLength(0)
  expect(renderAccents("coral").buttons[2].querySelectorAll("svg")).toHaveLength(1)
  expect(renderAccents("coral").buttons[0].querySelectorAll("svg")).toHaveLength(0)
})
