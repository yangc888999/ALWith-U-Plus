import path from "node:path"

import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin, type UserConfig } from "vite"

import { patchEditableMarkdownThreshold } from "./scripts/lib/editable-markdown.ts"
import { patchTreeClick } from "./scripts/lib/file-tree-patch.ts"
import { productionJsxGuard } from "./scripts/lib/production-jsx.ts"
import { patchSessionHoverDismiss, patchSessionRenameAction } from "./scripts/lib/session-list-patch.ts"

const host = process.env.TAURI_DEV_HOST
const debug = process.env.TAURI_ENV_DEBUG === "true"

function editableMarkdownPlugin(): Plugin {
  return {
    name: "editable-markdown",
    enforce: "pre",
    transform(source, id) {
      if (!/[\\/]previews[\\/]markdown\.js(?:\?|$)/.test(id)) return
      return { code: patchEditableMarkdownThreshold(source), map: null }
    }
  }
}

function sessionListPlugin(): Plugin {
  return {
    name: "session-list-actions",
    enforce: "pre",
    transform(source, id) {
      if (/[\\/]chunk-npjw8dm5\.js(?:\?|$)/.test(id)) {
        return { code: patchSessionRenameAction(source), map: null }
      }
      if (/[\\/]chunk-n3raktzz\.js(?:\?|$)/.test(id)) {
        return { code: patchSessionHoverDismiss(source), map: null }
      }
    }
  }
}

function fileTreeClickPlugin(): Plugin {
  return {
    name: "file-tree-click",
    enforce: "pre",
    transform(source, id) {
      if (/[\\/]chunk-z5cpz6ff\.js(?:\?|$)/.test(id)) {
        return { code: patchTreeClick(source), map: null }
      }
    }
  }
}

export const config = (): UserConfig => ({
  plugins: [
    editableMarkdownPlugin(),
    fileTreeClickPlugin(),
    sessionListPlugin(),
    react(),
    tailwindcss(),
    productionJsxGuard()
  ],
  define: {
    // Frozen at bundle time: the About page shows when this build was made, and the packaged
    // file name carries a yymmddhhmm stamp of the same moment.
    __BUILD_TIME__: JSON.stringify(new Date().toISOString())
  },
  resolve: {
    dedupe: ["react", "react-dom", "@base-ui/react"],
    alias: {
      "@": path.resolve(import.meta.dirname, "./src")
    }
  },
  // Local tarballs change during module development. Serve these ESM packages
  // directly so dependency optimization cannot retain an older JS implementation.
  optimizeDeps: {
    exclude: [
      "@alwith/module-chat",
      "@alwith/module-fs",
      "@alwith/module-file-tree",
      "@alwith/module-editor",
      "@alwith/module-drive",
      "@alwith/module-auth"
    ],
    // Prebundle CommonJS dependencies of the excluded modules, including
    // the diff enum subpath and Milkdown's lazily loaded dependency graph.
    include: [
      "diff2html",
      "diff2html/lib/types",
      "use-sync-external-store/shim",
      "use-sync-external-store/shim/with-selector",
      "@milkdown/core",
      "@milkdown/plugin-math",
      "@milkdown/plugin-history",
      "@milkdown/prose/state",
      // The WYSIWYG toolbar imports these subpaths directly; without prebundling, dev's first
      // preview open triggers a second optimize pass and a full-page reload.
      "@milkdown/prose/tables",
      "@milkdown/prose/commands",
      "@milkdown/prose/schema-list",
      "@milkdown/preset-commonmark",
      "@milkdown/preset-gfm",
      "@milkdown/utils",
      "unist-util-visit"
    ]
  },
  clearScreen: false,
  server: {
    port: 1430,
    strictPort: true,
    host: host ?? false,
    hmr: host ? { protocol: "ws", host, port: 1431 } : undefined,
    watch: {
      ignored: ["**/src-tauri/**"]
    }
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    license: { fileName: "THIRD_PARTY_LICENSES.txt" },
    target: "esnext",
    rolldownOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        chat: path.resolve(import.meta.dirname, "chat.html"),
        settings: path.resolve(import.meta.dirname, "settings.html"),
        guide: path.resolve(import.meta.dirname, "guide.html")
      }
    },
    minify: !debug,
    sourcemap: debug
  }
})

export default defineConfig(config)
