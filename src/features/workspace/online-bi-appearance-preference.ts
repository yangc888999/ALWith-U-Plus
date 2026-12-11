import { useCallback, useEffect, useState, useSyncExternalStore } from "react"

import { reportBackgroundError } from "@/lib/background-errors"
import { settingsStore, updateSettings } from "@/lib/settings-store"

/**
 * Whether the host applies its light/dark palette and surface corrections to the embedded BI.
 *
 * The BI is a third-party Streamlit app with generated emotion classes. Dark-mode injection is a
 * useful default, but it is also the part most likely to break when that app changes. Keeping the
 * switch here lets a reader fall back to BI's own palette without losing tabs or cookies.
 */
const KEY = "workspace.onlineBiAdaptiveTheme"

const subscribe = (notify: () => void) => settingsStore.subscribe(notify)
const read = () => settingsStore.get<boolean>(KEY) ?? true

function setAdaptiveThemePreference(enabled: boolean): Promise<void> {
  if (enabled === read()) return Promise.resolve()
  return updateSettings({ [KEY]: enabled })
}

export function useOnlineBiAdaptiveThemePreference(): [boolean, (enabled: boolean) => void] {
  const stored = useSyncExternalStore(subscribe, read)
  const [enabled, setEnabled] = useState(stored)
  useEffect(() => setEnabled(stored), [stored])
  const update = useCallback((next: boolean): void => {
    setEnabled(next)
    void setAdaptiveThemePreference(next).catch((error: unknown) =>
      reportBackgroundError("online-bi-adaptive-theme", error)
    )
  }, [])
  return [enabled, update]
}
