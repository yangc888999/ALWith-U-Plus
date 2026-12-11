// ChatGPT's plugin service, scoped to the Codex product. Codex still owns installation and
// enablement; this module only reads the catalog the service exposes to a signed-in account.
import type { PluginSummary } from "@nyssance/codex-acp-v2/client"

import type { PluginServiceAuth } from "@/lib/plugin-service-auth"

export const CHATGPT_MARKETPLACE_NAME = "openai-curated-remote"

export type RemoteCatalogSection = {
  id: string
  title: string
  slug: string | null
  plugins: PluginSummary[]
}

export type RemoteCatalogPage = {
  plugins: PluginSummary[]
  nextCursor: string | null
  sections: RemoteCatalogSection[]
}

/** The signed-in account's installed set, which is wider than Codex's local install list. */
export type RemoteInstalledPlugin = {
  id: string
  name: string
  installedAt: number | null
  enabled: boolean
}

type PageParams = {
  cursor?: string | null
  limit?: number
  signal?: AbortSignal
}

export type ChatGptPluginCatalog = {
  identity: () => Promise<string | null>
  load: (params?: PageParams) => Promise<RemoteCatalogPage | null>
  more: (cursor: string, params?: PageParams) => Promise<RemoteCatalogPage>
  search: (term: string, params?: PageParams) => Promise<RemoteCatalogPage>
  category: (slug: string, params?: PageParams & { searchTerm?: string }) => Promise<RemoteCatalogPage>
  installed: () => Promise<RemoteInstalledPlugin[]>
}

type CatalogOptions = {
  readAuth: (refreshToken: boolean) => Promise<PluginServiceAuth | null>
  fetch: (input: URL, init?: RequestInit) => Promise<Response>
}

type RawRecord = Record<string, unknown>

const PLUGIN_PAGE_SIZE = 50

function record(value: unknown): RawRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as RawRecord) : null
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []
}

function installPolicy(value: unknown): PluginSummary["installPolicy"] {
  return value === "NOT_AVAILABLE" || value === "INSTALLED_BY_DEFAULT" ? value : "AVAILABLE"
}

function availability(value: unknown): PluginSummary["availability"] {
  return value === "DISABLED_BY_ADMIN" ? "DISABLED_BY_ADMIN" : "AVAILABLE"
}

function disabledReason(value: unknown): PluginSummary["disabledReason"] {
  if (typeof value !== "string") return null
  const reason = value.toUpperCase()
  return reason === "PLAN_NOT_ELIGIBLE" || reason === "REQUIRED_APP_UNAVAILABLE" || reason === "UNKNOWN"
    ? reason
    : null
}

function pluginInterface(
  raw: RawRecord | null,
  displayName: string,
  description: string | null
): PluginSummary["interface"] {
  const prompts = textList(raw?.default_prompts)
  const singlePrompt = text(raw?.default_prompt)
  if (raw === null) {
    return {
      displayName,
      shortDescription: description,
      longDescription: description,
      developerName: null,
      category: null,
      capabilities: [],
      websiteUrl: null,
      privacyPolicyUrl: null,
      termsOfServiceUrl: null,
      defaultPrompt: [],
      brandColor: null,
      composerIcon: null,
      composerIconUrl: null,
      logo: null,
      logoDark: null,
      logoUrl: null,
      logoUrlDark: null,
      screenshots: [],
      screenshotUrls: []
    }
  }
  return {
    displayName: text(raw.display_name) ?? displayName,
    shortDescription: text(raw.short_description) ?? description,
    longDescription: text(raw.long_description) ?? description,
    developerName: text(raw.developer_name),
    category: text(raw.category),
    capabilities: textList(raw.capabilities),
    websiteUrl: text(raw.website_url),
    privacyPolicyUrl: text(raw.privacy_policy_url),
    termsOfServiceUrl: text(raw.terms_of_service_url),
    defaultPrompt: (prompts.length > 0 ? prompts : singlePrompt === null ? [] : [singlePrompt])
      .slice(0, 3)
      .map((prompt) => prompt.slice(0, 512)),
    brandColor: text(raw.brand_color),
    composerIcon: null,
    composerIconUrl: text(raw.composer_icon_url),
    logo: null,
    logoDark: null,
    logoUrl: text(raw.logo_url),
    logoUrlDark: text(raw.logo_url_dark),
    screenshots: [],
    screenshotUrls: textList(raw.screenshot_urls)
  }
}

function pluginSummary(raw: RawRecord, preview = false): PluginSummary | null {
  const name = text(raw.name) ?? text(raw.id)
  const remoteId = text(raw.id) ?? name
  if (name === null || remoteId === null) return null
  const release = record(raw.release)
  const releaseInterface = record(release?.interface)
  const info = preview
    ? {
        displayName: text(raw.display_name) ?? name,
        shortDescription: text(raw.short_description),
        longDescription: null,
        developerName: null,
        category: null,
        capabilities: [],
        websiteUrl: null,
        privacyPolicyUrl: null,
        termsOfServiceUrl: null,
        defaultPrompt: [],
        brandColor: null,
        composerIcon: null,
        composerIconUrl: text(raw.icon_url),
        logo: null,
        logoDark: null,
        logoUrl: text(raw.icon_url),
        logoUrlDark: text(raw.icon_url_dark),
        screenshots: [],
        screenshotUrls: []
      }
    : pluginInterface(releaseInterface, text(release?.display_name) ?? name, text(release?.description))
  return {
    id: `${name}@${CHATGPT_MARKETPLACE_NAME}`,
    remotePluginId: remoteId,
    version: text(release?.version),
    localVersion: null,
    name,
    source: { type: "remote" },
    shareContext: null,
    installed: false,
    installedAt: null,
    enabled: false,
    installPolicy: installPolicy(raw.installation_policy),
    installPolicySource:
      raw.installation_policy_source === "WORKSPACE_SETTING" || raw.installation_policy_source === "IMPLICIT_CANONICAL_APP"
        ? raw.installation_policy_source
        : null,
    mustShowInstallationInterstitial:
      typeof raw.must_show_installation_interstitial === "boolean"
        ? raw.must_show_installation_interstitial
        : null,
    availability: availability(raw.status),
    authPolicy: raw.authentication_policy === "ON_INSTALL" ? "ON_INSTALL" : "ON_USE",
    disabledReason: disabledReason(raw.disabled_reason),
    eligiblePlanTypes: Array.isArray(raw.eligible_plan_types) ? textList(raw.eligible_plan_types) : null,
    interface: info,
    keywords: textList(release?.keywords ?? raw.keywords)
  }
}

function page(raw: unknown, preview = false): { plugins: PluginSummary[]; nextCursor: string | null } {
  const body = record(raw)
  const entries = Array.isArray(body?.plugins) ? body.plugins : []
  const pagination = record(body?.pagination)
  return {
    plugins: entries
      .map((entry) => record(entry))
      .filter((entry): entry is RawRecord => entry !== null)
      .map((entry) => pluginSummary(entry, preview))
      .filter((entry): entry is PluginSummary => entry !== null),
    nextCursor: text(pagination?.next_page_token) ?? text(pagination?.nextPageToken)
  }
}

function sections(raw: unknown): RemoteCatalogSection[] {
  const body = record(raw)
  const entries = Array.isArray(body?.sections) ? body.sections : []
  return entries.flatMap((entry) => {
    const section = record(entry)
    const id = text(section?.id)
    const title = text(section?.title)
    if (section === null || id === null || title === null) return []
    const plugins = Array.isArray(section.plugins)
      ? section.plugins
          .map((plugin) => record(plugin))
          .filter((plugin): plugin is RawRecord => plugin !== null)
          .map((plugin) => pluginSummary(plugin, true))
          .filter((plugin): plugin is PluginSummary => plugin !== null)
      : []
    return [{ id, title, slug: text(section.url_slug), plugins }]
  })
}


function installedAt(value: unknown): number | null {
  if (typeof value !== "string") return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function installedPlugins(raw: unknown): RemoteInstalledPlugin[] {
  const body = record(raw)
  const entries = Array.isArray(body?.plugins) ? body.plugins : []
  return entries.flatMap((entry) => {
    const plugin = record(entry)
    const id = text(plugin?.id)
    const name = text(plugin?.name)
    if (plugin === null || id === null || name === null) return []
    return [{
      id,
      name,
      installedAt: installedAt(plugin.installed_at),
      enabled: plugin.enabled !== false && plugin.status !== "DISABLED"
    }]
  })
}

function backend(auth: PluginServiceAuth): URL {
  const origin = new URL(auth.backendOrigin)
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.port ||
    (origin.hostname !== "chatgpt.com" && !origin.hostname.endsWith(".chatgpt.com"))
  )
    throw new Error("Unsupported ChatGPT plugin-service origin")
  return origin
}

function pageLimit(value: number | undefined): number {
  const limit = value ?? PLUGIN_PAGE_SIZE
  if (!Number.isInteger(limit) || limit < 1 || limit > PLUGIN_PAGE_SIZE)
    throw new Error(`Plugin page limit must be between 1 and ${PLUGIN_PAGE_SIZE}`)
  return limit
}

export function createChatGptPluginCatalog(options: CatalogOptions): ChatGptPluginCatalog {
  async function request(path: string, query: URLSearchParams, initial: PluginServiceAuth): Promise<unknown> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30_000)
    try {
      let auth = initial
      const url = new URL(path, backend(initial))
      url.search = query.toString()
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await options.fetch(url, {
          method: "GET",
          redirect: "error",
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${auth.accessToken}`,
            "ChatGPT-Account-ID": auth.accountId,
            "OpenAI-Product-SKU": "codex",
            // ChatGPT's edge rejects the default HTTP-client user agent with a 403. A product
            // agent is accepted by the same endpoint; do not inherit Tauri's or Python's.
            "User-Agent": "ALWith-U"
          }
        })
        if (response.status === 401 && attempt === 0) {
          await response.body?.cancel()
          const refreshed = await options.readAuth(true)
          if (refreshed === null)
            throw new Error("ChatGPT credentials are unavailable; sign in again")
          if (
            refreshed.accountId !== initial.accountId ||
            backend(refreshed).origin !== backend(initial).origin
          )
            throw new Error("ChatGPT account changed while loading plugins")
          auth = refreshed
          continue
        }
        if (!response.ok) {
          await response.body?.cancel()
          throw new Error(`Plugin marketplace request failed (HTTP ${response.status})`)
        }
        return response.json()
      }
      throw new Error("Plugin marketplace authentication failed")
    } finally {
      clearTimeout(timer)
    }
  }

  async function withAuth(): Promise<PluginServiceAuth | null> {
    try {
      return await options.readAuth(false)
    } catch {
      // A missing ChatGPT login is a supported state: the local marketplaces stay available.
      return null
    }
  }

  async function readPage(
    path: string,
    query: URLSearchParams,
    auth: PluginServiceAuth,
    preview = false
  ): Promise<{ plugins: PluginSummary[]; nextCursor: string | null }> {
    return page(await request(path, query, auth), preview)
  }

  async function listPage(
    path: string,
    auth: PluginServiceAuth,
    params: PageParams,
    searchTerm: string | null,
    preview = false
  ): Promise<{ plugins: PluginSummary[]; nextCursor: string | null }> {
    const query = new URLSearchParams({ scope: "GLOBAL", limit: String(pageLimit(params.limit)) })
    if (params.cursor) query.set("pageToken", params.cursor)
    if (searchTerm !== null) query.set("q", searchTerm)
    return readPage(path, query, auth, preview)
  }

  return {
    identity: async () => (await withAuth())?.accountId ?? null,

    load: async (params = {}) => {
      const auth = await withAuth()
      if (auth === null) return null
      const query = new URLSearchParams({ scope: "GLOBAL", limit: String(pageLimit(params.limit)) })
      const plugins = await readPage("/backend-api/ps/plugins/list", query, auth)
      // The homepage is decorative: a missing section must not hide the catalog itself.
      const home = await request("/backend-api/ps/plugins/home", new URLSearchParams(), auth)
        .then(sections)
        .catch(() => [])
      return { ...plugins, sections: home }
    },

    more: async (cursor, params = {}) => {
      const auth = await withAuth()
      if (auth === null) return { plugins: [], nextCursor: null, sections: [] }
      return {
        ...(await listPage("/backend-api/ps/plugins/list", auth, { ...params, cursor }, null)),
        sections: []
      }
    },

    search: async (term, params = {}) => {
      const auth = await withAuth()
      if (auth === null) return { plugins: [], nextCursor: null, sections: [] }
      return {
        ...(await listPage("/backend-api/ps/plugins/search", auth, params, term)),
        sections: []
      }
    },

    category: async (slug, params = {}) => {
      const auth = await withAuth()
      if (auth === null) return { plugins: [], nextCursor: null, sections: [] }
      return {
        ...(await listPage(
          `/backend-api/ps/plugin-categories/${encodeURIComponent(slug)}/plugins`,
          auth,
          params,
          params.searchTerm || null,
          true
        )),
        sections: []
      }
    },

    installed: async () => {
      const auth = await withAuth()
      if (auth === null) return []
      // The account's installed list is supplementary: a transient failure must not hide the
      // marketplace, so the caller treats an empty array as "nothing known" rather than an error.
      return installedPlugins(await request("/backend-api/ps/plugins/installed", new URLSearchParams(), auth))
    }
  }
}