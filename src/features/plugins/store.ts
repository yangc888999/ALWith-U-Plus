// Plugins & marketplace state, shaped after the official Codex app's local plugins page:
// the catalog (`plugin/list`: marketplaces + featured ids), the installed set
// (`plugin/installed`, newest first), skills (`skills/list`), and the actions the page runs.
// Every action talks to Codex through the client and re-reads the catalogs afterwards, the
// way the official page invalidates its queries.
import { toast } from "sonner"
import { createStore, type StoreApi } from "zustand/vanilla"

import type {
  MarketplaceAddParams,
  MarketplaceAddResponse,
  MarketplaceLoadErrorInfo,
  MarketplaceUpgradeResponse,
  PluginDetail,
  PluginInstalledResponse,
  PluginInstallParams,
  PluginInstallResponse,
  PluginListParams,
  PluginListResponse,
  PluginMarketplaceEntry,
  PluginReadParams,
  PluginReadResponse,
  PluginSummary,
  SkillErrorInfo,
  SkillMetadata,
  SkillsConfigWriteParams,
  SkillsConfigWriteResponse,
  SkillsListResponse
} from "@nyssance/codex-acp-v2/client"
import i18n from "@/lib/i18n"

import {
  CHATGPT_MARKETPLACE_NAME,
  type ChatGptPluginCatalog,
  type RemoteCatalogSection,
  type RemoteInstalledPlugin
} from "./chatgpt-marketplace"

/** The client methods the store needs; tests pass a fake. */
export type PluginsApi = {
  listSkills: (cwds?: string[], forceReload?: boolean) => Promise<SkillsListResponse>
  setSkillEnabled: (params: SkillsConfigWriteParams) => Promise<SkillsConfigWriteResponse>
  listPlugins: (params?: PluginListParams) => Promise<PluginListResponse>
  installedPlugins: (cwds?: string[]) => Promise<PluginInstalledResponse>
  installPlugin: (params: PluginInstallParams) => Promise<PluginInstallResponse>
  setPluginEnabled: (pluginId: string, enabled: boolean) => Promise<{ enabled: boolean }>
  uninstallPlugin: (pluginId: string) => Promise<void>
  readPlugin: (params: PluginReadParams) => Promise<PluginReadResponse>
  addMarketplace: (params: MarketplaceAddParams) => Promise<MarketplaceAddResponse>
  removeMarketplace: (marketplaceName: string) => Promise<void>
  upgradeMarketplaces: (marketplaceName?: string) => Promise<MarketplaceUpgradeResponse>
}

export type PluginsStoreOptions = {
  /** ChatGPT's account-scoped catalog. Absent in tests and in local-only builds. */
  remoteCatalog?: ChatGptPluginCatalog
}

export type RemoteCatalogState = {
  status: "idle" | "loading" | "ready" | "unavailable" | "error"
  marketplace: PluginMarketplaceEntry | null
  sections: RemoteCatalogSection[]
  nextCursor: string | null
  /** Server-side search term whose results are currently in `marketplace`. */
  query: string
  error: string | null
  loadingMore: boolean
}

/** A plugin together with the marketplace it was listed under (needed to install and read). */
export type PluginEntry = { plugin: PluginSummary; marketplace: PluginMarketplaceEntry }

type PluginInterfaceShape = NonNullable<PluginSummary["interface"]>
type RawPlugin = Partial<Omit<PluginSummary, "interface" | "source">> & {
  source?: PluginSummary["source"]
  interface?: Partial<PluginInterfaceShape> | null
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

/**
 * The adapter compacts remote marketplace entries to keep the online index small. Those entries
 * omit `keywords`, `screenshots`, `capabilities` and several identity fields even though the
 * client type describes a complete PluginSummary. Fill the missing fields once, at the store
 * boundary, so the list and detail pages never need to know which catalog produced an entry.
 */
function normalizePlugin(plugin: PluginSummary, marketplace: PluginMarketplaceEntry): PluginSummary {
  const raw = plugin as RawPlugin
  const iface = raw.interface
  return {
    id: raw.id ?? raw.name ?? "",
    remotePluginId: raw.remotePluginId ?? null,
    version: raw.version ?? null,
    localVersion: raw.localVersion ?? null,
    name: raw.name ?? raw.id ?? "",
    source: raw.source ?? (marketplace.path === null ? { type: "remote" } : { type: "local", path: raw.name ?? "" }),
    shareContext: raw.shareContext ?? null,
    installed: raw.installed === true,
    installedAt: raw.installedAt ?? null,
    enabled: raw.enabled === true,
    installPolicy: raw.installPolicy ?? "NOT_AVAILABLE",
    installPolicySource: raw.installPolicySource ?? null,
    mustShowInstallationInterstitial: raw.mustShowInstallationInterstitial ?? null,
    availability: raw.availability ?? "AVAILABLE",
    authPolicy: raw.authPolicy ?? "ON_USE",
    disabledReason: raw.disabledReason ?? null,
    eligiblePlanTypes: Array.isArray(raw.eligiblePlanTypes) ? stringList(raw.eligiblePlanTypes) : null,
    interface:
      iface === null || iface === undefined
        ? null
        : {
            displayName: iface.displayName ?? null,
            shortDescription: iface.shortDescription ?? null,
            longDescription: iface.longDescription ?? null,
            developerName: iface.developerName ?? null,
            category: iface.category ?? null,
            capabilities: stringList(iface.capabilities),
            websiteUrl: iface.websiteUrl ?? null,
            privacyPolicyUrl: iface.privacyPolicyUrl ?? null,
            termsOfServiceUrl: iface.termsOfServiceUrl ?? null,
            defaultPrompt: Array.isArray(iface.defaultPrompt) ? stringList(iface.defaultPrompt) : null,
            brandColor: iface.brandColor ?? null,
            composerIcon: iface.composerIcon ?? null,
            composerIconUrl: iface.composerIconUrl ?? null,
            logo: iface.logo ?? null,
            logoDark: iface.logoDark ?? null,
            logoUrl: iface.logoUrl ?? null,
            logoUrlDark: iface.logoUrlDark ?? null,
            screenshots: stringList(iface.screenshots),
            screenshotUrls: stringList(iface.screenshotUrls)
          },
    keywords: stringList(raw.keywords)
  }
}

function normalizeMarketplace(marketplace: PluginMarketplaceEntry): PluginMarketplaceEntry {
  return {
    ...marketplace,
    interface: marketplace.interface ?? null,
    plugins: (marketplace.plugins ?? []).map((plugin) => normalizePlugin(plugin, marketplace))
  }
}

/**
 * The page has three independent catalogs and each costs the engine a full scan: `skills/list`
 * walks every project directory, `plugin/list` walks the marketplaces, `plugin/installed` walks
 * the installed set. Opening the page used to ask for all three at once, so a reader who only
 * wanted to look at 「已安装」 paid for two scans they never saw (2026-11-18).
 */
export type CatalogSlice = "skills" | "marketplace" | "installed"

type PluginsState = {
  loading: boolean
  /** Per-catalog marker of the directory scope its data belongs to. */
  loadedScopes: Record<CatalogSlice, string | null>
  upgrading: boolean
  /** Message of the last failed catalog load; the page shows a retry. */
  error: string | null
  /** Working directories the last refresh was scoped to (repo skills and marketplaces). */
  cwds: string[]
  marketplaces: PluginMarketplaceEntry[]
  marketplaceLoadErrors: MarketplaceLoadErrorInfo[]
  /** Ids the remote catalog features (the "Recommended" section). */
  featuredPluginIds: string[]
  /** Plugins Codex reports as installed, newest install first (`plugin/installed`). */
  installed: PluginEntry[]
  skills: SkillMetadata[]
  /** Repository skill membership from each skills/list cwd, keyed by absolute project path. */
  skillProjects: Record<string, string[]>
  skillErrors: SkillErrorInfo[]
  /** Plugin ids with an install, uninstall or enablement change in flight. */
  busyIds: Record<string, "installing" | "uninstalling" | "toggling">
  /** Skill paths with an enablement change in flight. */
  busySkills: Record<string, true>
  /** Marketplace names with an upgrade or removal in flight. */
  busyMarketplaces: Record<string, true>
  /** ChatGPT's account-scoped catalog; local marketplaces remain when it is unavailable. */
  remote: RemoteCatalogState
  refresh: (
    cwds?: string[],
    options?: {
      forceRefetch?: boolean
      background?: boolean
      slices?: readonly CatalogSlice[]
      /** Ask the adapter to include the remote marketplace catalog (a compact ~4.5 MB index). */
      includeRemote?: boolean
    }
  ) => Promise<void>
  /** Appends the next page of ChatGPT's catalog to its synthetic marketplace. */
  loadMoreRemote: () => Promise<void>
  /** Runs ChatGPT's server-side search; an empty term restores the base catalog. */
  searchRemote: (term: string) => Promise<void>
  /** Installs and returns Codex's answer (apps that still need auth); throws on failure. */
  install: (entry: PluginEntry) => Promise<PluginInstallResponse>
  setPluginEnabled: (plugin: PluginSummary, enabled: boolean) => Promise<void>
  uninstall: (plugin: PluginSummary) => Promise<void>
  readPlugin: (entry: PluginEntry) => Promise<PluginDetail>
  setSkillEnabled: (skill: SkillMetadata, enabled: boolean) => Promise<void>
  addMarketplace: (params: MarketplaceAddParams) => Promise<MarketplaceAddResponse>
  removeMarketplace: (marketplaceName: string) => Promise<void>
  upgradeMarketplace: (marketplaceName: string) => Promise<void>
  upgradeAll: () => Promise<void>
}

export type PluginsStore = StoreApi<PluginsState>

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function pluginTitle(plugin: PluginSummary): string {
  return plugin.interface?.displayName ?? plugin.name
}

/** Skills for several cwds overlap (user and system scopes repeat); one row per path. */
function mergeSkills(response: SkillsListResponse): {
  skills: SkillMetadata[]
  errors: SkillErrorInfo[]
  projects: Record<string, string[]>
} {
  const projects: Record<string, string[]> = {}
  const byPath = new Map<string, SkillMetadata>()
  const errors = new Map<string, SkillErrorInfo>()
  for (const entry of response.data) {
    for (const skill of entry.skills) {
      byPath.set(skill.path, skill)
      if (skill.scope === "repo") {
        const paths = projects[entry.cwd] ?? []
        if (!paths.includes(skill.path)) paths.push(skill.path)
        projects[entry.cwd] = paths
      }
    }
    for (const error of entry.errors) errors.set(error.path, error)
  }
  return { skills: [...byPath.values()], errors: [...errors.values()], projects }
}

/** Installed plugins across marketplaces, newest install first, as the official Manage tab sorts. */
function installedEntries(response: PluginInstalledResponse): PluginEntry[] {
  const entries: PluginEntry[] = []
  for (const source of response.marketplaces ?? []) {
    const marketplace = normalizeMarketplace(source)
    for (const plugin of marketplace.plugins) if (plugin.installed) entries.push({ plugin, marketplace })
  }
  return entries.toSorted((a, b) => (b.plugin.installedAt ?? 0) - (a.plugin.installedAt ?? 0))
}

function remoteMarketplace(plugins: PluginSummary[], installed: PluginEntry[]): PluginMarketplaceEntry {
  const byRemoteId = new Map<string, PluginEntry>()
  const byName = new Map<string, PluginEntry>()
  for (const entry of installed) {
    if (entry.plugin.remotePluginId) byRemoteId.set(entry.plugin.remotePluginId, entry)
    byName.set(entry.plugin.name, entry)
  }
  return {
    name: CHATGPT_MARKETPLACE_NAME,
    path: null,
    interface: { displayName: "ChatGPT" },
    plugins: plugins.map((plugin) => {
      const current = (plugin.remotePluginId ? byRemoteId.get(plugin.remotePluginId) : undefined) ?? byName.get(plugin.name)
      return current
        ? {
            ...plugin,
            installed: current.plugin.installed,
            installedAt: current.plugin.installedAt,
            enabled: current.plugin.enabled,
            localVersion: current.plugin.localVersion
          }
        : plugin
    })
  }
}

function withRemoteMarketplace(
  marketplaces: PluginMarketplaceEntry[],
  remote: PluginMarketplaceEntry | null
): PluginMarketplaceEntry[] {
  const local = remote === null ? marketplaces : marketplaces.filter((entry) => entry.path !== null)
  return remote === null ? local : [remote, ...local]
}

function mergePlugins(current: PluginSummary[], incoming: PluginSummary[]): PluginSummary[] {
  const seen = new Set(current.map((plugin) => plugin.id))
  return [...current, ...incoming.filter((plugin) => !seen.has(plugin.id))]
}

function replaceMarketplace(
  marketplaces: PluginMarketplaceEntry[],
  remote: PluginMarketplaceEntry
): PluginMarketplaceEntry[] {
  return marketplaces.map((entry) =>
    entry.name === CHATGPT_MARKETPLACE_NAME && entry.path === null ? remote : entry
  )
}

/** Where Codex should install from: the local marketplace file, else the remote catalog by name. */
export function installParams(entry: PluginEntry): PluginInstallParams {
  const { plugin, marketplace } = entry
  return {
    installAttemptId: crypto.randomUUID(),
    pluginName: marketplace.path === null ? (plugin.remotePluginId ?? plugin.name) : plugin.name,
    ...(marketplace.path === null ? { remoteMarketplaceName: marketplace.name } : { marketplacePath: marketplace.path })
  }
}

function readParams(entry: PluginEntry): PluginReadParams {
  const { plugin, marketplace } = entry
  return {
    pluginName: marketplace.path === null ? (plugin.remotePluginId ?? plugin.name) : plugin.name,
    ...(marketplace.path === null ? { remoteMarketplaceName: marketplace.name } : { marketplacePath: marketplace.path })
  }
}

/**
 * The store never touches the connection. A catalog failure is reported, not repaired: rebuilding
 * the agent from here (`disconnect()` + `connect()`) made the SDK's adoption fallback stop a live
 * engine, and the resulting `agent exited` error re-armed the page's ready-driven refresh — a
 * recovery loop that killed the engine it was trying to heal (2026-11-17). Engine lifecycle belongs
 * to the app-level connection owner; when it reconnects, the page's `ready` effect refreshes again.
 */
export function createPluginsStore(api: PluginsApi, options: PluginsStoreOptions = {}): PluginsStore {
  const remoteCatalog = options.remoteCatalog
  const store = createStore<PluginsState>((set, get) => {
    let pendingRefresh: {
      cwds: string[]
      forceRefetch: boolean
      slices: Set<CatalogSlice>
      includeRemote: boolean
    } | null = null
    let refreshing: Promise<void> | null = null
    // Loading the online index is an explicit user choice. Keep it sticky for the lifetime of this
    // store: a later background/visible-tab refresh must not overwrite the online catalog with the
    // local-only snapshot (which made the page fall back to the "简版" notice seconds after loading).
    let onlineMarketplaceRequested = false
    let remoteBase: { plugins: PluginSummary[]; nextCursor: string | null; sections: RemoteCatalogSection[] } | null =
      null
    let remoteInstalled: RemoteInstalledPlugin[] = []
    let remoteSearchSequence = 0
    const markRemoteInstalled = (plugins: PluginSummary[]): PluginSummary[] => {
      if (remoteInstalled.length === 0) return plugins
      const byId = new Map(remoteInstalled.map((plugin) => [plugin.id, plugin]))
      const byName = new Map(remoteInstalled.map((plugin) => [plugin.name, plugin]))
      return plugins.map((plugin) => {
        const match = byId.get(plugin.id) ?? byName.get(plugin.name)
        return match
          ? {
              ...plugin,
              installed: true,
              installedAt: match.installedAt,
              enabled: match.enabled
            }
          : plugin
      })
    }
    const markSections = (sections: RemoteCatalogSection[]): RemoteCatalogSection[] =>
      sections.map((section) => ({ ...section, plugins: markRemoteInstalled(section.plugins) }))
    const refreshAfterChange = async (forceRefetch = false) => {
      await get().refresh(undefined, { forceRefetch, background: true })
      if (get().error) throw new Error(i18n.t("plugins.toast.syncError", { message: get().error }))
    }
    const busy = (id: string, state: "installing" | "uninstalling" | "toggling" | null) =>
      set((current) => {
        const next = { ...current.busyIds }
        if (state === null) delete next[id]
        else next[id] = state
        return { busyIds: next }
      })
    const busyMarketplace = (name: string, on: boolean) =>
      set((current) => {
        const next = { ...current.busyMarketplaces }
        if (on) next[name] = true
        else delete next[name]
        return { busyMarketplaces: next }
      })

    return {
      loading: false,
      loadedScopes: { skills: null, marketplace: null, installed: null },
      upgrading: false,
      error: null,
      cwds: [],
      marketplaces: [],
      marketplaceLoadErrors: [],
      featuredPluginIds: [],
      installed: [],
      skills: [],
      skillProjects: {},
      skillErrors: [],
      busyIds: {},
      busySkills: {},
      busyMarketplaces: {},
      remote: {
        status: "idle",
        marketplace: null,
        sections: [],
        nextCursor: null,
        query: "",
        error: null,
        loadingMore: false
      },

      refresh: (cwds = get().cwds, options = {}) => {
        // Concurrent asks merge: the visible tab and a background invalidation must not turn into
        // two scans of the same catalog.
        const slices = new Set<CatalogSlice>(options.slices ?? ["skills", "marketplace", "installed"])
        const includeRemote = options.includeRemote === true || onlineMarketplaceRequested
        if (includeRemote) onlineMarketplaceRequested = true
        if (pendingRefresh) {
          const same = pendingRefresh.cwds.join("\u0000") === cwds.join("\u0000")
          if (same) for (const slice of pendingRefresh.slices) slices.add(slice)
        }
        pendingRefresh = {
          cwds,
          forceRefetch: options.forceRefetch === true || pendingRefresh?.forceRefetch === true,
          slices,
          includeRemote
        }
        set({ cwds, ...(!options.background ? { loading: true } : {}) })
        if (refreshing) return refreshing
        refreshing = (async () => {
          while (pendingRefresh) {
            const request = pendingRefresh
            pendingRefresh = null
            set({ error: null })
            try {
              const scope = JSON.stringify(request.cwds)
              const wantSkills = request.slices.has("skills")
              const wantMarketplace = request.slices.has("marketplace")
              const wantInstalled = request.slices.has("installed")
              if (wantMarketplace && remoteCatalog) {
                remoteSearchSequence += 1
                set((state) => ({
                  remote: { ...state.remote, status: "loading", error: null }
                }))
              }
              const [skills, plugins, installed, remote, remoteInstalledResult] = await Promise.all([
                wantSkills ? api.listSkills(request.cwds, request.forceRefetch) : null,
                wantMarketplace
                  ? api.listPlugins({
                      ...(request.cwds.length > 0 ? { cwds: request.cwds } : {}),
                      ...(request.forceRefetch ? { forceRefetch: true } : {}),
                      ...(request.includeRemote ? { includeRemote: true } : {})
                    } as PluginListParams)
                  : null,
                wantInstalled ? api.installedPlugins(request.cwds) : null,
                wantMarketplace && remoteCatalog
                  ? remoteCatalog
                      .load()
                      .then((page) => ({ page, error: null as unknown }))
                      .catch((error: unknown) => ({ page: null, error }))
                  : null,
                wantMarketplace && remoteCatalog ? remoteCatalog.installed().catch(() => []) : null
              ])
              if (remoteInstalledResult !== null) remoteInstalled = remoteInstalledResult
              // A newer scope or invalidation must settle before exposing a snapshot.
              if (pendingRefresh) continue
              const merged = skills === null ? null : mergeSkills(skills)
              const loadedScopes = { ...get().loadedScopes }
              if (merged !== null) loadedScopes.skills = scope
              if (plugins !== null) loadedScopes.marketplace = scope
              if (installed !== null) loadedScopes.installed = scope
              const installedList = installed === null ? get().installed : installedEntries(installed)
              let remoteMarket: PluginMarketplaceEntry | null = null
              let remoteState = get().remote
              if (remote !== null) {
                if (remote.error !== null) {
                  remoteBase = null
                  remoteState = {
                    ...remoteState,
                    status: "error",
                    marketplace: null,
                    sections: [],
                    nextCursor: null,
                    query: "",
                    error: describe(remote.error)
                  }
                } else if (remote.page === null) {
                  remoteBase = null
                  remoteState = {
                    ...remoteState,
                    status: "unavailable",
                    marketplace: null,
                    sections: [],
                    nextCursor: null,
                    query: "",
                    error: null
                  }
                } else {
                  const marked = markRemoteInstalled(remote.page.plugins)
                  const markedSections = markSections(remote.page.sections)
                  remoteBase = {
                    plugins: marked,
                    nextCursor: remote.page.nextCursor,
                    sections: markedSections
                  }
                  remoteMarket = remoteMarketplace(marked, installedList)
                  remoteState = {
                    status: "ready",
                    marketplace: remoteMarket,
                    sections: markedSections,
                    nextCursor: remote.page.nextCursor,
                    query: "",
                    error: null,
                    loadingMore: false
                  }
                }
              }
              const marketplaces = (plugins?.marketplaces ?? []).map(normalizeMarketplace)
              set({
                loadedScopes,
                ...(merged === null
                  ? {}
                  : { skills: merged.skills, skillProjects: merged.projects, skillErrors: merged.errors }),
                ...(plugins === null
                  ? {}
                  : {
                      marketplaces: withRemoteMarketplace(marketplaces, remoteMarket),
                      marketplaceLoadErrors: plugins.marketplaceLoadErrors ?? [],
                      featuredPluginIds: plugins.featuredPluginIds ?? []
                    }),
                ...(remote === null ? {} : { remote: remoteState }),
                ...(installed === null ? {} : { installed: installedList })
              })
            } catch (error) {
              // Report, never repair: a failed refresh leaves `loadedScopes` untouched so the
              // page's effect does not spin, and the connection owner decides when to reconnect.
              if (!pendingRefresh) set({ error: describe(error) })
            }
          }
        })().finally(() => {
          refreshing = null
          set({ loading: false })
        })
        return refreshing
      },

      loadMoreRemote: async () => {
        const state = get().remote
        const cursor = state.nextCursor
        if (!remoteCatalog || state.status !== "ready" || !cursor || state.loadingMore) return
        set((current) => ({ remote: { ...current.remote, loadingMore: true, error: null } }))
        try {
          const page = await remoteCatalog.more(cursor)
          if (get().remote.nextCursor !== cursor) {
            set((snapshot) => ({ remote: { ...snapshot.remote, loadingMore: false } }))
            return
          }
          const current = get().remote.marketplace
          if (current === null) {
            set((snapshot) => ({ remote: { ...snapshot.remote, loadingMore: false } }))
            return
          }
          const plugins = mergePlugins(current.plugins, markRemoteInstalled(page.plugins))
          const market = remoteMarketplace(plugins, get().installed)
          if (get().remote.query === "" && remoteBase !== null) {
            remoteBase = { ...remoteBase, plugins, nextCursor: page.nextCursor }
          }
          set((snapshot) => ({
            remote: {
              ...snapshot.remote,
              marketplace: market,
              nextCursor: page.nextCursor,
              loadingMore: false
            },
            marketplaces: replaceMarketplace(snapshot.marketplaces, market)
          }))
        } catch (error) {
          set((snapshot) => ({
            remote: { ...snapshot.remote, loadingMore: false, error: describe(error) }
          }))
        }
      },

      searchRemote: async (term) => {
        if (!remoteCatalog || get().remote.status !== "ready") return
        const query = term.trim()
        if (query === get().remote.query) return
        const sequence = ++remoteSearchSequence
        if (query === "") {
          if (remoteBase === null) return
          const market = remoteMarketplace(remoteBase.plugins, get().installed)
          set((snapshot) => ({
            remote: {
              ...snapshot.remote,
              marketplace: market,
              nextCursor: remoteBase?.nextCursor ?? null,
              query: "",
              error: null,
              loadingMore: false
            },
            marketplaces: replaceMarketplace(snapshot.marketplaces, market)
          }))
          return
        }
        set((snapshot) => ({
          remote: { ...snapshot.remote, query, error: null }
        }))
        try {
          const page = await remoteCatalog.search(query)
          if (sequence !== remoteSearchSequence) return
          const market = remoteMarketplace(markRemoteInstalled(page.plugins), get().installed)
          set((snapshot) => ({
            remote: {
              ...snapshot.remote,
              marketplace: market,
              nextCursor: page.nextCursor,
              query,
              error: null
            },
            marketplaces: replaceMarketplace(snapshot.marketplaces, market)
          }))
        } catch (error) {
          if (sequence !== remoteSearchSequence) return
          set((snapshot) => ({
            remote: { ...snapshot.remote, error: describe(error) }
          }))
        }
      },

      install: async (entry) => {
        if (entry.plugin.id in get().busyIds) throw new Error(i18n.t("plugins.error.operationInProgress"))
        const name = pluginTitle(entry.plugin)
        busy(entry.plugin.id, "installing")
        try {
          const response = await api.installPlugin(installParams(entry))
          await refreshAfterChange()
          busy(entry.plugin.id, null)
          toast.success(i18n.t("plugins.toast.installed", { pluginName: name }))
          return response
        } catch (error) {
          toast.error(`${i18n.t("plugins.toast.installError")}: ${describe(error)}`)
          throw error
        } finally {
          busy(entry.plugin.id, null)
        }
      },

      setPluginEnabled: async (plugin, enabled) => {
        if (plugin.id in get().busyIds) return
        if (plugin.source.type === "remote") return
        busy(plugin.id, "toggling")
        const update = (value: boolean) =>
          set((state) => ({
            installed: state.installed.map((entry) =>
              entry.plugin.id === plugin.id ? { ...entry, plugin: { ...entry.plugin, enabled: value } } : entry
            )
          }))
        update(enabled)
        let effectiveEnabled = plugin.enabled
        try {
          const response = await api.setPluginEnabled(plugin.id, enabled)
          effectiveEnabled = response.enabled
          update(response.enabled)
          await refreshAfterChange()
          const refreshed = get().installed.find((entry) => entry.plugin.id === plugin.id)
          if (refreshed) effectiveEnabled = refreshed.plugin.enabled
          if (!refreshed || effectiveEnabled !== enabled) {
            throw new Error(i18n.t("plugins.toast.toggleNotApplied"))
          }
          busy(plugin.id, null)
          toast.success(
            i18n.t(enabled ? "plugins.toast.enabled" : "plugins.toast.disabled", { pluginName: pluginTitle(plugin) })
          )
        } catch (error) {
          update(effectiveEnabled)
          toast.error(`${i18n.t("plugins.toast.toggleError")}: ${describe(error)}`)
        } finally {
          busy(plugin.id, null)
        }
      },

      uninstall: async (plugin) => {
        if (plugin.id in get().busyIds) return
        const name = pluginTitle(plugin)
        busy(plugin.id, "uninstalling")
        try {
          const uninstallId = plugin.source.type === "remote" ? plugin.remotePluginId : plugin.id
          if (!uninstallId) throw new Error(i18n.t("plugins.error.remotePluginIdMissing"))
          await api.uninstallPlugin(uninstallId)
          await refreshAfterChange()
          if (get().installed.some((entry) => entry.plugin.id === plugin.id)) {
            throw new Error(i18n.t("plugins.toast.uninstallNotApplied"))
          }
          busy(plugin.id, null)
          toast.success(i18n.t("plugins.toast.uninstalled", { pluginName: name }))
        } catch (error) {
          toast.error(`${i18n.t("plugins.toast.uninstallError")}: ${describe(error)}`)
        } finally {
          busy(plugin.id, null)
        }
      },

      readPlugin: async (entry) => {
        let detail: PluginDetail | null = null
        try {
          detail = (await api.readPlugin(readParams(entry))).plugin
        } catch (error) {
          // ChatGPT's HTTP catalog is not codex's own remote list. An entry that has not been
          // installed yet is still readable from the account catalog card; Codex cannot read it
          // by `remoteMarketplaceName` until it exists on the engine side.
          if (entry.marketplace.name !== CHATGPT_MARKETPLACE_NAME) throw error
        }
        if (!detail) {
          if (entry.marketplace.name !== CHATGPT_MARKETPLACE_NAME) throw new Error("Invalid plugin detail response")
          return {
            marketplaceName: entry.marketplace.name,
            marketplacePath: null,
            summary: entry.plugin,
            shareUrl: entry.plugin.shareContext?.shareUrl ?? null,
            description:
              entry.plugin.interface?.longDescription ?? entry.plugin.interface?.shortDescription ?? null,
            skills: [],
            hooks: [],
            apps: [],
            mcpServers: [],
            scheduledTasks: null
          }
        }
        return {
          ...detail,
          summary: normalizePlugin(detail.summary ?? entry.plugin, entry.marketplace),
          description: detail.description ?? null,
          skills: Array.isArray(detail.skills) ? detail.skills : [],
          hooks: Array.isArray(detail.hooks) ? detail.hooks : [],
          apps: Array.isArray(detail.apps) ? detail.apps : [],
          mcpServers: stringList(detail.mcpServers),
          scheduledTasks: Array.isArray(detail.scheduledTasks) ? detail.scheduledTasks : null
        }
      },

      setSkillEnabled: async (skill, enabled) => {
        if (skill.path in get().busySkills) return
        set((state) => ({ busySkills: { ...state.busySkills, [skill.path]: true } }))
        // Optimistic: the switch reflects the request; Codex answers with the effective state.
        set((state) => ({
          skills: state.skills.map((item) => (item.path === skill.path ? { ...item, enabled } : item))
        }))
        const name = skill.interface?.displayName ?? skill.name
        try {
          const response = await api.setSkillEnabled({ path: skill.path, enabled })
          set((state) => ({
            skills: state.skills.map((item) =>
              item.path === skill.path ? { ...item, enabled: response.effectiveEnabled } : item
            )
          }))
          if (response.effectiveEnabled !== enabled) {
            toast.error(i18n.t("plugins.catalog.toggleNotApplied"))
            return
          }
          toast.success(
            i18n.t(enabled ? "plugins.skills.enabledToast" : "plugins.skills.disabledToast", { skillName: name })
          )
        } catch (error) {
          set((state) => ({
            skills: state.skills.map((item) => (item.path === skill.path ? { ...item, enabled: skill.enabled } : item))
          }))
          toast.error(`${i18n.t("plugins.skills.toggleError")}: ${describe(error)}`)
        } finally {
          set((state) => {
            const busySkills = { ...state.busySkills }
            delete busySkills[skill.path]
            return { busySkills }
          })
        }
      },

      addMarketplace: async (params) => {
        const response = await api.addMarketplace(params)
        await refreshAfterChange(true)
        if (response.alreadyAdded) {
          toast.message(i18n.t("plugins.marketplace.alreadyAdded", { marketplaceName: response.marketplaceName }))
        } else {
          toast.success(i18n.t("plugins.marketplace.added", { marketplaceName: response.marketplaceName }))
        }
        return response
      },

      removeMarketplace: async (marketplaceName) => {
        busyMarketplace(marketplaceName, true)
        try {
          await api.removeMarketplace(marketplaceName)
          await refreshAfterChange()
          busyMarketplace(marketplaceName, false)
          toast.success(i18n.t("plugins.marketplace.removed", { marketplaceName }))
        } catch (error) {
          toast.error(`${i18n.t("plugins.marketplace.removeError")}: ${describe(error)}`)
        } finally {
          busyMarketplace(marketplaceName, false)
        }
      },

      upgradeMarketplace: async (marketplaceName) => {
        busyMarketplace(marketplaceName, true)
        try {
          const response = await api.upgradeMarketplaces(marketplaceName)
          await refreshAfterChange(true)
          busyMarketplace(marketplaceName, false)
          if (response.errors.length > 0) {
            toast.error(
              `${i18n.t("plugins.marketplace.upgradeError")}: ${response.errors.map((failure) => failure.message).join("; ")}`
            )
          } else {
            toast.success(i18n.t("plugins.marketplace.upgraded", { marketplaceName }))
          }
        } catch (error) {
          toast.error(`${i18n.t("plugins.marketplace.upgradeError")}: ${describe(error)}`)
        } finally {
          busyMarketplace(marketplaceName, false)
        }
      },

      upgradeAll: async () => {
        if (get().upgrading) return
        set({ upgrading: true })
        try {
          const response = await api.upgradeMarketplaces()
          await refreshAfterChange(true)
          set({ upgrading: false })
          if (response.errors.length > 0) toast.error(i18n.t("plugins.marketplace.upgradeAllError"))
          else toast.success(i18n.t("plugins.marketplace.upgradedAll"))
        } catch (error) {
          toast.error(`${i18n.t("plugins.marketplace.upgradeAllRequestError")}: ${describe(error)}`)
        } finally {
          set({ upgrading: false })
        }
      }
    }
  })
  return store
}
