import { spawn } from "node:child_process"
import { resolve } from "node:path"
import { createInterface } from "node:readline"

const args = process.argv.slice(2)
const binary = args[args.indexOf("--binary") + 1]
const model = args[args.indexOf("--model") + 1]
if (!args.includes("--binary") || !binary || !args.includes("--model") || !model)
  throw new Error("Usage: bun scripts/live-gemini.ts --binary <official ACP binary> --model <catalog model>")

const marker = `GEMINI_TOOL_${crypto.randomUUID().replaceAll("-", "")}`
const requestId = `review_${crypto.randomUUID()}`
const child = spawn(
  process.execPath,
  ["--no-install", resolve("src-tauri/resources/antigravity/bridge.js"), "--binary", binary],
  {
    stdio: ["pipe", "pipe", "pipe"],
    detached: true
  }
)
let toolCount = 0
let text = ""
let observedFailure = ""
const send = (value: unknown) => child.stdin.write(`${JSON.stringify(value)}\n`)
const lines = createInterface({ input: child.stdout })
const outcome = new Promise<void>((done, fail) => {
  child.on("error", fail)
  child.on("exit", (code) => fail(new Error(`Gemini bridge exited before completion: ${code}`)))
  child.stderr.on("data", (chunk: Buffer) => {
    const line = chunk.toString()
    if (line.includes("User location is not supported")) observedFailure = "Google rejected the current region"
  })
  lines.on("line", (line) => {
    try {
      const event = JSON.parse(line) as Record<string, any>
      if (event.type === "error") throw new Error(String(event.message))
      if (event.type === "tool_call") {
        if (event.toolCall.name !== "review_echo" || toolCount !== 0)
          throw new Error("Unexpected or duplicate tool invocation")
        const input = JSON.parse(event.toolCall.arguments) as { marker?: unknown }
        if (input.marker !== marker || typeof event.toolCall.callId !== "string")
          throw new Error("Tool arguments or suspended call ID did not match")
        toolCount++
        console.log("Gemini requested the declared read-only echo tool exactly once")
        send({
          type: "turn",
          requestId: `${requestId}_continuation`,
          model,
          effort: null,
          prompt: [],
          toolResults: [{ callId: event.toolCall.callId, output: marker }]
        })
      }
      if (event.type === "delta") text += String(event.text)
      if (event.type === "done") {
        if (toolCount !== 1 || !text.includes(marker))
          throw new Error("Gemini completed without a verified tool round trip")
        console.log("Gemini tool round trip and final answer verified")
        done()
      }
    } catch (error) {
      fail(error)
    }
  })
})
let timeout: ReturnType<typeof setTimeout> | undefined
try {
  send({
    type: "turn",
    requestId,
    model,
    effort: null,
    prompt: [
      {
        type: "text",
        text: `Call the supplied review_echo tool exactly once with marker ${marker}. After receiving its tool result, reply with exactly that result. Do not use other tools or access any files.`
      }
    ],
    tools: [
      {
        type: "function",
        name: "review_echo",
        description: "Read-only echo for integration verification; returns its input without side effects.",
        parameters: {
          type: "object",
          properties: { marker: { type: "string" } },
          required: ["marker"],
          additionalProperties: false
        }
      }
    ]
  })
  await Promise.race([
    outcome,
    new Promise<never>((_, fail) => {
      timeout = setTimeout(
        () => fail(new Error(observedFailure || "Gemini live check timed out after 90 seconds")),
        90_000
      )
    })
  ])
} finally {
  clearTimeout(timeout)
  lines.close()
  child.stdin.end()
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, "SIGTERM")
    } catch {}
  }
}
