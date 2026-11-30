import type { SVGProps } from "react"

/** Gemini's four-point spark, rendered in currentColor to follow light and dark app themes. */
export function GeminiLogo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true" {...props}>
      <path d="M12 1.5c.74 5.76 4.74 9.76 10.5 10.5-5.76.74-9.76 4.74-10.5 10.5C11.26 16.74 7.26 12.74 1.5 12 7.26 11.26 11.26 7.26 12 1.5Z" />
    </svg>
  )
}
