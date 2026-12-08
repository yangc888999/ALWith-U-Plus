import type { SVGProps } from "react"

/** OpenCode Zen mark: a terminal window with a prompt, drawn in currentColor. */
export function OpenCodeLogo(props: SVGProps<SVGSVGElement>) {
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
      <title>OpenCode Zen</title>
      <rect x="2.8" y="4.2" width="18.4" height="15.6" rx="3.2" />
      <path d="m7.2 9.4 3.2 2.6-3.2 2.6M12.8 15h4" />
    </svg>
  )
}
