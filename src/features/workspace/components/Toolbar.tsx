import type { ReactNode } from "react"
import { Fragment } from "react"

import { ToolbarButton, type ToolbarButtonProps } from "./ToolbarButton"

/** Re-exported so a host can render one action outside the toolbar without changing its styling. */
export { ToolbarButton }

/**
 * One toolbar entry. The visual is identical for every button (handled by ToolbarButton); the caller
 * computes the business logic (disabled / pressed / onClick) and simply lists the entries. `Toolbar`
 * arranges the groups and draws a short, low-contrast separator before any entry flagged
 * `separator`. Both the Markdown and HTML toolbars feed this component, so their layout, sizing,
 * grouping and active/disabled states can never diverge.
 */
export type ToolbarItem =
  | (ToolbarButtonProps & {
      /** Stable React key. */
      key: string
      /** Draw a short separator before this entry. */
      separator?: boolean
    })
  | {
      /** Stable React key. */
      key: string
      /** A custom control (font size/color) rendered in place of a button. */
      node: ReactNode
      separator?: boolean
    }

export function Toolbar({
  ariaLabel,
  items,
  editing,
  trailingActions
}: {
  ariaLabel: string
  items: ToolbarItem[]
  /** Drives the preview-only CSS that removes disabled format actions from layout. */
  editing?: boolean
  trailingActions?: ReactNode
}): ReactNode {
  // HTML preview mode portals its mode action into the document header. Once that slot exists,
  // the integration has no in-surface actions; do not leave a 44px empty chrome bar above the
  // iframe. Markdown always supplies its own persistent formatting items.
  if (items.length === 0) return null

  const controls = items.map((item) => {
    const { key, separator, ...control } = item
    return (
      <Fragment key={key}>
        {separator === true && <span className="alwith-wysiwyg-separator" aria-hidden="true" />}
        {"node" in control ? control.node : <ToolbarButton {...control} />}
      </Fragment>
    )
  })
  return (
    <div
      role="toolbar"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      className="alwith-wysiwyg-toolbar"
      data-editing={editing === undefined ? undefined : editing ? "true" : "false"}
      data-trailing-actions={trailingActions ? "true" : undefined}
    >
      {trailingActions ? (
        <>
          <div className="alwith-wysiwyg-format-actions">{controls}</div>
          <div className="alwith-wysiwyg-end-actions">{trailingActions}</div>
        </>
      ) : controls}
    </div>
  )
}
