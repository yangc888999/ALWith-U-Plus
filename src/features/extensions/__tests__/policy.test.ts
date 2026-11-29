import { expect, test } from "vitest"

import { extensionActions } from "../policy"

test("operation policy follows native bundled provenance for any extension", (): void => {
  for (const id of ["second-extension", "alwith-static-theme"]) {
    expect(extensionActions({ id, source: "bundled:alwith-u" })).toEqual({ update: false, uninstall: false })
    expect(extensionActions({ id, source: "local" })).toEqual({ update: true, uninstall: true })
    expect(extensionActions({ id, source: "bundled:other-app" })).toEqual({ update: true, uninstall: true })
  }
})
