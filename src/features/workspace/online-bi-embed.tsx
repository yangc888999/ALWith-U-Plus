import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"

import { useDisplayProfile } from "@/features/profile/use-display-profile"

import { useOnlineBiAdaptiveThemePreference } from "./online-bi-appearance-preference"

// Tauri commands are asynchronous. Without one shared queue, a mount that was already sent can
// finish after React unmounts this component and after cleanup sent `close`, resurrecting the old
// child WebView on whichever monitor happened to win the geometry race. Serialising mount/navigate/
// close makes "leave preview" a hard ordering guarantee: every close is after the last mount.
let nativeViewOps: Promise<unknown> = Promise.resolve()
function enqueueNativeViewOp<T>(operation: () => Promise<T>): Promise<T> {
  const next = nativeViewOps.then(operation, operation)
  nativeViewOps = next.catch(() => {})
  return next
}

// The native BI window is a singleton. The workbench page and a project's preview column can both
// mount this component while the canvas slides between screens; without an owner registry the
// unmounting copy would close the window the visible copy is using. Each mounted copy is a lease;
// the most recently visible lease owns the native window, and the window is only closed once every
// lease is gone.
type NativeLease = {
  id: symbol
  visible: boolean
  visibleAt: number
  sync: () => void
}

type OnlineBiPageLoadEvent = {
  phase: "started" | "finished"
  signedIn: boolean
  url: string
}

export type OnlineBiPageState = {
  ready: boolean
  signedIn: boolean
  url: string
  /** The bounded readiness probe gave up; the host should offer an explicit retry. */
  timedOut?: boolean
}

const leases = new Map<symbol, NativeLease>()
let activeLease: symbol | null = null
let visibilityClock = 0
let mountedNativeViews = 0

function markNativeViewCount(delta: number): void {
  mountedNativeViews = Math.max(0, mountedNativeViews + delta)
  if (typeof document === "undefined") return
  if (mountedNativeViews === 0) delete document.documentElement.dataset.onlineBiNative
  else document.documentElement.dataset.onlineBiNative = ""
}

function pickVisibleLease(): NativeLease | null {
  let chosen: NativeLease | null = null
  for (const lease of leases.values()) {
    if (!lease.visible) continue
    if (chosen === null || lease.visibleAt > chosen.visibleAt) chosen = lease
  }
  return chosen
}

function publishLeaseVisibility(): void {
  const next = pickVisibleLease()
  activeLease = next?.id ?? null
  if (next !== null) {
    next.sync()
    return
  }
  if (leases.size === 0) return
  void enqueueNativeViewOp(() => invoke("online_bi_embed_set_visible", { visible: false })).catch(() => {})
}

function markLeaseVisibility(id: symbol, visible: boolean): void {
  const lease = leases.get(id)
  if (lease === undefined) return
  if (visible) {
    lease.visible = true
    lease.visibleAt = ++visibilityClock
  } else {
    lease.visible = false
  }
  publishLeaseVisibility()
}

function releaseLease(id: symbol): void {
  leases.delete(id)
  if (leases.size === 0) {
    activeLease = null
    // Hide before closing. The native child is outside the DOM, so a close that races a queued
    // mount can briefly remain above the next page or be resurrected by the older mount.
    void enqueueNativeViewOp(async () => {
      await invoke("online_bi_embed_set_visible", { visible: false })
      await invoke("online_bi_embed_close")
    }).catch(() => {})
    return
  }
  if (activeLease === id) {
    activeLease = null
    publishLeaseVisibility()
  }
}

/**
 * The dashboard, rendered by a native child webview instead of an iframe.
 *
 * Why: the BI session lives in cookies, and WKWebView refuses cookies inside a cross-site frame —
 * reads come back empty, writes fail silently, and the server's `Set-Cookie` never lands. A child
 * webview is a top-level document on `bi.finture.id`, so its cookie jar is first-party and the
 * login survives. This component only measures the slot: the native view is positioned above it
 * with logical (CSS) pixels, because the main webview's origin is the window's content origin.
 *
 * The native window is not part of the DOM, so CSS cannot hide it when the canvas slides the page
 * off-screen. An IntersectionObserver hides it as soon as its slot is less than three quarters
 * visible, and the host passes the app's resolved theme so the third-party page follows light/dark.
 */
export function OnlineBiNativeView({
  src,
  reload = 0,
  active = true,
  hidden = false,
  theme = "light",
  onPageState
}: {
  src: string
  reload?: number
  /** Whether this lease belongs to the currently active host page. */
  active?: boolean
  /** Hide the native child while a host dialog needs to sit above it. The cookie jar stays alive. */
  hidden?: boolean
  /** The host app's resolved appearance. */
  theme?: "light" | "dark"
  /** Reports loading and sign-in changes from the native BI document. */
  onPageState?: (state: OnlineBiPageState) => void
}): ReactNode {
  const [adaptiveTheme] = useOnlineBiAdaptiveThemePreference()
  const effectiveTheme: "light" | "dark" | "native" = adaptiveTheme ? theme : "native"
  const host = useRef<HTMLDivElement>(null)
  const leaseId = useRef(Symbol("online-bi-native-view"))
  // The board asks for the same address we are already signed in with; hand it over so the login
  // form arrives filled instead of making the reader retype it.
  const email = useDisplayProfile()?.email ?? null
  const emailRef = useRef(email)
  const srcRef = useRef(src)
  const themeRef = useRef<"light" | "dark" | "native">(effectiveTheme)
  const onPageStateRef = useRef(onPageState)
  const pageReady = useRef(false)
  const syncRef = useRef<(() => void) | null>(null)
  const fallbackTimer = useRef<number | null>(null)
  const settleTries = useRef(0)
  const timedOut = useRef(false)
  const alive = useRef(true)
  const firstLoad = useRef(true)
  emailRef.current = email
  srcRef.current = src
  themeRef.current = effectiveTheme
  onPageStateRef.current = onPageState
  // A real IntersectionObserver starts false and reports the current intersection immediately. In
  // environments without one (tests) keep the old always-visible behaviour.
  const [slotVisible, setSlotVisible] = useState(() => typeof IntersectionObserver === "undefined")
  // The workbench page stays mounted while the canvas parks on chat, so its `active` prop can lag
  // the real screen by a frame. The leading panel carries the authoritative `data-active` marker;
  // observing it hides the OS-level child immediately when the page is no longer the visible one.
  const [panelActive, setPanelActive] = useState(true)
  const restoreEligible = useRef(false)
  restoreEligible.current = active && !hidden && slotVisible && panelActive

  const clearFallback = useCallback((): void => {
    if (fallbackTimer.current !== null) {
      window.clearTimeout(fallbackTimer.current)
      fallbackTimer.current = null
    }
  }, [])

  useEffect(() => {
    const panel = host.current?.closest<HTMLElement>('[data-screen-panel="leading"]')
    if (panel === null || panel === undefined) return
    const sync = (): void => setPanelActive(panel.hasAttribute("data-active"))
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(panel, { attributes: true, attributeFilter: ["data-active"] })
    return () => observer.disconnect()
  }, [])

  const settleFromNativeState = useCallback(
    function settle(): void {
      void invoke<{ ready: boolean; signedIn: boolean; url: string }>("online_bi_embed_page_state")
        .then((state) => {
          if (!alive.current) return
          if (!state.ready) {
            // A missed page-load event is not permission to reveal a half-loaded page. Probe a
            // bounded number of times; an unreachable BI must not leave an infinite native-cookie
            // poll running behind the skeleton.
            if (++settleTries.current < 15) {
              fallbackTimer.current = window.setTimeout(settle, 2_000)
            } else if (!timedOut.current) {
              timedOut.current = true
              onPageStateRef.current?.({
                ready: false,
                signedIn: false,
                url: "",
                timedOut: true
              })
            }
            return
          }
          clearFallback()
          pageReady.current = true
          onPageStateRef.current?.({
            ready: true,
            signedIn: state.signedIn,
            url: state.url
          })
          syncRef.current?.()
        })
        .catch(() => {
          if (!alive.current) return
          // A failed probe must not reveal a native view we cannot prove is ready.
          if (++settleTries.current < 15) {
            fallbackTimer.current = window.setTimeout(settle, 2_000)
          } else if (!timedOut.current) {
            timedOut.current = true
            onPageStateRef.current?.({
              ready: false,
              signedIn: false,
              url: "",
              timedOut: true
            })
          }
        })
    },
    [clearFallback]
  )

  const beginLoading = useCallback((): void => {
    pageReady.current = false
    settleTries.current = 0
    timedOut.current = false
    onPageStateRef.current?.({ ready: false, signedIn: false, url: "" })
    clearFallback()
    fallbackTimer.current = window.setTimeout(settleFromNativeState, 6_000)
    void enqueueNativeViewOp(() => invoke("online_bi_embed_set_visible", { visible: false })).catch(() => {})
  }, [clearFallback, settleFromNativeState])

  // The native window emits this from its page-load hook. Register before mounting so the first
  // `finished` event cannot be lost; a six-second state probe covers a missed event.
  useEffect(() => {
    let stopped = false
    let unlisten: (() => void) | null = null
    void listen<OnlineBiPageLoadEvent>("online-bi-embed:page-load", (event) => {
      if (stopped) return
      if (event.payload.phase === "started") {
        beginLoading()
        return
      }
      clearFallback()
      pageReady.current = true
      onPageStateRef.current?.({
        ready: true,
        signedIn: event.payload.signedIn,
        url: event.payload.url
      })
      // The page-load callback no longer touches the cookie jar (that could block WebKit while the
      // document finished). Refresh the real sign-in state through the async command.
      void invoke<{ ready: boolean; signedIn: boolean; url: string }>("online_bi_embed_page_state")
        .then((state) => {
          if (!alive.current || !pageReady.current) return
          onPageStateRef.current?.({
            ready: true,
            signedIn: state.signedIn,
            url: state.url
          })
        })
        .catch(() => undefined)
      syncRef.current?.()
    })
      .then((stop) => {
        if (stopped) stop()
        else unlisten = stop
      })
      .catch((error: unknown) => console.error("[online-bi] page-load", error))
    return () => {
      stopped = true
      unlisten?.()
    }
  }, [beginLoading, clearFallback])

  useEffect(() => {
    const element = host.current
    if (element === null) return
    alive.current = true
    markNativeViewCount(1)
    let frame = 0
    let disposed = false
    const id = leaseId.current
    const sync = (): void => {
      cancelAnimationFrame(frame)
      // A split-drag changes the rect every frame; coalesce to one IPC per painted frame.
      frame = requestAnimationFrame(() => {
        if (disposed || activeLease !== id) return
        const lease = leases.get(id)
        if (lease === undefined || !lease.visible) return
        const box = element.getBoundingClientRect()
        if (box.width < 2 || box.height < 2) {
          void enqueueNativeViewOp(() => invoke("online_bi_embed_set_visible", { visible: false })).catch(() => {})
          return
        }
        // The status bar is HTML chrome above the content, but this child view is an OS-level
        // window: it always paints above the DOM. Without this clamp the BI window covers the
        // canvas dots and swallows clicks meant for page navigation.
        const statusbarTop = document
          .querySelector<HTMLElement>(".main-window-statusbar")
          ?.getBoundingClientRect().top
        const height = statusbarTop === undefined ? box.height : Math.min(box.height, Math.max(0, statusbarTop - box.top))
        if (height < 2) {
          void enqueueNativeViewOp(() => invoke("online_bi_embed_set_visible", { visible: false })).catch(() => {})
          return
        }
        void enqueueNativeViewOp(() =>
          invoke("online_bi_embed_mount", {
            url: srcRef.current,
            x: box.left,
            y: box.top,
            width: box.width,
            height,
            email: emailRef.current,
            theme: themeRef.current,
            visible: pageReady.current
          })
        )
          .then(() => {
            if (disposed) return
            if (activeLease !== id) {
              // A newer lease became visible while this mount was in flight; let it reassert its
              // geometry instead of leaving the old slot's mount on top.
              const current = activeLease === null ? null : leases.get(activeLease)
              if (current !== undefined && current !== null) current.sync()
              return
            }
            if (!leases.get(id)?.visible) {
              void enqueueNativeViewOp(() => invoke("online_bi_embed_set_visible", { visible: false })).catch(() => {})
            }
          })
          .catch((error: unknown) => console.error("[online-bi] mount", error))
      })
    }
    syncRef.current = sync
    leases.set(id, { id, visible: false, visibleAt: 0, sync })
    sync()
    if (!pageReady.current) beginLoading()
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync)
    resizeObserver?.observe(element)
    window.addEventListener("resize", sync)
    const visibilityObserver =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              const entry = entries[entries.length - 1]
              setSlotVisible(
                entry !== undefined &&
                  entry.isIntersecting &&
                  entry.intersectionRatio >= 0.75 &&
                  entry.intersectionRect.width >= 2 &&
                  entry.intersectionRect.height >= 2
              )
            },
            { threshold: 0.75 }
          )
    visibilityObserver?.observe(element)
    return () => {
      disposed = true
      alive.current = false
      markNativeViewCount(-1)
      cancelAnimationFrame(frame)
      clearFallback()
      resizeObserver?.disconnect()
      visibilityObserver?.disconnect()
      window.removeEventListener("resize", sync)
      syncRef.current = null
      releaseLease(id)
    }
    // `src` is read on mount only; later changes navigate (see below).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beginLoading, clearFallback])

  // A new URL — or the refresh button — navigates the existing view. Same URL navigates to
  // itself, which reloads the page without touching the cookie jar.
  useEffect(() => {
    if (firstLoad.current) {
      firstLoad.current = false
      return
    }
    beginLoading()
    void enqueueNativeViewOp(() => invoke("online_bi_embed_navigate", { url: src })).catch((error: unknown) => {
      console.error("[online-bi] navigate", error)
      // Keep the previous document visible instead of stranding the host on its skeleton.
      settleFromNativeState()
    })
  }, [beginLoading, settleFromNativeState, src, reload])

  // Dialog opening/closing and the canvas moving the slot off-screen both take this path.
  useEffect(() => {
    markLeaseVisibility(leaseId.current, active && !hidden && slotVisible && panelActive)
  }, [active, hidden, slotVisible, panelActive])

  // Clicking back into the host can hand focus to the main WKWebView. The native BI window is an
  // OS-level child, so re-assert its geometry and stacking order when the host regains focus; the
  // Rust side uses `orderFront:` (not `makeKeyAndOrderFront`) and therefore does not steal input.
  useEffect(() => {
    if (!active || hidden || !slotVisible || !panelActive) return
    const restore = (): void => {
      if (document.visibilityState !== "visible") return
      syncRef.current?.()
      void enqueueNativeViewOp(() => invoke("online_bi_embed_repaint")).catch(() => {})
    }
    window.addEventListener("focus", restore)
    document.addEventListener("visibilitychange", restore)
    return () => {
      window.removeEventListener("focus", restore)
      document.removeEventListener("visibilitychange", restore)
    }
  }, [active, hidden, slotVisible, panelActive])

  // A click anywhere in the host must never leave the BI surface blank while this page is still
  // the active route. Focus changes are not enough on macOS: the main webview can already be key,
  // so no `focus` event fires when a click merely raises it above the native child. Reassert the
  // lease and geometry on the next frame after every pointer-down; the restore checks the route
  // again so clicking a sidebar destination still hides BI normally.
  useEffect(() => {
    const restore = (): void => {
      if (!restoreEligible.current) return
      if (document.querySelector("[data-online-bi-page]") === null) return
      const panel = document.querySelector('[data-screen-panel="leading"]')
      if (panel !== null && !panel.hasAttribute("data-active")) return
      const id = leaseId.current
      const lease = leases.get(id)
      if (lease !== undefined && !lease.visible) markLeaseVisibility(id, true)
      syncRef.current?.()
      window.setTimeout(() => {
        if (!restoreEligible.current) return
        void enqueueNativeViewOp(() => invoke("online_bi_embed_repaint")).catch(() => {})
      }, 80)
    }
    const scheduleRestore = (): void => {
      if (!restoreEligible.current) return
      window.setTimeout(restore, 60)
    }
    window.addEventListener("pointerdown", scheduleRestore, true)
    window.addEventListener("pointerup", scheduleRestore, true)
    window.addEventListener("click", scheduleRestore, true)
    return () => {
      window.removeEventListener("pointerdown", scheduleRestore, true)
      window.removeEventListener("pointerup", scheduleRestore, true)
      window.removeEventListener("click", scheduleRestore, true)
    }
  }, [])

  useEffect(() => {
    void enqueueNativeViewOp(() => invoke("online_bi_embed_set_theme", { theme: effectiveTheme })).catch(() => {})
  }, [effectiveTheme])

  return <div ref={host} className="h-full w-full bg-background" />
}
