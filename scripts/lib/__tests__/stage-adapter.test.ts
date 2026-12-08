import { expect, test } from "bun:test"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import providers from "../../../src/lib/provider-catalog.json"
import { patchAdapter } from "../adapter-patch"
import { patchRuntimeRouting } from "../adapter-patch-runtime"
import { patchVendorAdapter } from "../adapter-patch-vendor"
import { stageDriveNative } from "../drive-artifact"
import { codexSidecars } from "../toolchain"

const HOST_TRIPLES: Partial<Record<`${NodeJS.Platform}-${string}`, string>> = {
  "darwin-arm64": "aarch64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc"
}

test("desktop staging rejects a target with no published Drive library", () => {
  expect(() => stageDriveNative("x86_64-unknown-linux-gnu", "", "")).toThrow("has no artifact")
})

test("the staged toolchain runs with explicit resources outside the executable directory", () => {
  const triple = HOST_TRIPLES[`${process.platform}-${process.arch}`]
  if (triple === undefined) return
  const resources = join(import.meta.dir, "../../../src-tauri/resources")

  const stage = Bun.spawnSync(
    [process.execPath, "scripts/stage.ts", triple, ...(process.platform === "linux" ? ["--sidecars-only"] : [])],
    {
      cwd: join(import.meta.dir, "../../.."),
      stdout: "ignore",
      stderr: "pipe",
      timeout: 45_000
    }
  )
  expect(stage.exitCode, stage.stderr.toString()).toBe(0)
  const vendor = join(import.meta.dir, "../../../vendor/codex-acp-v2-0.7.102.mjs")
  const expectedAdapter = existsSync(vendor)
    ? patchVendorAdapter(patchRuntimeRouting(readFileSync(vendor, "utf8")))
    : patchAdapter(readFileSync(join(import.meta.dir, "../../../node_modules/@nyssance/codex-acp-v2/dist/index.js"), "utf8"))
  expect(readFileSync(join(import.meta.dir, "../../../src-tauri/resources/adapter/codex-acp-v2.mjs"))).toEqual(
    Buffer.from(expectedAdapter)
  )

  const suffix = process.platform === "win32" ? ".exe" : ""
  const features = Bun.spawnSync(
    [join(import.meta.dir, `../../../src-tauri/binaries/alwith-codex-launcher-${triple}${suffix}`), "features", "list"],
    {
      env: {
        ...process.env,
        ALWITH_U_CODEX_PATH: join(import.meta.dir, `../../../src-tauri/binaries/codex-${triple}${suffix}`)
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000
    }
  )
  expect(features.exitCode, features.stderr.toString()).toBe(0)
  expect(features.stdout.toString()).toMatch(/^default_mode_request_user_input\s+.*\s+true$/m)
  // Hand-written catalogs (Kimi, GLM, MiniMax) ship only identity, context window and effort
  // levels; the app completes them from a full template entry before Codex ever reads the file
  // (`complete_catalog_entry` in providers.rs). Feed Codex the same completed form, or this check
  // would fail on files the app never hands over as-is.
  const template = (
    JSON.parse(readFileSync(join(resources, "qwen/models.json"), "utf8")) as {
      models: Array<Record<string, unknown>>
    }
  ).models[0]
  const catalogDir = mkdtempSync(join(tmpdir(), "alwith-u-catalogs-"))
  try {
    for (const provider of providers) {
      if (!provider.catalog) continue
      const shipped = join(resources, provider.catalog)
      let path = shipped
      const raw = JSON.parse(readFileSync(shipped, "utf8")) as { models: Array<Record<string, unknown>> }
      if (!raw.models.every((entry) => entry.shell_type !== undefined)) {
        const models = raw.models.map((entry) => {
          const merged = { ...template, ...entry }
          // Another model's compaction hash would make Codex summarize against the wrong model.
          delete merged.comp_hash
          return merged
        })
        path = join(catalogDir, `${provider.id}.json`)
        writeFileSync(path, JSON.stringify({ models }))
      }
      const catalog = Bun.spawnSync(
        [
          join(import.meta.dir, `../../../src-tauri/binaries/codex-${triple}${suffix}`),
          "-c",
          `model_catalog_json=${JSON.stringify(path)}`,
          "debug",
          "models"
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 10_000 }
      )
      expect(catalog.exitCode, catalog.stderr.toString()).toBe(0)
      const parsed = JSON.parse(catalog.stdout.toString()) as { models: Array<{ slug: string }> }
      for (const model of provider.models) {
        expect(
          parsed.models.map((entry) => entry.slug),
          `${provider.id}/${model.id}`
        ).toContain(model.id)
      }
    }
  } finally {
    rmSync(catalogDir, { recursive: true, force: true })
  }
  const directory = mkdtempSync(join(tmpdir(), "alwith-u 适配器-"))
  try {
    const entry = join(directory, "codex-acp-v2.mjs")
    copyFileSync(join(import.meta.dir, "../../../src-tauri/resources/adapter/codex-acp-v2.mjs"), entry)
    const adapter = Bun.spawnSync(
      [join(import.meta.dir, `../../../src-tauri/binaries/bun-${triple}${suffix}`), "--no-install", entry, "--version"],
      { cwd: directory, env: { ...process.env, PATH: "", NODE_PATH: "" }, timeout: 10_000 }
    )
    expect(adapter.exitCode, adapter.stderr.toString()).toBe(0)
    const adapterPackage = JSON.parse(
      readFileSync(join(import.meta.dir, "../../../node_modules/@nyssance/codex-acp-v2/package.json"), "utf8")
    ) as { name: string; version: string }
    const adapterVersion = existsSync(vendor) ? /0\.7\.\d+/.exec(vendor.split("/").at(-1) ?? "")?.[0] : undefined
    expect(adapter.stdout.toString().trim()).toBe(`${adapterPackage.name} ${adapterVersion ?? adapterPackage.version}`)

    const binaries = join(directory, "bin")
    const resources = join(directory, "staged resources")
    mkdirSync(binaries)
    mkdirSync(join(resources, "adapter"), { recursive: true })
    // Native providers carry no bundled catalog: their models come from the engine itself.
    for (const provider of providers.filter((entry) => entry.catalog !== undefined)) {
      const source = join(import.meta.dir, "../../../src-tauri/resources", provider.catalog as string)
      const target = join(resources, provider.catalog as string)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(source, target)
    }
    copyFileSync(entry, join(resources, "adapter/codex-acp-v2.mjs"))
    copyFileSync(
      join(import.meta.dir, "../../../src-tauri/resources/adapter/codex-bootstrap.mjs"),
      join(resources, "adapter/codex-bootstrap.mjs")
    )
    for (const name of [
      "bun",
      ...codexSidecars(process.platform === "win32"),
      "alwith-runtime",
      "alwith-codex-launcher"
    ]) {
      copyFileSync(
        join(import.meta.dir, `../../../src-tauri/binaries/${name}-${triple}${suffix}`),
        join(binaries, `${name}${suffix}`)
      )
    }
    if (process.platform === "win32") {
      for (const name of ["codex-windows-sandbox-setup", "codex-command-runner"]) {
        const helper = join(binaries, `${name}.exe`)
        renameSync(helper, `${helper}.hidden`)
        try {
          const missingHelper = Bun.spawnSync(
            [process.execPath, "scripts/verify-bundled-toolchain.ts", binaries, resources],
            { stdout: "pipe", stderr: "pipe", timeout: 15_000 }
          )
          expect(missingHelper.exitCode).not.toBe(0)
          expect(missingHelper.stderr.toString()).toContain(`Packaged sidecar missing: ${name}`)
        } finally {
          renameSync(`${helper}.hidden`, helper)
        }
      }
    }
    const verification = Bun.spawnSync([process.execPath, "scripts/verify-bundled-toolchain.ts", binaries, resources], {
      cwd: join(import.meta.dir, "../../.."),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 180_000
    })
    expect(verification.exitCode, verification.stderr.toString()).toBe(0)
    expect(verification.stdout.toString()).toContain("ACP initialized")

    const packagedResources = process.platform === "darwin" ? join(directory, "Resources") : binaries
    mkdirSync(join(packagedResources, "adapter"), { recursive: true })
    for (const provider of providers.filter((entry) => entry.catalog !== undefined)) {
      const target = join(packagedResources, provider.catalog as string)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(join(resources, provider.catalog as string), target)
    }
    copyFileSync(entry, join(packagedResources, "adapter/codex-acp-v2.mjs"))
    copyFileSync(join(resources, "adapter/codex-bootstrap.mjs"), join(packagedResources, "adapter/codex-bootstrap.mjs"))
    const packaged = Bun.spawnSync([process.execPath, "scripts/verify-bundled-toolchain.ts", binaries], {
      cwd: join(import.meta.dir, "../../.."),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 180_000
    })
    expect(packaged.exitCode, packaged.stderr.toString()).toBe(0)
    expect(packaged.stdout.toString()).toContain("ACP initialized")

    // An explicit missing resource must fail even when the default packaged resource exists.
    const missing = Bun.spawnSync(
      [process.execPath, "scripts/verify-bundled-toolchain.ts", binaries, join(directory, "missing resources")],
      { cwd: join(import.meta.dir, "../../.."), stdout: "pipe", stderr: "pipe", timeout: 15_000 }
    )
    expect(missing.exitCode).not.toBe(0)
    expect(missing.stderr.toString()).toContain("ENOENT")
    expect(missing.stderr.toString()).toContain("missing resources")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  // Staging includes native version probes and macOS signature checks.
}, 420_000)
