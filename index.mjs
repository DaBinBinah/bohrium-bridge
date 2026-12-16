import { createProvider } from "./src/provider.mjs"

export async function BohriumBridgePlugin(input = {}) {
  return createProvider(fetch, input.magpie)
}
