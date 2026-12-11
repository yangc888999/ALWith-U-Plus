// Must match the native grant's stable source; existing installations retain this identity.
export const BUNDLED_SOURCE = "bundled:alwith-u"

interface ExtensionIdentity {
  id: string
  source: string
}

export function extensionActions(installation: ExtensionIdentity): { update: boolean; uninstall: boolean } {
  const bundled = installation.source === BUNDLED_SOURCE
  return { update: !bundled, uninstall: !bundled }
}
