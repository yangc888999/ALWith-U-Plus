import { ALargeSmall, ChevronDown, LetterText } from "lucide-react"
import type { ReactNode } from "react"

import type { WysiwygLabels } from "../wysiwyg-types"

type TypographyCommand = "fontSize" | "fontWeight" | "foreColor"

export function TypographyControls({
  labels,
  disabled,
  sizes,
  weights,
  initialColor,
  onChange
}: {
  labels: WysiwygLabels
  disabled: boolean
  sizes: readonly number[]
  weights: readonly number[]
  initialColor: string
  onChange: (command: TypographyCommand, value: string) => void
}) {
  const select = (command: "fontSize" | "fontWeight", label: string, icon: ReactNode, values: readonly number[]) => (
    <label className="alwith-type-control alwith-type-select" title={label}>
      {icon}
      <ChevronDown className="alwith-type-chevron" aria-hidden="true" />
      <select
        aria-label={label}
        disabled={disabled}
        value=""
        onChange={(event) => onChange(command, event.currentTarget.value)}
      >
        <option value="" disabled>
          —
        </option>
        {values.map((value) => (
          <option key={value} value={command === "fontSize" ? `${value}px` : String(value)}>
            {command === "fontSize" ? `${value} px` : value}
          </option>
        ))}
      </select>
    </label>
  )
  const colorLabel = labels.textColor ?? "Text color"
  return (
    <span className="alwith-type-controls">
      {select("fontSize", labels.fontSize ?? "Font size", <ALargeSmall aria-hidden="true" />, sizes)}
      {select("fontWeight", labels.fontWeight ?? "Font weight", <LetterText aria-hidden="true" />, weights)}
      <label className="alwith-type-control alwith-type-color" title={colorLabel}>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 20 6-15 6 15M8 15h8" />
        </svg>
        <input
          type="color"
          aria-label={colorLabel}
          disabled={disabled}
          defaultValue={initialColor}
          onChange={(event) => onChange("foreColor", event.currentTarget.value)}
        />
      </label>
    </span>
  )
}
