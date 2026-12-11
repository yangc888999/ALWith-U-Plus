import { expect, test, vi } from "vitest"

import { deliverAutomationResult, sendAutomationAlert } from "../lark-delivery"

const larkTargets = [
  { id: "self", name: "Me", kind: "user" },
  { id: "group", name: "Team", kind: "chat" }
]
const request = { runId: "run-1", taskName: "Daily", larkTargets, larkNotify: true, larkAlertOnFailure: true }
const privateReceipt = { targetId: "ou_self", targetName: "Me", kind: "user", status: "sent" as const, error: null }

test.each(["no_content", "success"] as const)(
  "%s without a body never sends, even for legacy tasks",
  async (status) => {
    const send = vi.fn()
    const result = { status, summary: " \n", error: null }
    const alert = vi.fn().mockResolvedValue(privateReceipt)
    const delivery = await deliverAutomationResult(request, result, send, alert)
    expect(delivery.deliveries).toHaveLength(2)
    expect(delivery.deliveries?.every((receipt) => receipt.status === "skipped")).toBe(true)
    expect(delivery.alertDelivery).toEqual(privateReceipt)
    expect(alert).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  }
)

test("success sends only final text and image paths, with no status chatter", async () => {
  const send = vi
    .fn()
    .mockResolvedValue(
      larkTargets.map(({ id, name, kind }) => ({ targetId: id, targetName: name, kind, status: "sent", error: null }))
    )
  const alert = vi.fn()
  await deliverAutomationResult(
    request,
    { status: "success", summary: " Today's report  ", error: null, imagePaths: ["chart.png"] },
    send,
    alert
  )
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(larkTargets, "Today's report", ["chart.png"])
  expect(alert).not.toHaveBeenCalled()
})

test("a rejected model leaves local skipped receipts without calling either recipient", async () => {
  const send = vi.fn()
  const result = { status: "failed" as const, failureKind: "model" as const, summary: "", error: "Model unavailable" }
  expect(
    (await deliverAutomationResult(request, result, send, vi.fn().mockResolvedValue(privateReceipt))).deliveries
  ).toEqual(
    larkTargets.map(({ id, name, kind }) => ({
      targetId: id,
      targetName: name,
      kind,
      status: "skipped",
      error: "model_error"
    }))
  )
  expect(send).not.toHaveBeenCalled()
})

test.each(["Timed out", "Permission denied", "Cancelled", "Image upload failed", "Missing template"])(
  "all failures stay private: %s",
  async (error) => {
    const send = vi.fn()
    const alert = vi.fn().mockResolvedValue(privateReceipt)
    await deliverAutomationResult(request, { status: "failed", summary: "partial output", error }, send, alert)
    expect(send).not.toHaveBeenCalled()
    expect(alert).toHaveBeenCalledWith(expect.stringContaining(error))
  }
)

test("an image upload failure never retries with a text-only group message", async () => {
  const send = vi.fn().mockRejectedValue(new Error("Upload refused"))
  const alert = vi.fn().mockResolvedValue(privateReceipt)
  const result = await deliverAutomationResult(
    request,
    { status: "success", summary: "Final", error: null, imagePaths: ["chart.png"] },
    send,
    alert
  )
  expect(send).toHaveBeenCalledTimes(1)
  expect(alert).toHaveBeenCalledWith(expect.stringContaining("Upload refused"))
  expect(result.deliveries?.every((receipt) => receipt.status === "failed")).toBe(true)
})

test("missing required images block otherwise successful text", async () => {
  const send = vi.fn()
  await deliverAutomationResult(
    { ...request, larkDeliveryMode: "artifact", larkRequireImages: true },
    { status: "success", summary: "Final", error: null },
    send,
    vi.fn().mockResolvedValue(privateReceipt)
  )
  expect(send).not.toHaveBeenCalled()
})

test("partial target delivery is not repeated and only failed receipts are privately reported", async () => {
  const send = vi.fn().mockResolvedValue([
    { ...privateReceipt, targetId: "self" },
    { targetId: "group", targetName: "Team", kind: "chat", status: "failed", error: "Not a member" }
  ])
  const alert = vi.fn().mockResolvedValue(privateReceipt)
  await deliverAutomationResult(request, { status: "success", summary: "Final", error: null }, send, alert)
  expect(send).toHaveBeenCalledTimes(1)
  expect(alert).toHaveBeenCalledWith(expect.stringContaining("Team：Not a member"))
})

test("private alerts work with result delivery disabled, and alert failure never falls back to a group", async () => {
  const send = vi.fn()
  const alert = vi.fn().mockRejectedValue(new Error("Not signed in"))
  const result = await deliverAutomationResult(
    { ...request, larkNotify: false },
    { status: "failed", summary: "", error: "Run failed" },
    send,
    alert
  )
  expect(result.deliveries).toEqual([])
  expect(result.alertDelivery).toMatchObject({ kind: "user", status: "failed", error: "Not signed in" })
  expect(send).not.toHaveBeenCalled()
})

test("private alerts respect the explicit off switch", async () => {
  const alert = vi.fn()
  expect(await sendAutomationAlert({ ...request, larkAlertOnFailure: false }, "Failure", alert)).toBeUndefined()
  expect(alert).not.toHaveBeenCalled()
})

test("script delivery skips app targets and still alerts on failure", async () => {
  const send = vi.fn()
  const alert = vi.fn().mockResolvedValue(privateReceipt)
  const scripted = { ...request, larkScriptSend: true }
  const ok = await deliverAutomationResult(
    scripted,
    { status: "success", summary: "", error: null, imagePaths: [] },
    send,
    alert
  )
  expect(send).not.toHaveBeenCalled()
  expect(ok.deliveries).toEqual([])
  expect(alert).not.toHaveBeenCalled()

  const failed = await deliverAutomationResult(
    scripted,
    { status: "failed", summary: "", error: "script failed" },
    send,
    alert
  )
  expect(send).not.toHaveBeenCalled()
  expect(failed.deliveries).toEqual([])
  expect(failed.alertDelivery).toEqual(privateReceipt)
  expect(alert).toHaveBeenCalledTimes(1)
})

test("unvalidated app delivery sends the final reply without images", async () => {
  const send = vi
    .fn()
    .mockResolvedValue(
      larkTargets.map(({ id, name, kind }) => ({ targetId: id, targetName: name, kind, status: "sent", error: null }))
    )
  const alert = vi.fn()
  await deliverAutomationResult(
    { ...request, larkDeliveryMode: "artifact", larkRequireImages: true, larkValidate: false },
    { status: "success", summary: "Final reply", error: null, imagePaths: [] },
    send,
    alert
  )
  expect(send).toHaveBeenCalledWith(larkTargets, "Final reply", [])
  expect(alert).not.toHaveBeenCalled()
})

test("unvalidated app delivery still attaches this run's images", async () => {
  const send = vi
    .fn()
    .mockResolvedValue(
      larkTargets.map(({ id, name, kind }) => ({ targetId: id, targetName: name, kind, status: "sent", error: null }))
    )
  const alert = vi.fn()
  await deliverAutomationResult(
    { ...request, larkDeliveryMode: "artifact", larkRequireImages: true, larkValidate: false },
    { status: "success", summary: "Final reply", error: null, imagePaths: [".alwith/automation/run-1/chart.png"] },
    send,
    alert
  )
  expect(send).toHaveBeenCalledWith(larkTargets, "Final reply", [".alwith/automation/run-1/chart.png"])
  expect(alert).not.toHaveBeenCalled()
})
