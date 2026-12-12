# Local extension SDK package

`alwith-module-extension-0.1.0-rc.14.tgz` contains the Windows path serialization
and initialization recovery fixes from the sibling `alwith-modules` repository.
It was used as a local npm tarball before the fixes were published.
U now consumes the registry release of `@alwith/module-extension` (rc.19 or later),
including its Rust SDK, through `node_modules`. The tarball is retained as the
original Windows repair snapshot.

To rebuild it from `alwith-modules/packages/extension`:

```powershell
bun run build
bun pm pack --ignore-scripts --destination ../../../alwith-u/vendor
```

Then run `bun install` in this repository and verify the lockfile integrity.
Replace the tarball dependency with the registry version after that same source
has been published and verified.

## Codex ACP runtime

`codex-acp-v2-0.7.105.mjs` is the unmodified `package/dist/index.js` from
`@nyssance/codex-acp-v2@0.7.105`. The npm tarball's SHA-512 integrity is
`sha512-MkYFLhUcs2LEvc/vLWcLq3e1MqHOQYB4VrtPOrrPXdtQV9lL0JfzD/P5vRkZ3elUtNBZSvLj4t+zMoiPLXNvDw==`.
Staging applies the checked-in runtime patches. The frontend client helper
dependency is independent of this self-contained sidecar.
