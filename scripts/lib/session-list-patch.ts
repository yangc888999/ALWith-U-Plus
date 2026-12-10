import { SESSION_RENAME_EVENT } from "../../src/lib/session-list-events.ts"

function replaceOnce(source: string, before: string, after: string, label: string): string {
  if (source.split(before).length !== 2) throw new Error(`${label} anchor changed or duplicated`)
  return source.replace(before, after)
}

/**
 * Route rename through the host instead of switching the hover card into an inline input.
 *
 * The shared PreviewCard closes on the same interaction that starts inline renaming. The rename
 * state then becomes sticky but has no visible input, so the action appears dead and the card stays
 * on screen. A host event opens a dialog outside that hover lifecycle and lets the card close.
 */
export function patchSessionRenameAction(source: string): string {
  return replaceOnce(
    source,
    'm&&n(H,{icon:n(x,{}),label:c("sessionList.rename"),onClick:()=>l(!0)})',
    `n(H,{icon:n(x,{}),label:c("sessionList.rename"),onClick:()=>globalThis.dispatchEvent(new CustomEvent("${SESSION_RENAME_EVENT}",{detail:{sessionId:e.sessionId,title:e.title??""}}))})`,
    "Session rename"
  )
}

/** Close the shared hover card when the pointer leaves its popup. */
export function patchSessionHoverDismiss(source: string): string {
  return replaceOnce(
    source,
    '"data-slot":"codex-hover-card",className:',
    '"data-slot":"codex-hover-card",onMouseEnter:()=>clearTimeout(globalThis.__alwithSessionHoverClose),onMouseLeave:()=>{clearTimeout(globalThis.__alwithSessionHoverClose),globalThis.__alwithSessionHoverClose=setTimeout(()=>t(!1),160)},onClick:()=>t(!1),className:',
    "Session hover-card dismissal"
  )
}
