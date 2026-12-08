import { Slider } from "@base-ui/react/slider"
import { CheckIcon, MonitorIcon } from "lucide-react"
import { useEffect, useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { useStore } from "zustand"

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/alwith-ui/select"
import { type Theme, useTheme } from "@/components/theme-provider"
import {
  NAVIGATION_INSTRUMENT_GROUPS,
  NAVIGATION_SOUND_MODES,
  type NavigationInstrument,
  navigationInstrumentLabel
} from "@/features/chat/codex/navigation-instruments"
import {
  navigationSoundStore,
  setNavigationInstrument,
  setNavigationSoundMode
} from "@/features/chat/codex/navigation-sound-store"
import { chatLayoutDefaults, saveChatLayout, useChatLayout } from "@/features/workspace/chat-layout"
import {
  type LayoutShare,
  saveLayoutShare,
  saveVisibleLayoutShare,
  saveWorkspaceLayout,
  visibleSharePercents,
  workspaceLayoutDefaults
} from "@/features/workspace/layout-preferences"
import { usePreviewVisiblePreference } from "@/features/workspace/preview-visible-preference"
import { useTreeVisiblePreference } from "@/features/workspace/tree-visible-preference"
import { useWorkspaceLayout } from "@/features/workspace/use-workspace-layout"
import {
  getConversationDetail,
  getQueueSendMode,
  setConversationDetail,
  setQueueSendMode,
  subscribeChatDisplayPreferences
} from "@/lib/chat-display-preferences"
import {
  applyFontSizes,
  FONT_SIZE_DEFAULTS,
  FONT_SIZE_OPTIONS,
  type FontSizes,
  resolveFontSizes
} from "@/lib/font-size"
import { loadPreferences, savePreference } from "@/lib/preferences"
import { applyUiFont, DEFAULT_UI_FONT, isUiFont, UI_FONT_OPTIONS, type UiFont } from "@/lib/ui-font"
import { cn } from "@/lib/utils"
import { setZoomLevel, ZOOM_LEVELS, zoomStore } from "@/lib/zoom"

import { ACCENT_PRESETS, type AccentId, useAccentStore } from "../accent-store"
import { PreviewVisibleRow } from "./preview-visible-row"
import { SettingRow, SettingsCard } from "./shared"
import { SidebarVisibleRow } from "./sidebar-visible-row"
import { TreeVisibleRow } from "./tree-visible-row"

/**
 * One row of the layout share table: column name on the left, its width share on the right.
 * Shares are whole percentages of the window; editing one redistributes the rest so the four
 * always total 100 (same store the divider drags write).
 */
function LayoutShareRow({
  name,
  desc,
  value,
  onCommit
}: {
  name: string
  /** Optional one-line hint; the table stays one line per row when omitted. */
  desc?: string
  value: number
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const read = (next: number | readonly number[]): number =>
    Array.isArray(next) ? Number(next[0] ?? value) : Number(next)
  return (
    <div className="flex items-center gap-3 px-4 py-2">
      <div className="w-16 shrink-0">
        <p className="text-[13px] leading-5">{name}</p>
        {desc !== undefined && desc !== "" && <p className="truncate text-[11px] text-muted-foreground">{desc}</p>}
      </div>
      <Slider.Root
        value={[draft]}
        min={0}
        max={100}
        step={1}
        onValueChange={(next) => setDraft(Math.round(read(next)))}
        onValueCommitted={(next) => onCommit(Math.min(100, Math.max(0, Math.round(read(next)))))}
        className="min-w-0 flex-1"
      >
        <Slider.Control className="relative flex h-5 w-full items-center">
          <Slider.Track
            className="layout-share-track relative h-1 w-full overflow-hidden rounded-full"
          >
            <span
              className="layout-share-fill absolute inset-y-0 left-0 rounded-full"
              style={{ width: `${draft}%` }}
              aria-hidden="true"
            />
          </Slider.Track>
          <Slider.Thumb
            aria-label={name}
            className="size-3.5 rounded-full border border-border bg-background shadow-sm transition-shadow outline-none hover:shadow focus-visible:ring-2 focus-visible:ring-ring"
          />
        </Slider.Control>
      </Slider.Root>
      <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{draft}%</span>
    </div>
  )
}

type AppearancePreview = "light" | "dark" | "split"

function ThemePreview({ preview }: { preview: AppearancePreview }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative block aspect-[4/3] w-full overflow-hidden rounded-lg border",
        preview === "dark" ? "border-white/10 bg-[#2b2b2b]" : "border-black/10 bg-[#f4f4f4]"
      )}
    >
      {preview === "split" ? (
        <>
          <span className="absolute inset-y-0 right-0 w-1/2 bg-[#2b2b2b]" />
          <MonitorIcon className="absolute left-1/2 top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 text-muted-foreground" />
        </>
      ) : (
        <>
          <span
            className={cn(
              "absolute left-2 top-2 h-1.5 w-8 rounded-full",
              preview === "dark" ? "bg-white/25" : "bg-black/10"
            )}
          />
          <span
            className={cn(
              "absolute left-2 top-5 h-7 w-9 rounded-md",
              preview === "dark" ? "bg-white/10" : "bg-black/5"
            )}
          />
          <span
            className={cn(
              "absolute left-[3.25rem] right-2 top-5 h-1.5 rounded-full",
              preview === "dark" ? "bg-white/20" : "bg-black/10"
            )}
          />
          <span
            className={cn(
              "absolute left-[3.25rem] right-2 top-8 h-1.5 rounded-full",
              preview === "dark" ? "bg-white/10" : "bg-black/5"
            )}
          />
        </>
      )}
    </span>
  )
}

/** Appearance is contrast only; the brand colour is a separate choice below. */
export function AppearanceThemePicker({
  theme,
  onSelect
}: {
  theme: Theme
  onSelect: (theme: Theme) => void
}) {
  const { t } = useTranslation()
  const presets: Array<{ id: Theme; label: string; preview: AppearancePreview }> = [
    { id: "light", label: t("settings.themeLight"), preview: "light" },
    { id: "dark", label: t("settings.themeDark"), preview: "dark" },
    { id: "system", label: t("settings.themeSystem"), preview: "split" }
  ]
  return (
    <div role="group" aria-label={t("settings.theme")}>
      <p className="mb-2 text-xs font-medium text-foreground">{t("settings.theme")}</p>
      <div className="grid grid-cols-3 gap-3">
        {presets.map((preset) => {
          const active = theme === preset.id
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(preset.id)}
              className={cn(
                "group flex min-w-0 flex-col gap-2 rounded-xl border p-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "border-[var(--settings-accent)] bg-muted text-foreground shadow-sm"
                  : "border-transparent text-foreground/80 hover:border-border hover:bg-muted/55 hover:text-foreground"
              )}
            >
              <span className="relative block w-full">
                <ThemePreview preview={preset.preview} />
                {active && (
                  <span className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-[var(--settings-accent)] text-[var(--settings-accent-ink)] shadow-sm">
                    <CheckIcon className="size-3.5" strokeWidth={3} aria-hidden="true" />
                  </span>
                )}
              </span>
              <span className="truncate text-center">{preset.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** The accent drives the app's primary buttons, focus ring and selected states. */
export function AccentPicker({
  accent,
  onSelect
}: {
  accent: AccentId
  onSelect: (accent: AccentId) => void
}) {
  const { t } = useTranslation()
  return (
    <div role="group" aria-label={t("settings.accentTitle")}>
      <p className="mb-2 text-xs font-medium text-foreground">{t("settings.accentTitle")}</p>
      <div className="grid grid-cols-5 gap-2">
        {ACCENT_PRESETS.map((preset) => {
          const active = accent === preset.id
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(preset.id)}
              className={cn(
                "flex min-w-0 flex-col items-center gap-1.5 rounded-xl border px-1.5 py-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "border-[var(--settings-accent)] bg-muted text-foreground shadow-sm"
                  : "border-transparent text-foreground/80 hover:border-border hover:bg-muted/55 hover:text-foreground"
              )}
            >
              <span
                className="grid size-7 place-items-center rounded-full ring-1 ring-black/10 dark:ring-white/15"
                style={{ background: preset.swatch }}
              >
                {active && <CheckIcon className="size-4" strokeWidth={3} style={{ color: preset.ink }} aria-hidden="true" />}
              </span>
              <span className="w-full truncate text-center">{t(preset.labelKey)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** One coloured band of the layout-share bar. Colour comes from the --layout-seg-* tokens
 *  (defined per light/dark in index.css), so the bar and its legend always agree and dark
 *  mode keeps a fixed lightness ladder that stays clear of the muted track. */
function LayoutSegment({ pct, seg }: { pct: number; seg: "navigation" | "chat" | "preview" | "tree" }) {
  return <span style={{ width: `${pct}%`, background: `var(--layout-seg-${seg})` }} />
}

function LayoutLegend({ seg, label }: { seg: "navigation" | "chat" | "preview" | "tree"; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 justify-self-start pe-2 text-[11px] leading-4 whitespace-nowrap text-muted-foreground">
      <span className="size-2.5 rounded-[3px]" style={{ background: `var(--layout-seg-${seg})` }} />
      {label}
    </span>
  )
}

export function AppearanceSection() {
  const { t } = useTranslation()
  const layout = useWorkspaceLayout()
  const [uiFont, setUiFont] = useState<UiFont>(DEFAULT_UI_FONT)
  const [fontSizes, setFontSizes] = useState<FontSizes>({
    ...FONT_SIZE_DEFAULTS
  })
  useEffect(() => {
    let active = true
    void loadPreferences().then((preferences) => {
      if (active) {
        setUiFont(preferences.uiFont)
        // Older preference snapshots (and tests that only supply the fields a section needs) may
        // not carry the new object; resolve it to the recommended defaults instead of undefined.
        setFontSizes(resolveFontSizes(preferences.fontSizes))
      }
    })
    return () => {
      active = false
    }
  }, [])
  const changeFontSize = (key: keyof FontSizes, size: number): void => {
    const next = { ...fontSizes, [key]: size }
    setFontSizes(next)
    applyFontSizes(next)
    void savePreference("fontSizes", next).catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error))
    )
  }
  // Each column answers to its own visibility toggle; there is no master four-columns switch.
  const [treeVisible] = useTreeVisiblePreference()
  const [previewVisible] = usePreviewVisiblePreference()
  const previewShown = previewVisible
  const treeShown = treeVisible
  // The preview diagram only draws the columns that are actually on, and rescales them so the
  // visible set still fills the bar — turning a column off visibly shrinks the preview.
  const columnDefs: Array<{ key: LayoutShare; label: string; shown: boolean }> = [
    { key: "navigation", label: t("settings.layoutNavigation"), shown: true },
    { key: "chat", label: t("settings.layoutChat"), shown: true },
    {
      key: "preview",
      label: t("settings.layoutPreview"),
      shown: previewShown
    },
    { key: "tree", label: t("settings.layoutTree"), shown: treeShown }
  ]
  const shownColumns = columnDefs.filter((column) => column.shown)
  const shownKeys = shownColumns.map((column) => column.key)
  // Closed columns take no room on screen, so they take no slice of the displayed budget either:
  // the on-screen columns are rescaled to a full 100 and the sliders below read the same numbers
  // as the bar above them. A slider edit is then interpreted inside that visible budget (see
  // `withVisibleShare`), and the hidden columns keep their saved shares for when they come back.
  const percents = visibleSharePercents(layout, shownKeys)
  const commitShare = (key: LayoutShare, value: number): void => {
    if (shownKeys.length === 4) saveLayoutShare(key, value)
    else saveVisibleLayoutShare(key, value, shownKeys)
  }
  const visibleSegments = shownColumns.map((column) => ({
    key: column.key,
    label: column.label,
    pct: percents[column.key]
  }))
  const chatLayout = useChatLayout()
  const chatPercents = {
    navigation: Math.round(chatLayout.navigationRatio * 100),
    chat: Math.round(chatLayout.chatRatio * 100)
  }
  const queueMode = useSyncExternalStore(subscribeChatDisplayPreferences, getQueueSendMode, getQueueSendMode)
  const detail = useSyncExternalStore(subscribeChatDisplayPreferences, getConversationDetail, getConversationDetail)
  const { theme, setTheme } = useTheme()
  const zoom = useStore(zoomStore, (state) => state.level)
  const accent = useAccentStore((state) => state.accent)
  const setAccent = useAccentStore((state) => state.setAccent)
  const navigationInstrument = useStore(navigationSoundStore, (state) => state.instrument)
  const navigationSoundMode = useStore(navigationSoundStore, (state) => state.soundMode)
  const navigationInstrumentGroup = NAVIGATION_INSTRUMENT_GROUPS.find((group) =>
    (group.instruments as readonly NavigationInstrument[]).includes(navigationInstrument)
  ) as (typeof NAVIGATION_INSTRUMENT_GROUPS)[number]
  return (
    <>
      {/* Contrast and brand colour are independent choices: the theme cards never change the
          accent, and picking an accent never flips light/dark. */}
      <SettingsCard title={t("settings.appearanceCard")}>
        <div className="px-4 pb-3">
          <div className="space-y-4">
            <AppearanceThemePicker theme={theme} onSelect={setTheme} />
            <AccentPicker accent={accent} onSelect={setAccent} />
          </div>
          <p className="mt-3 text-xs leading-5 text-muted-foreground">{t("settings.themePresetDesc")}</p>
        </div>
        <SettingRow compact title={t("settings.uiFont")} desc={t("settings.uiFontDesc")}>
          <Select
            value={uiFont}
            onValueChange={(value) => {
              if (value === null || !isUiFont(value)) return
              setUiFont(value)
              applyUiFont(value)
              void savePreference("uiFont", value).catch((error: unknown) =>
                toast.error(error instanceof Error ? error.message : String(error))
              )
            }}
            items={UI_FONT_OPTIONS.map((option) => ({
              label: t(option.labelKey),
              value: option.id
            }))}
          >
            <SelectTrigger className="w-[170px]" aria-label={t("settings.uiFont")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {UI_FONT_OPTIONS.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {t(option.labelKey)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow compact title={t("zoom.label")} desc={t("settings.zoomDesc")}>
          <Select
            value={String(zoom)}
            onValueChange={(value) => {
              if (value === null) throw new Error("Zoom level cannot be empty")
              void setZoomLevel(Number(value)).catch((error: unknown) =>
                toast.error(error instanceof Error ? error.message : String(error))
              )
            }}
          >
            <SelectTrigger className="w-[170px]" aria-label={t("zoom.label")}>
              <SelectValue>{Math.round(zoom * 100)}%</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {ZOOM_LEVELS.map((level) => (
                  <SelectItem key={level} value={String(level)}>
                    {Math.round(level * 100)}%
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingRow>
      </SettingsCard>

      <SettingsCard title={t("settings.fontSizes")} desc={t("settings.fontSizesDesc")}>
        {(
          [
            ["chat", "settings.fontSizeChat"],
            ["composer", "settings.fontSizeComposer"],
            ["sidebar", "settings.fontSizeSidebar"],
            ["settings", "settings.fontSizeSettings"]
          ] as const
        ).map(([key, label]) => (
          <SettingRow key={key} compact title={t(label)}>
            <Select
              value={String(fontSizes[key])}
              onValueChange={(value) => {
                if (value !== null) changeFontSize(key, Number(value))
              }}
              items={FONT_SIZE_OPTIONS.map((size) => ({
                value: String(size),
                label:
                  size === FONT_SIZE_DEFAULTS[key] ? `${size}px · ${t("settings.fontSizeRecommended")}` : `${size}px`
              }))}
            >
              <SelectTrigger className="w-[150px]" aria-label={t(label)}>
                <SelectValue>{`${fontSizes[key]}px`}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {FONT_SIZE_OPTIONS.map((size) => (
                    <SelectItem key={size} value={String(size)}>
                      {size}px
                      {size === FONT_SIZE_DEFAULTS[key] ? ` · ${t("settings.fontSizeRecommended")}` : ""}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingRow>
        ))}
      </SettingsCard>

      <SettingsCard
        title={t("settings.layoutSection")}
        desc={t("settings.layoutSectionDesc")}
        action={
          <button
            type="button"
            className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => saveWorkspaceLayout(workspaceLayoutDefaults)}
          >
            {t("settings.resetLayout")}
          </button>
        }
      >
        {/* Per-column visibility — each toggle owns its column. */}
        <SidebarVisibleRow compact />
        <PreviewVisibleRow compact />
        <TreeVisibleRow compact />
        {/* The chat column can never be closed, so it is a locked row rather than a switch. */}
        <SettingRow compact title={t("settings.chatColumnLocked")} desc={t("settings.chatColumnLockedDesc")}>
          <span className="text-xs text-muted-foreground">{t("settings.alwaysOn")}</span>
        </SettingRow>

        {/* Live preview of the resulting layout — only the on columns are drawn, rescaled to fill. */}
        <div className="px-4 pt-3 pb-2">
          <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            {visibleSegments.map((segment) => (
              <LayoutSegment key={segment.key} pct={segment.pct} seg={segment.key} />
            ))}
          </div>
          <div
            className="mt-2 grid"
            style={{
              gridTemplateColumns: visibleSegments.map((segment) => `${segment.pct}fr`).join(" ")
            }}
          >
            {visibleSegments.map((segment) => (
              <LayoutLegend key={segment.key} seg={segment.key} label={segment.label} />
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-4 text-muted-foreground">{t("settings.layoutShareCaption")}</p>
        </div>

        {/* Width sliders for the columns that are actually on. */}
        <LayoutShareRow
          name={t("settings.layoutNavigation")}
          value={percents.navigation}
          onCommit={(value) => commitShare("navigation", value)}
        />
        <LayoutShareRow
          name={t("settings.layoutChat")}
          value={percents.chat}
          onCommit={(value) => commitShare("chat", value)}
        />
        {previewShown && (
          <LayoutShareRow
            name={t("settings.layoutPreview")}
            value={percents.preview}
            onCommit={(value) => commitShare("preview", value)}
          />
        )}
        {/* 文件栏放最后（用户要求），与预览栏相邻便于对照。 */}
        {treeShown && (
          <LayoutShareRow
            name={t("settings.layoutTree")}
            value={percents.tree}
            onCommit={(value) => commitShare("tree", value)}
          />
        )}
        <p className="px-4 pt-1 pb-2 text-[11.5px] leading-[18px] text-muted-foreground">
          {t("settings.layoutShareNote")}
        </p>
      </SettingsCard>

      <SettingsCard
        title={t("settings.chatLayoutSection")}
        desc={t("settings.chatLayoutSectionDesc")}
        action={
          <button
            type="button"
            className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => saveChatLayout(chatLayoutDefaults)}
          >
            {t("settings.resetLayout")}
          </button>
        }
      >
        <div className="px-4 pb-2">
          <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <LayoutSegment pct={chatPercents.navigation} seg="navigation" />
            <LayoutSegment pct={chatPercents.chat} seg="chat" />
          </div>
          <div
            className="mt-2 grid"
            style={{
              gridTemplateColumns: `${chatPercents.navigation}fr ${chatPercents.chat}fr`
            }}
          >
            <LayoutLegend seg="navigation" label={t("settings.layoutNavigation")} />
            <LayoutLegend seg="chat" label={t("settings.layoutChat")} />
          </div>
        </div>
        <LayoutShareRow
          name={t("settings.layoutNavigation")}
          value={chatPercents.navigation}
          onCommit={(value) => saveChatLayout({ navigationRatio: value / 100 })}
        />
        <LayoutShareRow
          name={t("settings.layoutChat")}
          value={chatPercents.chat}
          onCommit={(value) => saveChatLayout({ chatRatio: value / 100 })}
        />
        <p className="px-4 pt-1 pb-2 text-[11.5px] leading-[18px] text-muted-foreground">
          {t("settings.chatLayoutShareNote")}
        </p>
      </SettingsCard>

      <SettingsCard title={t("settings.soundSection")}>
        <SettingRow compact title={t("settings.navigationSoundMode")} desc={t("settings.soundModeDesc")}>
          <Select
            value={navigationSoundMode}
            onValueChange={(value) => {
              if (value === null) throw new Error("导航旋律不能为空")
              void setNavigationSoundMode(value)
            }}
          >
            <SelectTrigger className="w-[170px]" aria-label={t("settings.navigationSoundMode")}>
              <SelectValue>{t(`settings.navigationSoundModes.${navigationSoundMode}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {NAVIGATION_SOUND_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {t(`settings.navigationSoundModes.${mode}`)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow compact title={t("settings.navigationInstrument")} desc={t("settings.instrumentDesc")}>
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <label className="flex min-w-0 max-w-full flex-col gap-1">
              <span className="text-[11px] leading-4 text-muted-foreground">{t("settings.instrumentGroup")}</span>
              <Select
                value={navigationInstrumentGroup.id}
                onValueChange={(value) => {
                  if (value === null) throw new Error("音色类别不能为空")
                  const group = NAVIGATION_INSTRUMENT_GROUPS.find(
                    (candidate) => candidate.id === value
                  ) as (typeof NAVIGATION_INSTRUMENT_GROUPS)[number]
                  void setNavigationInstrument(group.instruments[0])
                }}
              >
                <SelectTrigger
                  className="w-[168px] max-w-full"
                  aria-label={t(`settings.navigationInstrumentGroups.${navigationInstrumentGroup.id}`)}
                >
                  <SelectValue>{t(`settings.navigationInstrumentGroups.${navigationInstrumentGroup.id}`)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {NAVIGATION_INSTRUMENT_GROUPS.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {t(`settings.navigationInstrumentGroups.${group.id}`)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>
            <label className="flex min-w-0 max-w-full flex-col gap-1">
              <span className="text-[11px] leading-4 text-muted-foreground">{t("settings.instrumentVoice")}</span>
              <Select
                value={navigationInstrument}
                onValueChange={(value) => {
                  if (value === null) throw new Error("导航音色不能为空")
                  void setNavigationInstrument(value)
                }}
              >
                <SelectTrigger className="w-[168px] max-w-full" aria-label={t("settings.navigationInstrument")}>
                  <SelectValue>{navigationInstrumentLabel(navigationInstrument)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {navigationInstrumentGroup.instruments.map((instrument) => (
                      <SelectItem key={instrument} value={instrument}>
                        {navigationInstrumentLabel(instrument)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>
          </div>
        </SettingRow>
      </SettingsCard>

      <SettingsCard title={t("settings.chatDisplaySection")} desc={t("settings.chatDisplayDesc")}>
        <SettingRow compact title={t("settings.queueSendMode")} desc={t("settings.queueSendModeDesc")}>
          <Select
            value={queueMode}
            onValueChange={(value) => {
              if (value === "queued" || value === "immediate") setQueueSendMode(value)
            }}
            items={[
              { label: t("settings.queueSendImmediate"), value: "immediate" },
              { label: t("settings.queueSendQueued"), value: "queued" }
            ]}
          >
            <SelectTrigger className="w-[170px]" aria-label={t("settings.queueSendMode")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="immediate">{t("settings.queueSendImmediate")}</SelectItem>
                <SelectItem value="queued">{t("settings.queueSendQueued")}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow compact title={t("settings.conversationDetail")} desc={t("settings.conversationDetailDesc")}>
          <Select
            value={detail}
            onValueChange={(value) => {
              if (value === "compact" || value === "full") setConversationDetail(value)
            }}
            items={[
              {
                label: t("settings.conversationDetailCompact"),
                value: "compact"
              },
              { label: t("settings.conversationDetailFull"), value: "full" }
            ]}
          >
            <SelectTrigger className="w-[170px]" aria-label={t("settings.conversationDetail")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="compact">{t("settings.conversationDetailCompact")}</SelectItem>
                <SelectItem value="full">{t("settings.conversationDetailFull")}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingRow>
      </SettingsCard>
    </>
  )
}
