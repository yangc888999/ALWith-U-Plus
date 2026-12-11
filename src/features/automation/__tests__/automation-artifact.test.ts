import { expect, test } from "vitest"

import { artifactManifestPath, buildAutomationPrompt, parseAutomationArtifact } from "../automation-artifact"
import type { AutomationRunRequest } from "../types"

const request: AutomationRunRequest = {
  runId: "run-1",
  taskId: "task",
  taskName: "Daily",
  prompt: "",
  cwd: "/project",
  fullAccess: true,
  model: "",
  effort: "",
  fastMode: false,
  larkNotify: true,
  larkTargets: [{ id: "oc_private", name: "Private", kind: "chat" }],
  larkIdentity: "bot",
  larkDeliveryMode: "artifact",
  larkRequireImages: true,
  instruction: "Analyze yesterday only",
  larkRequiredSections: "Conclusion\nAction"
}
const manifest = {
  runId: "run-1",
  status: "ready",
  text: "Conclusion\nVerified\nAction\nContinue",
  images: ["chart.png"]
}

test("combines the live template and instruction without disclosing any recipients", () => {
  const prompt = buildAutomationPrompt(request, "# Template")
  expect(prompt).toContain("# Template\n\nAnalyze yesterday only")
  expect(prompt).toContain("Never send messages")
  expect(prompt).toContain(".alwith/automation/run-1/result.json")
  expect(prompt).toContain("At least one real screenshot/image is REQUIRED")
  expect(prompt).not.toContain("oc_private")
  expect(artifactManifestPath(request)).toBe("/project/.alwith/automation/run-1/result.json")
})

test("uses only the final manifest text and current-run image paths", () => {
  expect(parseAutomationArtifact(JSON.stringify(manifest), request)).toEqual({
    summary: manifest.text,
    imagePaths: [".alwith/automation/run-1/chart.png"]
  })
})

test("generation follows the configured native rich-text or literal-text format", () => {
  expect(buildAutomationPrompt({ ...request, larkMessageFormat: "markdown" }, "Template")).toContain(
    "native Feishu post/md rich text"
  )
  expect(buildAutomationPrompt({ ...request, larkMessageFormat: "markdown" }, "Template")).toContain("GFM tables")
  expect(buildAutomationPrompt({ ...request, larkMessageFormat: "text" }, "Template")).toContain(
    "plain text. Write final text without Markdown formatting markers"
  )
})

test("legacy text-only delivery also requires a ready manifest rather than forwarding a normal failure reply", () => {
  const legacy = { ...request, larkDeliveryMode: undefined, larkRequireImages: false }
  const prompt = buildAutomationPrompt(legacy, "Legacy template")
  expect(prompt).toContain("result.json")
  expect(prompt).toContain("ready/blocked manifest is still required")
  expect(parseAutomationArtifact(JSON.stringify({ ...manifest, images: [] }), legacy)).toEqual({
    summary: manifest.text,
    imagePaths: []
  })
  expect(() => parseAutomationArtifact("The template does not exist", legacy)).toThrow()
  expect(() =>
    parseAutomationArtifact(
      JSON.stringify({ ...manifest, status: "blocked", error: "Missing template", images: [] }),
      legacy
    )
  ).toThrow("Missing template")
})

test.each([
  { ...manifest, runId: "previous-run" },
  { ...manifest, status: "blocked", error: "Data unavailable" },
  { ...manifest, error: "Unresolved execution failure" },
  { ...manifest, text: "" },
  { ...manifest, text: "Conclusion without required action" },
  { ...manifest, text: `${manifest.text}\n![remote](https://example.com/chart.png)` },
  { ...manifest, text: "x".repeat(12_001) },
  { ...manifest, images: [] },
  { ...manifest, images: ["../old.png"] },
  { ...manifest, images: ["/absolute/chart.png"] },
  { ...manifest, images: ["https://example.com/chart.png"] },
  { ...manifest, images: ["folder\\chart.png"] },
  { ...manifest, images: ["chart.svg"] },
  { ...manifest, images: ["chart.png", "chart.png"] },
  { ...manifest, images: Array.from({ length: 9 }, (_, index) => `${index}.png`) }
])("blocks an invalid or incomplete deliverable %#", (value) => {
  expect(() => parseAutomationArtifact(JSON.stringify(value), request)).toThrow()
})

test("explicitly permits text-only artifacts when images are not required", () => {
  expect(
    parseAutomationArtifact(JSON.stringify({ ...manifest, images: [] }), { ...request, larkRequireImages: false })
      .imagePaths
  ).toEqual([])
})

test("validated rich text preserves headings, styles, tables, code and links without rewriting", () => {
  const text =
    '# Conclusion\n\n**Bold** *Italic* <u>Underline</u> ~~Removed~~\n\n| Item | Result |\n| --- | --- |\n| Delivery | Ready |\n\n> Quote\n\n```json\n{"status":"ready"}\n```\n\n## Action\n\n[Documentation](https://open.feishu.cn)'
  expect(parseAutomationArtifact(JSON.stringify({ ...manifest, text }), request).summary).toBe(text)
})

test("unvalidated app delivery asks for a final reply instead of result.json", () => {
  const prompt = buildAutomationPrompt({ ...request, larkValidate: false }, "Template")
  expect(prompt).toContain("without further validation")
  expect(prompt).not.toContain(".alwith/automation/run-1/result.json")
})

test("script delivery lets the template send and skips the manifest", () => {
  const prompt = buildAutomationPrompt({ ...request, larkScriptSend: true }, "Template")
  expect(prompt).toContain("AUTOMATION DELIVERY CONTRACT (script delivery)")
  expect(prompt).toContain("follow the template's Lark CLI sending instructions")
  expect(prompt).not.toContain("Never send messages")
  expect(prompt).not.toContain("result.json")
})

test("a task with both delivery switches off still cannot self-deliver through its template", () => {
  const prompt = buildAutomationPrompt({ ...request, larkNotify: false, larkAlertOnFailure: false }, "Template")
  expect(prompt).toContain("Template\n\nAnalyze yesterday only")
  expect(prompt).toContain("Never send messages")
  expect(prompt).not.toContain("result.json")
})
