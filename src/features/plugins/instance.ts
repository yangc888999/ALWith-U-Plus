// The app's one plugins store, bound to the app-wide client. It reads catalogs and reports
// failures; it never rebuilds the connection (see store.ts for why that loop killed the engine).
import { fetch as tauriFetch } from "@tauri-apps/plugin-http"

import { client } from "@/lib/client"

import { createChatGptPluginCatalog } from "./chatgpt-marketplace"
import { createPluginsStore } from "./store"

export const pluginsStore = createPluginsStore(client, {
  remoteCatalog: createChatGptPluginCatalog({
    readAuth: (refreshToken) => client.readPluginServiceAuth(refreshToken),
    fetch: tauriFetch
  })
})
