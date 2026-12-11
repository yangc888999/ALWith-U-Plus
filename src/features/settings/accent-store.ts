// Settings accent (强调色): a restrained-but-lively brand colour that drives every highlight
// on the settings pages — the page glyph, card headers, notes. The rest of the app stays
// neutral, so this is purely a settings-window flourish (front-end only, no functional impact).
import { useEffect } from "react"
import { create } from "zustand"
import { persist } from "zustand/middleware"

export type AccentId = "yup-red" | "emerald" | "coral" | "peach" | "sky"

export interface AccentPreset {
  id: AccentId
  /** i18n key for the human label (柠檬绿 / 少女粉 / …). */
  labelKey: string
  /** Representative light-theme colour, used for the picker swatch dot. */
  swatch: string
  /** Explicit foreground for the dot's check/icon; derived once, never measured at runtime. */
  ink: string
}

// Appearance and accent are separate choices: the three light/dark/system cards pick contrast,
// these five pick the brand colour that every primary button, focus ring and selection uses.
export const ACCENT_PRESETS: AccentPreset[] = [
  { id: "yup-red", labelKey: "settings.accent.yupRed", swatch: "oklch(0.64 0.2 29)", ink: "#ffffff" },
  { id: "emerald", labelKey: "settings.accent.emerald", swatch: "#00c29a", ink: "#061e19" },
  { id: "coral", labelKey: "settings.accent.coral", swatch: "oklch(0.7 0.17 40)", ink: "#2a1206" },
  { id: "peach", labelKey: "settings.accent.peach", swatch: "oklch(0.79 0.12 22)", ink: "#2a1206" },
  { id: "sky", labelKey: "settings.accent.skyBlue", swatch: "oklch(0.7 0.13 235)", ink: "#06182a" }
]

const DEFAULT_ACCENT: AccentId = "yup-red"

/** A stored accent from an older build may have been removed from the picker. */
export function normalizeAccentId(value: string | null | undefined): AccentId {
  return value !== null && value !== undefined && ACCENT_PRESETS.some((preset) => preset.id === value)
    ? (value as AccentId)
    : DEFAULT_ACCENT
}

type AccentState = {
  accent: AccentId
  /** 当前配色是「跟着纯色 + 明暗自动挑的」，还是用户自己点的。 */
  autoPair: boolean
  setAccent: (accent: AccentId, options?: { auto?: boolean }) => void
}

export const useAccentStore = create<AccentState>()(
  persist(
    (set) => ({
      accent: DEFAULT_ACCENT,
      autoPair: false,
      setAccent: (accent, options) => set({ accent, autoPair: options?.auto === true })
    }),
    { name: "alwith-settings-accent" }
  )
)

// Settings and the main window are separate Tauri webviews that share one origin, so the
// persisted choice lands in the same localStorage. zustand's persist does not echo writes
// across windows, so we listen for the storage event and re-read, keeping every window on
// the same accent without a reload.
//
// ⚠️ 只有「真的不一样」才采纳。persist 在每次 setState 后都会再写一次 localStorage，而那次写入
// 又会在**另一个窗口**触发 storage 事件——如果两个窗口各持一个不同的值，就会互相采纳、互相回写，
// 无限来回：现场表现是强调色在「柠檬绿 ⇄ 少女粉」之间一直切，整个窗口的色调跟着一起闪。
// 采纳前先比对当前值，值和本地一致就到此为止，回写链自己断开。
export function adoptRemoteAccent(raw: string | null): void {
  if (raw === null) return
  try {
    const parsed = JSON.parse(raw) as { state?: { accent?: AccentId } }
    // An empty or partial persist payload is not a preference. Normalizing `undefined` to the
    // default here would make a stray storage event silently reset a deliberate accent.
    if (parsed.state?.accent === undefined || parsed.state?.accent === null) return
    const next = normalizeAccentId(parsed.state?.accent)
    if (useAccentStore.getState().accent === next) return
    useAccentStore.setState({ accent: next })
  } catch {
    // Ignore malformed payloads; the next write will correct them.
  }
}

if (typeof window !== "undefined" && "addEventListener" in window) {
  window.addEventListener("storage", (event) => {
    if (event.key !== "alwith-settings-accent") return
    adoptRemoteAccent(event.newValue)
  })
}

/**
 * Mirrors the selected accent onto <html data-accent> so the global token rules in index.css
 * re-theme the whole window. Call once per window (main + settings).
 */
export function useAccentDataAttribute(): void {
  const stored = useAccentStore((state) => state.accent)
  const accent = normalizeAccentId(stored)
  useEffect(() => {
    if (accent !== stored) useAccentStore.setState({ accent })
    document.documentElement.setAttribute("data-accent", accent)
  }, [accent, stored])
}
