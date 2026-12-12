import { expect, test } from "bun:test"

import { releaseNotes } from "../../release-notes"

test("uses only the requested version and preserves its Markdown", () => {
  const changelog = "# Changes\r\n\r\n## v1.9.6\r\n\r\n### Fixes\r\n\r\n- 修复 **预览**  \r\n  continuation\r\n\r\n## v1.9.5\r\n\r\n- Earlier\r\n"
  expect(releaseNotes(changelog, "v1.9.6")).toBe("### Fixes\n\n- 修复 **预览**  \n  continuation")
  expect(releaseNotes(changelog, "v1.9.5")).toBe("- Earlier")
})

test("fails closed on missing, duplicate, or empty release notes", () => {
  expect(() => releaseNotes("## v1.9.66\n- Different release", "v1.9.6")).toThrow("exactly one")
  expect(() => releaseNotes("## v1.9.6\n- First\n## v1.9.6\n- Second", "v1.9.6")).toThrow("exactly one")
  expect(() => releaseNotes("## v1.9.6\n\n", "v1.9.6")).toThrow("no notes")
})
