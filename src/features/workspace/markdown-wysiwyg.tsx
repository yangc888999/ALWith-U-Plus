import type { MarkdownIntegration, PreviewContext } from "@alwith/module-editor/previews"
/**
 * Markdown WYSIWYG integration: a formatting toolbar + underline mark + table row/column delete
 * commands, layered on top of whatever Markdown integration the host already provides (the Drive
 * collaboration/frontmatter integration when the drive is visible).
 *
 * The toolbar renders through `integration.render()`, which the preview places above the scroll
 * container. It must NOT use `context.setToolbarActions`: that slot belongs to EditorWorkbench and
 * the outline popover re-claims it ~800ms after mount (MutationObserver-driven revision), which
 * would make the toolbar flash and disappear.
 */
import type { Editor } from "@milkdown/core"
import { commandsCtx, editorViewCtx, remarkStringifyOptionsCtx } from "@milkdown/core"
import type { Ctx } from "@milkdown/ctx"
import {
  blockquoteSchema,
  bulletListSchema,
  codeBlockSchema,
  emphasisSchema,
  inlineCodeSchema,
  orderedListSchema,
  strongSchema,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleStrongCommand
} from "@milkdown/preset-commonmark"
import { insertTableCommand, strikethroughSchema, toggleStrikethroughCommand } from "@milkdown/preset-gfm"
import type { MarkType, NodeType } from "@milkdown/prose/model"
import type { EditorState } from "@milkdown/prose/state"
import { Plugin } from "@milkdown/prose/state"
import { isInTable } from "@milkdown/prose/tables"
import { $prose } from "@milkdown/utils"
import {
  Bold,
  Code,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  Quote,
  SquareCode,
  Strikethrough,
  Underline
} from "lucide-react"
import type { ReactNode } from "react"
import { useEffect, useSyncExternalStore } from "react"

import { Toolbar, type ToolbarItem } from "./components/Toolbar"
import {
  deleteTableColumnCommand,
  deleteTableRowCommand,
  focusEditor,
  indentCommand,
  outdentCommand,
  setTextStyleCommand,
  toggleBlockquoteCommand,
  toggleBulletListCommand,
  toggleCodeBlockCommand,
  toggleOrderedListCommand,
  toggleUnderlineCommand,
  wysiwygKeymap,
  wysiwygMarkdownCommands
} from "./markdown-commands"
import { textStyleRemark, textStyleSchema, withTextStyleHandler } from "./markdown-text-style"
import { underlineRemark, underlineSchema, withUnderlineHandler } from "./markdown-underline"
import {
  createSnapshotStore,
  EMPTY_FORMAT_STATE,
  type FormatState,
  formatStateEqual,
  type SnapshotStore,
  type WysiwygCommand,
  type WysiwygLabels
} from "./wysiwyg-types"

/**
 * Marks the live ProseMirror root while the Markdown document is writable.
 *
 * The selection pill and the translated right-click menu live in the workspace host, outside this
 * integration, so they cannot read React state. A DOM attribute is the only channel that survives
 * both the portal boundary and the editor's re-renders — the same contract HTML editing uses
 * (`HTML_EDITING_ATTRIBUTE`). Host surfaces must treat `"true"` as "hands off, native editing".
 */
export const MARKDOWN_EDITING_ATTRIBUTE = "data-alwith-markdown-editing"

/**
 * The schema types the toolbar compares against, resolved once per editor.
 *
 * Every entry comes from `xxxSchema.type(ctx)`. NEVER read `xxxSchema.id`: `@milkdown/utils`
 * assigns `plugin.id` inside the plugin's async body, and the vendor presets resolve against a
 * nested copy of that package, so the atoms imported here keep `id === undefined` forever.
 * `.type(ctx)` reads `schemaCtx` and is the only reliable lookup — it also sidesteps the
 * registered names' inconsistent casing (`strike_through`, `code_block`, `bullet_list`,
 * `list_item` use underscores while `inlineCode` does not).
 *
 * Resolution deliberately throws rather than falling back to "inactive": a missing type means a
 * preset failed to load, and silently reporting every format as off is exactly the defect this
 * module was fixed for. The Markdown preview always loads commonmark + gfm, and `underlineSchema`
 * is installed by `configure`, so all nine lookups are guaranteed to resolve.
 */
interface ToolbarSchema {
  strong: MarkType
  emphasis: MarkType
  underline: MarkType
  strikethrough: MarkType
  inlineCode: MarkType
  blockquote: NodeType
  bulletList: NodeType
  orderedList: NodeType
  codeBlock: NodeType
}

function resolveToolbarSchema(ctx: Ctx): ToolbarSchema {
  return {
    strong: strongSchema.type(ctx),
    emphasis: emphasisSchema.type(ctx),
    underline: underlineSchema.type(ctx),
    strikethrough: strikethroughSchema.type(ctx),
    inlineCode: inlineCodeSchema.type(ctx),
    blockquote: blockquoteSchema.type(ctx),
    bulletList: bulletListSchema.type(ctx),
    orderedList: orderedListSchema.type(ctx),
    codeBlock: codeBlockSchema.type(ctx)
  }
}

/**
 * Compute the toolbar's pressed/disabled state. Pure for testability: the resolved schema and the
 * ProseMirror state are both passed in, so nothing is read from module or editor globals.
 */
function computeFormatState(schema: ToolbarSchema, state: EditorState, canEdit: boolean): FormatState {
  const markActive = (type: MarkType): boolean => {
    const { from, to, empty, $from } = state.selection
    if (empty) {
      return (
        $from.marks().some((mark) => mark.type === type) ||
        Boolean(state.storedMarks?.some((mark) => mark.type === type))
      )
    }
    return state.doc.rangeHasMark(from, to, type)
  }
  let quoted = false
  let bulleted = false
  let numbered = false
  const { $from } = state.selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const type = $from.node(depth).type
    if (type === schema.blockquote) quoted = true
    if (type === schema.bulletList) bulleted = true
    if (type === schema.orderedList) numbered = true
  }
  return {
    bold: markActive(schema.strong),
    italic: markActive(schema.emphasis),
    underline: markActive(schema.underline),
    strike: markActive(schema.strikethrough),
    blockquote: quoted,
    ul: bulleted,
    ol: numbered,
    code: markActive(schema.inlineCode),
    codeBlock: $from.parent.type === schema.codeBlock,
    inTable: isInTable(state),
    hasImage: false,
    canEdit
  }
}

interface ToolbarButtonSpec {
  command: WysiwygCommand
  label: string
  icon: ReactNode
  /** Which FormatState flag lights the button up. */
  pressed?: keyof FormatState
  /** Disabled unless this flag is true (table deletes need a table). */
  requires?: keyof FormatState
  /** A separator is drawn before this button. */
  separator?: boolean
}

function buttonSpecs(labels: WysiwygLabels): ToolbarButtonSpec[] {
  return [
    { command: "bold", label: labels.bold, icon: <Bold />, pressed: "bold" },
    {
      command: "italic",
      label: labels.italic,
      icon: <Italic />,
      pressed: "italic"
    },
    {
      command: "underline",
      label: labels.underline,
      icon: <Underline />,
      pressed: "underline"
    },
    {
      command: "strike",
      label: labels.strikethrough,
      icon: <Strikethrough />,
      pressed: "strike"
    },
    {
      command: "inlineCode",
      label: labels.inlineCode,
      icon: <Code />,
      pressed: "code",
      separator: true
    },
    {
      command: "codeBlock",
      label: labels.codeBlock,
      icon: <SquareCode />,
      pressed: "codeBlock"
    },
    {
      command: "blockquote",
      label: labels.blockquote,
      icon: <Quote />,
      pressed: "blockquote",
      separator: true
    },
    {
      command: "bulletList",
      label: labels.bulletList,
      icon: <List />,
      pressed: "ul"
    },
    {
      command: "orderedList",
      label: labels.orderedList,
      icon: <ListOrdered />,
      pressed: "ol"
    },
    { command: "outdent", label: labels.outdent, icon: <IndentDecrease /> },
    { command: "indent", label: labels.indent, icon: <IndentIncrease /> }
  ]
}

/** Run a toolbar command against the live editor, then return focus to the document. */
function runCommand(editor: Editor, command: WysiwygCommand): void {
  editor.action((ctx) => {
    const commands = ctx.get(commandsCtx)
    switch (command) {
      case "bold":
        commands.call(toggleStrongCommand.key)
        break
      case "italic":
        commands.call(toggleEmphasisCommand.key)
        break
      case "underline":
        commands.call(toggleUnderlineCommand.key)
        break
      case "strike":
        commands.call(toggleStrikethroughCommand.key)
        break
      case "blockquote":
        commands.call(toggleBlockquoteCommand.key)
        break
      case "bulletList":
        commands.call(toggleBulletListCommand.key)
        break
      case "orderedList":
        commands.call(toggleOrderedListCommand.key)
        break
      case "outdent":
        commands.call(outdentCommand.key)
        break
      case "indent":
        commands.call(indentCommand.key)
        break
      case "inlineCode":
        commands.call(toggleInlineCodeCommand.key)
        break
      case "codeBlock":
        commands.call(toggleCodeBlockCommand.key)
        break
      case "insertTable":
        commands.call(insertTableCommand.key, { row: 3, col: 3 })
        break
      case "deleteRow":
        commands.call(deleteTableRowCommand.key)
        break
      case "deleteColumn":
        commands.call(deleteTableColumnCommand.key)
        break
      case "deleteImage":
        // Markdown images are deleted through the caret + Backspace; no toolbar entry.
        break
    }
  })
  focusEditor(editor)
}

function MarkdownToolbar({
  store,
  editor,
  labels,
  readOnly
}: {
  store: SnapshotStore<FormatState>
  editor: () => Editor | null
  labels: WysiwygLabels
  readOnly: boolean
}): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const editing = !readOnly
  useEffect(() => {
    const instance = editor()
    if (instance === null) return
    // The host reads `integration.editable()` when it mounts and on read-only changes. Keeping
    // this contract in sync keeps permission changes and the live ProseMirror state aligned.
    instance.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.setProps({ editable: () => editing })
      view.dom.setAttribute(MARKDOWN_EDITING_ATTRIBUTE, editing ? "true" : "false")
      if (!editing) view.dom.blur()
    })
  }, [editing, editor])

  // A transient Drive collaboration probe is not a document permission. The host's readOnly
  // contract is authoritative, so formatting stays available while that lease is establishing.
  const formatDisabled = readOnly
  const applyTextStyle = (attrs: { fontSize?: string; fontWeight?: string; color?: string }): void => {
    if (readOnly) return
    const instance = editor()
    if (instance === null) return
    instance.action((ctx) => {
      ctx.get(commandsCtx).call(setTextStyleCommand.key, attrs)
    })
    focusEditor(instance)
  }
  const formatItems: ToolbarItem[] = buttonSpecs(labels).map((spec) => ({
    key: spec.command,
    icon: spec.icon,
    title: spec.label,
    ariaLabel: spec.label,
    pressed: spec.pressed !== undefined ? state[spec.pressed] : undefined,
    disabled: formatDisabled || (spec.requires !== undefined && !state[spec.requires]),
    separator: spec.separator,
    onClick: () => {
      const instance = editor()
      if (instance !== null) runCommand(instance, spec.command)
    }
  }))
  formatItems.push(
    {
      key: "font-size",
      separator: true,
      disabled: formatDisabled,
      node: (
        <span className="alwith-wysiwyg-control-group">
          <span className="alwith-wysiwyg-control-label">{labels.fontSize ?? "Font size"}</span>
          <select
          className="alwith-wysiwyg-font-control"
          aria-label={labels.fontSize ?? "Font size"}
          title={labels.fontSize ?? "Font size"}
          disabled={formatDisabled}
          defaultValue=""
          onChange={(event) => applyTextStyle({ fontSize: event.currentTarget.value })}
        >
          <option value="" disabled>
            {labels.fontSize ?? "Font size"}
          </option>
          <option value="12px">12 px</option>
          <option value="14px">14 px</option>
          <option value="16px">16 px</option>
          <option value="18px">18 px</option>
          <option value="20px">20 px</option>
          <option value="24px">24 px</option>
          </select>
        </span>
      )
    },
    {
      key: "font-weight",
      disabled: formatDisabled,
      node: (
        <span className="alwith-wysiwyg-control-group">
          <span className="alwith-wysiwyg-control-label">{labels.fontWeight ?? "Font weight"}</span>
          <select
          className="alwith-wysiwyg-font-control"
          aria-label={labels.fontWeight ?? "Font weight"}
          title={labels.fontWeight ?? "Font weight"}
          disabled={formatDisabled}
          defaultValue=""
          onChange={(event) => applyTextStyle({ fontWeight: event.currentTarget.value })}
        >
          <option value="" disabled>
            {labels.fontWeight ?? "Font weight"}
          </option>
          <option value="400">400</option>
          <option value="500">500</option>
          <option value="600">600</option>
          <option value="700">700</option>
          </select>
        </span>
      )
    },
    {
      key: "text-color",
      disabled: formatDisabled,
      node: (
        <span className="alwith-wysiwyg-control-group alwith-wysiwyg-color-group">
          <span className="alwith-wysiwyg-control-label">{labels.textColor ?? "Text color"}</span>
          <input
          className="alwith-wysiwyg-color-control"
          type="color"
          aria-label={labels.textColor ?? "Text color"}
          title={labels.textColor ?? "Text color"}
          disabled={formatDisabled}
          defaultValue="#111827"
          onChange={(event) => applyTextStyle({ color: event.currentTarget.value })}
          />
        </span>
      )
    }
  )
  formatItems.unshift(...formatItems.splice(-3))
  // Markdown has no preview/edit mode switch anymore. Keep the complete formatting bar visible in
  // every state; only the controls themselves become disabled for a read-only document.
  return <Toolbar ariaLabel="Markdown formatting" items={formatItems} editing />
}

/**
 * Wrap a base Markdown integration with the WYSIWYG toolbar. Every base hook is forwarded exactly
 * once so Drive collaboration, frontmatter and comments keep working; `render()` composes both
 * surfaces with a Fragment.
 */
export function createWysiwygMarkdownIntegration(
  base: MarkdownIntegration | undefined,
  context: PreviewContext,
  labels: WysiwygLabels
): MarkdownIntegration {
  const store = createSnapshotStore<FormatState>(EMPTY_FORMAT_STATE, formatStateEqual)
  let editorRef: Editor | null = null
  let disposed = false
  // Stable identities: the toolbar effect must run only when the edit state changes, not on every
  // format-state publish (which would re-apply `editable` on each keystroke).
  const getEditor = (): Editor | null => editorRef
  const formatPlugin = $prose((ctx) => {
    // Resolved once when the plugin is built (after SchemaReady), not on every view update: the
    // types are stable for the editor's lifetime and this runs on each keystroke.
    const schema = resolveToolbarSchema(ctx)
    return new Plugin({
      view: () => ({
        update: (view) => {
          if (disposed) return
          store.publish(computeFormatState(schema, view.state, !context.readOnly))
        }
      })
    })
  })

  return {
    configure(editor) {
      base?.configure(editor)
      // $remark returns [optionsCtx, plugin]; both must load or the plugin's ctx.get(options) fails.
      editor.use(underlineRemark)
      editor.use([underlineSchema.ctx, underlineSchema.mark])
      editor.use(textStyleRemark)
      editor.use([textStyleSchema.ctx, textStyleSchema.mark])
      editor.use(wysiwygMarkdownCommands)
      editor.use(wysiwygKeymap)
      editor.use(formatPlugin)
      // The stringify handler must exist before the processor is built (config → ConfigReady →
      // init reads remarkStringifyOptionsCtx), so injecting it here is guaranteed to take effect.
      editor.config((ctx) => {
        ctx.update(remarkStringifyOptionsCtx, (options) => withTextStyleHandler(withUnderlineHandler(options)))
      })
    },
    async ready(editor) {
      await base?.ready(editor)
      if (disposed) return
      editorRef = editor
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const editable = !context.readOnly
        view.setProps({ editable: () => editable })
        view.dom.setAttribute(MARKDOWN_EDITING_ATTRIBUTE, editable ? "true" : "false")
        store.publish(computeFormatState(resolveToolbarSchema(ctx), view.state, editable))
      })
    },
    dispose() {
      disposed = true
      editorRef = null
      base?.dispose()
    },
    // The document-level permission is authoritative. Drive's initial collaboration probe may be
    // transiently false even for a writable file and must not leave Markdown permanently read-only.
    editable: () => !context.readOnly,
    serialize: (markdown) => base?.serialize(markdown) ?? markdown,
    applyExternal: (editor, next) => base?.applyExternal(editor, next) ?? false,
    render: () => (
      <>
        {base?.render()}
        <MarkdownToolbar
          store={store}
          editor={getEditor}
          labels={labels}
          readOnly={context.readOnly}
        />
      </>
    )
  }
}
