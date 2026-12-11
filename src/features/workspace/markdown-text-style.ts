/**
 * Inline font size / color support for the Markdown WYSIWYG editor.
 *
 * CommonMark has no text-style mark. The toolbar therefore writes the portable HTML form
 * `<span style="font-size: 18px; font-weight: 600; color: #ff0000">…</span>` and this module
 * teaches Milkdown to parse that run into a real mark instead of leaving the tags as literal text.
 * The mark round-trips through remark-stringify, so source view does not lose the style.
 */
import type { Ctx } from "@milkdown/ctx"
import { $markSchema, $remark } from "@milkdown/utils"
import type { RootContent } from "mdast"
import type { Handle, State as ToMarkdownState } from "mdast-util-to-markdown"
import { visit } from "unist-util-visit"

const TEXT_STYLE_NODE_TYPE = "alwithTextStyle"

const OPEN_SPAN = /^<span\b([^>]*)>/i
const CLOSE_SPAN = /^<\/span\s*>$/i
const STYLE_ATTR = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i

interface MutableParent {
  children: RootContent[]
}

interface TextStyleNode {
  type: typeof TEXT_STYLE_NODE_TYPE
  children: RootContent[]
  fontSize: string | null
  fontWeight: string | null
  color: string | null
  data: { hName: "span" }
}

function isParent(node: unknown): node is MutableParent {
  return node !== null && typeof node === "object" && Array.isArray((node as { children?: unknown }).children)
}

function styleValue(style: string, property: "font-size" | "font-weight" | "color"): string | null {
  const match = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "i").exec(style)
  const value = match?.[1]?.trim()
  return value ? value : null
}

/** Return the styling attributes of an opening `<span>` tag, or null for an unrelated span. */
function spanStyle(attributes: string): {
  fontSize: string | null
  fontWeight: string | null
  color: string | null
} | null {
  const style = STYLE_ATTR.exec(attributes)?.[1] ?? STYLE_ATTR.exec(attributes)?.[2] ?? ""
  const fontSize = styleValue(style, "font-size")
  const fontWeight = styleValue(style, "font-weight")
  const color = styleValue(style, "color")
  return fontSize === null && fontWeight === null && color === null ? null : { fontSize, fontWeight, color }
}

/**
 * Rebuild paired styled `<span>` html nodes into `alwithTextStyle` mdast nodes. Only spans that
 * carry `font-size` or `color` are claimed; unrelated spans remain raw HTML atoms. Unpaired tags
 * are left untouched so malformed input still renders literally.
 */
function regroupTextStyle(tree: unknown): void {
  visit(tree as never, (node: unknown) => {
    if (!isParent(node)) return
    const children = node.children
    let index = 0
    while (index < children.length) {
      const opener = children[index]
      if (opener === undefined || opener.type !== "html") {
        index += 1
        continue
      }
      const opening = OPEN_SPAN.exec(String(opener.value ?? ""))
      const style = opening === null ? null : spanStyle(opening[1] ?? "")
      if (style === null) {
        index += 1
        continue
      }
      let depth = 1
      let end = index + 1
      while (end < children.length) {
        const candidate = children[end]
        if (candidate !== undefined && candidate.type === "html") {
          const value = String(candidate.value ?? "")
          if (OPEN_SPAN.test(value)) depth += 1
          else if (CLOSE_SPAN.test(value)) {
            depth -= 1
            if (depth === 0) break
          }
        }
        end += 1
      }
      if (depth !== 0 || end >= children.length) {
        index += 1
        continue
      }
      const styled: TextStyleNode = {
        type: TEXT_STYLE_NODE_TYPE,
        children: children.slice(index + 1, end) as RootContent[],
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        color: style.color,
        data: { hName: "span" }
      }
      children.splice(index, end - index + 1, styled as unknown as RootContent)
      index += 1
    }
  })
}

function remarkTextStyle(this: unknown): void {
  return ((tree: unknown) => {
    regroupTextStyle(tree)
  }) as never
}

export const textStyleRemark = $remark("alwithTextStyle", () => remarkTextStyle as never)

function css(mark: { attrs: Record<string, unknown> }): string {
  return [
    typeof mark.attrs.fontSize === "string" && mark.attrs.fontSize !== "" ? `font-size: ${mark.attrs.fontSize}` : "",
    typeof mark.attrs.fontWeight === "string" && mark.attrs.fontWeight !== ""
      ? `font-weight: ${mark.attrs.fontWeight}`
      : "",
    typeof mark.attrs.color === "string" && mark.attrs.color !== "" ? `color: ${mark.attrs.color}` : ""
  ]
    .filter(Boolean)
    .join("; ")
}

export const textStyleSchema = $markSchema("alwithTextStyle", () => ({
  attrs: {
    fontSize: { default: null },
    fontWeight: { default: null },
    color: { default: null }
  },
  parseDOM: [
    {
      tag: "span[style]",
      getAttrs: (dom: HTMLElement) => {
        const fontSize = dom.style.fontSize || null
        const fontWeight = dom.style.fontWeight || null
        const color = dom.style.color || null
        return fontSize === null && fontWeight === null && color === null ? false : { fontSize, fontWeight, color }
      }
    }
  ],
  toDOM: (mark) => ["span", { style: css(mark) }, 0] as const,
  parseMarkdown: {
    match: (node) => node.type === TEXT_STYLE_NODE_TYPE,
    runner: (state, node, markType) => {
      const styled = node as unknown as TextStyleNode
      state.openMark(markType, {
        fontSize: styled.fontSize,
        fontWeight: styled.fontWeight,
        color: styled.color
      })
      state.next((styled.children ?? []) as never)
      state.closeMark(markType)
    }
  },
  toMarkdown: {
    match: (mark) => mark.type.name === "alwithTextStyle",
    runner: (state, mark) => {
      state.withMark(mark, TEXT_STYLE_NODE_TYPE, undefined, {
        fontSize: mark.attrs.fontSize,
        fontWeight: mark.attrs.fontWeight,
        color: mark.attrs.color
      })
    }
  }
}))

/** Serialize one styled run; kept separate so the round trip is directly testable. */
function serializeTextStyle(node: unknown, state: ToMarkdownState, info: Parameters<Handle>[3]): string {
  const styled = node as TextStyleNode
  const style = [
    styled.fontSize ? `font-size: ${styled.fontSize}` : "",
    styled.fontWeight ? `font-weight: ${styled.fontWeight}` : "",
    styled.color ? `color: ${styled.color}` : ""
  ]
    .filter(Boolean)
    .join("; ")
    .replace(/["<>]/g, "")
  return `<span style="${style}">${state.containerPhrasing(node as never, { ...info, before: "<", after: ">" })}</span>`
}

const textStyleStringifyHandler: Handle = (node, _parent, state, info) => serializeTextStyle(node, state, info)

export function withTextStyleHandler<T extends { handlers?: Partial<Record<string, Handle>> | null }>(options: T): T {
  return {
    ...options,
    handlers: { ...options.handlers, [TEXT_STYLE_NODE_TYPE]: textStyleStringifyHandler }
  }
}

export function textStyleType(ctx: Ctx) {
  return textStyleSchema.type(ctx)
}
