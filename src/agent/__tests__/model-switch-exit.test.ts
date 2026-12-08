import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

import { expect, test } from "vitest"

const ROOT = join(process.cwd(), "src/features")

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path)
    return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [path] : []
  })
}

test("feature code has no private session-model write outside the shared exit", () => {
  const offenders = sourceFiles(ROOT).filter((path) => {
    // The composer wrapper is the single UI-facing call site; it delegates to
    // `client.switchSessionModel`, never to setConfig.
    if (path.endsWith("/composer/select-session-model.ts")) return false
    const source = readFileSync(path, "utf8")
    return /setConfig\([^)]*["']model["']/m.test(source) || /writeModelSelection\(/m.test(source)
  })
  expect(offenders).toEqual([])
})

test("the shared UI wrapper delegates to the single public switch entry", () => {
  const source = readFileSync(join(ROOT, "chat/composer/select-session-model.ts"), "utf8")
  expect(source).toContain("client.switchSessionModel")
  expect(source).not.toContain('client.setConfig')
})
