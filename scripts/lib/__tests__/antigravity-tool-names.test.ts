import { expect, test } from "bun:test"

import { isLoopbackToolName, stripMcpPrefix } from "../antigravity-tool-names"

test("recognizes the ACP-prefixed loopback MCP tool names", () => {
  expect(isLoopbackToolName("codex-tools_get_weather")).toBe(true)
  expect(isLoopbackToolName("mcp_codex-tools_get_weather")).toBe(true)
  expect(isLoopbackToolName("mcp__codex-tools_get_weather")).toBe(true)
  expect(isLoopbackToolName("get_weather")).toBe(false)
  expect(isLoopbackToolName("mcp_filesystem_read")).toBe(false)
})

test("strips only the transport prefix, never a user namespace", () => {
  expect(stripMcpPrefix("mcp_codex-tools_get_weather")).toBe("get_weather")
  expect(stripMcpPrefix("mcp__codex-tools_get_weather")).toBe("get_weather")
  expect(stripMcpPrefix("codex-tools_get_weather")).toBe("get_weather")
  expect(stripMcpPrefix("get_weather")).toBe("get_weather")
})
