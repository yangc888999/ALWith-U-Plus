import type { SVGProps } from "react"

/** Kimi (Moonshot) mark: a crescent, drawn in currentColor. */
export function KimiLogo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <title>Kimi</title>
      <path d="M20.4 14.6A8.6 8.6 0 0 1 9.4 3.6a8.6 8.6 0 1 0 11 11Z" />
      <path d="M16.8 4.2v3.4m-1.7-1.7h3.4" />
    </svg>
  )
}
