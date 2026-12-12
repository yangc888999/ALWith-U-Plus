// Model providers, reduced from ALwith Desktop's API tab: compact provider pills choose one
// configuration panel. A saved key puts that provider's models into every chat's model picker;
// each chat picks its own model. Nothing global is written.
import {
  Building2,
  ChevronDownIcon,
  CircleHelpIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  GripVerticalIcon,
  MinusIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  Trash2Icon,
  Zap
} from "lucide-react"
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { commands } from "@/bindings"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/alwith-ui/select"
import { AntigravityLogo } from "@/components/icons/antigravity-logo"
import { MimoLogo } from "@/components/icons/mimo-logo"
import { ProviderMark } from "@/components/provider-mark"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { syncAntigravityModels } from "@/features/antigravity/model-sync"
import { LEGACY_ENTERPRISE_PROVIDER_ID } from "@/features/auth/enterprise-providers"
import { type FreeModelProfile, freeModelProfiles } from "@/features/providers/free-model-capability"
import {
  acknowledgeFreeModels,
  getCachedFreeModels,
  getNewFreeModelIds,
  getPendingNewFreeModelIds,
  subscribeFreeModels
} from "@/features/providers/free-model-watch"
import {
  getUnavailableModels,
  markUnavailableModels,
  subscribeUnavailableModels
} from "@/lib/provider-availability"
import { useCompanyModelDisplayName } from "@/lib/company-display-name"
import { defaultModelSnapshot, subscribeDefaultModel } from "@/lib/default-model"
import { describeError } from "@/lib/error-text"
import { modelFastModeSnapshot, setModelFastMode, subscribeModelFastMode } from "@/lib/model-fast-mode"
import { parseModelIdentity } from "@/lib/model-identity"
import { openExternal } from "@/lib/open"
import {
  fetchOpenRouterCatalog,
  getOpenRouterCatalogFacts,
  isOpenRouterFree,
  subscribeOpenRouterCatalog
} from "@/lib/openrouter-catalog"
import { orchestratedSessionsUsing, providerCloseBlocker } from "@/lib/provider-usage"
import type {
  CustomModel,
  CustomProvider,
  CustomProviderInput,
  ProviderDiscoveryInput,
  ProviderInput,
  ProviderKey,
  ProviderSnapshot,
  ProviderTestResult
} from "@/lib/providers"
import {
  applyProvidersWhenIdle,
  baseUrlLooksLikeEndpoint,
  discoverProviderModels,
  faviconUrl,
  gatewayModelId,
  loadProviders,
  mergeDiscoveredModels,
  normalizeProviderBaseUrl,
  parseCustomModels,
  type Provider,
  providerBuiltInModels,
  providerKeyUrl,
  providerRegion,
  PROVIDERS,
  removeCustomProvider,
  saveBuiltInModels,
  saveCustomProvider,
  saveProviderKey,
  testProvider
} from "@/lib/providers"
import { useSettingsNativeModels } from "@/lib/settings-bridge"
import { settingsStore, updateSettings } from "@/lib/settings-store"
import { useProviders } from "@/lib/use-providers"
import { cn } from "@/lib/utils"

import { COMPANY_PROVIDER_TAB, CompanyProviderCard } from "./company-provider-card"
import { ComponentStatusPill } from "./component-card-parts"
import { MembershipSection } from "./membership-section"
import { ModelAvailabilityGroups } from "./model-availability-groups"
import { ModelSection } from "./model-section"
import { MODEL_TABLE_CONTAINER, MODEL_TABLE_GRID } from "./model-table-layout"
import { ProviderReliabilitySettings } from "./provider-reliability"
import { ProviderUsageBlock } from "./provider-usage"
import { SettingsCard } from "./shared"

/**
 * Whether a provider's card carries a 额度 block.
 *
 * Only the vendors that publish a quota endpoint today, plus every user-added provider: a custom
 * endpoint may well be a metered gateway, and the Rust side answers `unsupported` for the ones that
 * are not, which is a true statement rather than a guess.
 */
function hasProviderQuota(providerId: string): boolean {
  return (
    providerId === "openrouter" ||
    // 哈基米 和 千问 都**不**在这里，是有意的：两个供应商都拿不到「还剩多少次」。
    // 哈基米的网关对用户的套餐返回 `unlimited_quota: true`，按次不计量；千问的 Token Plan 只能在
    // 阿里云控制台看（Bearer Key 调不了带 AccessKey 签名的 OpenAPI）。既然没有可行动的数字，
    // 就不摆一块永远显示「查不到」的卡片 —— 空的额度栏比没有额度栏更让人以为出了故障。
    providerId.startsWith("custom_")
  )
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Antigravity runs on the official ACP account, not a locally configured endpoint. The catalog is
 * still presented by the shared provider card so the tab reads exactly like every other provider:
 * only the connection block and catalog mutations are hidden.
 */
const ANTIGRAVITY_PROVIDER: Provider = {
  id: "google-antigravity",
  name: "Antigravity",
  logo: AntigravityLogo,
  models: []
}

/** A save rejected because the local revision lagged the store. In a single window this is a
 * transient mismatch, not a real concurrent edit, so it is worth a silent refresh + retry. */
function isRevisionConflict(error: unknown): boolean {
  return /changed in another window/i.test(describe(error))
}

/**
 * Runs a revision-guarded write, refreshing once if the store moved on.
 *
 * One card can write twice: toggling a model saves the catalog and bumps the revision, then the
 * 保存配置 button sends the revision the card loaded with. The second write was rejected as a
 * "changed in another window" conflict even though nothing else touched it. Refresh and retry
 * once with the store's revision; anything else (or a second failure) is a real error.
 */
export async function retryOnRevisionConflict<T>(
  attempt: (revision: number) => Promise<T>,
  revision: number,
  refresh: () => Promise<{ revision: number } | null>
): Promise<T> {
  try {
    return await attempt(revision)
  } catch (error) {
    if (!isRevisionConflict(error)) throw error
    const fresh = await refresh().catch(() => null)
    if (fresh === null || fresh.revision === revision) throw error
    return attempt(fresh.revision)
  }
}

/** The catalog persisted but the runtime rejected the reconfiguration (e.g. -32602 while busy).
 * `schedule_apply` retries it on the next idle boundary, so this is recoverable, not a hard failure. */
function isRecoverableApplyError(error: string): boolean {
  return /could not (apply|remove)/i.test(error) || /retry to apply saved settings/i.test(error)
}

/**
 * Shared model-table tracks. Keep the five user-facing columns in this exact order everywhere:
 * Name, Effort, acceleration, enabled, delete. The model ID remains in the expanded configuration.
 * The leading narrow track is only for the
 * reorder/selection handle. A scroll container owns the responsive fallback, rather than
 * wrapping fields underneath each other and making a model ID disappear from its own column.
 */

const PLACEHOLDER_MODEL_ID = "model-id"
const PLACEHOLDER_MODEL_LABEL = "My Model"
// Standard custom-provider model entry. `contextWindow` is the context size in tokens; `reasoningLevels`
// lists the Effort tiers the model exposes (any of none/minimal/low/medium/high/xhigh/max/ultra/persistent);
// `defaultReasoningLevel` must be one of `reasoningLevels`. Omit a field to fall back to the /models default.
const NEW_PROVIDER_MODELS_JSON = `[
  {
    "label": "My Model",
    "api_id": "model-id",
    "contextWindow": 200000,
    "reasoningLevels": ["low", "medium", "high"],
    "defaultReasoningLevel": "medium"
  }
]`

/** The list call `curl https://api.openai.com/v1/models` makes; the key is passed in, not stored. */
const OPENAI_MODELS_URL = "https://api.openai.com/v1"
/** Where the native provider's model-list endpoint and optional remembered token live. */
const OPENAI_MODELS_BASE_URL_KEY = "alwith:openai:models-base-url"
const OPENAI_MODELS_TOKEN_KEY = "alwith:openai:models-token"
const OPENROUTER_DISABLED_ORDER_KEY = "alwith:openrouter:disabled-model-order"

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null || value === "") localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable; the in-memory field still works for this launch.
  }
}

/**
 * The model rows a provider panel starts from: saved overrides first, else the provider's own
 * catalog — for the native OpenAI provider that catalog is the engine's GPT list published by
 * the main window, since those models ship with the binary rather than in a resource file.
 */ function providerRowModels(
  snapshot: ProviderSnapshot,
  provider: Provider,
  native: ReturnType<typeof useSettingsNativeModels>
): CustomModel[] {
  const overrides = providerBuiltInModels(snapshot, provider.id)
  if (overrides.length > 0 || (provider.id === "openrouter" && snapshot.builtInModels?.openrouter !== undefined)) {
    return overrides
  }
  if (provider.native === true)
    return (native?.models ?? []).map((model) => ({
      label: model.label,
      api_id: model.id,
      reasoningLevels: model.efforts,
      ...(model.defaultEffort === null ? {} : { defaultReasoningLevel: model.defaultEffort })
    }))
  return provider.models.map((model) => ({
    label: model.label ?? model.id,
    api_id: model.id,
    ...(model.description === undefined ? {} : { description: model.description })
  }))
}

/**
 * The provider a stored default model belongs to, or null when nothing can be attributed.
 *
 * Gateway models are stored as `gateway:<provider>:<model>`; anything else is a native model and
 * belongs to the native provider. `null` means "the built-in default", which is native as well.
 */
function providerIdForModel(model: string | null): string | null {
  if (model !== null) {
    const identity = parseModelIdentity(model)
    if (identity.kind === "gateway") return identity.gatewayId
    if (identity.kind === "invalid") return null
  }
  return PROVIDERS.find((provider) => provider.native === true)?.id ?? null
}

/** One catalog comparison per app session; a failed fetch may retry on the next card open. */
const availabilityChecked = new Set<string>()

export function ProviderSection({ initialProviderId }: { initialProviderId?: string } = {}) {
  const { t } = useTranslation()
  const snapshot = useProviders()
  const cachedFreeModels = useSyncExternalStore(subscribeFreeModels, getCachedFreeModels, getCachedFreeModels)
  // 免费模型的能力画像：只在目录真的换了对象时重算，否则每次渲染都会给出新 Map，把整张表
  // 重新挂一遍。推荐位也在这一步定下来（见 `free-model-capability.ts`）。
  const freeProfiles = useMemo(() => freeModelProfiles(cachedFreeModels), [cachedFreeModels])
  const newFreeModelIds = useSyncExternalStore(subscribeFreeModels, getNewFreeModelIds, getNewFreeModelIds)
  const pendingFreeModelIds = useSyncExternalStore(
    subscribeFreeModels,
    getPendingNewFreeModelIds,
    getPendingNewFreeModelIds
  )
  // OpenAI's model list starts from the engine's own catalog (bridge-published), not a bundled
  // resource: the deployed engine version decides which GPT models exist.
  const nativeModels = useSettingsNativeModels()
  const keys = snapshot?.providers ?? {}
  const [busy, setBusy] = useState<string | null>(null)
  const [antigravityModelsBusy, setAntigravityModelsBusy] = useState(false)
  // Opening Settings lands on the provider that owns the current default model. Keeping the last
  // browsed provider instead meant "默认模型 DeepSeek, 但亮着 Kimi" -- the panel under the pills was
  // editing a provider the user never chose. The stored value is now only the fallback for a
  // default that cannot be attributed to any provider.
  const [activeId, setActiveIdState] = useState<string>(() => {
    const fromDefault = providerIdForModel(defaultModelSnapshot()?.model ?? null)
    if (fromDefault !== null) return fromDefault
    return localStorage.getItem("alwith:settings:active-provider") ?? PROVIDERS[0]?.id ?? ""
  })
  const setActiveId = useCallback((next: string) => {
    setActiveIdState(next)
    try {
      if (next !== "new") localStorage.setItem("alwith:settings:active-provider", next)
    } catch {
      // Storage is best effort; the in-memory selection still works.
    }
  }, [])
  useEffect(() => {
    if (initialProviderId !== undefined && initialProviderId !== "") setActiveId(initialProviderId)
  }, [initialProviderId, setActiveId])

  // A probe can hide withdrawn rows, but only an explicit update can replace the saved list.
  useEffect(() => {
    if (activeId !== "openrouter" || availabilityChecked.has("openrouter")) return
    const saved = keys.openrouter
    if (saved === undefined || saved.disabled === true) return
    availabilityChecked.add("openrouter")
    void fetchOpenRouterCatalog().catch(() => availabilityChecked.delete("openrouter"))
  }, [activeId, keys.openrouter])

  const [customDraftVersion, setCustomDraftVersion] = useState(0)
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({})

  const save = async (
    revision: number,
    provider: Provider,
    key: ProviderInput | null
  ): Promise<ProviderSnapshot | null> => {
    setBusy(provider.id)
    try {
      const result = await retryOnRevisionConflict(
        (expected) => saveProviderKey(expected, provider.id, key),
        revision,
        () => loadProviders()
      )
      if (!result.error)
        setTestResults((current) => {
          const next = { ...current }
          delete next[provider.id]
          return next
        })
      if (result.error) toast.error(result.error)
      if (!result.error)
        toast.success(
          t(
            result.status === "pending"
              ? "provider.pending"
              : key === null
                ? "provider.removed"
                : key.disabled === true
                  ? "provider.closed"
                  : "provider.saved",
            { name: provider.name }
          )
        )
      return result
    } catch (error) {
      toast.error(describe(error))
      return null
    } finally {
      setBusy(null)
    }
  }

  const test = async (providerId: string) => {
    setBusy(providerId)
    try {
      const result = await testProvider(providerId)
      setTestResults((current) => ({ ...current, [providerId]: result }))
      if (result.ok) toast.success(t("provider.testSuccess", { latency: result.latencyMs ?? 0 }))
      else toast.error(`${t(`provider.testErrors.${result.code}`)}${result.message ? `: ${result.message}` : ""}`)
    } catch (error) {
      toast.error(describe(error))
    } finally {
      setBusy(null)
    }
  }

  const saveCustom = async (revision: number, input: CustomProviderInput): Promise<boolean> => {
    setBusy(input.id)
    try {
      const result = await saveCustomProvider(revision, input)
      if (result.error) toast.error(result.error)
      else {
        setTestResults((current) => {
          const next = { ...current }
          delete next[input.id]
          return next
        })
        toast.success(t(result.status === "pending" ? "provider.pending" : "provider.saved", { name: input.name }))
      }
      return !result.error
    } catch (error) {
      toast.error(describe(error))
      return false
    } finally {
      setBusy(null)
    }
  }

  const saveBuiltIn = async (
    revision: number,
    provider: Pick<Provider, "id" | "name">,
    nextModels: CustomModel[],
    reason: ModelSaveReason,
    attempt = 0
  ): Promise<CustomModel[] | null> => {
    setBusy(provider.id)
    try {
      let result: ProviderSnapshot
      try {
        result = await saveBuiltInModels(revision, provider.id, nextModels)
      } catch (error) {
        // A stale local revision can surface a false "changed in another window" conflict in a
        // single window. Refresh from the store and retry once before alarming the user.
        // OpenRouter writes replace the shortlist. Replaying an old list could undo a deletion
        // saved by another window while a catalog request was in flight.
        if (provider.id !== "openrouter" && provider.id !== "openai" && attempt === 0 && isRevisionConflict(error)) {
          const fresh = await loadProviders().catch(() => null)
          if (fresh && fresh.revision !== revision) {
            return saveBuiltIn(fresh.revision, provider, nextModels, reason, attempt + 1)
          }
        }
        toast.error(describe(error))
        return null
      }
      const models =
        provider.id === "google-antigravity"
          ? (result.customProviders.find((entry) => entry.id === provider.id)?.models ?? [])
          : providerBuiltInModels(result, provider.id)
      // The catalog persisted. A runtime apply error (e.g. -32602 while a session is busy) is
      // recoverable: schedule_apply retries it on the next idle boundary, so treat it as success
      // rather than a hard failure that leaves the row stuck dirty and scares the user.
      if (result.error && !isRecoverableApplyError(result.error)) {
        toast.error(result.error)
        return null
      }
      const key =
        reason === "reorder"
          ? "modelsReordered"
          : reason === "remove"
            ? "modelsRemoved"
            : reason === "add"
              ? "modelsAdded"
              : "modelsSaved"
      if (reason !== "sync" || result.status === "pending") {
        toast.success(t(result.status === "pending" ? "provider.pending" : `provider.${key}`, { name: provider.name }))
      }
      return models
    } finally {
      setBusy(null)
    }
  }

  const removeCustom = async (provider: CustomProvider) => {
    if (!snapshot) return
    setBusy(provider.id)
    try {
      const result = await removeCustomProvider(snapshot.revision, provider.id)
      if (result.error) toast.error(result.error)
      else {
        setActiveId(PROVIDERS[0]?.id ?? "")
        toast.success(t(result.status === "pending" ? "provider.pending" : "provider.removed", { name: provider.name }))
      }
    } catch (error) {
      toast.error(describe(error))
    } finally {
      setBusy(null)
    }
  }

  const retry = async (): Promise<void> => {
    setBusy("retry")
    try {
      const result = await applyProvidersWhenIdle()
      if (result.error) toast.error(result.error)
      else if (result.status === "pending") toast.info(t("provider.pending"))
    } catch (error) {
      toast.error(describe(error))
    } finally {
      setBusy(null)
    }
  }

  const refreshAntigravityModels = async (): Promise<void> => {
    if (antigravityModelsBusy) return
    setAntigravityModelsBusy(true)
    toast.info(t("provider.antigravitySyncing"))
    try {
      const result = await syncAntigravityModels(true)
      await loadProviders()
      if (result.ok) {
        if (!result.cached) toast.success(t("provider.antigravitySynced", { count: result.count }))
      } else if (result.code === "timeout") {
        toast.error(t("provider.antigravitySyncTimeout"))
      } else if (result.code === "unavailable") {
        toast.error(t("provider.antigravitySyncUnavailable"))
      } else {
        console.warn("[antigravity] model sync failed", result.message)
        toast.error(t("provider.antigravitySyncFailed"))
      }
    } catch (error) {
      console.warn("[antigravity] model sync threw", error)
      toast.error(t("provider.antigravitySyncFailed"))
    } finally {
      setAntigravityModelsBusy(false)
    }
  }

  const activeBuiltIn = PROVIDERS.find((provider) => provider.id === activeId) ?? null
  // Antigravity is an app-managed local route. It is displayed by MembershipSection above and must
  // never fall through to the editable custom-provider form: that form writes a config the local
  // ACP bridge does not read, which used to produce a misleading "saved" toast.
  const editableCustomProviders = useMemo(
    () => snapshot?.customProviders.filter((provider) => provider.id !== "google-antigravity") ?? [],
    [snapshot]
  )
  const activeCustom = editableCustomProviders.find((provider) => provider.id === activeId) ?? null
  // Local membership routes belong in the provider/model overview, but their connection data is
  // owned by their official ACP runtimes. Keep them out of the API-key editor while retaining a
  // first-class, read-only tab that shows the selectable account catalog.
  const readOnlyMembershipProviders = useMemo(
    () => snapshot?.customProviders.filter((provider) => provider.id === "google-antigravity") ?? [],
    [snapshot]
  )
  const activeReadOnlyMembership = readOnlyMembershipProviders.find((provider) => provider.id === activeId) ?? null
  // Account-issued providers (the company channel). They are not editable: the account owns the
  // gateway, the key and the model list, so they render as a state card instead of an editor.
  // Memoised because the fallback `[]` would otherwise be a new array on every render and keep
  // re-triggering the effect below.
  // `managedProviders` also carries the `litellm` legacy alias used to keep pre-rename sessions
  // resolvable. It is the same catalog under an old id, so it must not become a second tab.
  const managedProviders = useMemo(
    () => (snapshot?.managedProviders ?? []).filter((provider) => provider.id !== LEGACY_ENTERPRISE_PROVIDER_ID),
    [snapshot]
  )
  const activeManaged = managedProviders.find((provider) => provider.id === activeId) ?? null

  useEffect(() => {
    if (!snapshot || activeId === "new" || activeId === COMPANY_PROVIDER_TAB) return
    if (activeBuiltIn || activeCustom || activeManaged || activeReadOnlyMembership) return
    // The remembered provider no longer exists (a removed custom one): fall back to the provider
    // the default model points at, and only then to the first built-in.
    const fromDefault = providerIdForModel(defaultModelSnapshot()?.model ?? null)
    const resolvable =
      fromDefault !== null &&
      (PROVIDERS.some((provider) => provider.id === fromDefault) ||
        editableCustomProviders.some((provider) => provider.id === fromDefault) ||
        readOnlyMembershipProviders.some((provider) => provider.id === fromDefault) ||
        managedProviders.some((provider) => provider.id === fromDefault))
    setActiveId(resolvable && fromDefault !== null ? fromDefault : (PROVIDERS[0]?.id ?? ""))
  }, [
    snapshot,
    activeId,
    activeBuiltIn,
    activeCustom,
    activeReadOnlyMembership,
    activeManaged,
    managedProviders,
    editableCustomProviders,
    readOnlyMembershipProviders,
    setActiveId
  ])

  const configuredCount = snapshot
    ? PROVIDERS.filter((provider) => provider.native === true || keys[provider.id] !== undefined).length +
      editableCustomProviders.length +
      readOnlyMembershipProviders.length
    : 0

  return (
    <div className="flex flex-col gap-6">
      <section id="models-membership" className="scroll-mt-4">
        <MembershipSection
          providerRevision={snapshot?.revision ?? 0}
          providerBusy={busy !== null}
          onProviderApplied={() => void loadProviders()}
        />
      </section>
      <section id="models-defaults" className="scroll-mt-4">
        <SettingsCard title={t("provider.defaultsTitle")} desc={t("provider.defaultsDesc")}>
          <ModelSection
            onApplied={(model) => {
              if (model === null) return
              const identity = parseModelIdentity(model)
              const providerId =
                identity.kind === "gateway"
                  ? identity.gatewayId
                  : PROVIDERS.find((provider) => provider.native === true)?.id
              if (providerId != null && providerId !== "") setActiveId(providerId)
            }}
          />
        </SettingsCard>
      </section>
      <section id="models-providers" className="scroll-mt-4">
        <div id="provider-config">
          <SettingsCard
            title={t("provider.sourceTitle")}
            desc={t("provider.sourceDesc")}
            action={
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground">
                {t("provider.configuredCount", { count: configuredCount })}
              </span>
            }
          >
            {snapshot?.status === "pending" && (
              <p className="mb-3 text-sm text-muted-foreground">{t("provider.pending")}</p>
            )}
            {snapshot?.error && <p className="mb-3 text-sm text-destructive">{snapshot.error}</p>}
            {/* 账号目录拉不到，跟「配置没应用」是两件事：「立即应用」能把后者写进引擎，对前者
              一点用都没有。所以这里用中性色单独提示，也不触发下面那颗按钮。 */}
            {snapshot?.managedError && <p className="mb-3 text-xs text-muted-foreground">{snapshot.managedError}</p>}
            {snapshot && snapshot.status !== "applied" && (
              <Button
                variant="outline"
                className="mb-3 self-start"
                disabled={busy !== null}
                onClick={() => void retry()}
              >
                {t("provider.applyNow")}
              </Button>
            )}
            {snapshot && (
              <>
                <ProviderTabs
                  activeId={activeId}
                  keys={keys}
                  customProviders={editableCustomProviders}
                  readOnlyMembershipProviders={readOnlyMembershipProviders}
                  managedProviders={managedProviders}
                  onSelect={setActiveId}
                  onAdd={() => setActiveId("new")}
                />
                {/* The company channel renders first: it is issued by the signed-in account, not
                configured here, and it only exposes what the account cannot set itself (the
                default thinking level) plus the sign-in action when it is missing. */}
                {managedProviders.length === 0 && (
                  <div hidden={activeId !== COMPANY_PROVIDER_TAB} className="pb-3">
                    <CompanyProviderCard provider={null} />
                  </div>
                )}
                {managedProviders.map((provider) => (
                  <div key={provider.id} hidden={activeId !== provider.id} className="pb-3">
                    <CompanyProviderCard provider={provider} />
                  </div>
                ))}
                {readOnlyMembershipProviders.map((provider) => (
                  <div key={provider.id} hidden={activeId !== provider.id} className="pb-3">
                    <ProviderRow
                      provider={ANTIGRAVITY_PROVIDER}
                      hideConnection
                      readOnlyCatalog
                      headerHint={t("provider.antigravityModelsHint", { count: provider.models.length })}
                      headerBadge={<ComponentStatusPill ok label={t("provider.antigravityConnected")} />}
                      modelsFootnote={t("provider.antigravityOverrideHint")}
                      modelsAction={
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy !== null || antigravityModelsBusy}
                          onClick={() => void refreshAntigravityModels()}
                        >
                          {antigravityModelsBusy ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <RefreshCwIcon className="size-4" />
                          )}
                          {t("provider.syncModels")}
                        </Button>
                      }
                      saved={null}
                      revision={snapshot.revision}
                      busy={busy !== null}
                      models={provider.models}
                      onSave={async () => null}
                      onSaveModels={(revision, nextModels, reason) =>
                        saveBuiltIn(revision, { id: provider.id, name: provider.name }, nextModels, reason)
                      }
                    />
                  </div>
                ))}
                {PROVIDERS.map((provider) => (
                  // The provider card is a boxed block: keep its border off the card's bottom edge.
                  <div key={provider.id} hidden={activeId !== provider.id} className="pb-3">
                    <ProviderRow
                      provider={provider}
                      native={provider.native === true}
                      connectionDefaultOpen={false}
                      saved={keys[provider.id] ?? null}
                      revision={snapshot.revision}
                      busy={busy !== null}
                      models={providerRowModels(snapshot, provider, nativeModels)}
                      onSave={(revision, key) => save(revision, provider, key)}
                      onSaveModels={(revision, nextModels, reason) =>
                        saveBuiltIn(revision, provider, nextModels, reason)
                      }
                      freeProfiles={provider.id === "openrouter" ? freeProfiles : undefined}
                      newModelIds={provider.id === "openrouter" ? newFreeModelIds : []}
                      pendingNewModelIds={provider.id === "openrouter" ? pendingFreeModelIds : []}
                      active={activeId === provider.id}
                      onDisplayedNewModels={(ids: readonly string[]) => acknowledgeFreeModels(ids)}
                      testResult={testResults[provider.id]}
                      onTest={() => test(provider.id)}
                    />
                  </div>
                ))}
                {editableCustomProviders.map((provider) => (
                  <div key={provider.id} hidden={activeId !== provider.id} className="pb-3">
                    <CustomProviderEditor
                      provider={provider}
                      revision={snapshot.revision}
                      busy={busy !== null}
                      active={activeId === provider.id}
                      testResult={testResults[provider.id]}
                      onTest={() => test(provider.id)}
                      onRemove={() => removeCustom(provider)}
                      onSaved={setActiveId}
                      onSave={saveCustom}
                    />
                  </div>
                ))}
                <div hidden={activeId !== "new"} className="pb-3">
                  <CustomProviderEditor
                    key={customDraftVersion}
                    provider={null}
                    revision={snapshot.revision}
                    busy={busy !== null}
                    onSaved={(id) => {
                      setCustomDraftVersion((version) => version + 1)
                      setActiveId(id)
                    }}
                    onSave={saveCustom}
                  />
                </div>
              </>
            )}
          </SettingsCard>
        </div>
      </section>
      <section id="models-advanced" className="scroll-mt-4">
        <SettingsCard title={t("provider.customTitle")} desc={t("provider.customDesc")}>
          <ProviderReliabilitySettings />
        </SettingsCard>
      </section>
    </div>
  )
}

/**
 * Icon for a custom provider tab. Built-in providers use a drawn mark; custom ones fall back to the
 * vendor favicon, which 404s for some hosts (e.g. Xiaomi/MiMo). When the favicon fails to load we
 * swap to a drawn mark for known hosts, else the neutral server glyph — never a broken image.
 */
function CustomProviderIcon({ baseUrl, iconUrl }: { baseUrl: string | null; iconUrl: string | null }) {
  const [failed, setFailed] = useState(false)
  const drawn = useMemo(() => {
    let host = ""
    try {
      host = new URL(baseUrl ?? "").hostname
    } catch {
      host = ""
    }
    if (/xiaomi|mi\.com|mimo/i.test(host)) return <MimoLogo className="size-5 shrink-0" />
    return <ServerIcon className="size-5 shrink-0" />
  }, [baseUrl])
  const icon = iconUrl !== null && iconUrl.trim() !== "" ? iconUrl : faviconUrl(baseUrl)
  const named = icon !== null ? PROVIDERS.find((provider) => provider.id === icon) : undefined
  if (named !== undefined) return <ProviderMark provider={named} className="size-5 shrink-0" />
  if (icon === null || failed) return drawn
  return <img src={icon} alt="" className="size-5 shrink-0 rounded object-contain" onError={() => setFailed(true)} />
}

export function ProviderTabs({
  activeId,
  keys,
  customProviders,
  readOnlyMembershipProviders,
  managedProviders,
  onSelect,
  onAdd
}: {
  activeId: string
  keys: Record<string, ProviderKey>
  customProviders: CustomProvider[]
  readOnlyMembershipProviders?: CustomProvider[]
  managedProviders: CustomProvider[]
  onSelect: (id: string) => void
  onAdd: () => void
}) {
  const { t } = useTranslation()
  const companyDisplayName = useCompanyModelDisplayName()
  const readOnlyProviders = readOnlyMembershipProviders ?? []
  return (
    <div data-testid="provider-tabs" className="grid grid-cols-2 gap-2 pb-4 sm:grid-cols-3">
      {/* The company channel leads: it needs no key and no URL, only the account. Signed out, a
            single placeholder tab keeps the entry point visible instead of hiding it entirely. */}
      {managedProviders.length === 0 ? (
        <ProviderTab
          id={COMPANY_PROVIDER_TAB}
          name={companyDisplayName || t("provider.companyName")}
          active={activeId === COMPANY_PROVIDER_TAB}
          configured={false}
          icon={<Building2 className="size-5 shrink-0" />}
          onClick={() => onSelect(COMPANY_PROVIDER_TAB)}
        />
      ) : (
        managedProviders.map((provider) => (
          <ProviderTab
            key={provider.id}
            id={provider.id}
            name={companyDisplayName || provider.name}
            active={activeId === provider.id}
            configured
            icon={<Building2 className="size-5 shrink-0" />}
            onClick={() => onSelect(provider.id)}
          />
        ))
      )}
      {readOnlyProviders.map((provider) => (
        <ProviderTab
          key={provider.id}
          id={provider.id}
          name={provider.name}
          active={activeId === provider.id}
          configured
          icon={<AntigravityLogo className="size-5 shrink-0" />}
          onClick={() => onSelect(provider.id)}
        />
      ))}
      {PROVIDERS.map((provider) => {
        // Native providers run on the Codex sign-in: they are always ready, no key needed.
        // A closed provider still has metadata (its key is kept) but is not configured.
        const configured = keys[provider.id]?.configured === true || provider.native === true
        return (
          <ProviderTab
            key={provider.id}
            id={provider.id}
            name={provider.name}
            active={activeId === provider.id}
            configured={configured}
            icon={<ProviderMark provider={provider} className="size-5 shrink-0" />}
            onClick={() => onSelect(provider.id)}
          />
        )
      })}
      {customProviders
        .filter((provider) => provider.id !== "google-antigravity")
        .map((provider) => {
          return (
            <ProviderTab
              key={provider.id}
              id={provider.id}
              name={provider.name}
              active={activeId === provider.id}
              configured
              icon={<CustomProviderIcon baseUrl={provider.baseUrl} iconUrl={provider.icon ?? null} />}
              onClick={() => onSelect(provider.id)}
            />
          )
        })}
      <Button
        type="button"
        variant="outline"
        aria-pressed={activeId === "new"}
        onClick={onAdd}
        className={cn("h-9 w-full justify-start gap-2 rounded-full px-4", activeId === "new" && "bg-accent")}
      >
        <PlusIcon className="size-4 shrink-0" />
        <span className="truncate">{t("provider.customButton")}</span>
      </Button>
    </div>
  )
}

function ProviderTab({
  id,
  name,
  active,
  configured,
  icon,
  onClick
}: {
  id: string
  name: string
  active: boolean
  configured: boolean
  icon: React.ReactNode
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={name}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        // Icon and label hug the left edge; the status dot sits on the right with its own gutter.
        // Selected reads as a raised card: white surface plus a coloured halo (cyan on light,
        // soft white on dark) defined in index.css.
        "relative h-9 w-full justify-start gap-2 rounded-full border ps-3 pe-8 text-left transition-colors",
        active ? "provider-tab-active bg-background font-medium" : "hover:border-foreground/20 hover:bg-muted/40"
      )}
    >
      {icon}
      <span className="min-w-0 truncate text-sm">{name}</span>
      <span
        data-testid={`${id}-status`}
        data-configured={configured}
        aria-hidden="true"
        className={cn(
          "absolute top-1/2 right-3 size-1.5 -translate-y-1/2 rounded-full",
          configured ? "bg-emerald-500" : "bg-muted-foreground/25"
        )}
      />
    </Button>
  )
}

/** Default-effort picker: a real dropdown fed by the model's declared effort levels, with an
 * explicit "auto" choice that inherits the level from the model family. */
/** The full ladder Codex accepts; a model offers a subset of it. */
const EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]

function effortLevels(row: ModelRow): string[] {
  return row.reasoningLevels
    .split(",")
    .map((level) => level.trim())
    .filter((level) => level !== "")
}

function toggleEffortLevel(row: ModelRow, level: string): string[] {
  const current = effortLevels(row)
  return current.includes(level) ? current.filter((entry) => entry !== level) : [...current, level]
}

/**
 * Levels the pills offer: the fixed set plus whatever the row already stores.
 *
 * The engine can publish a level the fixed list predates — GPT-6.1 ships `ultra`, and a saved row
 * carries it — but rendering the pills from `EFFORT_LEVELS` alone left it invisible: the row had
 * `ultra`, the 默认 Effort dropdown offered it, yet no pill ever lit up for it. Deriving the list
 * from both sources keeps a late-added level reachable instead of silently unselectable.
 */
function effortChoices(row: ModelRow): string[] {
  return [...new Set([...EFFORT_LEVELS, ...effortLevels(row)])]
}

function ModelEffortSelect({
  levels,
  value,
  onChange,
  ariaLabel
}: {
  levels: string
  value: string
  onChange: (next: string) => void
  ariaLabel: string
}) {
  const { t } = useTranslation()
  const options = Array.from(
    new Set(
      levels
        .split(",")
        .map((level) => level.trim())
        .filter((level) => level !== "")
        .concat(value.trim() === "" ? [] : [value.trim()])
    )
  )
  return (
    <Select
      value={value.trim() === "" ? "auto" : value.trim()}
      onValueChange={(next) => onChange(next === "auto" || next === null ? "" : next)}
    >
      <SelectTrigger className="w-full" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="auto">{t("provider.modelDefaultEffortAuto")}</SelectItem>
        {options.map((level) => (
          // A description inside the item would be folded into the trigger text by Radix, so the
          // wording rides on the row's tooltip instead of its label.
          <SelectItem key={level} value={level} title={t(`defaultModel.effortLevels.${level}`, { defaultValue: "" })}>
            {level}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function TestFeedback({ result }: { result: ProviderTestResult }) {
  const { t } = useTranslation()
  return (
    <p role="status" className={result.ok ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
      {result.ok
        ? t("provider.testSuccess", { latency: result.latencyMs ?? 0 })
        : `${t(`provider.testErrors.${result.code}`)}${result.status ? ` (HTTP ${result.status})` : ""}`}
    </p>
  )
}

function ProviderActions({
  busy,
  canTest,
  onTest,
  onRemove,
  result,
  children
}: {
  busy: boolean
  canTest: boolean
  onTest?: () => void
  onRemove?: () => void
  result?: ProviderTestResult
  children?: ReactNode
}): ReactNode {
  const { t } = useTranslation()
  // Nothing to do yet (a provider with no key has no test, no remove and no save) — an empty
  // `border-t + pt-4` still painted a rule and a blank band under the model table, which read as
  // a broken card. Skip the block entirely when every slot is empty.
  const empty = result === undefined && onTest === undefined && onRemove === undefined && !children
  if (empty) return null
  return (
    <div className="space-y-3 border-t pt-4 pb-5">
      {result && <TestFeedback result={result} />}
      {onTest && <p className="text-xs leading-relaxed text-muted-foreground">{t("provider.testDescription")}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {onRemove && (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive hover:text-destructive"
            disabled={busy}
            onClick={onRemove}
          >
            {t("provider.remove")}
          </Button>
        )}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {onTest && (
            <Button size="sm" variant="outline" disabled={busy || !canTest} onClick={onTest}>
              {t("provider.testButton")}
            </Button>
          )}
          {children}
        </div>
      </div>
    </div>
  )
}

/** OpenRouter's `created` is an epoch in seconds; the table shows a compact release day. */
function modelReleaseDate(created: unknown): { iso: string; day: string } | null {
  if (typeof created !== "number" || !Number.isFinite(created) || created <= 0) return null
  const date = new Date(created * 1000)
  if (!Number.isFinite(date.getTime())) return null
  const iso = date.toISOString()
  return { iso, day: iso.slice(5, 10) }
}

/** Groups discovered models by vendor family, so a long fetch reads like a model catalog. */
function modelFamily(apiId: string): string {
  const id = apiId.toLowerCase()
  if (
    id.includes("claude") ||
    id.includes("sonnet") ||
    id.includes("opus") ||
    id.includes("haiku") ||
    id.includes("fable")
  )
    return "Claude"
  if (id.startsWith("gpt") || id.startsWith("o3") || id.startsWith("o4")) return "GPT"
  if (id.includes("deepseek")) return "DeepSeek"
  if (id.includes("qwen")) return "Qwen"
  if (id.includes("grok")) return "Grok"
  if (id.includes("kimi") || id.includes("moonshot")) return "Kimi"
  if (id.includes("glm") || id.includes("zhipu")) return "Zhipu"
  if (id.includes("minimax")) return "MiniMax"
  return "Other"
}

function modelFamilies(models: CustomModel[]): [string, CustomModel[]][] {
  const map = new Map<string, CustomModel[]>()
  for (const model of models) {
    const family = modelFamily(model.api_id)
    const list = map.get(family) ?? []
    list.push(model)
    map.set(family, list)
  }
  return [...map.entries()]
}

/** One editable row in the built-in provider's model table. */
/** Why the model list is being saved; drives the success toast wording. */
type ModelSaveReason = "save" | "reorder" | "remove" | "add" | "sync"
const OPENROUTER_FREE_ONLY = "providers.openrouterFreeOnly"
const subscribeSettings = (listener: () => void): (() => void) => settingsStore.subscribe(listener)
const readFreeOnly = (): boolean => settingsStore.get<boolean>(OPENROUTER_FREE_ONLY) ?? true

interface ModelRow {
  key: string
  label: string
  api_id: string
  contextWindow: string
  description?: string
  reasoningLevels: string
  defaultReasoningLevel: string
  /** True only after the reader changed the default; seeds follow the engine recommendation. */
  defaultReasoningLevelExplicit: boolean
  /** Switched off models stay saved but never reach the picker. */
  enabled: boolean
}

let modelRowSequence = 0
function newModelKey(): string {
  modelRowSequence += 1
  return `model-row-${modelRowSequence}`
}

function toModelRow(model: CustomModel, previous?: ReadonlyMap<string, string>): ModelRow {
  return {
    key: previous?.get(model.api_id) ?? newModelKey(),
    label: model.label ?? "",
    api_id: model.api_id ?? "",
    contextWindow: model.contextWindow == null ? "" : String(model.contextWindow),
    ...(model.description == null ? {} : { description: model.description }),
    reasoningLevels: (model.reasoningLevels ?? []).join(", "),
    defaultReasoningLevel: model.defaultReasoningLevel ?? "",
    defaultReasoningLevelExplicit: model.defaultReasoningLevelExplicit === true,
    enabled: model.enabled ?? true
  }
}

function reconcileModelRows(models: CustomModel[], previous: ModelRow[]): ModelRow[] {
  const keys = new Map(previous.map((row) => [row.api_id.trim(), row.key]))
  return models.map((model) => toModelRow(model, keys))
}

/** Rebase an in-progress native draft onto new catalog metadata without losing local edits. */
function rebaseNativeModelRows(rows: ModelRow[], before: ModelRow[], incoming: ModelRow[]): ModelRow[] {
  const previous = new Map(before.map((row) => [row.key, row]))
  const next = new Map(incoming.map((row) => [row.key, row]))
  const draft = rows.flatMap((row) => {
    const base = previous.get(row.key)
    const fresh = next.get(row.key)
    if (base === undefined) return [row]
    if (fresh === undefined) return []
    const keep = <K extends keyof ModelRow>(key: K): ModelRow[K] => row[key] === base[key] ? fresh[key] : row[key]
    // Account metadata owns the ladder; preserve an explicitly selected default only while valid.
    const choice = keep("defaultReasoningLevel")
    const validChoice = fresh.reasoningLevels === "" || fresh.reasoningLevels.split(", ").includes(choice)
    return [{
      ...fresh,
      api_id: keep("api_id"),
      label: keep("label"),
      contextWindow: keep("contextWindow"),
      description: keep("description"),
      enabled: keep("enabled"),
      defaultReasoningLevel: validChoice ? choice : fresh.defaultReasoningLevel,
      defaultReasoningLevelExplicit: validChoice ? keep("defaultReasoningLevelExplicit") : fresh.defaultReasoningLevelExplicit
    }]
  })
  const draftIds = new Set(draft.map((row) => row.api_id.trim()))
  return [...draft, ...incoming.filter((row) => !previous.has(row.key) && !draftIds.has(row.api_id))]
}

function readDisabledModelOrder(): string[] {
  try {
    const value: unknown = JSON.parse(readStored(OPENROUTER_DISABLED_ORDER_KEY) ?? "[]")
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []
  } catch {
    return []
  }
}

/** Preserve the active picker order and any explicitly ranked inactive rows. */
function openRouterModelOrder<T extends { api_id: string; enabled?: boolean | null }>(
  models: T[],
  createdFor?: (id: string) => number,
  disabledOrder: readonly string[] = []
): T[] {
  const disabled = models.filter((model) => model.enabled === false)
  const ranked = new Map(disabledOrder.map((id, index) => [id, index]))
  if (createdFor || ranked.size > 0) disabled.sort((a, b) =>
    (ranked.get(a.api_id) ?? ranked.size) - (ranked.get(b.api_id) ?? ranked.size) ||
    ((createdFor?.(b.api_id) ?? 0) - (createdFor?.(a.api_id) ?? 0))
  )
  return [...models.filter((model) => model.enabled !== false), ...disabled]
}

/** Turns the table back into the catalog shape the Rust side persists. */
function parseModelRows(
  rows: ModelRow[],
  messages: (key: string, values?: Record<string, unknown>) => string,
  allowEmpty = false
): CustomModel[] {
  if (rows.length === 0 && !allowEmpty) throw new Error(messages("provider.modelsEmpty"))
  const seen = new Set<string>()
  return rows.map((row, index) => {
    const label = row.label.trim()
    const apiId = row.api_id.trim()
    if (label === "") throw new Error(messages("provider.modelNameRequired", { row: index + 1 }))
    if (apiId === "") throw new Error(messages("provider.modelIdRequired", { row: index + 1 }))
    if (seen.has(apiId)) throw new Error(messages("provider.modelIdDuplicate", { id: apiId }))
    seen.add(apiId)
    const context = row.contextWindow.trim()
    const contextWindow = context === "" ? undefined : Number(context)
    if (contextWindow !== undefined && (!Number.isFinite(contextWindow) || contextWindow <= 0)) {
      throw new Error(messages("provider.modelContextInvalid", { row: index + 1 }))
    }
    const levels = row.reasoningLevels
      .split(",")
      .map((level) => level.trim())
      .filter((level) => level !== "")
    const fallback = row.defaultReasoningLevel.trim()
    return {
      label,
      api_id: apiId,
      ...(row.description === undefined ? {} : { description: row.description }),
      ...(contextWindow === undefined ? {} : { contextWindow: Math.round(contextWindow) }),
      ...(levels.length === 0 ? {} : { reasoningLevels: levels }),
      ...(fallback === "" ? {} : { defaultReasoningLevel: fallback }),
      ...(row.defaultReasoningLevelExplicit && fallback !== "" ? { defaultReasoningLevelExplicit: true } : {}),
      // The switch state must survive the save: dropping it reset every row to enabled after
      // each "Save models", which read as the user's toggles never sticking.
      ...(row.enabled ? {} : { enabled: false })
    }
  })
}

/** Stable empty arrays: a fresh `[]` default on every render made memoized effects re-fire. */
const NO_IDS: readonly string[] = Object.freeze([])

export function ProviderRow({
  provider,
  native = false,
  saved,
  revision,
  busy,
  models,
  freeProfiles,
  newModelIds = NO_IDS,
  pendingNewModelIds = NO_IDS,
  active = true,
  onSave,
  onSaveModels,
  onDisplayedNewModels,
  testResult,
  onTest,
  onDiscover = discoverProviderModels,
  connectionDefaultOpen = true,
  hideConnection = false,
  readOnlyCatalog = false,
  headerHint,
  headerBadge,
  modelsFootnote,
  modelsAction
}: {
  provider: Provider
  /** Runs on the Codex sign-in: no connection section, no key, no per-model speed test. */
  native?: boolean
  saved: ProviderKey | null
  revision: number
  busy: boolean
  /** Effective catalog models for this built-in provider (bundled catalog merged with overrides). */
  models: CustomModel[]
  /** 免费模型的能力画像（分数 / 多模态 / 推荐位），同样来自公开目录。只在 OpenRouter 卡片上有。 */
  freeProfiles?: ReadonlyMap<string, FreeModelProfile>
  /** Models added by a later public catalog check. */
  newModelIds?: readonly string[]
  /** Unacknowledged new-model notifications. */
  pendingNewModelIds?: readonly string[]
  /** This card's tab is currently visible. */
  active?: boolean
  /** A callback after the pending IDs have rendered in the visible table. */
  onDisplayedNewModels?: (ids: readonly string[]) => void
  onSave: (revision: number, key: ProviderInput | null) => Promise<ProviderSnapshot | null>
  onSaveModels: (revision: number, models: CustomModel[], reason: ModelSaveReason) => Promise<CustomModel[] | null>
  testResult?: ProviderTestResult
  onTest?: () => void
  /** Injected for tests; the real one talks to the provider through Rust. */
  onDiscover?: (input: ProviderDiscoveryInput) => Promise<CustomModel[]>
  /** Settings mounts this collapsed; the standalone component keeps fields visible for tests. */
  connectionDefaultOpen?: boolean
  /** Membership-owned connection: hide the key, base URL, close switch and connection tests. */
  hideConnection?: boolean
  /** Account-issued catalog: model ids, Effort ladders and removals stay with the account. */
  readOnlyCatalog?: boolean
  /** Overrides the status line under the provider name. */
  headerHint?: ReactNode
  /** Extra status shown beside the provider name, e.g. the ACP connection pill. */
  headerBadge?: ReactNode
  /** Replaces the default hint under the model table. */
  modelsFootnote?: ReactNode
  /** Extra toolbar action beside the model count, e.g. the account catalog refresh. */
  modelsAction?: ReactNode
}) {
  const { t } = useTranslation()
  const isOpenRouter = provider.id === "openrouter"
  const [disabledOrder, setDisabledOrder] = useState(() => isOpenRouter ? readDisabledModelOrder() : [])
  const catalogFacts = useSyncExternalStore(subscribeOpenRouterCatalog, getOpenRouterCatalogFacts)
  const unavailableIds = useSyncExternalStore(
    subscribeUnavailableModels,
    () => getUnavailableModels(provider.id),
    () => getUnavailableModels(provider.id)
  )

  const retiredIds = useMemo(() => new Set(unavailableIds), [unavailableIds])
  const defaultChoice = useSyncExternalStore(subscribeDefaultModel, defaultModelSnapshot, defaultModelSnapshot)
  const [apiKey, setApiKey] = useState("")
  const [showKey, setShowKey] = useState(false)
  const [base, setBase] = useState({ saved, revision })
  const [region, setRegion] = useState(providerRegion(provider, saved?.region)?.id)
  const [baseUrl, setBaseUrl] = useState(saved?.base_url ?? "")
  const [protocol, setProtocol] = useState<"responses" | "chatCompletions">(saved?.protocol ?? "responses")
  const [modelRows, setModelRows] = useState<ModelRow[]>(() => models.map((model) => toModelRow(model)))
  const modelBase = useRef(modelRows)
  const currentModelRows = useRef(modelRows)
  currentModelRows.current = modelRows
  const [modelRevision, setModelRevision] = useState(revision)
  const [modelsDirty, setModelsDirty] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  // Bulk editing a catalog with hundreds of OpenRouter rows: filter first, then act on the
  // visible subset. Selection only exists in bulk mode so the drag handle and the narrow grid stay
  // exactly as they were for day-to-day editing.
  const [modelFilter, setModelFilter] = useState("")
  const freeOnly = useSyncExternalStore(subscribeSettings, readFreeOnly)
  const [changingFreeOnly, setChangingFreeOnly] = useState(false)
  const changeFreeOnly = async (): Promise<void> => {
    setChangingFreeOnly(true)
    try {
      await updateSettings({ [OPENROUTER_FREE_ONLY]: !freeOnly })
    } catch (error) {
      toast.error(describe(error))
    } finally {
      setChangingFreeOnly(false)
    }
  }
  const [selectionMode, setSelectionMode] = useState(false)
  const [selection, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [disabledOpen, setDisabledOpen] = useState(false)
  // The manual 保存模型 action needs to know whether the pending edit was an add/remove, so the
  // toast says “模型已删除” instead of the old, always-wrong “已加入模型选择器”.
  const lastChange = useRef<ModelSaveReason>("save")
  // A closed provider keeps its metadata (and its key) but is not configured: the switch is off.
  const configured = saved !== null && saved.disabled !== true

  const keyTrimmed = apiKey.trim()
  const keyUrl = providerKeyUrl(provider, region)
  const regionChanged = region !== providerRegion(provider, base.saved?.region)?.id
  const baseUrlChanged = baseUrl.trim() !== (base.saved?.base_url ?? "")
  const protocolChanged = protocol !== (base.saved?.protocol ?? "responses")
  useEffect(() => {
    if (revision > base.revision && keyTrimmed === "" && !regionChanged && !baseUrlChanged && !protocolChanged) {
      setBase({ saved, revision })
      setRegion(providerRegion(provider, saved?.region)?.id)
      setBaseUrl(saved?.base_url ?? "")
      setProtocol(saved?.protocol ?? "responses")
    }
  }, [revision, saved, provider, base.revision, keyTrimmed, regionChanged, baseUrlChanged, protocolChanged])
  const hasUnsaved = keyTrimmed !== "" || regionChanged || baseUrlChanged || protocolChanged
  const canSave = !busy && hasUnsaved
  const inputId = `${provider.id}-api-key`

  // The connection state belongs next to the fields it describes. Keeping the save button at the
  // very bottom of a long card broke the causality the page asks for: syncing models needs the
  // credential to be on disk first.
  const connectionStatus =
    saved?.disabled === true
      ? { key: "provider.connectionClosed", tone: "bg-muted-foreground" }
      : hasUnsaved
        ? { key: "provider.connectionUnsaved", tone: "bg-amber-500" }
        : configured
          ? { key: "provider.connectionSaved", tone: "bg-emerald-500" }
          : { key: "provider.connectionMissing", tone: "bg-muted-foreground" }

  const newModelIdSet = useMemo(() => new Set(newModelIds), [newModelIds])
  const withdrawnOpenRouterIds = useMemo(() => {
    if (!isOpenRouter) return new Set<string>()
    return new Set(models.filter((model) =>
      catalogFacts === null ? retiredIds.has(model.api_id) : !catalogFacts.has(model.api_id)
    ).map((model) => model.api_id))
  }, [isOpenRouter, models, catalogFacts, retiredIds])
  const visibleRows = useMemo(() => {
    if (!isOpenRouter) return modelRows
    return openRouterModelOrder(
      modelRows.filter((row) => !withdrawnOpenRouterIds.has(row.api_id)),
      (id) => catalogFacts?.get(id)?.created ?? 0,
      disabledOrder
    )
  }, [isOpenRouter, modelRows, catalogFacts, withdrawnOpenRouterIds, disabledOrder])
  const filteredRows = useMemo(() => {
    const query = modelFilter.trim().toLowerCase()
    return visibleRows.filter((row) => row.label.toLowerCase().includes(query) || row.api_id.toLowerCase().includes(query))
  }, [visibleRows, modelFilter])
  const filtering = modelFilter.trim() !== ""
  const displayedRows = useMemo(
    () => disabledOpen || filtering ? filteredRows : filteredRows.filter((row) => row.enabled),
    [disabledOpen, filtering, filteredRows]
  )
  const selectedKeys = new Set(displayedRows.filter((row) => selection.has(row.key)).map((row) => row.key))
  const sortableRows = displayedRows
  const enabledSortableRows = sortableRows.filter((row) => row.enabled)
  const disabledSortableRows = sortableRows.filter((row) => !row.enabled)

  const toggleSelection = (key: string): void => {
    setSelectedKeys((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const selectAllFiltered = (): void => setSelectedKeys(new Set(displayedRows.map((row) => row.key)))
  const clearSelection = (): void => setSelectedKeys(new Set())
  const exitBulkMode = (): void => {
    setSelectionMode(false)
    clearSelection()
  }
  const bulkSetEnabled = (enabled: boolean): void => {
    if (selectedKeys.size === 0) return
    setModelRows((rows) => (isOpenRouter ? openRouterModelOrder(rows) : rows)
      .map((row) => (selectedKeys.has(row.key) ? { ...row, enabled } : row)))
    setModelsDirty(true)
    setModelsError(null)
    if (!enabled && !disabledOpen && !filtering) clearSelection()
  }
  const bulkDelete = (): void => {
    if (selectedKeys.size === 0) return
    const next = modelRows.filter((row) => !selectedKeys.has(row.key))
    if (next.length === 0 && !isOpenRouter) {
      toast.error(t("provider.cannotRemoveLastModel"))
      return
    }
    lastChange.current = "remove"
    setModelRows(next)
    setModelsDirty(true)
    setModelsError(null)
    clearSelection()
    setModelFilter("")
    if (isOpenRouter) void saveRows(next, "remove")
    else toast.success(t("provider.bulkDeleteDone", { count: modelRows.length - next.length }))
  }
  /**
   * 反选删除: keep the checked rows, drop everything else. This is the fast path for reducing a
   * shortlist: the operation applies to all saved rows, not just the visible search results.
   */
  const bulkDeleteInverted = (): void => {
    if (selectedKeys.size === 0 || selectedKeys.size >= modelRows.length) return
    const next = modelRows.filter((row) => selectedKeys.has(row.key))
    const removed = modelRows.length - next.length
    lastChange.current = "remove"
    setModelRows(next)
    setModelsDirty(true)
    setModelsError(null)
    clearSelection()
    // The survivors may not match the filter that was used to select them.
    setModelFilter("")
    if (isOpenRouter) void saveRows(next, "remove")
    else toast.success(t("provider.bulkDeleteDone", { count: removed }))
  }

  /** Drop the rows the latest catalog no longer lists; the reader decides when to clean up. */
  const removeRetired = (): void => {
    const next = modelRows.filter((row) => !retiredIds.has(row.api_id))
    const removed = modelRows.length - next.length
    if (removed === 0) return
    if (next.length === 0) {
      toast.error(t("provider.cannotRemoveLastModel"))
      return
    }
    lastChange.current = "remove"
    setModelRows(next)
    setModelsDirty(true)
    setModelsError(null)
    toast.success(t("provider.withdrawnRemoved", { count: removed }))
  }

  useEffect(() => {
    if (revision <= modelRevision) return
    setModelRevision(revision)
    const previous = modelBase.current
    const next = reconcileModelRows(models, previous)
    modelBase.current = next
    if (native && modelsDirty) {
      setModelRows((rows) => rebaseNativeModelRows(rows, previous, next))
      return
    }
    setModelRows(next)
    // A newer revision means a save has landed, so the table is clean again: leaving the flag
    // set kept "Save models" lit after a successful save.
    setModelsDirty(false)
  }, [revision, models, modelRevision, native, modelsDirty])

  useEffect(() => {
    if (!active || pendingNewModelIds.length === 0) return
    const rendered = new Set(displayedRows.map((row) => row.api_id))
    const displayed = pendingNewModelIds.filter((id) => rendered.has(id))
    if (displayed.length > 0) onDisplayedNewModels?.(displayed)
  }, [active, displayedRows, onDisplayedNewModels, pendingNewModelIds])

  const editRow = (key: string, patch: Partial<ModelRow>): void => {
    if (isOpenRouter && (busy || syncingModels)) return
    lastChange.current = "save"
    setModelRows((rows) => (isOpenRouter && patch.enabled !== undefined ? openRouterModelOrder(rows) : rows)
      .map((row) => (row.key === key ? { ...row, ...patch } : row)))
    setModelsDirty(true)
    setModelsError(null)
  }

  const editDefaultEffort = (key: string, value: string): void => {
    const level = value === "auto" ? "" : value
    editRow(key, { defaultReasoningLevel: level, defaultReasoningLevelExplicit: level.trim() !== "" })
  }

  const [syncingModels, setSyncingModels] = useState(false)
  // Native OpenAI: the model list needs an endpoint and a token, but neither is used for chat —
  // the conversation runs on the Codex sign-in. Both are kept only for `GET /models`.
  const [nativeBaseUrl, setNativeBaseUrl] = useState(() => readStored(OPENAI_MODELS_BASE_URL_KEY) ?? OPENAI_MODELS_URL)
  const [nativeToken, setNativeToken] = useState(() => readStored(OPENAI_MODELS_TOKEN_KEY) ?? "")
  const [nativeTokenVisible, setNativeTokenVisible] = useState(false)
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  const [dragOffset, setDragOffset] = useState(0)
  // Pointer dragging (not HTML5 drag-and-drop): a WKWebView starts the drag image but never
  // delivers `drop`, which is why reordering looked like it only moved the grip icon.
  const dragPointer = useRef<{ id: number; key: string; startY: number } | null>(null)
  const dragRects = useRef<Array<{ key: string; top: number; bottom: number }>>([])
  // One acceleration switch per GPT model; conversations read the same store when they switch.
  const fastModes = useSyncExternalStore(subscribeModelFastMode, modelFastModeSnapshot, modelFastModeSnapshot)
  // The token prompt stays as the fallback when the inline field is empty, so a one-off fetch
  // never has to write to storage at all.
  const [keyPromptOpen, setKeyPromptOpen] = useState(false)
  // Connection settings default closed: the page should read as a model catalog first, and
  // opening the key/base-URL editor is a deliberate action rather than a wall of fields.
  const [connectionOpen, setConnectionOpen] = useState(connectionDefaultOpen)
  const [promptKey, setPromptKey] = useState("")
  const [promptKeyVisible, setPromptKeyVisible] = useState(false)
  const [promptBusy, setPromptBusy] = useState(false)
  // Shown inside the dialog: a key error belongs next to the key, not in a toast that covers the
  // settings page and disappears before the reader can act on it.
  const [promptError, setPromptError] = useState<string | null>(null)

  /** Keys never contain whitespace; paste artefacts (newlines, full-width punctuation) do. */
  const pastedKey = promptKey.replace(/\s+/g, "")
  const keyFormatError = pastedKey !== "" && /[^\x21-\x7e]/.test(pastedKey) ? t("provider.syncKeyInvalidChars") : null

  /** Merges a `/models` answer into the table; both the inline and dialog fetches share this. */
  const applyDiscoveredModels = (found: CustomModel[]): void => {
    const merged = mergeDiscoveredModels(parseModelRows(currentModelRows.current, t), found).models
    setModelRows((rows) => reconcileModelRows(merged, rows))
    setModelsDirty(true)
    setModelsError(null)
  }

  /** No save button: the endpoint and token persist as soon as the field is committed. */
  const persistModelSource = (baseUrl: string, token: string): void => {
    writeStored(OPENAI_MODELS_BASE_URL_KEY, baseUrl)
    writeStored(OPENAI_MODELS_TOKEN_KEY, token)
    setNativeToken(token)
  }

  /** Fetches the list with the inline endpoint/token; opens the prompt when no token is set. */
  const syncNativeInline = async (): Promise<void> => {
    const token = nativeToken.replace(/\s+/g, "")
    if (token === "") {
      setKeyPromptOpen(true)
      return
    }
    const baseUrl = nativeBaseUrl.trim() || OPENAI_MODELS_URL
    setSyncingModels(true)
    try {
      const found = await onDiscover({ baseUrl, apiKey: token })
      if (found.length === 0) {
        toast.info(t("provider.syncModelsEmpty"))
        return
      }
      applyDiscoveredModels(found)
      persistModelSource(baseUrl, token)
      toast.success(t("provider.syncModelsFound", { count: found.length }))
    } catch (error) {
      console.error("[provider-discovery]", error)
      toast.error(`${t("provider.syncModelsFailed")}: ${describeError(error)}`)
    } finally {
      setSyncingModels(false)
    }
  }

  const refreshCodexModels = async (): Promise<void> => {
    setSyncingModels(true)
    try {
      const count = await commands.providersRefreshNativeModels({ force: true })
      if (count !== null) toast.success(t("provider.codexModelsRefreshed", { count }))
    } catch (error) {
      toast.error(`${t("provider.codexModelsRefreshFailed")}: ${describeError(error)}`)
    } finally {
      setSyncingModels(false)
    }
  }

  /** Lists the native provider's `/models` endpoint with a token and merges the ids in. */
  const syncNativeModels = async (): Promise<void> => {
    if (pastedKey === "" || keyFormatError !== null) return
    setPromptBusy(true)
    setPromptError(null)
    try {
      const baseUrl = nativeBaseUrl.trim() || OPENAI_MODELS_URL
      const found = await onDiscover({ baseUrl, apiKey: pastedKey })
      if (found.length === 0) {
        setPromptError(t("provider.syncModelsEmpty"))
        return
      }
      applyDiscoveredModels(found)
      persistModelSource(baseUrl, pastedKey)
      setKeyPromptOpen(false)
      setPromptKey("")
      toast.success(t("provider.syncModelsFound", { count: found.length }))
    } catch (error) {
      // The vendor's raw sentence stays in the console for support; the dialog shows the reason.
      console.error("[provider-discovery]", error)
      setPromptError(describeError(error))
    } finally {
      setPromptBusy(false)
    }
  }

  /** OpenRouter replaces its shortlist; other providers keep their editable merge workflow. */
  const syncBuiltInModels = async (): Promise<void> => {
    if (!configured && !isOpenRouter) {
      toast.info(t("provider.syncModelsKeyRequired"))
      return
    }
    setSyncingModels(true)
    try {
      if (isOpenRouter) {
        const current = parseModelRows(modelRows, t, true)
        const found = await fetchOpenRouterCatalog()
        const existing = new Map(current.map((model) => [model.api_id, model]))
        const liveModels = found.filter((model) => !freeOnly || isOpenRouterFree(model)).map((model): CustomModel => ({
          label: model.name?.trim() || model.id,
          api_id: model.id,
          ...(model.context_length === undefined ? {} : { contextWindow: model.context_length }),
          ...(typeof model.description === "string" ? { description: model.description } : {}),
          ...existing.get(model.id)
        }))
        const incoming = new Map(liveModels.map((model) => [model.api_id, model]))
        const kept = current.flatMap((model) => {
          if (model.enabled === false) return []
          const stillLive = incoming.get(model.api_id)
          if (!stillLive) return []
          incoming.delete(model.api_id)
          return [stillLive]
        })
        const created = new Map(found.map((model) => [model.id, model.created]))
        const next = openRouterModelOrder([...kept, ...incoming.values()], (id) => created.get(id) ?? 0, disabledOrder)
        const saved = await onSaveModels(revision, next, "sync")
        if (saved === null) return
        setModelRows((rows) => reconcileModelRows(saved, rows))
        setModelsDirty(false)
        setModelsError(null)
        setModelFilter("")
        exitBulkMode()
        lastChange.current = "save"
        toast.success(t("provider.openrouterModelsUpdated", { count: saved.length }))
        return
      }
      const effectiveBaseUrl =
        baseUrl.trim() !== ""
          ? baseUrl.trim()
          : (providerRegion(provider, saved?.region)?.baseUrl ?? provider.baseUrl ?? "")
      if (effectiveBaseUrl === null || effectiveBaseUrl === "") {
        toast.info(t("provider.syncModelsUrlRequired"))
        return
      }
      const found = await onDiscover({ baseUrl: effectiveBaseUrl, providerId: provider.id })
      if (found.length === 0) {
        toast.info(t("provider.syncModelsEmpty"))
        return
      }
      const current = parseModelRows(modelRows, t)
      const merged = mergeDiscoveredModels(current, found).models
      // A configured id the live catalog no longer returns is kept (a temporary partial response
      // must not delete configuration) but marked 已下架 so it stops looking usable.
      const available = new Set(found.map((model) => model.api_id))
      markUnavailableModels(
        provider.id,
        current.map((model) => model.api_id).filter((id) => !available.has(id))
      )
      setModelRows((rows) => reconcileModelRows(merged, rows))
      setModelsDirty(true)
      setModelsError(null)
      toast.success(t("provider.syncModelsFound", { count: found.length }))
    } catch (error) {
      toast.error(`${t("provider.syncModelsFailed")}: ${describeError(error)}`)
    } finally {
      setSyncingModels(false)
    }
  }

  const addRow = (): void => {
    lastChange.current = "add"
    setModelRows((rows) => [
      ...rows,
      {
        key: newModelKey(),
        label: "",
        api_id: "",
        contextWindow: "",
        reasoningLevels: "",
        defaultReasoningLevel: "",
        defaultReasoningLevelExplicit: false,
        enabled: true
      }
    ])
    setModelsDirty(true)
    setModelsError(null)
  }

  const removeRow = (key: string): void => {
    lastChange.current = "remove"
    // 强校验：不允许把模型列表删空，至少保留一个（内置模型本就无删除按钮，这里兜住用户自定义模型）。
    if (modelRows.length <= 1 && !isOpenRouter) {
      toast.error(t("provider.cannotRemoveLastModel"))
      return
    }
    const next = modelRows.filter((row) => row.key !== key)
    setModelRows(next)
    setModelsDirty(true)
    setModelsError(null)
    if (isOpenRouter) void saveRows(next, "remove")
  }

  /** Persists one order; a failed save keeps the rows visible and dirty for another attempt. */
  const saveRows = async (nextRows: ModelRow[], reason: ModelSaveReason = "save"): Promise<void> => {
    let parsed: CustomModel[]
    try {
      const eligible = nextRows.filter((row) => !withdrawnOpenRouterIds.has(row.api_id))
      parsed = parseModelRows(isOpenRouter ? openRouterModelOrder(eligible) : eligible, t, isOpenRouter)
      setModelsError(null)
    } catch (error) {
      setModelsError(describe(error))
      return
    }
    const savedModels = await onSaveModels(native ? modelRevision : revision, parsed, reason)
    if (!savedModels) return
    setModelRows((rows) => reconcileModelRows(savedModels, rows))
    setModelsDirty(false)
    lastChange.current = "save"
  }

  const submitModels = async () => {
    await saveRows(modelRows, lastChange.current)
  }

  /**
   * Moves one model row in front of another and saves immediately.
   *
   * The saved array is the order every picker reads, so a drop has to reach storage without a
   * second "保存模型" click; otherwise the chat menu keeps the old order and the drag looks broken.
   */
  const moveRow = (from: string, to: string): void => {
    if (from === to || busy || syncingModels || filtering || selectionMode) return
    if (!sortableRows.some((row) => row.key === from) || !sortableRows.some((row) => row.key === to)) return
    const order = isOpenRouter ? visibleRows : modelRows
    const fromIndex = order.findIndex((row) => row.key === from)
    const toIndex = order.findIndex((row) => row.key === to)
    if (fromIndex < 0 || toIndex < 0) return
    if (order[fromIndex]?.enabled !== order[toIndex]?.enabled) return
    const next = [...order]
    const [moved] = next.splice(fromIndex, 1)
    if (moved === undefined) return
    next.splice(toIndex, 0, moved)
    if (isOpenRouter && !moved.enabled) {
      const ids = next.filter((row) => !row.enabled).map((row) => row.api_id)
      setDisabledOrder(ids)
      writeStored(OPENROUTER_DISABLED_ORDER_KEY, JSON.stringify(ids))
    }
    setModelRows(next)
    setModelsDirty(true)
    setModelsError(null)
    lastChange.current = "reorder"
    void saveRows(next, "reorder")
  }

  /** Captures the rows' original rects so the target is resolved even while one row follows the pointer. */
  const startPointerDrag = (event: ReactPointerEvent<HTMLElement>, key: string): void => {
    if (busy || syncingModels || filtering || dragPointer.current !== null || event.isPrimary === false || event.button !== 0) return
    const table = event.currentTarget.closest("[data-provider-model-table]")
    if (!table) return
    const source = sortableRows.find((row) => row.key === key)
    if (source === undefined) return
    const keys = new Set(sortableRows.filter((row) => row.enabled === source.enabled).map((row) => row.key))
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragPointer.current = { id: event.pointerId, key, startY: event.clientY }
    dragRects.current = [...table.querySelectorAll<HTMLElement>("[data-model-row]")]
      .filter((element) => keys.has(element.dataset.modelRow ?? ""))
      .map((element) => {
        const rect = element.getBoundingClientRect()
        return { key: element.dataset.modelRow ?? "", top: rect.top, bottom: rect.bottom }
      })
    setDraggingKey(key)
    setDragOverKey(key)
    setDragOffset(0)
  }

  const movePointerDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    const drag = dragPointer.current
    if (drag === null || drag.id !== event.pointerId) return
    event.preventDefault()
    setDragOffset(event.clientY - drag.startY)
    const hit = dragRects.current.find((row) => event.clientY >= row.top && event.clientY <= row.bottom)
    const first = dragRects.current[0]
    const last = dragRects.current.at(-1)
    if (hit !== undefined) setDragOverKey(hit.key)
    else if (!first || !last || event.clientY < first.top || event.clientY > last.bottom) setDragOverKey(null)
  }

  const endPointerDrag = (event: ReactPointerEvent<HTMLElement>, cancelled = false): void => {
    const drag = dragPointer.current
    if (drag === null || drag.id !== event.pointerId) return
    dragPointer.current = null
    setDragOffset(0)
    const first = dragRects.current[0]
    const last = dragRects.current.at(-1)
    const hit = !cancelled && first && last && event.clientY >= first.top && event.clientY <= last.bottom
      ? dragRects.current.find((row) => event.clientY >= row.top && event.clientY <= row.bottom) ??
        dragRects.current.find((row) => row.key === dragOverKey)
      : undefined
    dragRects.current = []
    setDraggingKey(null)
    setDragOverKey(null)
    if (hit !== undefined && hit.key !== drag.key) moveRow(drag.key, hit.key)
  }

  const persist = async (input: ProviderInput | null) => {
    const submittedKey = apiKey,
      submittedRegion = region
    const result = await onSave(base.revision, input)
    if (!result) return
    const nextSaved = result.providers[provider.id] ?? null
    setBase({ saved: nextSaved, revision: result.revision })
    setApiKey((current) => (current === submittedKey ? "" : current))
    setRegion((current) => (current === submittedRegion ? providerRegion(provider, nextSaved?.region)?.id : current))
    setBaseUrl((current) => (current === baseUrl ? (nextSaved?.base_url ?? "") : current))
    setProtocol((current) => (current === protocol ? (nextSaved?.protocol ?? "responses") : current))
  }
  /**
   * Closes a built-in provider: its models leave every picker, and nothing calls it again.
   *
   * Closing only flips the credential's `disabled` flag — the key, region and models stay on disk,
   * so re-enabling is a switch, not a re-entry. A live choice that still points at one of these
   * models blocks the close (a default session model and a 群聊 role would break silently
   * otherwise); a conversation's recorded 分工 only warns.
   */
  /** The other half of the switch: re-enable a closed provider, or collect a key if there is none. */
  const enableProvider = (): void => {
    if (configured) return
    // Closing keeps the key, so re-enabling is just flipping the flag back — no key prompt.
    if (base.saved?.disabled === true) {
      void persist({ disabled: false })
      return
    }
    // No stored key at all: open the connection editor and put the cursor in its key field.
    // The model-list key dialog is for a different action and cannot enable the provider.
    toast.info(t("provider.enableNeedsKey", { name: provider.name }))
    setConnectionOpen(true)
    requestAnimationFrame(() => {
      const key = document.getElementById(`${provider.id}-api-key`)
      if (key instanceof HTMLInputElement) key.focus()
    })
  }

  const closeProvider = (): void => {
    const blocker = providerCloseBlocker(provider.id)
    if (blocker !== null) {
      toast.error(
        blocker.kind === "defaultModel"
          ? t("provider.closeBlockedDefault", { name: provider.name })
          : t("provider.closeBlockedRole", { role: blocker.role })
      )
      return
    }
    const usedByChats = orchestratedSessionsUsing(provider.id)
    if (usedByChats > 0) toast.info(t("provider.closeUsedByChats", { count: usedByChats }), { duration: 8000 })
    // Close, don't erase: the key stays in the credential so re-enabling needs no re-entry.
    void persist({ disabled: true })
  }

  const submit = () => {
    if (keyTrimmed === "" && base.saved === null) return
    // A pasted curl URL is a concrete endpoint, not an API root. Save the cleaned root and echo
    // it back into the field, otherwise 保存配置 would stay lit after an otherwise good save.
    const normalizedBaseUrl = normalizeProviderBaseUrl(baseUrl)
    if (normalizedBaseUrl !== baseUrl.trim()) setBaseUrl(normalizedBaseUrl)
    void persist({
      ...(keyTrimmed === "" ? {} : { apiKey: keyTrimmed }),
      ...(region === undefined ? {} : { region }),
      ...(baseUrlChanged ? { baseUrl: normalizedBaseUrl } : {}),
      ...(protocolChanged ? { protocol } : {}),
      // Editing a closed provider must not switch it back on behind the user's back: only a new
      // key re-opens it, everything else keeps the flag as it was.
      ...(base.saved?.disabled === true ? { disabled: keyTrimmed !== "" } : {})
    })
  }

  return (
    <div className="@container/provider space-y-5 rounded-xl border p-5">
      <div className="flex flex-wrap items-center gap-3">
        <ProviderMark provider={provider} className="size-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{provider.name}</h3>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {headerHint ??
              (native
                ? t("provider.nativeActive", { count: modelRows.length })
                : configured
                  ? t("provider.active", { name: provider.name, count: visibleRows.length })
                  : // A closed provider still holds its key, so "未配置" would send the user off to
                    // re-enter a key that is already on disk.
                    saved?.disabled === true
                    ? t("provider.closedState")
                    : t("provider.inactive"))}
          </div>
        </div>
        {headerBadge && <div className="shrink-0">{headerBadge}</div>}
        {provider.regions && (
          <Select value={region} onValueChange={(value) => setRegion(value ?? provider.regions?.[0]?.id)}>
            <SelectTrigger className="w-32" aria-label={t("provider.region")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {provider.regions.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {t(`provider.regions.${entry.id}`)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
      </div>
      {!hideConnection && !native && (
        <>
          <Separator />
          <section className="space-y-4" aria-labelledby={`${provider.id}-connection`}>
            <Collapsible open={connectionOpen} onOpenChange={setConnectionOpen} className="space-y-3">
              <CollapsibleTrigger
                render={
                  <button type="button" className="group flex w-full items-center justify-between gap-2 text-start" />
                }
              >
                <span id={`${provider.id}-connection`} className="text-sm font-medium">
                  {t("provider.connectionSettings")}
                </span>
                <ChevronDownIcon
                  className="size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-180"
                  aria-hidden="true"
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-4">
                <Field className="gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <FieldLabel htmlFor={inputId}>{t("provider.apiKey")}</FieldLabel>
                    {keyUrl !== null && (
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto p-0 text-xs text-muted-foreground"
                        onClick={() =>
                          void openExternal(keyUrl).catch((error: unknown) => toast.error(describe(error)))
                        }
                      >
                        {t("provider.getKey", { name: provider.name })}
                        <ExternalLinkIcon className="size-3" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                  <InputGroup>
                    <InputGroupInput
                      id={inputId}
                      type={showKey ? "text" : "password"}
                      autoComplete="off"
                      spellCheck={false}
                      // The key survives a close, so the placeholder follows the stored credential,
                      // not the on/off state — otherwise a closed provider asks for a key it has.
                      placeholder={base.saved !== null ? t("provider.apiKeyKept") : t("provider.apiKeyPlaceholder")}
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && canSave) submit()
                      }}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        aria-label={t(showKey ? "provider.hideKey" : "provider.showKey")}
                        onClick={() => setShowKey((value) => !value)}
                      >
                        {showKey ? <EyeIcon /> : <EyeOffIcon />}
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                </Field>
                <Collapsible className="space-y-2">
                  <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group -ms-2" />}>
                    {t("provider.baseUrl")}
                    <ChevronDownIcon
                      className="size-4 transition-transform group-aria-expanded:rotate-180"
                      aria-hidden="true"
                    />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <Field className="gap-2">
                      <FieldLabel htmlFor={`${provider.id}-base-url`} className="sr-only">
                        {t("provider.baseUrl")}
                      </FieldLabel>
                      <InputGroup>
                        <InputGroupInput
                          id={`${provider.id}-base-url`}
                          type="url"
                          spellCheck={false}
                          placeholder={providerRegion(provider, region)?.baseUrl ?? provider.baseUrl}
                          value={baseUrl}
                          onChange={(event) => setBaseUrl(event.target.value)}
                        />
                      </InputGroup>
                      <FieldDescription className="text-xs">{t("provider.baseUrlDescription")}</FieldDescription>
                    </Field>
                  </CollapsibleContent>
                </Collapsible>
                {provider.id === "openrouter" && (
                  <Field className="gap-2">
                    <FieldLabel htmlFor={`${provider.id}-protocol`}>{t("provider.protocol")}</FieldLabel>
                    <Select
                      value={protocol}
                      items={[
                        { label: t("provider.protocolResponses"), value: "responses" },
                        { label: t("provider.protocolChatCompletions"), value: "chatCompletions" }
                      ]}
                      onValueChange={(value) =>
                        setProtocol(value === "chatCompletions" ? "chatCompletions" : "responses")
                      }
                    >
                      <SelectTrigger id={`${provider.id}-protocol`} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="responses">{t("provider.protocolResponses")}</SelectItem>
                          <SelectItem value="chatCompletions">{t("provider.protocolChatCompletions")}</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <FieldDescription className="text-xs">{t("provider.protocolDescription")}</FieldDescription>
                  </Field>
                )}
                {baseUrlLooksLikeEndpoint(baseUrl) && (
                  <p className="text-xs leading-relaxed text-amber-600 dark:text-amber-400" role="status">
                    {t("provider.baseUrlEndpointWarning")}
                  </p>
                )}
                {/* Typing is not saving. Every non-native provider shares this row, so the hint lives
                here rather than in one vendor's special case. */}
                {canSave && !configured && (
                  <p className="text-xs leading-relaxed text-primary" role="status">
                    {t("provider.unsavedHint")}
                  </p>
                )}
                {/* The save action lives with the fields it commits. At the bottom of a card holding
                hundreds of OpenRouter rows it was off-screen, so users filled the key, clicked
                「更新模型列表」 below, and only then learned the key had never been saved. */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={cn("size-1.5 shrink-0 rounded-full", connectionStatus.tone)} aria-hidden="true" />
                    <span className="text-xs text-muted-foreground" role="status">
                      {t(connectionStatus.key)}
                    </span>
                  </div>
                  <Button size="sm" disabled={!canSave} title={t("provider.saveButtonHint")} onClick={submit}>
                    {busy && <Spinner data-icon="inline-start" />}
                    {t("provider.saveButton")}
                  </Button>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </section>
        </>
      )}
      {!hideConnection && native && (
        <>
          <Separator />
          {/* Mirrors a normal provider's connection settings: no save button, the token and
              endpoint are committed on blur, and the token is explicitly model-list-only. */}
          <section className="space-y-4" aria-labelledby={`${provider.id}-connection`}>
            <Collapsible onOpenChange={(open) => { if (!open) setNativeTokenVisible(false) }}>
              <CollapsibleTrigger
                render={<button type="button" className="group flex w-full items-center justify-between gap-2 text-start" />}
              >
                <span id={`${provider.id}-connection`} className="text-sm font-medium">{t("provider.connectionSettings")}</span>
                <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-180" aria-hidden="true" />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-4 pt-4">
                <Field className="gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <FieldLabel htmlFor={`${provider.id}-models-token`}>{t("provider.apiKey")}</FieldLabel>
                    {keyUrl !== null && (
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto p-0 text-xs text-muted-foreground"
                        onClick={() => void openExternal(keyUrl).catch((error: unknown) => toast.error(describe(error)))}
                      >
                        {t("provider.getKey", { name: provider.name })}
                        <ExternalLinkIcon className="size-3" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                  <InputGroup>
                    <InputGroupInput
                      id={`${provider.id}-models-token`}
                      type={nativeTokenVisible ? "text" : "password"}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={
                        nativeToken.trim() === "" ? t("provider.openaiTokenPlaceholder") : t("provider.apiKeyKept")
                      }
                      value={nativeToken}
                      onChange={(event) => setNativeToken(event.target.value)}
                      onBlur={() => writeStored(OPENAI_MODELS_TOKEN_KEY, nativeToken.replace(/\s+/g, ""))}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        aria-label={t(nativeTokenVisible ? "provider.hideKey" : "provider.showKey")}
                        onClick={() => setNativeTokenVisible((value) => !value)}
                      >
                        {nativeTokenVisible ? <EyeIcon /> : <EyeOffIcon />}
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                  <FieldDescription className="text-xs">{t("provider.openaiTokenNote")}</FieldDescription>
                </Field>
                <Collapsible className="space-y-2">
                  <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group -ms-2" />}>
                    {t("provider.baseUrl")}
                    <ChevronDownIcon
                      className="size-4 transition-transform group-aria-expanded:rotate-180"
                      aria-hidden="true"
                    />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <Field className="gap-2">
                      <FieldLabel htmlFor={`${provider.id}-models-base-url`} className="sr-only">
                        {t("provider.baseUrl")}
                      </FieldLabel>
                      <InputGroup>
                        <InputGroupInput
                          id={`${provider.id}-models-base-url`}
                          type="url"
                          spellCheck={false}
                          placeholder={OPENAI_MODELS_URL}
                          value={nativeBaseUrl}
                          onChange={(event) => setNativeBaseUrl(event.target.value)}
                          onBlur={() => writeStored(OPENAI_MODELS_BASE_URL_KEY, nativeBaseUrl.trim() || OPENAI_MODELS_URL)}
                        />
                      </InputGroup>
                      <FieldDescription className="text-xs">{t("provider.baseUrlDescription")}</FieldDescription>
                    </Field>
                  </CollapsibleContent>
                </Collapsible>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || syncingModels || promptBusy}
                  onClick={() => void syncNativeInline()}
                >
                  {t("provider.importApiModelList")}
                </Button>
              </CollapsibleContent>
            </Collapsible>
          </section>
        </>
      )}
      <Separator />
      {/* 额度 sits directly above the model table: it is the same question ("what will this
          provider give me?") answered on the other axis, and it stays off the cards whose vendor
          publishes no quota at all. */}
      {hasProviderQuota(provider.id) && <ProviderUsageBlock providerId={provider.id} active={active} />}
      <section className="space-y-3 pb-2" aria-labelledby={`${provider.id}-models`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id={`${provider.id}-models`} className="text-sm font-medium">
            {t("provider.models")}
            <span className="ms-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground tabular-nums">
              {visibleRows.length}
            </span>
          </h4>
          {/* Wraps instead of overflowing: the row now carries four controls and used to push
              "save models" past the panel edge on a narrow settings column. */}
          <div className="flex flex-wrap items-center gap-2">
            {modelsAction}
            {/* Native refresh follows the signed-in account; API imports are a separate action. */}
            {!readOnlyCatalog && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || syncingModels || promptBusy || changingFreeOnly || (!native && !configured && !isOpenRouter)}
                title={native ? t("provider.codexModelsRefreshDescription") : !configured && !isOpenRouter ? t("provider.saveBeforeSync") : t("provider.syncModelsDescription")}
                onClick={() => (native ? void refreshCodexModels() : void syncBuiltInModels())}
              >
                {syncingModels || promptBusy ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <RefreshCwIcon className="size-4" />
                )}
                {t("provider.syncModels")}
              </Button>
            )}
            {!readOnlyCatalog && (
              <Button variant="outline" size="sm" disabled={busy || syncingModels} onClick={addRow}>
                <PlusIcon className="size-4" />
                {t("provider.addModel")}
              </Button>
            )}
            {modelsDirty && (
              <Button size="sm" disabled={busy || syncingModels} onClick={() => void submitModels()}>
                {busy && <Spinner data-icon="inline-start" />}
                {t("provider.saveModels")}
              </Button>
            )}
          </div>
        </div>
        {/* A quiet, single-height toolbar. Filled pill buttons made a filter row look like a row
            of actions and squeezed the counter between them. Only OpenRouter gets the free toggle. */}
        <div className="flex flex-wrap items-center gap-2 py-1">
          <div className="relative min-w-[12rem] flex-1">
            <SearchIcon
              className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={modelFilter}
              onChange={(event) => {
                setModelFilter(event.target.value)
                clearSelection()
              }}
              placeholder={t("provider.filterPlaceholder")}
              aria-label={t("provider.filterPlaceholder")}
              spellCheck={false}
              className="h-8 ps-8 text-xs"
            />
          </div>
          {isOpenRouter && (
            <label className="inline-flex h-8 shrink-0 items-center gap-2 rounded-md border border-border/50 px-2.5 text-xs">
              <Switch
                aria-label={t("provider.freeOnly")}
                checked={freeOnly}
                disabled={busy || syncingModels || changingFreeOnly}
                onCheckedChange={() => void changeFreeOnly()}
              />
              {t("provider.freeOnly")}
            </label>
          )}
          <span className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
            {t("provider.showCount", { shown: displayedRows.length, total: visibleRows.length })}
          </span>
          <span className="h-4 w-px shrink-0 bg-border/50" aria-hidden="true" />
          <Button
            variant="ghost"
            size="sm"
            className="h-8 shrink-0 px-2 text-[11px]"
            aria-pressed={selectionMode}
            onClick={() => (selectionMode ? exitBulkMode() : setSelectionMode(true))}
          >
            {t(selectionMode ? "provider.bulkModeExit" : "provider.bulkMode")}
          </Button>
        </div>
        {isOpenRouter && (
          <p className="text-xs text-muted-foreground">
            {t(freeOnly ? "provider.openrouterFreeOnlyHint" : "provider.openrouterAllModelsHint")}
          </p>
        )}
        {selectionMode && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-2">
            <Button variant="ghost" size="sm" onClick={selectAllFiltered}>
              {t("provider.selectAll")}
            </Button>
            <Button variant="ghost" size="sm" disabled={selectedKeys.size === 0} onClick={clearSelection}>
              {t("provider.clearSelection")}
            </Button>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {t("provider.selectedCount", { count: selectedKeys.size })}
            </span>
            <div className="ms-auto flex flex-wrap items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                disabled={busy || syncingModels || selectedKeys.size === 0}
                onClick={() => bulkSetEnabled(true)}
              >
                {t("provider.bulkEnable")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                disabled={busy || syncingModels || selectedKeys.size === 0}
                onClick={() => bulkSetEnabled(false)}
              >
                {t("provider.bulkDisable")}
              </Button>
              {!readOnlyCatalog && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-[11px] text-destructive hover:text-destructive"
                    disabled={busy || syncingModels || selectedKeys.size === 0}
                    onClick={bulkDelete}
                  >
                    {t("provider.bulkDelete")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-[11px] text-destructive hover:text-destructive"
                    disabled={busy || syncingModels || selectedKeys.size === 0 || selectedKeys.size >= modelRows.length}
                    title={t("provider.invertDeleteHint", { count: selectedKeys.size })}
                    onClick={bulkDeleteInverted}
                  >
                    {t("provider.invertDelete")}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
        {!hideConnection && !native && !configured && !isOpenRouter && (
          <p className="text-xs leading-relaxed text-amber-600 dark:text-amber-400" role="status">
            {t("provider.saveBeforeSync")}
          </p>
        )}
        {/* One switch instead of a one-way "关闭" button: turning it back on is the other half of
            the same decision. Off means nothing calls this provider until it is turned on again.
            Native providers have no credential to close — the account sign-in already decides —
            so the switch would only point at a key field that does not exist. */}
        {!hideConnection && !native && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/40 bg-muted/20 px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs font-medium">{t("provider.enableProvider")}</p>
              <p className="text-[11px] leading-4 text-muted-foreground">{t("provider.enableProviderDesc")}</p>
            </div>
            <Switch
              aria-label={t("provider.enableProvider")}
              checked={configured}
              disabled={busy}
              onCheckedChange={(next) => {
                if (next) enableProvider()
                else closeProvider()
              }}
            />
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          <span title={t("provider.modelsDescriptionLong")}>{t("provider.modelsDescription")}</span>
        </p>
        {/* Quiet, one line: the rows are still in the table below, they just are not offered
            anywhere until the provider serves them again. */}
        {!isOpenRouter && retiredIds.size > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-muted-foreground">{t("provider.modelsRetired", { count: retiredIds.size })}</p>
            <Button variant="outline" size="sm" className="h-6 px-2 text-[10px]" onClick={removeRetired}>
              {t("provider.removeWithdrawn", { count: retiredIds.size })}
            </Button>
          </div>
        )}
        <div className={cn("pb-1", MODEL_TABLE_CONTAINER)} data-provider-model-table>
          <div className="space-y-2">
            {visibleRows.length > 0 && (
              <div
                className={cn(
                  "border-b border-border/50 px-2.5 pb-2 text-[11px] font-medium text-muted-foreground",
                  MODEL_TABLE_GRID
                )}
              >
                {selectionMode ? (
                  <div className="justify-self-center">
                    <Checkbox
                      checked={displayedRows.length > 0 && displayedRows.every((row) => selectedKeys.has(row.key))}
                      onCheckedChange={(checked) => (checked ? selectAllFiltered() : clearSelection())}
                      aria-label={t("provider.selectAll")}
                    />
                  </div>
                ) : (
                  <span aria-hidden="true" />
                )}
                <span className="whitespace-nowrap">{t("provider.columnName")}</span>
                <span className="whitespace-nowrap">{t("provider.columnEffort")}</span>
                <span className="text-center whitespace-nowrap">{t("provider.columnFast")}</span>
                <span className="text-center whitespace-nowrap">{t("provider.columnEnabled")}</span>
                <span className="text-center whitespace-nowrap">{t("provider.columnDelete")}</span>
              </div>
            )}
            {filteredRows.length === 0 && visibleRows.length > 0 && (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground" role="status">
                {t("provider.noMatches")}
              </p>
            )}
            {isOpenRouter && visibleRows.length === 0 && (
              <p className="text-xs text-muted-foreground">{t("provider.openrouterNoModels")}</p>
            )}
            <ModelAvailabilityGroups
              models={filteredRows}
              searching={filtering}
              disabledOpen={disabledOpen}
              onDisabledOpenChange={(open) => {
                setDisabledOpen(open)
                if (!open) setSelectedKeys((keys) => new Set(modelRows.filter((row) => row.enabled && keys.has(row.key)).map((row) => row.key)))
              }}
              enabledHeading={isOpenRouter}
              disabledByRelease={isOpenRouter && disabledOrder.length === 0}
              enabledHint={isOpenRouter && enabledSortableRows.length > 1 && !filtering && !selectionMode && (
                <span className="text-[11px]">{t("provider.openrouterReorderHint")}</span>
              )}
            >
            {(row, index) => {
              const release = isOpenRouter ? modelReleaseDate(catalogFacts?.get(row.api_id)?.created) : null
              const isNew = newModelIdSet.has(row.api_id)
              const profile = freeProfiles?.get(row.api_id)
              const isWithdrawn = !isOpenRouter && retiredIds.has(row.api_id)
              const hasMetadata = release !== null || isNew || profile?.recommended || profile?.multimodal
              const peers = row.enabled ? enabledSortableRows : disabledSortableRows
              const canDrag = !busy && !syncingModels && !filtering && peers.length > 1
              const name = row.label.trim() || row.api_id.trim() || t("provider.modelNamePlaceholder")
              return (
              <div
                key={row.key}
                data-model-row={row.key}
                style={draggingKey === row.key ? { transform: `translateY(${dragOffset}px)` } : undefined}
                className={cn(
                  "rounded-lg transition-shadow",
                  draggingKey === row.key && "relative z-10 opacity-70 shadow-lg",
                  dragOverKey === row.key &&
                    draggingKey !== null &&
                    draggingKey !== row.key &&
                    "ring-2 ring-primary/50 ring-offset-1 ring-offset-background"
                )}
              >
                <Collapsible
                  className={cn(
                    "group rounded-lg border",
                    !isOpenRouter && !row.enabled && "opacity-60",
                    // The model a new chat starts on stands out from the rest of the list.
                    (native ? row.api_id : gatewayModelId(provider.id, row.api_id)) === defaultChoice?.model &&
                      "border-primary/40 bg-primary/5"
                  )}
                >
                  {/* Collapsed: the name and the actions only. Editing fields open on demand, so a
                  provider with a dozen models stays readable instead of a wall of inputs. */}
                  <div className={cn("px-2.5 py-2", MODEL_TABLE_GRID)}>
                    {/* The saved array is the order every picker reads; drag this handle to change it.
                    Pointer events, not HTML5 drag: WKWebView shows the drag image but never
                    delivers the drop, so the order never changed. */}
                    {selectionMode ? (
                      <div className="justify-self-center">
                        <Checkbox
                          checked={selectedKeys.has(row.key)}
                          onCheckedChange={() => toggleSelection(row.key)}
                          aria-label={t("provider.selectModel", {
                            name: row.label.trim() || row.api_id.trim() || row.key
                          })}
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        tabIndex={canDrag ? 0 : -1}
                        aria-label={t("provider.dragModel")}
                        aria-disabled={!canDrag}
                        aria-keyshortcuts={canDrag ? "ArrowUp ArrowDown" : undefined}
                        title={t(isOpenRouter ? "provider.openrouterDragModel" : "provider.dragModel")}
                        className={cn(
                          "model-drag-handle flex size-full min-h-8 items-center justify-center rounded-md text-muted-foreground select-none focus-visible:outline-2 focus-visible:outline-ring",
                          canDrag ? "cursor-grab hover:bg-accent hover:text-foreground active:cursor-grabbing" : "cursor-not-allowed opacity-40"
                        )}
                        onPointerDown={(event) => {
                          if (canDrag) startPointerDrag(event, row.key)
                        }}
                        onPointerMove={movePointerDrag}
                        onPointerUp={endPointerDrag}
                        onPointerCancel={(event) => endPointerDrag(event, true)}
                        onLostPointerCapture={(event) => endPointerDrag(event, true)}
                        onKeyDown={(event) => {
                          if (!canDrag || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return
                          event.preventDefault()
                          const position = peers.findIndex((item) => item.key === row.key)
                          const target = peers[position + (event.key === "ArrowUp" ? -1 : 1)]
                          if (target) moveRow(row.key, target.key)
                        }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <GripVerticalIcon className="size-3.5" aria-hidden="true" />
                      </button>
                    )}
                    <CollapsibleTrigger
                      render={
                        <button
                          type="button"
                          className={cn("flex w-full min-w-0 gap-1.5 p-0 py-0.5 text-start", hasMetadata ? "items-start" : "items-center")}
                        />
                      }
                    >
                      <ChevronDownIcon className={cn(
                        "size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-180",
                        hasMetadata && "mt-0.5"
                      )} />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={cn("truncate text-sm leading-4", isOpenRouter && !row.enabled && "text-muted-foreground")}
                            title={name}
                            data-model-name
                          >
                            {name}
                          </span>
                          {isWithdrawn && (
                            <span className="shrink-0 rounded-sm bg-muted px-1.5 text-[11px] leading-4 text-muted-foreground">
                              {t("provider.modelWithdrawn")}
                            </span>
                          )}
                        </span>
                        {hasMetadata && (
                          <span
                            className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-4"
                            data-model-metadata
                          >
                            {release !== null && (
                              <time
                                dateTime={release.iso}
                                className="settings-model-tag tabular-nums"
                                data-model-tag="release"
                                title={`${t("provider.freeModelReleased")} · ${release.iso.slice(0, 10)}`}
                              >
                                {release.day}
                              </time>
                            )}
                            {isNew && (
                              <span className="settings-model-tag" data-model-tag="new">{t("provider.newModel")}</span>
                            )}
                            {profile?.recommended && (
                              <span
                                className="settings-model-tag"
                                data-model-tag="recommended"
                                title={t("provider.freeRecommendedHint", { score: profile.score })}
                              >
                                {t("provider.freeRecommended")}
                              </span>
                            )}
                            {profile?.multimodal && (
                              <span
                                className="settings-model-tag"
                                data-model-tag="multimodal"
                                title={t("provider.modelMultimodalHint")}
                              >
                                {t("provider.modelMultimodal")}
                              </span>
                            )}
                          </span>
                        )}
                        <span className="sr-only">{row.api_id}</span>
                      </span>
                    </CollapsibleTrigger>
                    <>
                      {/* Default effort for this model: overrides the catalog default in new chats. */}
                      <div className="min-w-0">
                        <Select
                          value={String(row.defaultReasoningLevel ?? "").trim() || "auto"}
                          onValueChange={(value: string | null) => editDefaultEffort(row.key, value ?? "auto")}
                        >
                          <SelectTrigger
                            className="h-8 w-full min-w-0 text-xs"
                            aria-label={t("provider.modelDefaultEffort")}
                            title={t("provider.modelDefaultEffortHint")}
                          >
                            <SelectValue placeholder={t("provider.modelEffortAuto")} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="auto">{t("provider.modelEffortAuto")}</SelectItem>
                            {row.reasoningLevels
                              .split(",")
                              .map((level) => level.trim())
                              .filter((level) => level !== "")
                              .map((level) => (
                                <SelectItem key={level} value={level}>
                                  {level}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {native && row.api_id.trim() !== "" ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className={cn(
                            "justify-self-center",
                            fastModes[row.api_id] === true ? "text-emerald-500" : "text-muted-foreground"
                          )}
                          aria-label={t("provider.modelFastMode")}
                          aria-pressed={fastModes[row.api_id] === true}
                          title={t("provider.modelFastModeHint")}
                          disabled={busy}
                          onClick={() => setModelFastMode(row.api_id, fastModes[row.api_id] !== true)}
                        >
                          <Zap
                            className="size-4"
                            fill={fastModes[row.api_id] === true ? "currentColor" : "none"}
                            aria-hidden="true"
                          />
                        </Button>
                      ) : (
                        // Keep the delete button in the last column and show “no acceleration”.
                        <span className="justify-self-center text-center text-xs text-muted-foreground">-</span>
                      )}
                      <div className="justify-self-center">
                        <Switch
                          aria-label={t("provider.modelEnabled")}
                          title={t("provider.modelEnabled")}
                          checked={row.enabled}
                          onCheckedChange={(next) => editRow(row.key, { enabled: next })}
                        />
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="justify-self-center text-muted-foreground transition-colors hover:text-destructive disabled:opacity-45"
                        aria-label={readOnlyCatalog ? t("provider.readOnlyModelManaged") : t("provider.removeModel")}
                        title={readOnlyCatalog ? t("provider.readOnlyModelManaged") : t("provider.removeModel")}
                        disabled={busy || syncingModels || readOnlyCatalog}
                        onClick={() => removeRow(row.key)}
                      >
                        <Trash2Icon className="size-4" />
                      </Button>
                    </>
                  </div>
                  <CollapsibleContent className="space-y-3 border-t px-3 py-3">
                    <div className="grid items-start gap-3 @min-[34rem]/provider:grid-cols-2">
                      <label className="grid gap-1 text-xs">
                        <span className="text-muted-foreground">{t("provider.modelName")}</span>
                        <Input
                          value={row.label}
                          placeholder={t("provider.modelNamePlaceholder")}
                          aria-label={`${t("provider.modelName")} ${index + 1}`}
                          onChange={(event) => editRow(row.key, { label: event.target.value })}
                        />
                      </label>
                      <label className="grid gap-1 text-xs">
                        <span className="text-muted-foreground">{t("provider.modelId")}</span>
                        <Input
                          value={row.api_id}
                          spellCheck={false}
                          readOnly={readOnlyCatalog}
                          className={cn("font-mono text-xs", readOnlyCatalog && "opacity-60")}
                          placeholder={t("provider.modelIdPlaceholder")}
                          aria-label={`${t("provider.modelId")} ${index + 1}`}
                          aria-readonly={readOnlyCatalog || undefined}
                          onChange={(event) => {
                            if (!readOnlyCatalog) editRow(row.key, { api_id: event.target.value })
                          }}
                        />
                      </label>
                    </div>
                    {native ? (
                      // Native GPT context is owned by the engine, so only show effort controls here.
                      <div className="grid gap-2">
                        <span className="text-xs text-muted-foreground">{t("provider.modelEfforts")}</span>
                        {/* Effort levels are picked, not typed: a typo here silently dropped the whole
                        ladder and the picker then offered no Effort at all. */}
                        <div className="flex flex-wrap gap-1.5">
                          {effortChoices(row).map((level) => {
                            const selected = effortLevels(row).includes(level)
                            return (
                              <button
                                key={level}
                                type="button"
                                aria-pressed={selected}
                                aria-label={level}
                                disabled={readOnlyCatalog}
                                className={cn(
                                  "rounded-full border px-2 py-0.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                                  selected
                                    ? "border-transparent bg-primary text-primary-foreground"
                                    : "border-border text-muted-foreground hover:text-foreground"
                                )}
                                onClick={() =>
                                  editRow(row.key, { reasoningLevels: toggleEffortLevel(row, level).join(", ") })
                                }
                              >
                                {level}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="grid items-start gap-3 @min-[34rem]/provider:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                        <label className="grid gap-1 text-xs">
                          <span className="text-muted-foreground">{t("provider.modelContext")}</span>
                          <Input
                            type="number"
                            inputMode="numeric"
                            min={1}
                            value={row.contextWindow}
                            readOnly={readOnlyCatalog}
                            placeholder={t("provider.modelContextPlaceholder")}
                            aria-label={`${t("provider.modelContext")} ${index + 1}`}
                            aria-describedby={readOnlyCatalog ? undefined : `${row.key}-context-help`}
                            aria-readonly={readOnlyCatalog || undefined}
                            className={readOnlyCatalog ? "opacity-60" : undefined}
                            onChange={(event) => {
                              if (!readOnlyCatalog) editRow(row.key, { contextWindow: event.target.value })
                            }}
                          />
                          {!readOnlyCatalog && (
                            <span id={`${row.key}-context-help`} className="text-[11px] leading-4 text-muted-foreground">
                              {t("provider.modelContextHint")}
                            </span>
                          )}
                        </label>
                        <div className="grid gap-2">
                          <span className="text-xs text-muted-foreground">{t("provider.modelEfforts")}</span>
                          {/* Effort levels are picked, not typed: a typo here silently dropped the whole
                          ladder and the picker then offered no Effort at all. */}
                          <div className="flex flex-wrap gap-1.5">
                            {effortChoices(row).map((level) => {
                              const selected = effortLevels(row).includes(level)
                              return (
                                <button
                                  key={level}
                                  type="button"
                                  aria-pressed={selected}
                                  aria-label={level}
                                  disabled={readOnlyCatalog}
                                  // The name alone ("xhigh", "max") says nothing about what it costs,
                                  // so the same wording used by 默认模型 is available on hover.
                                  title={t(`defaultModel.effortLevels.${level}`, { defaultValue: "" })}
                                  className={cn(
                                    "rounded-full border px-2 py-0.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                                    selected
                                      ? "border-transparent bg-primary text-primary-foreground"
                                      : "border-border text-muted-foreground hover:text-foreground"
                                  )}
                                  onClick={() =>
                                    editRow(row.key, { reasoningLevels: toggleEffortLevel(row, level).join(", ") })
                                  }
                                >
                                  {level}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                    <label className="grid gap-1 text-xs">
                      <span className="text-muted-foreground">{t("provider.modelDefaultEffort")}</span>
                      <ModelEffortSelect
                        levels={row.reasoningLevels}
                        value={row.defaultReasoningLevel}
                        onChange={(next) => editDefaultEffort(row.key, next)}
                        ariaLabel={`${t("provider.modelDefaultEffort")} ${index + 1}`}
                      />
                    </label>
                  </CollapsibleContent>
                </Collapsible>
              </div>
              )
            }}
            </ModelAvailabilityGroups>
          </div>
          {modelsFootnote}
        </div>
        {modelsError !== null && (
          <p className="text-xs text-destructive" role="alert">
            {modelsError}
          </p>
        )}
        {/* The header's 保存模型 button is the single entry point; a second pair here read as
            three competing saves (user feedback), and 取消 only re-read the same snapshot. */}
      </section>
      {/* 保存配置 now lives under 连接设置. Only test/result stay at the bottom, so a long model
          table can no longer push the save action out of view. */}
      {!hideConnection && !native && (
        <ProviderActions
          busy={busy}
          canTest={!canSave}
          onTest={configured ? onTest : undefined}
          result={!canSave ? testResult : undefined}
        />
      )}
      <Dialog
        open={keyPromptOpen}
        onOpenChange={(next) => {
          setKeyPromptOpen(next)
          // A stale error must not greet the next attempt.
          if (!next) setPromptError(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("provider.syncModelsKeyTitle")}</DialogTitle>
            <DialogDescription>{t("provider.syncModelsKeyDescription")}</DialogDescription>
          </DialogHeader>
          <Field className="gap-2">
            <div className="flex items-center gap-1.5">
              <FieldLabel htmlFor={`${provider.id}-list-key`}>{t("provider.apiKey")}</FieldLabel>
              {/* Hover shows a toast, as asked: the key is only used for this one list call. */}
              <button
                type="button"
                aria-label={t("provider.syncModelsKeyHelpLabel")}
                className="cursor-help text-muted-foreground hover:text-foreground"
                onPointerEnter={() => toast.info(t("provider.syncModelsKeyHelp"))}
                onFocus={() => toast.info(t("provider.syncModelsKeyHelp"))}
              >
                <CircleHelpIcon className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            <InputGroup>
              <InputGroupInput
                id={`${provider.id}-list-key`}
                type={promptKeyVisible ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                placeholder="sk-..."
                aria-invalid={keyFormatError !== null || promptError !== null}
                value={promptKey}
                onChange={(event) => {
                  setPromptKey(event.target.value)
                  setPromptError(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && pastedKey !== "" && keyFormatError === null && !promptBusy)
                    void syncNativeModels()
                }}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  aria-label={t(promptKeyVisible ? "provider.hideKey" : "provider.showKey")}
                  onClick={() => setPromptKeyVisible((value) => !value)}
                >
                  {promptKeyVisible ? <EyeIcon /> : <EyeOffIcon />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <FieldDescription className="text-xs">{t("provider.syncModelsKeyFootnote")}</FieldDescription>
            {(keyFormatError ?? promptError) !== null && (
              <p className="text-xs leading-relaxed text-destructive" role="alert">
                {keyFormatError ?? promptError}
              </p>
            )}
          </Field>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{t("actions.cancel")}</DialogClose>
            <Button
              disabled={pastedKey === "" || keyFormatError !== null || promptBusy}
              onClick={() => void syncNativeModels()}
            >
              {promptBusy && <Spinner data-icon="inline-start" />}
              {t("provider.syncModelsFetch")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function CustomProviderEditor({
  provider,
  revision,
  busy,
  active = true,
  testResult,
  onTest,
  onRemove,
  onSaved,
  onSave,
  onDiscover = discoverProviderModels
}: {
  provider: CustomProvider | null
  revision: number
  busy: boolean
  /** This card's tab is visible; only then is its quota read. */
  active?: boolean
  testResult?: ProviderTestResult
  onTest?: () => void
  onRemove?: () => void
  onSaved: (id: string) => void
  onSave: (revision: number, input: CustomProviderInput) => Promise<boolean>
  onDiscover?: (input: ProviderDiscoveryInput) => Promise<CustomModel[]>
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(provider?.name ?? "")
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "")
  const [apiKey, setApiKey] = useState("")
  const [showKey, setShowKey] = useState(false)
  const [modelsOpen, setModelsOpen] = useState(provider === null)
  const [previewModels, setPreviewModels] = useState(provider?.models ?? [])
  const [fastModels, setFastModels] = useState<string[]>(provider?.fastModels ?? [])
  const [modelsJson, setModelsJson] = useState(
    provider ? JSON.stringify(provider.models, null, 2) : NEW_PROVIDER_MODELS_JSON
  )
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [discoveryError, setDiscoveryError] = useState<string | null>(null)
  const [discoveryMessage, setDiscoveryMessage] = useState<string | null>(null)
  // The last fetch from the endpoint, kept beside the editor: the user picks which of its models
  // join the provider's list with + / -, instead of the fetch merging everything in at once.
  const [discovered, setDiscovered] = useState<CustomModel[]>([])
  const [syncing, setSyncing] = useState(false)
  const [id] = useState(() => provider?.id ?? `custom_${crypto.randomUUID().replaceAll("-", "")}`)
  const nameInputId = `${id}-name`
  const urlInputId = `${id}-base-url`
  const keyInputId = `${id}-api-key`
  const modelsInputId = `${id}-models`
  const dirty =
    name.trim() !== provider?.name ||
    baseUrl.trim() !== provider.baseUrl ||
    apiKey.trim() !== "" ||
    JSON.stringify([...fastModels].sort()) !== JSON.stringify([...(provider?.fastModels ?? [])].sort()) ||
    modelsJson !== JSON.stringify(provider.models, null, 2)

  // Which models the editor's JSON currently lists, so the fetched list can show + or - per model.
  // A malformed JSON lists nothing: the +/- buttons then report the parse error on click.
  const listedModels = useMemo(() => {
    try {
      return new Set(parseCustomModels(modelsJson).map((model) => model.api_id))
    } catch {
      return new Set<string>()
    }
  }, [modelsJson])

  const changeModelsOpen = (open: boolean): void => {
    if (!open) {
      try {
        setPreviewModels(parseCustomModels(modelsJson))
        setModelsError(null)
      } catch (error) {
        setModelsError(describe(error))
        return
      }
    }
    setModelsOpen(open)
  }

  const syncModels = async () => {
    const url = baseUrl.trim()
    if (url === "") {
      setDiscoveryError(t("provider.syncModelsUrlRequired"))
      setModelsOpen(true)
      return
    }
    if (provider === null && apiKey.trim() === "") {
      setDiscoveryError(t("provider.syncModelsKeyRequired"))
      return
    }
    let current: CustomModel[]
    try {
      const parsed: unknown = JSON.parse(modelsJson)
      current =
        Array.isArray(parsed) && (parsed.length === 0 || (provider === null && modelsJson === NEW_PROVIDER_MODELS_JSON))
          ? []
          : parseCustomModels(modelsJson)
    } catch (error) {
      setDiscoveryError(`${t("provider.syncModelsInvalidJson")}: ${describe(error)}`)
      setModelsOpen(true)
      return
    }
    setSyncing(true)
    setDiscoveryError(null)
    setDiscoveryMessage(null)
    try {
      const found = await onDiscover({
        baseUrl: url,
        ...(apiKey.trim() === "" ? {} : { apiKey: apiKey.trim() }),
        ...(provider === null ? {} : { providerId: provider.id })
      })
      if (found.length === 0) throw new Error(t("provider.syncModelsEmpty"))
      // The fetch only reports what the endpoint offers; which of them join the list is the
      // user's call, one model at a time, through the + / - buttons below.
      setDiscovered(found)
      setModelsOpen(false)
      setModelsError(null)
      const missing = found.filter((model) => !current.some((entry) => entry.api_id === model.api_id))
      setDiscoveryMessage(
        missing.length === found.length
          ? t("provider.syncModelsFound", { count: found.length })
          : t("provider.syncModelsFoundMixed", { count: found.length, missing: missing.length })
      )
    } catch (error) {
      setDiscoveryError(`${t("provider.syncModelsFailed")}: ${describe(error)}`)
    } finally {
      setSyncing(false)
    }
  }

  /** Adds one fetched model to the list, or removes it again; the Save button persists the result. */
  const toggleDiscovered = (model: CustomModel): void => {
    let current: CustomModel[]
    try {
      current = parseCustomModels(modelsJson)
    } catch {
      setDiscoveryError(t("provider.syncModelsInvalidJson"))
      setModelsOpen(true)
      return
    }
    const listed = current.some((entry) => entry.api_id === model.api_id)
    // Adding reuses the merge rules: an already listed model keeps the fields the user filled in
    // and only gains what the endpoint reported (context window, efforts).
    const next = listed
      ? current.filter((entry) => entry.api_id !== model.api_id)
      : mergeDiscoveredModels(current, [model]).models
    setModelsJson(JSON.stringify(next, null, 2))
    setPreviewModels(next)
    setModelsError(null)
  }

  // Pointer drag, same reason the built-in table uses it: WKWebView shows an HTML5 drag image but
  // never delivers the drop. The list reorders live, so releasing just ends the gesture.
  const [dragModelId, setDragModelId] = useState<string | null>(null)
  const customListRef = useRef<HTMLDivElement>(null)
  const moveDraggedModel = (clientY: number): void => {
    if (dragModelId === null) return
    const from = previewModels.findIndex((model) => model.api_id === dragModelId)
    if (from === -1) return
    const over = [...(customListRef.current?.querySelectorAll<HTMLElement>("[data-custom-model]") ?? [])].find((row) => {
      const rect = row.getBoundingClientRect()
      return rect.height > 0 && clientY >= rect.top && clientY <= rect.bottom
    })
    const to = previewModels.findIndex((model) => model.api_id === over?.dataset.customModel)
    if (to < 0 || to === from || (previewModels[from]?.enabled === false) !== (previewModels[to]?.enabled === false)) return
    const next = [...previewModels]
    const [moved] = next.splice(from, 1)
    if (moved === undefined) return
    next.splice(to, 0, moved)
    setPreviewModels(next)
    setModelsJson(JSON.stringify(next, null, 2))
  }

  /** Edits one model in place and mirrors the change into the JSON the save button reads. */
  const editPreviewModel = (apiId: string, change: { enabled?: boolean; defaultReasoningLevel?: string }): void => {
    const next = previewModels.map((model) => {
      if (model.api_id !== apiId) return model
      if (change.enabled !== undefined) return { ...model, enabled: change.enabled }
      const level = change.defaultReasoningLevel ?? ""
      return {
        ...model,
        defaultReasoningLevel: level === "" ? undefined : level,
        defaultReasoningLevelExplicit: level !== ""
      }
    })
    setPreviewModels(next)
    setModelsJson(JSON.stringify(next, null, 2))
    setModelsError(null)
  }

  const submit = async () => {
    let models: CustomProvider["models"]
    try {
      models = parseCustomModels(modelsJson)
      // The new-provider form starts from a placeholder row so the table is not empty. Saving is
      // the moment the reader is done with it: drop it instead of shipping "My Model / model-id"
      // as a real model the picker would offer.
      if (provider === null && models.length > 1)
        models = models.filter(
          (model) => !(model.api_id === PLACEHOLDER_MODEL_ID && model.label === PLACEHOLDER_MODEL_LABEL)
        )
      setModelsError(null)
    } catch (error) {
      setModelsError(describe(error))
      setModelsOpen(true)
      return
    }
    const saved = await onSave(revision, {
      id,
      name: name.trim(),
      baseUrl: baseUrl.trim(),
      models,
      fastModels,
      ...(apiKey.trim() === "" ? {} : { apiKey: apiKey.trim() })
    })
    if (saved) onSaved(id)
  }

  return (
    <div className="@container/provider space-y-5 rounded-xl border p-5">
      <div className="flex items-center gap-3">
        <CustomProviderIcon baseUrl={provider?.baseUrl ?? null} iconUrl={provider?.icon ?? null} />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium break-words">{provider?.name || t("provider.addCustom")}</h3>
          <div className="mt-0.5 text-xs text-muted-foreground">{t("provider.customDescription")}</div>
        </div>
        {provider && <span className="shrink-0 text-xs text-muted-foreground">{t("provider.configured")}</span>}
      </div>
      <Separator />
      <section className="space-y-4" aria-labelledby={`${id}-connection`}>
        <h4 id={`${id}-connection`} className="text-sm font-medium">
          {t("provider.connectionSettings")}
        </h4>
        <Field className="gap-2">
          <FieldLabel htmlFor={nameInputId}>{t("provider.name")}</FieldLabel>
          <Input id={nameInputId} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field className="gap-2">
          <FieldLabel htmlFor={urlInputId}>{t("provider.baseUrl")}</FieldLabel>
          <Input
            id={urlInputId}
            type="url"
            placeholder="https://.../v1"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </Field>
        <Field className="gap-2">
          <FieldLabel htmlFor={keyInputId}>{t("provider.apiKey")}</FieldLabel>
          <InputGroup>
            <InputGroupInput
              id={keyInputId}
              type={showKey ? "text" : "password"}
              autoComplete="off"
              placeholder={provider ? t("provider.apiKeyKept") : t("provider.apiKeyPlaceholder")}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label={t(showKey ? "provider.hideKey" : "provider.showKey")}
                onClick={() => setShowKey((value) => !value)}
              >
                {showKey ? <EyeIcon /> : <EyeOffIcon />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </Field>
      </section>
      {/* A saved custom endpoint gets the same 额度 block as the built-in vendors: it may well be a
          metered gateway, and `unsupported` is a true answer for the ones that are not. */}
      {provider !== null && hasProviderQuota(provider.id) && (
        <ProviderUsageBlock providerId={provider.id} active={active} />
      )}
      <Separator />
      <Collapsible open={modelsOpen} onOpenChange={changeModelsOpen} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-medium">{t("provider.models")}</h4>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || syncing}
              onClick={() => void syncModels()}
            >
              {syncing ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
              {t("provider.syncModels")}
            </Button>
          </div>
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
            {t(modelsOpen ? "provider.previewModels" : "provider.editModels")}
            <ChevronDownIcon className={cn("size-4", modelsOpen && "rotate-180")} />
          </CollapsibleTrigger>
        </div>
        <p className="text-xs text-muted-foreground">{t("provider.syncModelsDescription")}</p>
        {discoveryError && (
          <p className="text-xs text-destructive" role="alert">
            {discoveryError}
          </p>
        )}
        {discoveryMessage && (
          <p className="text-xs text-muted-foreground" role="status">
            {discoveryMessage}
          </p>
        )}
        {!modelsOpen && (
          // One table for both lists: the built-in provider's rows and these share the column
          // rhythm, the card per row, the switch, the effort dropdown and the trash. A custom
          // model edits in place and writes back to the JSON, so the two surfaces cannot drift.
          <div className={cn("pb-1", MODEL_TABLE_CONTAINER)}>
            <div className="space-y-2">
              {previewModels.length > 0 && (
                <div
                  className={cn(
                    "border-b border-border/50 px-2.5 pb-2 text-[11px] font-medium text-muted-foreground",
                    MODEL_TABLE_GRID
                  )}
                >
                  <span aria-hidden="true" />
                  <span className="whitespace-nowrap">{t("provider.columnName")}</span>
                  <span className="whitespace-nowrap">{t("provider.columnEffort")}</span>
                  <span className="text-center whitespace-nowrap">{t("provider.columnFast")}</span>
                  <span className="text-center whitespace-nowrap">{t("provider.columnEnabled")}</span>
                  <span className="text-center whitespace-nowrap">{t("provider.columnDelete")}</span>
                </div>
              )}
              <div ref={customListRef} className="space-y-2">
                <ModelAvailabilityGroups models={previewModels}>
                {(model) => (
                  <div
                    key={model.api_id}
                    data-custom-model={model.api_id}
                    className={cn(
                      "rounded-xl border px-2.5 py-2",
                      MODEL_TABLE_GRID,
                      model.enabled === false && "opacity-60",
                      dragModelId === model.api_id && "opacity-70 ring-2 ring-primary/40"
                    )}
                  >
                    <span
                      role="button"
                      tabIndex={-1}
                      aria-label={t("provider.dragModel")}
                      title={t("provider.dragModel")}
                      className="cursor-grab touch-none justify-self-center text-muted-foreground opacity-60 transition-opacity select-none hover:opacity-100 active:cursor-grabbing"
                      onPointerDown={(event) => {
                        event.preventDefault()
                        event.currentTarget.setPointerCapture(event.pointerId)
                        setDragModelId(model.api_id)
                      }}
                      onPointerMove={(event) => {
                        if (dragModelId === null) return
                        moveDraggedModel(event.clientY)
                      }}
                      onPointerUp={(event) => {
                        event.currentTarget.releasePointerCapture(event.pointerId)
                        setDragModelId(null)
                      }}
                      onPointerCancel={() => setDragModelId(null)}
                    >
                      <GripVerticalIcon className="size-3.5" aria-hidden="true" />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="min-w-0 truncate text-sm leading-4" title={model.label}>{model.label}</span>
                      <span className="sr-only">{model.api_id}</span>
                    </span>
                    <>
                      <div className="min-w-0">
                        <Select
                          value={model.defaultReasoningLevel ?? ""}
                          onValueChange={(value: string | null) =>
                            editPreviewModel(model.api_id, { defaultReasoningLevel: value ?? "" })
                          }
                        >
                          <SelectTrigger
                            className="h-8 w-full min-w-0 text-xs"
                            aria-label={t("provider.modelDefaultEffort")}
                            title={t("provider.modelDefaultEffortHint")}
                            disabled={(model.reasoningLevels ?? []).length === 0}
                          >
                            <SelectValue placeholder={t("provider.modelEffortAuto")} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="">{t("provider.modelEffortAuto")}</SelectItem>
                            {(model.reasoningLevels ?? []).map((level) => (
                              <SelectItem key={level} value={level}>
                                {level}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className={cn(
                          "justify-self-center",
                          fastModels.includes(model.api_id) ? "text-emerald-500" : "text-muted-foreground"
                        )}
                        aria-label={t("provider.modelFastMode")}
                        aria-pressed={fastModels.includes(model.api_id)}
                        title={t("provider.modelFastModeHint")}
                        onClick={() =>
                          setFastModels((current) => {
                            const next = current.includes(model.api_id)
                              ? current.filter((item) => item !== model.api_id)
                              : [...current, model.api_id]
                            setModelFastMode(gatewayModelId(id, model.api_id), next.includes(model.api_id))
                            return next
                          })
                        }
                      >
                        <Zap
                          className="size-4"
                          fill={fastModels.includes(model.api_id) ? "currentColor" : "none"}
                          aria-hidden="true"
                        />
                      </Button>
                      <div className="justify-self-center">
                        <Switch
                          aria-label={t("provider.modelEnabled")}
                          title={t("provider.modelEnabled")}
                          checked={model.enabled !== false}
                          onCheckedChange={(next) => editPreviewModel(model.api_id, { enabled: next })}
                        />
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="shrink-0 justify-self-center text-muted-foreground transition-colors hover:text-destructive"
                        aria-label={t("provider.removeModelFromList")}
                        title={t("provider.removeModelFromList")}
                        disabled={busy || syncing}
                        onClick={() => toggleDiscovered(model)}
                      >
                        <Trash2Icon className="size-4" />
                      </Button>
                    </>
                  </div>
                )}
                </ModelAvailabilityGroups>
              </div>
            </div>
          </div>
        )}
        {/* The fetched models sit right under the saved list, grouped by vendor family and
            collapsed to a name each: + adds one to the list above, - removes it. */}
        {discovered.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h5 className="text-xs font-medium">{t("provider.discoveredModels")}</h5>
              <span className="text-xs text-muted-foreground">{t("provider.discoveredModelsHint")}</span>
            </div>
            <div className="space-y-2">
              {modelFamilies(discovered).map(([family, models]) => (
                <Collapsible key={family} className="group rounded-lg border bg-muted/40">
                  <div className="flex items-center justify-between px-3 py-2">
                    <CollapsibleTrigger
                      render={<button type="button" className="flex items-center gap-1.5 text-xs font-medium" />}
                    >
                      <ChevronDownIcon className="size-3.5 transition-transform group-aria-expanded:rotate-180" />
                      {family}
                      <span className="text-muted-foreground">{models.length}</span>
                    </CollapsibleTrigger>
                  </div>
                  <CollapsibleContent>
                    <ul className="divide-y border-t px-3">
                      {models.map((model) => {
                        const listed = listedModels.has(model.api_id)
                        return (
                          <li
                            key={model.api_id}
                            className={cn(
                              "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm",
                              listed && "bg-emerald-500/10"
                            )}
                          >
                            <span className="min-w-0 break-all">{model.label}</span>
                            <Button
                              variant="outline"
                              size="icon-sm"
                              aria-label={listed ? t("provider.removeModelFromList") : t("provider.addModelToList")}
                              title={listed ? t("provider.removeModelFromList") : t("provider.addModelToList")}
                              aria-pressed={listed}
                              disabled={busy || syncing}
                              onClick={() => toggleDiscovered(model)}
                            >
                              {listed ? <MinusIcon className="size-4" /> : <PlusIcon className="size-4" />}
                            </Button>
                          </li>
                        )
                      })}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              ))}
            </div>
          </div>
        )}
        <CollapsibleContent>
          <Field className="gap-2" data-invalid={modelsError !== null}>
            <FieldLabel htmlFor={modelsInputId}>{t("provider.modelsJson")}</FieldLabel>
            <Textarea
              id={modelsInputId}
              aria-invalid={modelsError !== null}
              aria-describedby={`${modelsInputId}-description`}
              spellCheck={false}
              className="min-h-44 font-mono text-xs"
              value={modelsJson}
              onChange={(event) => {
                setModelsJson(event.target.value)
                setModelsError(null)
                setDiscoveryError(null)
                setDiscoveryMessage(null)
              }}
            />
            <FieldDescription
              id={`${modelsInputId}-description`}
              className={cn("text-xs", modelsError && "text-destructive")}
              role={modelsError ? "alert" : undefined}
            >
              {modelsError ?? t("provider.modelsJsonDescription")}
            </FieldDescription>
          </Field>
        </CollapsibleContent>
      </Collapsible>
      <ProviderActions
        busy={busy || syncing}
        canTest={!dirty}
        onTest={provider ? onTest : undefined}
        onRemove={provider ? onRemove : undefined}
        result={!dirty ? testResult : undefined}
      >
        <Button
          size="sm"
          disabled={
            busy ||
            syncing ||
            !dirty ||
            name.trim() === "" ||
            baseUrl.trim() === "" ||
            (!provider && apiKey.trim() === "")
          }
          onClick={() => void submit()}
        >
          {(busy || syncing) && <Spinner data-icon="inline-start" />}
          {t("provider.saveButton")}
        </Button>
      </ProviderActions>
    </div>
  )
}
