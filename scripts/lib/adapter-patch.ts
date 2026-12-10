import { patchRuntimeRouting } from "./adapter-patch-runtime"
import { patchVendorAdapter } from "./adapter-patch-vendor"

/**
 * Compatibility entry point for tests and local tooling that still import `patchAdapter`.
 *
 * Production staging uses the pinned vendor bundle directly. Keeping this wrapper means every
 * caller receives the exact same fail-closed ACP 0.7.103 patch set rather than a divergent copy
 * of the old 0.7.39 transformations.
 */
export function patchAdapter(source: string): string {
  return patchVendorAdapter(patchRuntimeRouting(source))
}
