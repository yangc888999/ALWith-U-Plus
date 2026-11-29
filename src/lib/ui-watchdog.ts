import { toast } from "sonner"

import { commands } from "@/bindings"
import i18n from "@/lib/i18n"

/**
 * Main-thread heartbeat. A timer that fires much later than requested is the only in-page evidence
 * that the renderer was blocked while the native side kept running. Record it so the next freeze
 * has a timestamp and a duration, and tell the reader once the UI is usable again.
 */
export function installUiWatchdog(): () => void {
  let last = performance.now()
  let lastNotice = 0
  const timer = window.setInterval(() => {
    const now = performance.now()
    const drift = now - last - 1_000
    last = now
    if (drift < 5_000) return
    const line = `[ui-watchdog] main thread blocked for ${Math.round(drift)}ms`
    console.warn(line)
    void commands.appendDiagnostic({ line }).catch(() => undefined)
    if (now - lastNotice < 30_000) return
    lastNotice = now
    toast.info(i18n.t("app.interfaceRecovered"))
  }, 1_000)
  return () => window.clearInterval(timer)
}
