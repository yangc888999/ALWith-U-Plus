import { afterEach, expect, test, vi } from "vitest"

import { clearGroupControl, setGroupPaused } from "@/lib/group-runtime"
import { setPendingPlan } from "@/lib/pending-plan"

import { CodexClient } from "../client"
import { createFakeAgent } from "./fake-agent"
import { FakeHubPort } from "./fake-runtime-client"

const clients: CodexClient[] = []
afterEach(() => {
  for (const client of clients.splice(0)) {
    for (const id of Object.keys(client.state.sessions)) {
      clearGroupControl(id)
      setPendingPlan(id, null)
    }
    client.disconnect()
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function setup() {
  const fake = createFakeAgent()
  const port = new FakeHubPort(() => fake.app)
  const client = new CodexClient(() => Promise.resolve(port), { agentId: "codex", launch: { engine: "codex" } })
  clients.push(client)
  await client.connect()
  return { fake, port, client }
}

test("many idle conversations are bounded without deleting their saved histories or sidebar entries", async () => {
  const { client, fake } = await setup()
  const ids: string[] = []
  for (let index = 0; index < 24; index++) {
    const id = await client.newSession(`/tmp/cache-${index}`, { draft: false })
    ids.push(id)
    await fake.pushUpdate(id, {
      sessionUpdate: "agent_message",
      messageId: `answer-${index}`,
      content: [{ type: "text", text: `${index}: ${"history ".repeat(4096)}` }]
    })
  }
  await vi.waitFor(() => expect(client.session(ids.at(-1)!).items.length).toBeGreaterThan(0))
  const before = JSON.stringify(client.state.sessions).length
  const released = await client.trimSessionCache(2, () => new Set(), 0)
  expect(released).toHaveLength(22)
  expect(Object.keys(client.state.sessions)).toHaveLength(2)
  expect(JSON.stringify(client.state.sessions).length).toBeLessThan(before / 5)
  expect(fake.deleted.size).toBe(0)
  expect(ids.every((id) => client.state.sessionList.some((row) => row.sessionId === id))).toBe(true)
  await client.open(released[0], client.state.sessionList.find((row) => row.sessionId === released[0])!.cwd)
  expect(client.session(released[0]).attached).toBe(true)
  expect(fake.deleted.size).toBe(0)
})

test("running tasks, pending approval, both windows, drafts, voice and explicitly pinned input are never reclaimed", async () => {
  const { client, fake } = await setup()
  const main = await client.newSession("/tmp/main")
  const floating = await client.newSession("/tmp/floating", null, "chat")
  const running = await client.newSession("/tmp/running", { draft: false })
  const approval = await client.newSession("/tmp/approval", { draft: false })
  const draft = await client.newSession("/tmp/draft", { draft: true })
  const voice = await client.newSession("/tmp/voice", { draft: false })
  const unsent = await client.newSession("/tmp/unsent", { draft: false })
  const paused = await client.newSession("/tmp/paused-discussion", { draft: false })
  const planning = await client.newSession("/tmp/awaiting-plan-approval", { draft: false })
  setGroupPaused(paused, true)
  setPendingPlan(planning, { plan: "Review before running", request: "Prepare a plan" })
  const idle = await client.newSession("/tmp/idle", { draft: false })
  const stopVoice = client.onRealtime(voice, () => {})
  await fake.pushUpdate(running, { sessionUpdate: "state_update", state: "running" })
  await fake.pushUpdate(approval, { sessionUpdate: "state_update", state: "requires_action" })
  await vi.waitFor(() => expect(client.session(approval).state).toBe("requires_action"))
  const released = await client.trimSessionCache(0, () => new Set([unsent]), 0)
  expect(released).toEqual([idle])
  expect(
    [main, floating, running, approval, draft, voice, unsent, paused, planning].every((id) => client.holds(id))
  ).toBe(true)
  expect(fake.cancels).toEqual([])
  stopVoice()
  stopVoice()
})

test("a remembered model is restored after its idle conversation is reclaimed", async () => {
  const { client } = await setup()
  const id = await client.newSession("/tmp/remember-model", { draft: false })
  await client.setConfig(id, "model", "chosen-model")
  await client.newSession("/tmp/current-main")
  expect(await client.trimSessionCache(0, () => new Set(), 0)).toContain(id)
  await client.open(id, "/tmp/remember-model")
  await vi.waitFor(() => expect(client.session(id).configOptions[0]?.currentValue).toBe("chosen-model"))
})

test("recent history stays warm until the quiet period has elapsed", async () => {
  const { client } = await setup()
  const id = await client.newSession("/tmp/recent", { draft: false })
  expect(await client.trimSessionCache(0)).toEqual([])
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000)
  expect(await client.trimSessionCache(0)).toEqual([])
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000 + 1_000)
  expect(await client.trimSessionCache(0)).toEqual([id])
})

test("reclaiming an idle projection never closes or deletes the native conversation", async () => {
  const { client, port, fake } = await setup()
  const id = await client.newSession("/tmp/reopen-cache", { draft: false })
  const request = vi.spyOn(port, "acpRequest")
  expect(await client.trimSessionCache(0, () => new Set(), 0)).toEqual([id])
  expect(
    request.mock.calls.some((call) => ["session/close", "session/delete", "session/cancel"].includes(call[1]))
  ).toBe(false)
  await client.open(id, "/tmp/reopen-cache")
  expect(client.session(id).attached).toBe(true)
  expect(fake.deleted.size).toBe(0)
})

test("a retired idle projection does not regrow from delayed background updates", async () => {
  const { client, fake } = await setup()
  const id = await client.newSession("/tmp/stale-cache-update", { draft: false })
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  expect(await client.trimSessionCache(0, () => new Set(), 0)).toEqual([id])
  await fake.pushUpdate(id, {
    sessionUpdate: "agent_message",
    messageId: "late",
    content: [{ type: "text", text: "late cached output" }]
  })
  await vi.advanceTimersByTimeAsync(100)
  expect(client.holds(id)).toBe(false)
})
