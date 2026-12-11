// Self-audit for model-route invariants.
//
// The app writes the user's picker selection and the bridge's actual upstream model to different
// logs. A regression can leave both looking healthy in isolation: the picker says Qwen, the turn
// still hits Opus and returns 429. This scan correlates those records and fails the release gate
// before a user has to notice the mismatch.
//
// Usage:
//   bun scripts/audit-sessions.ts --days 7
//   bun scripts/audit-sessions.ts --days 30 --sessions
//   bun scripts/audit-sessions.ts --days 7 --sessions --strict

import { createReadStream, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"

type Finding = {
  severity: "high" | "medium"
  code: string
  message: string
  evidence: string[]
}

type Timed<T> = T & { at: number; line: string }

const args = process.argv.slice(2)
const days = numberArg("--days", 7)
const includeSessions = args.includes("--sessions")
const strict = args.includes("--strict")
const since = Date.now() - days * 24 * 60 * 60 * 1000
const appLog = join(homedir(), "Library/Logs/ai.alwith.u/ALWith U⁺.log")
const adapterLog = join(homedir(), "Library/Logs/ai.alwith.u/adapter-codex.log")
const sessionsRoot = join(homedir(), ".codex/sessions")

function numberArg(name: string, fallback: number): number {
  const index = args.indexOf(name)
  const value = index === -1 ? NaN : Number(args[index + 1])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function parseLogTime(line: string): number | null {
  const match = /^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2}:\d{2})\]/.exec(line)
  if (match === null) return null
  const at = Date.parse(`${match[1]}T${match[2]}`)
  return Number.isFinite(at) ? at : null
}

function upstreamModel(selection: string): string {
  if (!selection.startsWith("gateway:")) return selection
  const rest = selection.slice("gateway:".length)
  const separator = rest.indexOf(":")
  return separator === -1 ? rest : `${rest.slice(0, separator)}/${rest.slice(separator + 1)}`
}

function short(value: string, limit = 220): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`
}

async function* lines(path: string): AsyncGenerator<string> {
  const stream = createReadStream(path, { encoding: "utf8" })
  const reader = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY })
  try {
    for await (const line of reader) yield line
  } finally {
    reader.close()
    stream.destroy()
  }
}

async function auditAppLog(): Promise<Finding[]> {
  const sets: Timed<{ session: string; selected: string; requested: string }>[] = []
  const routes: Timed<{ model: string; gateway: string }>[] = []
  const errors: Timed<{ message: string }>[] = []
  const invariants: Timed<{ message: string }>[] = []
  for await (const line of lines(appLog)) {
    const at = parseLogTime(line)
    if (at === null || at < since) continue
    const set = /\[pending-model\] setConfig ok id=(\S+) model=(\S+) requested=(\S+)/.exec(line)
    if (set !== null) sets.push({ at, line, session: set[1]!, selected: set[2]!, requested: set[3]! })
    const route = /bridge: routed model=(\S+) gateway=(\S+)/.exec(line)
    if (route !== null) routes.push({ at, line, model: route[1]!, gateway: route[2]! })
    if (/切换厂商失败|Session provider did not match|Provider selection and rollback failed/.test(line))
      errors.push({ at, line, message: short(line) })
    if (line.includes("[route-invariant]"))
      invariants.push({ at, line, message: short(line) })
  }
  const findings: Finding[] = []
  for (const invariant of invariants) {
    findings.push({
      severity: "high",
      code: "runtime-route-invariant",
      message: "the adapter detected a prompt using a different model than the thread's applied model",
      evidence: [invariant.line]
    })
  }
  const seen = new Set<string>()
  for (const set of sets) {
    const next = routes.find((route) => route.at >= set.at && route.at - set.at <= 30_000)
    if (next === undefined) continue
    const selected = upstreamModel(set.selected)
    if (next.model === selected) continue
    const key = `${set.session}:${set.at}:${next.model}`
    if (seen.has(key)) continue
    seen.add(key)
    const laterError = errors.find((error) => error.at >= set.at && error.at - set.at <= 30_000)
    findings.push({
      severity: "high",
      code: "picker-route-mismatch",
      message: `picker selected ${set.selected} but the next bridge route was ${next.model}`,
      evidence: [
        `+${Math.round((next.at - set.at) / 1000)}s ${set.line}`,
        `+${Math.round((next.at - set.at) / 1000)}s ${next.line}`,
        ...laterError === undefined ? [] : [`+${Math.round((laterError.at - set.at) / 1000)}s ${laterError.line}`]
      ]
    })
  }
  return findings
}

async function auditAdapterLog(): Promise<Finding[]> {
  const findings: Finding[] = []
  for await (const line of lines(adapterLog)) {
    const at = Date.parse(/^\[([^\]]+)\]/.exec(line)?.[1] ?? "")
    if (!Number.isFinite(at) || at < since) continue
    if (line.includes("[route-invariant]")) {
      findings.push({
        severity: "high",
        code: "runtime-route-invariant",
        message: "the adapter corrected a prompt that was about to use a different model than the thread's applied model",
        evidence: [short(line, 700)]
      })
    } else if (/Session provider did not match|Provider selection and rollback failed/.test(line)) {
      findings.push({
        severity: "high",
        code: "adapter-provider-failure",
        message: "the adapter reported a provider-selection mismatch",
        evidence: [short(line, 700)]
      })
    }
  }
  return findings
}

function sessionFiles(): string[] {
  const files: string[] = []
  const walk = (directory: string): void => {
    let entries: string[] = []
    try { entries = readdirSync(directory) } catch { return }
    for (const entry of entries) {
      const path = join(directory, entry)
      try {
        const info = statSync(path)
        if (info.isDirectory()) walk(path)
        else if (entry.endsWith(".jsonl") && info.mtimeMs >= since) files.push(path)
      } catch { /* a session can be rotated while we scan */ }
    }
  }
  walk(sessionsRoot)
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs).slice(0, 50)
}

function classifyFailure(message: string): { code: string; severity: "high" | "medium"; label: string } | null {
  if (/not supported when using Codex with a ChatGPT account/i.test(message))
    return { code: "model-route-incompatible", severity: "high", label: "a gateway model was sent to the native ChatGPT route" }
  if (/429|too many requests|rate limit/i.test(message))
    return { code: "turn-rate-limit", severity: "medium", label: "the turn was rate-limited" }
  if (/502|503|504|bridge_upstream_|stream disconnected|stream closed before|idle timeout|network error|error sending request|upstream service temporarily unavailable|did not send response headers|temporary multimodal download failure/i.test(message))
    return { code: "upstream-interruption", severity: "high", label: "the upstream model service interrupted the turn" }
  if (/interrupted|aborted|cancelled|process exited|session closed|agent exited|agent replaced/i.test(message))
    return { code: "session-interruption", severity: "high", label: "the session was interrupted before completion" }
  if (/timed out|timeout/i.test(message))
    return { code: "upstream-timeout", severity: "high", label: "the turn timed out waiting for the model" }
  if (/usage policy|flagged as potentially violating|content filter/i.test(message))
    return { code: "policy-refusal", severity: "medium", label: "the provider refused the prompt by policy" }
  return null
}

async function auditSessions(): Promise<Finding[]> {
  const findings: Finding[] = []
  for (const file of sessionFiles()) {
    let lastSettings: Timed<{ model: string }> | null = null
    let lastTurn: Timed<{ model: string }> | null = null
    let lastAt = 0
    let session = file
    const active = new Map<string, { at: number; line: string }>()
    for await (const line of lines(file)) {
      let record: any
      try { record = JSON.parse(line) } catch { continue }
      if (record.type === "session_meta" && typeof record.payload?.id === "string") session = record.payload.id
      const at = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : NaN
      if (!Number.isFinite(at)) continue
      if (at < since) continue
      lastAt = at
      if (record.type === "event_msg" && record.payload?.type === "thread_settings_applied") {
        const model = record.payload.thread_settings?.model
        if (typeof model === "string") lastSettings = { at, line, model }
        continue
      }
      if (record.type === "turn_context" && typeof record.payload?.model === "string") {
        if (lastSettings !== null && at >= lastSettings.at && record.payload.model !== lastSettings.model) {
          findings.push({
            severity: "high",
            code: "turn-model-mismatch",
            message: `thread settings are ${lastSettings.model}, but turn started as ${record.payload.model}`,
            evidence: [`session ${session}`, `+${Math.round((at - lastSettings.at) / 1000)}s ${short(lastSettings.line)}`, short(line)]
          })
        }
        lastTurn = { at, line, model: record.payload.model }
        continue
      }
      if (record.type === "event_msg" && record.payload?.type === "task_started") {
        const turnId = record.payload.turn_id ?? record.payload.turn?.id
        if (typeof turnId === "string") active.set(turnId, { at, line })
        continue
      }
      if (record.type === "event_msg" && record.payload?.type === "task_complete") {
        const turnId = record.payload.turn_id ?? record.payload.turn?.id
        if (typeof turnId === "string") active.delete(turnId)
        const error = record.payload.error?.message
        if (typeof error !== "string") continue
        const failure = classifyFailure(error)
        if (failure !== null) {
          findings.push({
            severity: failure.severity,
            code: failure.code,
            message: `${failure.label}: ${short(error, 180)}`,
            evidence: [`session ${session}`, short(line)]
          })
        }
        if (!/429|rate limit|too many requests/i.test(error)) continue
        if (lastSettings === null || at - lastSettings.at > 120_000) continue
        if (lastTurn !== null && lastTurn.at >= lastSettings.at && lastTurn.model === lastSettings.model) continue
        findings.push({
          severity: "medium",
          code: "switch-then-429",
          message: `turn failed with 429 within 2 minutes of switching to ${lastSettings.model}; verify the actual route`,
          evidence: [`session ${session}`, `+${Math.round((at - lastSettings.at) / 1000)}s ${short(lastSettings.line)}`, short(line)]
        })
      }
    }
    // A turn that never receives a terminal event after ten minutes is an unresponsive session,
    // not a slow answer. Twenty minutes matches the app's idle watchdog.
    for (const [turnId, start] of active) {
      const duration = lastAt - start.at
      if (duration < 10 * 60_000) continue
      findings.push({
        severity: duration >= 20 * 60_000 ? "high" : "medium",
        code: "unresponsive-turn",
        message: `turn ${turnId} has no terminal event after ${Math.round(duration / 60_000)} minutes`,
        evidence: [`session ${session}`, short(start.line)]
      })
    }
  }
  return findings
}

const findings = [...await auditAppLog(), ...await auditAdapterLog(), ...(includeSessions ? await auditSessions() : [])]
if (findings.length === 0) {
  console.log(`Self-audit clean: no route, interruption, or unresponsive-session findings in the last ${days} days.`)
} else {
  const groups = new Map<string, Finding[]>()
  for (const finding of findings) {
    const key = `${finding.severity}:${finding.code}`
    groups.set(key, [...(groups.get(key) ?? []), finding])
  }
  console.log(`Self-audit found ${findings.length} issue(s) in ${groups.size} category(ies) in the last ${days} days:\n`)
  for (const group of groups.values()) {
    const first = group[0]!
    console.log(`${first.severity.toUpperCase()} ${first.code}: ${group.length} occurrence(s)`)
    for (const finding of group.slice(0, 3)) {
      console.log(`  ${finding.message}`)
      for (const evidence of finding.evidence.slice(0, 2)) console.log(`    ${evidence}`)
    }
    if (group.length > 3) console.log(`  … ${group.length - 3} more`)
    console.log("")
  }
}
const critical = new Set(["runtime-route-invariant", "picker-route-mismatch", "turn-model-mismatch"])
const blocking = findings.some((finding) =>
  finding.severity === "high" && (strict || critical.has(finding.code))
)
process.exitCode = blocking ? 1 : 0
