import { Allotment, type AllotmentHandle, LayoutPriority } from "allotment"
import { FolderTree, XIcon } from "lucide-react"
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import "allotment/dist/style.css"
import { WorkspacePreviewActionsContext } from "./context"
import { resolveRatioToPixels, saveWorkspaceLayout } from "./layout-preferences"
import { useWorkspaceLayout } from "./use-workspace-layout"

const FILE_TREE_MIN_WIDTH = 240

// Desktop's PreviewSurface preserves the tree's pixel width and gives the editor spare space.
export function PreviewSurface({
  tree,
  editor,
  treeVisible,
  onTreeVisibleChange,
  onShowProjectTree,
  editorRef,
  comments,
  style
}: {
  tree: ReactNode
  editor: (controls: { leading: ReactNode; trailing: ReactNode }) => ReactNode
  treeVisible: boolean
  onTreeVisibleChange: (visible: boolean) => void
  /**
   * The collapsed-state FolderTree must run the same `showProjectTree()` action as 四方格 and the
   * header toggle: it has to ensure/open the workspace, not just flip a flag no column is rendering.
   * Optional so the standalone layout test can still drive the tree pane directly.
   */
  onShowProjectTree?: () => void
  /** The editor pane owns the preview's local overlay coordinate space. */
  editorRef?: RefObject<HTMLDivElement | null>
  /** Comment affordance, placed immediately before the tree toggle. */
  comments?: ReactNode
  /** Host typography variables inherited by the document surfaces. */
  style?: CSSProperties
}): ReactNode {
  const { t, i18n } = useTranslation()
  const { treeRatio, previewRatio } = useWorkspaceLayout()
  // Stable slot for the WYSIWYG mode buttons; a new object from the provider must not re-attach
  // the ref on every render (that would loop on the state update it triggers).
  const setPreviewActionsTarget = useContext(WorkspacePreviewActionsContext)?.setTarget
  const attachPreviewActions = useCallback(
    (node: HTMLDivElement | null) => setPreviewActionsTarget?.(node),
    [setPreviewActionsTarget]
  )
  const root = useRef<HTMLDivElement | null>(null)
  const allotment = useRef<AllotmentHandle | null>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false)
  const compact = containerWidth > 0 && containerWidth < 560
  const dockedTree = treeVisible && !compact
  const treeExpanded = compact ? treeDrawerOpen : treeVisible
  const treeLabel = t(treeExpanded ? "workspace.hideTree" : "workspace.showTree")
  useEffect(() => {
    if (!compact) setTreeDrawerOpen(false)
  }, [compact])
  const appliedTreePx = useRef(0)
  // The tree and the preview content split this container, so resolve the tree's share of the
  // pair against the live preview width and keep it proportional when the window resizes.
  const withinPreview = treeRatio + previewRatio
  const treeOfPreview = withinPreview > 0 ? treeRatio / withinPreview : 0.2
  // No pixel clamp: the Settings percentage must describe the actual tree width. The old 150px
  // floor turned 14% into 18% on a narrow preview and made the numbers disagree with the screen.
  const treeMinWidth = containerWidth > 0 ? Math.min(FILE_TREE_MIN_WIDTH, containerWidth) : FILE_TREE_MIN_WIDTH
  const treePx = Math.min(
    containerWidth || FILE_TREE_MIN_WIDTH,
    Math.max(treeMinWidth, resolveRatioToPixels(treeOfPreview, containerWidth, 0, containerWidth))
  )
  useEffect(() => {
    const node = root.current
    if (!node) return
    const measure = (): void => setContainerWidth(node.clientWidth)
    measure()
    const observer = new ResizeObserver(() => measure())
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  // Settings edits (and resizes) must reach the already-mounted split view; `preferredSize` is
  // mount-only. Only resize when the resolved pixel width actually changed.
  useEffect(() => {
    if (compact) {
      appliedTreePx.current = 0
      return
    }
    if (appliedTreePx.current === treePx || containerWidth <= 0) return
    appliedTreePx.current = treePx
    allotment.current?.resize([containerWidth - treePx, treePx])
  }, [treePx, containerWidth, compact])
  useEffect(() => {
    const editor = editorRef?.current
    if (editor === undefined || editor === null) return
    let host: HTMLDivElement | null = null
    const attach = (): void => {
      const actions = editor.querySelector<HTMLElement>(".alwith-editor-toolbar-actions")
      if (actions === null) {
        if (host !== null) {
          host.remove()
          host = null
          attachPreviewActions(null)
        }
        return
      }
      if (host === null || host.parentElement !== actions) {
        host?.remove()
        host = document.createElement("div")
        host.className = "workspace-preview-actions workspace-document-actions alwith-wysiwyg-toolbar"
        host.setAttribute("role", "toolbar")
        host.setAttribute("aria-label", t("workspace.edit"))
        actions.append(host)
        attachPreviewActions(host)
      }
    }
    attach()
    const observer = new MutationObserver(attach)
    observer.observe(editor, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      host?.remove()
      attachPreviewActions(null)
    }
  }, [attachPreviewActions, editorRef, t])
  return (
    <div
      ref={root}
      className="file-workspace-preview-surface h-full min-h-0 w-full min-w-0"
      data-tree-mode={compact ? "drawer" : "docked"}
      style={style}
    >
      <Allotment
        ref={allotment}
        proportionalLayout={false}
        onDragEnd={(sizes) => {
          if (compact || !dockedTree) return
          const width = sizes[1]
          const total = sizes[0] + sizes[1]
          // Persist the file tree share the user settled on; `0` means the pane is collapsed.
          if (typeof width === "number" && width > 0 && total > 0) {
            const nextTreeOfPreview = width / total
            // Convert "share of the preview container" back to "share of the workspace width".
            // The region is `tree + preview`: using only `previewRatio` made the whole region shrink
            // by the tree's share on every drag, which is the "widths jump after resizing" bug.
            const region = treeRatio + previewRatio
            if (region > 0) {
              saveWorkspaceLayout({
                treeRatio: region * nextTreeOfPreview,
                previewRatio: region * (1 - nextTreeOfPreview)
              })
            }
          }
        }}
        onVisibleChange={(index, visible) => {
          if (index === 1 && !compact) onTreeVisibleChange(visible)
        }}
      >
        <Allotment.Pane minSize={0} priority={LayoutPriority.High}>
          <div ref={editorRef} className="file-workspace-editor" data-tree-hidden={!dockedTree}>
            {editor({
              leading: null,
              // The file-tree affordance belongs to the preview chrome's far edge, rather than
              // beside the project name or document tabs. It stays in one stable place whether
              // the tree is visible or collapsed and cannot cover title-bar controls.
              trailing: (
                <>
                  {comments}
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="workspace-preview-tree-toggle"
                          data-testid="tree-toggle"
                          aria-expanded={treeExpanded}
                          aria-label={treeLabel}
                          onClick={() => {
                            if (compact) {
                              if (tree === null) onShowProjectTree?.()
                              setTreeDrawerOpen((open) => !open)
                            } else if (!treeVisible && onShowProjectTree !== undefined) onShowProjectTree()
                            else onTreeVisibleChange(!treeVisible)
                          }}
                        >
                          <FolderTree />
                        </Button>
                      }
                    />
                    <TooltipContent side="bottom">{treeLabel}</TooltipContent>
                  </Tooltip>
                </>
              )
            })}
          </div>
        </Allotment.Pane>
        <Allotment.Pane minSize={compact ? 0 : treeMinWidth} preferredSize={treePx} snap visible={dockedTree}>
          <div
            className="file-workspace-tree"
            data-collapsed={!dockedTree}
            inert={!dockedTree}
            aria-hidden={!dockedTree}
          >
            {!compact && tree}
          </div>
        </Allotment.Pane>
      </Allotment>
      {compact && (
        <Sheet open={treeDrawerOpen} onOpenChange={setTreeDrawerOpen}>
          <SheetContent
            side={i18n.dir() === "rtl" ? "left" : "right"}
            showCloseButton={false}
            aria-describedby={undefined}
            className="w-[min(20rem,85vw)]! gap-0 p-0"
          >
            <SheetHeader className="flex-row items-center justify-between">
              <SheetTitle>{t("workspace.files")}</SheetTitle>
              <SheetClose render={<Button variant="ghost" size="icon-sm" aria-label={t("actions.close")} />}>
                <XIcon className="size-4" />
              </SheetClose>
            </SheetHeader>
            <div className="file-workspace-tree min-h-0 flex-1">{tree}</div>
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}
