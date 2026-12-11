import { readFileSync } from "node:fs"

import { expect, test } from "vitest"

/**
 * The four columns are separated by lightness alone (no borders, no shadows). Lock both the
 * monotonic step and the fact that the solid appearance preset reuses the very same ladder.
 */
const css = readFileSync("src/index.css", "utf8")
const workspaceCss = readFileSync("src/features/workspace/workspace.css", "utf8")

function block(pattern: RegExp): string {
  const match = css.match(pattern)
  if (match === null) throw new Error(`Missing CSS block for ${pattern}`)
  return match[0]
}

const light = block(/:root \{[\s\S]*?--chat-surface:[\s\S]*?\n\}/)
const dark = block(/\.dark \{[\s\S]*?--chat-surface:[\s\S]*?\n\}/)
const solidLight = block(/html\[data-appearance="solid"\] \{[\s\S]*?\n\}/)
const solidDark = block(/html\.dark\[data-appearance="solid"\] \{[\s\S]*?\n\}/)

const ladder = ["main-sidebar-surface", "chat-surface", "workspace-surface", "tree-surface"] as const

function hex(source: string, token: string): string {
  const match = source.match(new RegExp(`--${token}:\\s*(#[0-9a-fA-F]{6})`))
  if (match === null) throw new Error(`Missing --${token}`)
  return match[1]
}

function channel(value: string, index: number): number {
  return Number.parseInt(value.slice(1 + index * 2, 3 + index * 2), 16)
}

test.each([
  ["light", light, solidLight],
  ["dark", dark, solidDark]
])("%s columns rise monotonically and the solid preset agrees", (_name, theme, solid) => {
  const values = ladder.map((token) => hex(theme, token))
  expect(ladder.map((token) => hex(solid, token))).toEqual(values)
  for (let i = 1; i < values.length; i += 1) {
    for (let c = 0; c < 3; c += 1) {
      const diff = channel(values[i], c) - channel(values[i - 1], c)
      // Keep a real contrast floor on every channel so adjacent panels remain distinguishable on
      // dim or low-quality displays. Dark uses a deliberately stronger neutral step.
      expect(diff).toBeGreaterThan(0)
      expect(diff).toBeGreaterThanOrEqual(_name === "dark" ? 14 : 4)
    }
  }
})

test("the preview wrapper is column ③ while the real tree keeps its column ④ colour", () => {
  const panels = workspaceCss.match(/\.file-workspace-panel \{[\s\S]*?\}/g) ?? []
  expect(panels.length).toBeGreaterThanOrEqual(2)
  for (const panel of panels) expect(panel).not.toContain("var(--tree-surface)")
  const previewPanel = panels.find((panel) => panel.includes("var(--workspace-surface)"))
  expect(previewPanel).toBeDefined()
  const previewSplit = workspaceCss.match(/\.file-workspace-preview-surface,[\s\S]*?\}/)?.[0] ?? ""
  expect(previewSplit).toContain("var(--workspace-surface)")
  expect(workspaceCss).toContain(".file-workspace-tree .alwith-file-tree {\n  background: var(--tree-surface);")
})

test("Markdown preview typography follows the editor size and uses compact heading ratios", () => {
  expect(workspaceCss).toContain("font-size: var(--workspace-markdown-font-size, 13px)")
  expect(workspaceCss).toContain(".file-workspace-editor .alwith-markdown-view .ProseMirror :where(h1) {")
  expect(workspaceCss).toContain("font-size: 1.7em")
  expect(workspaceCss).toContain("font-size: 1.35em")
})
