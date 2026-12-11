import type { SVGProps } from "react"

/** A compact Claude mark: the characteristic radial burst, drawn so it inherits currentColor. */
export function ClaudeLogo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M12 2.8v6.4" />
        <path d="M12 14.8v6.4" />
        <path d="M2.8 12h6.4" />
        <path d="M14.8 12h6.4" />
        <path d="M5.5 5.5l4.5 4.5" />
        <path d="M14 14l4.5 4.5" />
        <path d="M18.5 5.5L14 10" />
        <path d="M10 14l-4.5 4.5" />
      </g>
    </svg>
  )
}
