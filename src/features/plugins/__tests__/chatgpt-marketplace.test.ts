import { describe, expect, test, vi } from "vitest"

import { createChatGptPluginCatalog } from "../chatgpt-marketplace"

const auth = {
  backendOrigin: "https://chatgpt.com",
  accountId: "account-1",
  accessToken: "token-1"
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

function listBody() {
  return {
    plugins: [
      {
        id: "plugin_alpha",
        name: "alpha",
        installation_policy: "AVAILABLE",
        authentication_policy: "ON_USE",
        status: "ENABLED",
        release: {
          version: "1.2.0",
          display_name: "Alpha",
          description: "Alpha description",
          keywords: ["search"],
          interface: {
            short_description: "Short alpha",
            developer_name: "Alpha Inc",
            logo_url: "https://example.com/alpha.png",
            capabilities: ["read"]
          }
        }
      }
    ],
    pagination: { next_page_token: "next-page" }
  }
}

describe("ChatGPT plugin catalog", () => {
  test("maps the service payload and sends the Codex-scoped headers", async () => {
    const fetch = vi.fn().mockResolvedValue(
      response({
        ...listBody(),
        plugins: [
          listBody().plugins[0],
          {
            id: "plugin_beta",
            name: "beta",
            installation_policy: "NOT_AVAILABLE",
            authentication_policy: "ON_INSTALL",
            status: "DISABLED_BY_ADMIN",
            disabled_reason: "plan_not_eligible",
            release: { version: "2.0.0", display_name: "Beta", interface: null }
          }
        ]
      })
    )
    const readAuth = vi.fn().mockResolvedValue(auth)
    const catalog = createChatGptPluginCatalog({ readAuth, fetch })
    const page = await catalog.load()

    expect(page?.nextCursor).toBe("next-page")
    expect(page?.plugins[0]).toMatchObject({
      id: "alpha@openai-curated-remote",
      remotePluginId: "plugin_alpha",
      name: "alpha",
      version: "1.2.0",
      installPolicy: "AVAILABLE",
      authPolicy: "ON_USE",
      availability: "AVAILABLE",
      source: { type: "remote" }
    })
    expect(page?.plugins[0].interface).toMatchObject({
      displayName: "Alpha",
      shortDescription: "Short alpha",
      developerName: "Alpha Inc",
      capabilities: ["read"]
    })
    expect(page?.plugins[1]).toMatchObject({
      installPolicy: "NOT_AVAILABLE",
      availability: "DISABLED_BY_ADMIN",
      disabledReason: "PLAN_NOT_ELIGIBLE",
      interface: { displayName: "Beta" }
    })

    const [url, init] = fetch.mock.calls[0]
    expect(url.toString()).toContain("/backend-api/ps/plugins/list")
    expect(url.toString()).toContain("limit=50")
    expect(init.headers).toMatchObject({
      Authorization: "Bearer token-1",
      "ChatGPT-Account-ID": "account-1",
      "OpenAI-Product-SKU": "codex"
    })
  })

  test("reads the account installed set separately from the local catalog", async () => {
    const fetch = vi.fn().mockResolvedValue(
      response({
        plugins: [
          {
            id: "plugin_figma",
            name: "figma",
            installed_at: "2026-12-09T08:23:40.872418Z",
            enabled: true,
            status: "ENABLED"
          }
        ]
      })
    )
    const catalog = createChatGptPluginCatalog({ readAuth: vi.fn().mockResolvedValue(auth), fetch })
    expect(await catalog.installed()).toEqual([
      { id: "plugin_figma", name: "figma", installedAt: Date.parse("2026-12-09T08:23:40.872418Z"), enabled: true }
    ])
    expect(fetch.mock.calls[0][0].toString()).toContain("/backend-api/ps/plugins/installed")
  })

  test("keeps the list usable when the homepage request fails", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(listBody()))
      .mockResolvedValueOnce(response({ error: "no home" }, 500))
    const catalog = createChatGptPluginCatalog({ readAuth: vi.fn().mockResolvedValue(auth), fetch })
    const page = await catalog.load()
    expect(page?.plugins).toHaveLength(1)
    expect(page?.sections).toEqual([])
  })

  test("search sends the query and cursor, and refreshes an expired token once", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ error: "expired" }, 401))
      .mockResolvedValueOnce(response({ plugins: [], pagination: { next_page_token: null } }))
    const refreshed = { ...auth, accessToken: "token-2" }
    const readAuth = vi.fn().mockResolvedValueOnce(auth).mockResolvedValueOnce(refreshed)
    const catalog = createChatGptPluginCatalog({ readAuth, fetch })

    const page = await catalog.search("pdf reader", { cursor: "cursor-1" })
    expect(page.plugins).toEqual([])
    expect(readAuth).toHaveBeenNthCalledWith(1, false)
    expect(readAuth).toHaveBeenNthCalledWith(2, true)
    const [url, init] = fetch.mock.calls[1]
    expect(url.toString()).toContain("/backend-api/ps/plugins/search")
    expect(url.toString()).toContain("q=pdf+reader")
    expect(url.toString()).toContain("pageToken=cursor-1")
    expect(init.headers.Authorization).toBe("Bearer token-2")
  })

  test("looks unavailable without a ChatGPT account and rejects a non-ChatGPT origin", async () => {
    const catalog = createChatGptPluginCatalog({
      readAuth: vi.fn().mockResolvedValue(null),
      fetch: vi.fn()
    })
    await expect(catalog.load()).resolves.toBeNull()

    const invalid = createChatGptPluginCatalog({
      readAuth: vi.fn().mockResolvedValue({ ...auth, backendOrigin: "https://example.com" }),
      fetch: vi.fn()
    })
    await expect(invalid.load()).rejects.toThrow("Unsupported ChatGPT plugin-service origin")
  })
})