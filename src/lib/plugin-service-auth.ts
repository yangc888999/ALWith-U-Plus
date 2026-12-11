/** Credentials the ACP adapter reads from the signed-in ChatGPT account for the plugin service. */
export type PluginServiceAuth = {
  /** ChatGPT backend origin, for example `https://chatgpt.com`. */
  backendOrigin: string
  /** The account id the access token belongs to; catalog pages are scoped to it. */
  accountId: string
  /** Short-lived ChatGPT access token. Never persist or log this value. */
  accessToken: string
}