/** The official ACP prefixes MCP tools with `mcp_`; both forms are still our loopback server. */
export function isLoopbackToolName(name: string): boolean {
  return name.replace(/^mcp__?/, "").startsWith("codex-tools_")
}

export function stripMcpPrefix(name: string): string {
  return name.replace(/^mcp__?/, "").replace(/^codex-tools_/, "")
}
