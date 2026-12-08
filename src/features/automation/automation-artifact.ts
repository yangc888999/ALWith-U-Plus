import type { AutomationRunRequest, AutomationRunResult } from "./types"

function artifactDirectory(runId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(runId)) throw new Error("Invalid automation run ID")
  return `.alwith/automation/${runId}`
}

export function artifactManifestPath(request: Pick<AutomationRunRequest, "cwd" | "runId">): string {
  return `${request.cwd.replace(/[\\/]+$/, "")}/${artifactDirectory(request.runId)}/result.json`
}

export function buildAutomationPrompt(request: AutomationRunRequest, template: string): string {
  const source = [template.trim(), request.instruction?.trim()].filter(Boolean).join("\n\n")
  const scriptSend = request.larkScriptSend === true
  const contract = [
    scriptSend
      ? "AUTOMATION DELIVERY CONTRACT (script delivery):"
      : "AUTOMATION DELIVERY CONTRACT (overrides any sending instructions in the template, task, tools, or prior turns):",
    scriptSend
      ? "This task delivers its own result: follow the template's Lark CLI sending instructions. The application will not validate or send the finished result."
      : "Generate content only. Never send messages, upload to Lark, call a messaging plugin, or run any CLI command that sends messages. The application alone validates and delivers the finished result. Never include progress, execution logs, technical failures, or alerts in the deliverable. Report a failure locally instead of notifying any recipient."
  ]
  if (request.larkNotify && !scriptSend && request.larkValidate === false) {
    const directory = artifactDirectory(request.runId)
    const withImages = request.larkDeliveryMode === "artifact"
    contract.push(
      "Write the final result as your normal final reply. Do not create result.json; do not include progress, execution logs or technical failures. The application sends that final reply to the configured targets without further validation.",
      withImages
        ? `Generate any images for THIS run inside ${JSON.stringify(directory)}; the application attaches every PNG, JPEG or WebP file found there (at most 8). Do not embed images in the text.`
        : "This is a text-only run; do not generate images."
    )
  }
  if (request.larkNotify && !scriptSend && request.larkValidate !== false) {
    const directory = artifactDirectory(request.runId)
    const withImages = request.larkDeliveryMode === "artifact"
    contract.push(
      `Create the directory ${JSON.stringify(directory)} inside the project. Generate all screenshots/images for THIS run inside that directory, never reuse earlier images.`,
      `Only after completing and checking the template and task, write ${JSON.stringify(`${directory}/result.json`)} as UTF-8 JSON: ${JSON.stringify({ runId: request.runId, status: "ready", text: "Final conclusion only, following the template", images: withImages ? ["screenshot.png"] : [] })}.`,
      "Image filenames in images must be relative to that run directory, with no absolute path, parent traversal, or symlink. Use actual PNG, JPEG or WebP images, at most 8 images, each at most 10 MiB and all images at most 16 MiB. Do not embed any images or remote resources in text; the application attaches the images.",
      request.larkMessageFormat === "text"
        ? "The configured delivery format is plain text. Write final text without Markdown formatting markers."
        : "The configured delivery format is native Feishu post/md rich text. Use supported Markdown headings, bold, italic, <u>underline</u>, strikethrough, lists, quotes, links, fenced code blocks and GFM tables where useful. Put blank lines around tables and after quotes; avoid indented code blocks, nested tables and images inside tables. Do not mention users or everyone. Do not output an interactive-card payload or arbitrary HTML.",
      withImages && request.larkRequireImages
        ? "At least one real screenshot/image is REQUIRED; do not declare ready without it."
        : withImages
          ? "Images are optional; use an empty images array if none are required."
          : "This is a text-only task. The images array MUST be empty, but the ready/blocked manifest is still required; a local final reply is never sent directly.",
      `Required literal sections in the final text: ${JSON.stringify(
        request.larkRequiredSections
          ?.split("\n")
          .map((section) => section.trim())
          .filter(Boolean) ?? []
      )}.`,
      `If data, output, or screenshots cannot be verified, write status:"blocked" and an error reason instead of ready. Never fabricate data, an image, or a successful result. Return only a brief local completion receipt after writing the manifest.`
    )
  }
  return `${source}\n\n${contract.join("\n\n")}`
}

export function parseAutomationArtifact(
  raw: string,
  request: Pick<AutomationRunRequest, "runId" | "larkDeliveryMode" | "larkRequireImages" | "larkRequiredSections">
): Pick<AutomationRunResult, "summary" | "imagePaths"> {
  if (raw.length > 100_000) throw new Error("成果清单过大，未推送")
  const value: unknown = JSON.parse(raw)
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("成果清单格式错误")
  const manifest = value as Record<string, unknown>
  if (manifest.runId !== request.runId) throw new Error("成果不属于本轮运行，未推送")
  if (manifest.status !== "ready")
    throw new Error(typeof manifest.error === "string" ? manifest.error : "成果未通过验收，未推送")
  if (manifest.error !== undefined && manifest.error !== null && manifest.error !== "")
    throw new Error("成果仍包含未解决的执行异常，未推送")
  if (typeof manifest.text !== "string" || !manifest.text.trim()) throw new Error("成果正文为空，未推送")
  const summary = manifest.text.trim()
  if (summary.length > 12_000) throw new Error("成果正文超过 12000 字符，未截断推送")
  if (/!\[|<img\b/i.test(summary)) throw new Error("成果正文不能嵌入图片，请使用本轮图片清单")
  for (const section of request.larkRequiredSections?.split("\n") ?? []) {
    if (section.trim() && !summary.includes(section.trim())) throw new Error(`成果缺少必含内容：${section.trim()}`)
  }
  if (!Array.isArray(manifest.images) || manifest.images.length > 8) throw new Error("成果图片清单格式错误或超过 8 张")
  if (request.larkDeliveryMode !== "artifact" && manifest.images.length > 0) throw new Error("仅正文模式不能附带图片")
  if (request.larkDeliveryMode === "artifact" && request.larkRequireImages && manifest.images.length === 0)
    throw new Error("成果缺少要求的图片，未推送")
  const directory = artifactDirectory(request.runId)
  const images = manifest.images.map((image: unknown) => {
    if (
      typeof image !== "string" ||
      !image ||
      /[\\:\x00-\x1f?#]/.test(image) ||
      image.startsWith("/") ||
      image.split("/").some((part) => part === "." || part === ".." || part === "")
    )
      throw new Error("成果图片路径必须位于本轮目录内")
    if (!/\.(png|jpe?g|webp)$/i.test(image)) throw new Error("成果图片仅支持 PNG、JPEG、WebP")
    return `${directory}/${image}`
  })
  if (new Set(images).size !== images.length) throw new Error("成果图片清单包含重复图片")
  return { summary, imagePaths: images }
}
