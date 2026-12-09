import { readRuntimeConfig, readState } from '../store/index.js'
import { buildObfuscatedProxyScript, buildProxyScript } from './proxy-script.js'
import { requestOrigin } from '../http/origin.js'
import type { IncomingMessage } from 'node:http'

export interface GeneratedSourceScript {
  script: string
  route: string
  resolveRoute: string
}

export async function generateSourceScript(req: IncomingMessage, requestUrl?: URL): Promise<GeneratedSourceScript | null> {
  const state = await readState()
  const sourceToken = state.sourceToken
  if (!sourceToken) return null
  const runtimeConfig = await readRuntimeConfig()
  const origin = await requestOrigin(req, requestUrl)
  const route = `/${sourceToken}`
  const resolveRoute = `${route}/api/resolve`
  const resolveUrl = `${origin}${resolveRoute}`
  const script = runtimeConfig.obfuscateSource
    ? buildObfuscatedProxyScript(origin, { resolveUrl, obfuscate: true })
    : buildProxyScript(origin, { resolveUrl })
  return { script, route, resolveRoute }
}
