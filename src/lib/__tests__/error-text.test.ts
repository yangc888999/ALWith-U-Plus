import { expect, test } from "vitest"

import { describeError, installErrorTextFormatter } from "@/lib/error-text"
import { initI18n } from "@/lib/i18n"

async function chinese(): Promise<void> {
  await initI18n("zh-CN")
  installErrorTextFormatter()
}

test("a router error body is said in Chinese instead of printed as JSON", async () => {
  await chinese()

  const body = '{"error":{"message":"router: model gpt-6-luna names no gateway"}}'

  expect(describeError(new Error(body))).toBe(
    "模型 gpt-6-luna 找不到对应的厂商，这条会话没能切过去。请在模型列表里重新选一次。"
  )
})

test("a credential for a removed provider is explained instead of printed in English", async () => {
  await chinese()
  expect(describeError(new Error("Unknown provider"))).toContain("不再受当前版本支持")
})

test("a missing vendor keeps the vendor's name", async () => {
  await chinese()

  const message = describeError('{"error":{"message":"router: gateway hakimi is not configured"}}')

  expect(message).toContain("hakimi")
  expect(message).not.toContain("router:")
})

test("an unknown failure keeps its sentence, loses the transport prefix and leads in Chinese", async () => {
  await chinese()

  // The engine's own words are what make a bug report actionable, so they stay — behind a
  // localized line, so no screen reads as English-only.
  expect(describeError(new Error("acpRequest: something odd happened"))).toBe("操作没有完成：something odd happened")
  expect(describeError('{"detail":"Input must be a list"}')).toBe("操作没有完成：Input must be a list")
})

test("a rejected overlapping handoff names the remedy instead of raw English", async () => {
  await chinese()

  expect(describeError(new Error("A chat operation is already in progress"))).toBe("另一个窗口操作还在进行，请稍后再试")
})

test("a macOS macl-denied folder names the remedy instead of the raw os error", async () => {
  await chinese()

  const message = describeError(
    new Error("open filesystem root /Users/me/Documents/ALwith/groups/交易: Operation not permitted (os error 1)")
  )
  expect(message).toContain("macOS 限制了该文件夹的访问")
  expect(message).toContain("/Users/me/Documents/ALwith/groups/交易")
  expect(message).not.toContain("Operation not permitted")
})

test("the backend's own capacity sentence still says the model is full", async () => {
  await chinese()

  expect(describeError(new Error("Selected model is at capacity"))).toBe(
    "当前模型已满负荷，直接在下方换一个模型再发一次就行。"
  )
})

test("a bare 'at capacity' in an unrelated failure is not called a full model", async () => {
  await chinese()

  // A connection pool, a service, or a transcript quoting an old error used to reach the reader
  // as 「当前模型已满负荷」 simply because the words appeared.
  expect(describeError(new Error("Connection pool at capacity, retry later"))).toBe(
    "操作没有完成：Connection pool at capacity, retry later"
  )
})

test("a Drive deadline is not reported as a model timeout", async () => {
  await chinese()

  const message = describeError(new Error("Error: Drive request timed out: archiveStatus after 45000ms"))

  expect(message).toContain("后台服务")
  expect(message).not.toBe("请求超时，请重试。")
})

test("a model catalog refresh timeout is a background failure too", async () => {
  await chinese()

  expect(describeError(new Error("failed to refresh available models: request timed out"))).toContain("后台服务")
})

test("a real model timeout still keeps the retry hint", async () => {
  await chinese()

  expect(describeError(new Error("operation timed out"))).toBe("请求超时，请重试。")
})

test("a missing response header does not claim a bad gateway or known network disconnect", async () => {
  await chinese()

  expect(describeError(new Error('unexpected status 504: {"error":{"type":"header_timeout"}}'))).toContain(
    "未在等待上限内返回响应头"
  )
})

test("the chat package formats turn errors through the same table", async () => {
  await chinese()

  const formatter = (globalThis as { __alwithFormatError?: (message: string) => string }).__alwithFormatError

  expect(formatter?.('{"error":{"message":"router: model gpt-6 names no gateway"}}')).toContain("gpt-6")
  expect(formatter?.("plain text")).toBe("操作没有完成：plain text")
})

test("a provider that rejects the model-list key keeps only what the reader can act on", async () => {
  await chinese()

  const rejected = describeError(
    new Error("The provider returned HTTP 401: Incorrect API key provided: sk-abc. You can find your API key at …")
  )
  expect(rejected).toContain("API Key 被拒绝")
  expect(rejected).not.toContain("Incorrect API key")
  expect(rejected).not.toContain("platform.openai.com")

  expect(describeError(new Error("The provider returned HTTP 429: rate limited"))).toContain("请求太频繁")
  expect(describeError(new Error("The provider returned HTTP 503: upstream down"))).toContain("HTTP 503")
  expect(describeError(new Error("The provider returned HTTP 418: teapot"))).toContain("HTTP 418")
})

test("Drive and abort failures are localized instead of leaking English", async () => {
  await chinese()

  const drive = describeError(new Error("Attach to a compatible Drive service before sending requests"))
  expect(drive).toContain("Drive")
  expect(drive).not.toContain("Attach to a compatible")
  expect(describeError(new Error("The operation was aborted."))).toBe("操作已取消。")
  // Tauri's HTTP plugin says this instead of throwing a DOMException. It reached sign-in verbatim
  // after `AbortSignal.timeout(30_000)` gave up on an unreachable account service (2026-11-08).
  expect(describeError(new Error("request canceled"))).toContain("账号服务")
  expect(describeError(new Error("Chat window did not respond"))).toBe("聊天浮窗没有响应，请重试。")
})

test("the runtime's model catalog rejection keeps the id and drops the wall of alternatives", async () => {
  await chinese()

  const message = describeError(
    new Error(
      'model offers gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gateway:hakimi:claude-sonnet-5-5; "gpt-6.1-terra" is not one of them'
    )
  )
  expect(message).toContain("gpt-6.1-terra")
  expect(message).not.toContain("gpt-6-astra")
  expect(message).not.toContain("is not one of them")
})

test("a vendor naming the models it serves does not get blamed on the transcript", async () => {
  await chinese()

  // DeepSeek answered this when a native id was sent to its endpoint. It used to match the
  // `invalid_request` half of the replay rule, so the reader was told their chat history was
  // broken and to start over — about a model that endpoint simply does not have.
  const message = describeError(
    new Error(
      '{"error":{"message":"The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed gpt-6.1-terra. (request_id: 72b0ce48)","type":"invalid_request_error"}}'
    )
  )
  expect(message).toContain("gpt-6.1-terra")
  expect(message).toContain("deepseek-flash")
  expect(message).not.toContain("重放")
  expect(message).not.toContain("新建一条会话")
})

test("a bare invalid_request is not read as an unreplayable history", async () => {
  await chinese()

  // Every gateway words its 400s `invalid_request_error`; only the Responses API's own two
  // sentences mean the transcript itself was refused.
  const generic = describeError(new Error('{"type":"invalid_request_error","message":"bad field"}'))
  expect(generic).not.toContain("重放")

  const replay = describeError(
    new Error("Invalid 'input[3].content': array too long. Expected an array with maximum length 0")
  )
  expect(replay).toContain("重放")
})

test("a rejected reasoning level names the level and points at the setting", async () => {
  await chinese()

  // Qwen / OpenAI-shaped body: the vendor quotes the offending value and lists its own ladder.
  const qwen = describeError(
    new Error(
      `{"request_id":"r1","error":{"type":"InvalidParameter","message":"Invalid 'reasoning.effort': meduim. Supported values are: ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')."}}`
    )
  )
  expect(qwen).toContain("meduim")
  expect(qwen).toContain("默认 Effort")
  expect(qwen).not.toContain("Supported values")

  // DeepSeek answers with a serde variant error rather than a parameter complaint.
  const deepseek = describeError(
    new Error(
      "Failed to deserialize the JSON body into the target type: reasoning.effort: unknown variant `meduim`, expected one of `none`, `minimal` at line 1 column 140 (request_id: 1db2)"
    )
  )
  expect(deepseek).toContain("meduim")
  expect(deepseek).toContain("默认 Effort")
  expect(deepseek).not.toContain("unknown variant")
})

test("the engine's capacity and sign-in sentences are said in Chinese", async () => {
  await chinese()

  const capacity = describeError(new Error("Selected model is at capacity. Please try a different model."))
  expect(capacity).toContain("换一个模型")
  expect(capacity).not.toMatch(/at capacity|different model/i)

  const auth = describeError(new Error("Authentication required"))
  expect(auth).toContain("Antigravity")
  expect(auth).toContain("重新登录")
  expect(auth).not.toContain("ChatGPT")
  expect(auth).not.toMatch(/Authentication required/i)

  const refresh = describeError(
    new Error(
      "auth: Failed to refresh token: Your access token could not be refreshed. Please log out and sign in again."
    )
  )
  expect(refresh).toContain("重新登录")
  expect(refresh).not.toMatch(/could not be refreshed/i)

  const body = describeError(
    new Error(
      '{"error":{"message":"Could not find the appropriate key in your authentication token. Please try signing in again.","code":"invalid_jwt"}}'
    )
  )
  expect(body).toContain("登录凭证")
  expect(body).not.toMatch(/invalid_jwt|appropriate key/i)

  expect(describeError(new Error("Quota exceeded. Check your plan and billing details."))).toContain("额度")
  expect(describeError(new Error("Runtime request failed (-32603): Internal error"))).toContain("对话服务")
})

test("settings store rejections stay distinguishable from sign-in failures", async () => {
  await chinese()

  const unknown = describeError(new Error("Unknown or private settings key"))
  expect(unknown).toContain("设置项")
  expect(unknown).not.toMatch(/Unknown or private/i)

  const invalid = describeError(new Error("Invalid setting: appearance.fourColumnsDefault"))
  expect(invalid).toContain("appearance.fourColumnsDefault")
  expect(invalid).toContain("不合法")
})

test("the same failures keep their English wording when the UI is in English", async () => {
  await initI18n("en")

  expect(describeError(new Error("Selected model is at capacity. Please try a different model."))).toBe(
    "This model is at capacity right now. Pick another model in the selector below and send again."
  )
  expect(describeError(new Error("Authentication required"))).toBe(
    "Your Google / Antigravity sign-in has expired. Sign in again from Settings → Membership → Antigravity, then continue."
  )
})

test("a missing internal router is not reported as a vendor the reader deleted", async () => {
  await chinese()

  // The exact 2026-11-07 failure: codex exits 1 because config.toml names the router without
  // defining it. "Restore that provider" would send the reader looking for a setting that has
  // never existed — `alwith` is the app's own loopback router.
  const message = describeError(
    new Error("acpRequest: Codex process has exited with code 1: Error: Model provider `alwith` not found")
  )
  expect(message).not.toContain("恢复该厂商的配置")
  expect(message).toContain("内置路由")
  // Point at a log that actually exists. `adapter-codex.log` never did — the app writes
  // adapter-route.log / adapter-provider.log (verified on the other Mac, 2026-11-08).
  expect(message).toContain("adapter-provider.log")
  expect(message).not.toContain("adapter-codex.log")

  // A real vendor keeps the actionable sentence.
  expect(describeError(new Error("This chat uses model provider “hakimi”, which is no longer configured"))).toContain(
    "hakimi"
  )
})

test("engine file-edit and Drive failures never reach the reader in English", async () => {
  await chinese()

  // The two the reader reported on 2026-11-08 while opening a conversation inside a cloud-synced
  // project folder. Both come from the engine's file checks and used to pass through verbatim,
  // because `describeError` falls back to the raw message when no rule matches.
  const cases: [raw: string, hint: string][] = [
    ["File changed while opening; reopen it", "重试"],
    ["File is still being updated; retry the save", "稍后重试"],
    ["This file is read-only or being collaboratively edited", "只读"],
    // Drive's own sentences, which `label()` does not cover because they are thrown, not rendered.
    ["The selected Drive entry no longer exists", "云盘"],
    ["Drive shortcut loop detected", "快捷方式"],
    ["Drive link is unavailable locally and has no web destination", "云盘链接"],
    ["Drive credentials are unavailable", "凭据"],
    ["This path does not belong to an indexed Drive project", "云盘项目"],
    // Protocol assertions collapse into one honest line rather than a dozen English names.
    ["Invalid Drive snapshot", "云盘"],
    ["Pinned documents belong to the main window", "云盘"]
  ]
  for (const [raw, hint] of cases) {
    const message = describeError(new Error(raw))
    expect(message, raw).not.toBe(raw)
    expect(message, raw).toContain(hint)
  }
})

test("the router message is localized whatever quoting the engine uses", async () => {
  await chinese()

  // codex-cli 0.167.0 prints single quotes; older builds used backticks; a future one may use
  // double quotes. Matching only backticks let the raw English line reach the window on
  // 2026-11-08, which is the exact text the reader saw in the corner.
  for (const quoted of ["`alwith`", "'alwith'", '"alwith"', "“alwith”"]) {
    const message = describeError(
      new Error(`acpRequest: Codex process has exited with code 1: Error: Model provider ${quoted} not found`)
    )
    expect(message).toContain("内置路由")
    expect(message).not.toContain("Model provider")
  }
})

test("an unparseable config.toml is explained instead of flashing the raw English", async () => {
  await chinese()

  // The other Mac's adapter-provider.log, 2026-11-07: duplicate `model_provider` keys after a
  // [projects.*] table make Codex refuse the file at line 60. The native host repairs it on the
  // next launch, so the reader needs that remedy, not an English stack fragment.
  const message = describeError(
    new Error(
      "failed to load workspace requirements: invalid configuration at /Users/shouhouyangguang/.codex/config.toml:60:1"
    )
  )
  expect(message).not.toContain("failed to load workspace requirements")
  expect(message).toContain("config.toml")
  expect(message).toContain("adapter-provider.log")
  expect(message).not.toContain("adapter-codex.log")

  // Second real shape, measured against codex-cli 0.167.0 with a duplicate key on purpose:
  //   Error loading config.toml:
  //   /tmp/x/config.toml:2:1: duplicate key
  // The first shape comes from the adapter, this one from the engine's own loader. Both must
  // land on the same explanation, and neither may print the raw English block.
  const duplicate = describeError(
    new Error('Error loading config.toml:\n/tmp/x/config.toml:2:1: duplicate key\n  |\n2 | model_provider = "alwith"')
  )
  expect(duplicate).not.toContain("duplicate key")
  expect(duplicate).toContain("config.toml")
  expect(duplicate).toContain("adapter-provider.log")
})

test("a model the engine refuses is named instead of printing the raw sentence", async () => {
  await chinese()

  const message = describeError(new Error("Unsupported model: 'gpt-6.1-terra'"))
  expect(message).toContain("gpt-6.1-terra")
  expect(message).not.toContain("Unsupported model")
})

test("ChatGPT backend capacity is reported as account-level, not as one full model", async () => {
  await chinese()

  // Every bare GPT id goes through one credential and one endpoint. Telling the reader to "换一个
  // 模型" sent them through every sibling in the group, each failing for the same reason.
  for (const raw of ["server_is_overloaded", "Flex capacity unavailable"]) {
    const message = describeError(new Error(`The provider answered ${raw} after 316s`))
    expect(message).toContain("ChatGPT")
    expect(message).toContain("GPT 型号会一起排队")
    expect(message).not.toMatch(/server_is_overloaded|Flex capacity/i)
  }
  // A single model being full is still model-level: switching *is* the remedy.
  expect(describeError(new Error("Selected model is at capacity"))).toContain("换一个模型")
})

test("a missing ChatGPT credential says a sign-in is needed, not a model switch", async () => {
  await chinese()

  const message = describeError(new Error("router: native models need a ChatGPT sign-in"))
  expect(message).toContain("登录")
  expect(message).toContain("换型号没用")
  expect(message).not.toMatch(/native models need/i)
})

test("a message that is already localized is not formatted a second time", async () => {
  await chinese()

  const once = describeError(new Error("stream disconnected before completion"))
  expect(once).toBe("与模型的连接中断了，请重试。")
  // The chat package installs `describeError` globally and the host runs it again for the toast.
  // A second pass must not add another "操作没有完成：" to a finished Chinese sentence.
  expect(describeError(new Error(once))).toBe(once)
  const led = `操作没有完成：${once}`
  expect(describeError(new Error(led))).toBe(led)
})

test("a model HTTP 403 is a refusal rather than a disconnect or a model-list error", async () => {
  await chinese()
  const message = describeError(new Error("stream disconnected before completion: unexpected status 403 Forbidden"))
  expect(message).toContain("拒绝了本次请求（HTTP 403）")
  expect(message).not.toMatch(/断开|中断|读取模型/)
})

test("a Gemini region refusal names the region limit instead of a stream retry", async () => {
  await chinese()
  const message = describeError(
    new Error("antigravity_region_unsupported: User location is not supported for the API use.")
  )
  expect(message).toContain("当前地区不支持")
  expect(message).toContain("Antigravity")
  expect(message).not.toContain("连接中断")
})

test("Antigravity's local wait limit, bridge exit and tool continuation failure stay distinct", async () => {
  await chinese()
  expect(describeError(new Error("antigravity_error: antigravity_wait_deadline: Local wait limit"))).toContain("等待新进度")
  expect(describeError(new Error("antigravity_error: antigravity_bridge_exited: Local ACP bridge closed"))).toContain("本机")
  expect(describeError(new Error("antigravity_error: The Gemini tool result no longer matches every pending call"))).toContain("避免重复执行")
})

test("an Antigravity account eligibility refusal names the region limit", async () => {
  await chinese()
  const message = describeError(
    new Error(
      "antigravity_region_unsupported: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location."
    )
  )
  expect(message).toContain("当前地区不支持")
  expect(message).toContain("Antigravity")
  expect(message).not.toContain("Authentication")
  expect(message).not.toContain("ChatGPT")
})

test("a localized message with interpolation is not formatted a second time", async () => {
  await chinese()

  // `error.providerHttpError` interpolates {{status}}. The idempotence check must compare against
  // the rendered sentence, not the raw `...HTTP {{status}}...` template, or the second pass adds
  // another "操作没有完成：" and the two error cards no longer even read the same.
  const once = describeError(new Error("The provider returned HTTP 503: upstream down"))
  expect(once).toContain("HTTP 503")
  expect(describeError(new Error(once))).toBe(once)
})

test("a vendor 404 quotes what the upstream actually said", async () => {
  await chinese()

  // `{"path":"/v4/responses"}` is the whole reason this shape exists: the reader has to be able to
  // tell "the vendor has no such model" from "the request never reached the vendor the picker named".
  const message = describeError(
    new Error('unexpected status 404 Not Found: {"path":"/v4/responses"}, url: http://127.0.0.1:55556/alwith/responses')
  )
  expect(message).toContain("404")
  expect(message).toContain("/v4/responses")
  expect(message).not.toContain("unexpected status")

  // en envelope: the sentence inside wins over the raw body.
  const nested = describeError(
    new Error('unexpected status 404 Not Found: {"error":{"message":"No endpoints found for gpt-6.1-sol"}}')
  )
  expect(nested).toContain("No endpoints found for gpt-6.1-sol")

  // A plain-text 404 keeps the vendor's remedy: OpenRouter names the slug that replaced a free model.
  const plain = describeError(
    new Error(
      "unexpected status 404 Not Found: This model is unavailable for free. The paid version is available now - use this slug instead: inclusionai/ling-3.2-flash, url: http://127.0.0.1:56404/alwith/responses"
    )
  )
  expect(plain).toContain("inclusionai/ling-3.2-flash")

  // No body at all: the sentence must still read as a sentence, not end on a colon.
  const bare = describeError(new Error("unexpected status 404 Not Found"))
  expect(bare).toContain("上游没有说明原因")
})

test("the bridge's own stream timeout names the real cause", async () => {
  await chinese()

  const message = describeError(new Error("bridge_stream_timeout: 上游超过 20 分钟没有输出"))
  expect(message).toContain("等待上游数据超过 20 分钟")
  expect(message).toContain("不代表远端主动断开")
  expect(message).not.toMatch(/bridge_stream_timeout/)
  // The three other ways the bridge ends a stream used to read exactly like the idle clock, so a
  // half-hour turn and a dropped socket both looked like a stalled model.
  expect(describeError(new Error("bridge_stream_timeout: 本次请求已达到 60 分钟总上限"))).toContain("60 分钟上限")
  expect(describeError(new Error("bridge_stream_timeout: 上游连接被关闭，没有收到结束标记"))).toContain(
    "提前断开了连接"
  )
  expect(describeError(new Error("bridge_stream_timeout: 上游读取失败：connection reset by peer"))).toContain(
    "connection reset by peer"
  )
})

test("account-level capacity keeps its account-level wording in English", async () => {
  await initI18n("en")

  expect(describeError(new Error("server_is_overloaded"))).toContain("GPT model on this account")
  expect(describeError(new Error("Quota exceeded. Check your plan and billing details."))).toContain("account-level")
})

test("the bridge response-body failure describes an interrupted turn, not a timeout or a quota", async () => {
  await chinese()
  const wrapped =
    "stream disconnected before completion: bridge_stream_timeout: 上游读取失败：request or response body error"
  const message = describeError(new Error(wrapped))
  expect(message).toContain("模型回复没有接收完整")
  expect(message).not.toMatch(/超时|限额|request or response body error/)
  expect(describeError(new Error("other component: request or response body error"))).not.toBe(message)
})

test("a stale provider revision says what to do instead of naming another window", async () => {
  await chinese()

  const message = describeError(new Error("Provider settings changed in another window; reload and retry"))
  // One card writes twice (model toggle, then 保存配置); the retry usually hides this, so the
  // wording must not send the reader hunting for a second window that does not exist.
  expect(message).toContain("更新模型列表")
  expect(message).not.toContain("another window")
})
test("the account-model recovery code names the recovery action, not the machine code", async () => {
  await chinese()

  const message = describeError(new Error("Turn ended: account_model_required"))
  // The recovery card is gone; the picker is the fix, so the sentence has to point at the picker
  // that is still on screen rather than a button that no longer exists.
  expect(message).toContain("模型选择器")
  expect(message).not.toContain("使用所选模型继续")
  expect(message).not.toContain("account_model_required")
})

test("the account page's old English failures are read in Chinese", async () => {
  await chinese()

  // An `inner.error` snapshot persisted before the Rust strings were translated, plus the variants
  // a second window can still answer with. Mapped by shape, so none of them survives as English.
  const english = [
    "ALwith account changed",
    "ALwith account changed during refresh",
    "ALwith account changed during enterprise configuration",
    "Sign in before loading ALwith models",
    "Missing ALwith access token",
    "Invalid ALwith account identity",
    "Enterprise account is not ready",
    "ALwith configuration request failed",
    "ALwith configuration request rejected",
    "Invalid ALwith provider response",
    "Duplicate ALwith provider",
    "Invalid or duplicate ALwith model metadata",
    "Invalid ALwith gateway URL",
    "ALwith gateway must supply a root URL or an API base ending in /v1",
    "Cannot save ALwith model configuration",
    "Cannot read ALwith configuration response",
    "Shared ALwith model catalog missing at /tmp/catalog.json",
    "Shared ALwith router unavailable",
    "Previous ALwith provider cleanup is incomplete; retry logout",
    "ALwith account transition did not settle; cleanup is incomplete",
    "ALwith provider cleanup timed out; execution remains blocked",
    "Runtime changed during ALwith cleanup",
    // The teardown path a logout or account switch can walk into. These are `String` errors from
    // `clear`/`cleanup`, which reach the screen as a toast with no JSON envelope.
    "Runtime unavailable; ALwith cleanup is unconfirmed",
    "ALwith request admission did not settle",
    "ALwith turn cancellation timed out",
    "ALwith Runtime cleanup failed (invalid_request)",
    "Remote enterprise logout failed; local access is revoked"
  ]
  for (const message of english) {
    expect(describeError(new Error(message)), message).not.toBe(message)
    // No sentence may come back with the "操作没有完成：" lead, which would mean it fell through.
    expect(describeError(new Error(message)), message).not.toContain("操作没有完成")
  }
  // And a genuinely internal assertion still keeps its own words.
  expect(describeError(new Error("Provider revision exhausted"))).toContain("Provider revision exhausted")
})

test("a failed teardown keeps the ACP code it failed with", async () => {
  await chinese()

  // The code is the only part of the sentence worth keeping: it is what turns "退出登录没成功" into a
  // report someone can act on. The English around it must not survive, and the generic cleanup
  // wording (which has no room for a code) must not win.
  const message = describeError(new Error("ALwith Runtime cleanup failed (invalid_request)"))
  expect(message).toContain("invalid_request")
  expect(message).not.toContain("Runtime cleanup failed")
  const unknown = describeError(new Error("ALwith Runtime cleanup failed (session_not_found)"))
  expect(unknown).toContain("session_not_found")
  // A code-less variant still lands, without inventing a code.
  expect(describeError(new Error("ALwith turn cancellation timed out"))).not.toMatch(/[a-z_]{4,}/)
})

test("the company gateway's 502 body reads as a gateway outage, not a loopback URL", async () => {
  await chinese()

  const message = describeError(
    new Error(
      "unexpected status 502 Bad Gateway: Enterprise gateway request failed, url: http://127.0.0.1:53750/alwith/responses"
    )
  )
  expect(message).toContain("公司模型网关")
  expect(message).not.toContain("127.0.0.1")
  // A bare 502/503/504 from another relay gets the generic gateway wording.
  expect(describeError(new Error("unexpected status 503 Service Unavailable"))).toContain("模型网关")
})

test("Antigravity bridge error codes are localized with the actionable setting entry", async () => {
  await chinese()

  expect(describeError(new Error("antigravity_busy"))).toBe("Antigravity 同时只能运行 2 轮，请等一轮结束后重试。")
  const signIn = describeError(new Error("antigravity_sign_in_required"))
  expect(signIn).toContain("设置 → 大模型 → Antigravity")
  expect(signIn).not.toContain("Google Antigravity")
  expect(describeError(new Error("antigravity_tool_protocol"))).not.toContain("antigravity_tool_protocol")
})
