import type { AutomationRunRequest, AutomationRunResult, DeliveryReceipt, LarkTarget } from "./types"

type DeliveryResult = Pick<AutomationRunResult, "status" | "summary" | "error" | "imagePaths" | "failureKind">
type SendResult = (targets: LarkTarget[], text: string, images: string[]) => Promise<DeliveryReceipt[]>
type SendAlert = (text: string) => Promise<DeliveryReceipt>

export async function sendAutomationAlert(
  request: Pick<AutomationRunRequest, "taskName" | "runId" | "larkAlertOnFailure">,
  reason: string,
  send: SendAlert
): Promise<DeliveryReceipt | undefined> {
  if (request.larkAlertOnFailure === false) return undefined
  try {
    return await send(
      [`【定时任务异常 · ${request.taskName}】`, `运行：${request.runId}`, reason].join("\n").slice(0, 3500)
    )
  } catch (cause) {
    return {
      targetId: "",
      targetName: "本人",
      kind: "user",
      status: "failed",
      error: cause instanceof Error ? cause.message : String(cause)
    }
  }
}

export async function deliverAutomationResult(
  request: Pick<
    AutomationRunRequest,
    | "taskName"
    | "runId"
    | "larkNotify"
    | "larkScriptSend"
    | "larkValidate"
    | "larkTargets"
    | "larkAlertOnFailure"
    | "larkRequireImages"
    | "larkDeliveryMode"
  >,
  result: DeliveryResult,
  send: SendResult,
  alert: SendAlert
): Promise<Pick<AutomationRunResult, "deliveries" | "alertDelivery">> {
  const scriptSend = request.larkScriptSend === true
  const targets = request.larkNotify && !scriptSend ? request.larkTargets : []
  let reason =
    result.status !== "success" || result.error !== null
      ? result.error || "本轮没有可推送的最终内容"
      : !scriptSend && !result.summary.trim()
        ? "成果正文为空，未推送"
        : null
  if (
    reason === null &&
    !scriptSend &&
    request.larkValidate !== false &&
    request.larkNotify &&
    request.larkDeliveryMode === "artifact" &&
    request.larkRequireImages &&
    !result.imagePaths?.length
  )
    reason = "成果缺少要求的图片，未推送"
  if (reason !== null) {
    return {
      deliveries: targets.map((target) => ({
        targetId: target.id,
        targetName: target.name,
        kind: target.kind,
        status: "skipped",
        error: result.failureKind === "model" ? "model_error" : result.status === "no_content" ? "no_content" : reason
      })),
      alertDelivery: await sendAutomationAlert(request, reason, alert)
    }
  }
  if (scriptSend) return { deliveries: [] }
  if (!request.larkNotify) return { deliveries: [] }
  if (!targets.length)
    return { deliveries: [], alertDelivery: await sendAutomationAlert(request, "没有配置成果接收目标，未推送", alert) }
  let deliveries: DeliveryReceipt[]
  try {
    deliveries = await send(targets, result.summary.trim(), result.imagePaths ?? [])
    if (
      deliveries.length !== targets.length ||
      targets.some(
        (target) => !deliveries.some((receipt) => receipt.targetId === target.id && receipt.kind === target.kind)
      )
    )
      throw new Error("飞书投递回执不完整，无法确认成果送达")
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause)
    deliveries = targets.map((target) => ({
      targetId: target.id,
      targetName: target.name,
      kind: target.kind,
      status: "failed",
      error
    }))
  }
  const failures = deliveries.filter((receipt) => receipt.status !== "sent")
  return {
    deliveries,
    alertDelivery: failures.length
      ? await sendAutomationAlert(
          request,
          `成果推送失败；不会向接收群补发错误信息。\n${failures.map((receipt) => `${receipt.targetName}：${receipt.error ?? "未送达"}`).join("\n")}`,
          alert
        )
      : undefined
  }
}
