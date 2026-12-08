import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, test } from "vitest"

import en from "@/locales/en.json"
import zhCN from "@/locales/zh-CN.json"

const ROOT = join(process.cwd(), "src/features/automation")

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path)
    return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [path] : []
  })
}

function at(source: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((value, part) => {
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined
  }, source)
}

function keysIn(source: string): Set<string> {
  const keys = new Set<string>()
  for (const match of source.matchAll(/["'](automation\.[A-Za-z0-9_.-]+)["']/g)) {
    if (match[1] !== undefined) keys.add(match[1])
  }
  return keys
}

test("every automation copy key used by the UI exists in both shipped locales", () => {
  const used = new Set<string>()
  for (const file of sourceFiles(ROOT)) {
    for (const key of keysIn(readFileSync(file, "utf8"))) used.add(key)
  }

  const missingZh = [...used].filter((key) => at(zhCN, key) === undefined).sort()
  const missingEn = [...used].filter((key) => at(en, key) === undefined).sort()

  expect(missingZh).toEqual([])
  expect(missingEn).toEqual([])
})

test("the scheduled-task status and run-history copy is translated", () => {
  const required = [
    "automation.lastRun",
    "automation.runStatusSuccess",
    "automation.runStatusFailed",
    "automation.runStatusRunning",
    "automation.runStatusWaiting",
    "automation.runStatusDeliveryFailed",
    "automation.runStatusAlertFailed",
    "automation.runStatusNoContent",
    "automation.runBriefDeliveryFailed",
    "automation.runBriefAlertFailed",
    "automation.runScriptDelivered",
    "automation.runInconsistentDelivery"
  ]
  for (const key of required) {
    expect(at(zhCN, key), `zh-CN ${key}`).toEqual(expect.any(String))
    expect(at(en, key), `en ${key}`).toEqual(expect.any(String))
  }
})
