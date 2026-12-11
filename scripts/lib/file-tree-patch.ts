/**
 * Keep a plain file-tree click a click in WebKit.
 *
 * The shared row prevents pointerdown to suppress text selection during drag. Rows are already
 * `user-select: none`, while preventing pointerdown can make WKWebView omit the following click on
 * some trackpad sequences. Drag tracking does not need this cancellation.
 */
export function patchTreeClick(source: string): string {
  const before = "o.preventDefault(),l.current?.focus({preventScroll:!0})"
  if (source.split(before).length !== 2) throw new Error("File-tree click anchor changed or duplicated")
  return source.replace(before, "l.current?.focus({preventScroll:!0})")
}
