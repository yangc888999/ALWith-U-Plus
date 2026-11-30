import { readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, test } from "vitest"

const styles = readFileSync(join(__dirname, "../../../../index.css"), "utf8")

test("the docked navigation leaves the page surface visible", () => {
  expect(styles).toMatch(/\[data-slot="sidebar-wrapper"\]\s*\{\s*background-color:\s*transparent;\s*\}/)
  expect(styles).toMatch(/\n\[data-slot="sidebar"\]\s*\{\s*background-color:\s*transparent;\s*\}/)
  expect(styles).not.toMatch(
    /\n\[data-slot="sidebar"\]\s*\{\s*background-color:\s*color-mix\(in srgb, var\(--sidebar\) 90%, transparent\);\s*\}/
  )
})

test("the solid dark theme follows the neutral WorkBuddy gray scale", () => {
  const dark = /\.dark\s*\{([^}]*)\}/.exec(styles)?.[1] ?? ""
  expect(dark).toContain("--foreground: #ffffff")
  expect(dark).toContain("--background: #1f1f1f")
  expect(dark).toContain("--sidebar: #171717")
  expect(dark).toContain("--border: #484848")
  expect(dark).toContain("--composer-surface: #343434")
  expect(dark).not.toContain("--foreground: oklch(0.985")

  const solid = /html\.dark\[data-appearance="solid"\]\s*\{([^}]*)\}/.exec(styles)?.[1] ?? ""
  expect(solid).toContain("--background: #1f1f1f")
  expect(solid).toContain("--sidebar: #171717")
  expect(solid).toContain("--border: #484848")
  expect(solid).toContain("--composer-surface: #343434")
  expect(solid).not.toContain("--background: #000")
})

test("the floating navigation paints a separate surface over the chat", () => {
  expect(styles).toMatch(
    /\[data-sidebar-mode="floating"\] \[data-slot="sidebar"\]\s*\{\s*background-color:\s*var\(--background\);\s*\}/
  )
})
