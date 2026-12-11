import type { SVGProps } from "react"

/** Antigravity's one-color arch mark, in currentColor to follow the app theme. */
export function AntigravityLogo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" aria-hidden="true" {...props}>
      <path
        d="M3.7 20.2c0-7.985 3.72-14.2 8.3-14.2s8.3 6.215 8.3 14.2"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path
        d="M8.25 20.2c0-4.18 1.68-7.45 3.75-7.45s3.75 3.27 3.75 7.45"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.5"
      />
    </svg>
  )
}
