import { readFileSync } from "node:fs"

import { render, screen } from "@testing-library/react"
import { expect, test } from "vitest"

import { Toolbar } from "../components/Toolbar"

/**
 * The toolbar's mode switch is shared by Markdown and HTML. These checks lock both the React
 * contract (mode state, ghost cancel, dirty marker) and the CSS contract that stopped the label
 * from collapsing to one Chinese glyph per line in a narrow pane.
 */
const css = readFileSync("src/index.css", "utf8")
const workspaceCss = readFileSync("src/features/workspace/workspace.css", "utf8")

test("primary and ghost actions expose mode, dirty and cancel state", () => {
  render(
    <Toolbar
      ariaLabel="Mode switch"
      items={[
        {
          key: "preview",
          variant: "primary",
          icon: <span />,
          label: "编辑",
          title: "编辑",
          pressed: false
        },
        {
          key: "edit",
          variant: "primary",
          icon: <span />,
          label: "保存",
          title: "保存",
          pressed: true,
          dirty: true,
          keepSelection: false
        },
        {
          key: "cancel",
          variant: "ghost",
          icon: <span />,
          label: "取消",
          title: "取消",
          keepSelection: false
        }
      ]}
    />
  )
  const preview = screen.getByRole("button", { name: "编辑" })
  const save = screen.getByRole("button", { name: "保存" })
  const cancel = screen.getByRole("button", { name: "取消" })
  expect(preview).toHaveClass("alwith-toolbar-btn--primary")
  expect(preview).toHaveAttribute("aria-pressed", "false")
  expect(preview).not.toHaveAttribute("data-dirty")
  expect(save).toHaveAttribute("aria-pressed", "true")
  expect(save).toHaveAttribute("data-dirty", "true")
  expect(cancel).toHaveClass("alwith-toolbar-btn--ghost")
  expect(preview.lastElementChild?.textContent).toBe("编辑")
})

test("an empty toolbar does not reserve preview space", () => {
  const view = render(<Toolbar ariaLabel="HTML formatting" items={[]} />)
  expect(view.container.querySelector('[role="toolbar"]')).toBeNull()
})

test("toolbar CSS keeps the mode label horizontal and hides unused preview actions", () => {
  expect(css).toMatch(
    /\.alwith-markdown-action\.alwith-toolbar-btn--primary\s*\{[^}]*flex:\s*0 0 auto[^}]*white-space:\s*nowrap/s
  )
  expect(css).toMatch(
    /\.alwith-markdown-action\.alwith-toolbar-btn--primary\s*>\s*span\s*\{[^}]*white-space:\s*nowrap/s
  )
  expect(css).toContain("background: color-mix(in oklab, var(--wysiwyg-accent) 22%, transparent)")
  expect(css).toContain("border: 1px solid color-mix(in oklab, var(--wysiwyg-accent) 34%, transparent)")
  expect(css).toContain("outline: 2px solid var(--wysiwyg-accent)")
  expect(css).toContain("inset 0 -2px 0 0 var(--wysiwyg-accent)")
  expect(css).toContain('[data-dirty="true"]::before')
  expect(css).toContain("background: color-mix(in oklab, var(--wysiwyg-accent) 14%, transparent)")
  expect(css).toContain('.alwith-wysiwyg-toolbar[data-editing="false"] .alwith-markdown-action:disabled')
  expect(css).toContain('.alwith-wysiwyg-toolbar[data-editing="false"] .alwith-wysiwyg-separator')
})

test("file-tree menu rows keep one fixed type scale across portal submenus", () => {
  const rowRule = workspaceCss.match(/\.alwith-tree-menu \[role="menuitem"\]\s*\{[\s\S]*?\}/)?.[0]
  expect(rowRule).toContain("font-size: 13px")
  expect(rowRule).toContain("line-height: 20px")
  expect(rowRule).not.toContain("font: inherit")
})

test("portal menus keep a fixed chrome type scale", () => {
  expect(css).toContain('[data-slot="context-menu-sub-content"]')
  expect(css).toContain('[data-slot="dropdown-menu-sub-content"]')
  expect(css).toContain("font-size: 13px")
  expect(css).toContain("line-height: 20px")
  expect(css).toContain("font-size: 11px")
})

test("the edit button follows the selected appearance accent", () => {
  expect(css).toContain("--wysiwyg-accent: var(--settings-accent)")
  expect(css).toContain("--wysiwyg-accent: var(--foreground)")
  const primary = css.match(
    /\.alwith-wysiwyg-toolbar \.alwith-markdown-action\.alwith-toolbar-btn--primary \{[\s\S]*?\}/
  )?.[0]
  expect(primary).toBeDefined()
  expect(primary).toContain("var(--wysiwyg-accent)")
  const focus = css.match(/\.alwith-wysiwyg-toolbar \.alwith-markdown-action:focus-visible \{[\s\S]*?\}/)?.[0]
  expect(focus).toContain("var(--wysiwyg-accent)")
})

test("preview/source mode uses an underline instead of a filled icon background", () => {
  expect(workspaceCss).toMatch(
    /\.file-workspace-editor\s+\.alwith-editor-mode-toggle\s+button\[aria-pressed=['"]true['"]\]/
  )
  expect(workspaceCss).toContain("background: transparent")
  expect(workspaceCss).toMatch(
    /\.file-workspace-editor\s+\.alwith-editor-mode-toggle\s+button\[aria-pressed=['"]true['"]\]::after/
  )
  expect(workspaceCss).toContain("height: 2px")
})
