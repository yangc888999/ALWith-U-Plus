import type { SVGProps } from "react"

/** MiniMax mark: the pair of rounded peaks the brand uses, drawn in currentColor. */
export function MiniMaxLogo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <title>MiniMax</title>
      <path d="M3.6 19V9.4l4.6 4.2 4.6-4.2 4.6 4.2 3-2.7V19" />
      <path d="M7.4 5.2h9.2" />
    </svg>
  )
}
