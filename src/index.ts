/**
 * Registers SerpApi as the `serpapi` search provider of `ctx.web`.
 * @module dsh-web-search-serpapi
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import { credentialRef, credentialRefConfigured, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { WebError } from '@deepseek-ai/dsh-web'
import z from '@deepseek-ai/schemastery'
import { searchAborted, searchSerpApi } from './provider.ts'
import type { SerpApiEngine } from './provider.ts'

export type { SerpApiEngine } from './provider.ts'

export const name = 'web-search-serpapi'

export const inject = ['web']

/** Settings read by the next search without re-registering the provider. */
export interface Config {
  /** Literal API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey: Volatile<string | undefined>
  /** Credential reference resolved for each search. Defaults to `SERPAPI_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** `search_index` (default) for SerpApi's own index, or `google_light` for Google results. */
  engine: Volatile<SerpApiEngine>
  /** Two-letter country code, such as `us`. */
  gl: Volatile<string | undefined>
  /** Language code, such as `en`. */
  hl: Volatile<string | undefined>
}

export const Config = z.object({
  apiKey: z.string().role('secret').volatile(),
  apiKeyEnv: z.string().role('credential-ref').default('SERPAPI_API_KEY').volatile(),
  engine: z.union(['search_index', 'google_light'] as const).default('search_index').volatile(),
  gl: z.string().volatile(),
  hl: z.string().volatile(),
})

/**
 * Register the provider for the lifetime of `ctx`.
 * @param ctx - plugin context.
 * @param config - live settings, read once per search.
 */
export function apply(ctx: Context, config: Config): void {
  const reference = () => credentialRef(config.apiKeyEnv.get())

  ctx.web.registerSearchProvider({
    id: 'serpapi',
    title: 'SerpApi',
    description: {
      en: 'Results from SerpApi\'s Search Index or Google. Each search uses SerpApi credits. Requires a SerpApi API key.',
      zh: '使用 SerpApi 的 Search Index 或 Google 搜索结果。每次搜索消耗 SerpApi 额度。需要 SerpApi API Key。',
    },
    // Credentials resolve asynchronously, so `ready` checks for the key and `search` reports a missing one.
    available: () => true,
    ready: async () => {
      if (config.apiKey.get()) return true
      try { return await credentialRefConfigured(ctx, reference()) }
      catch (_unreadableCredential) { return false /* The search would fail on the same read. */ }
    },
    search: async (request, signal) => {
      const options = { engine: config.engine.get(), gl: config.gl.get(), hl: config.hl.get() }
      const ref = reference()
      const apiKey = (config.apiKey.get() || await resolveCredentialRef(ctx, ref))?.trim()
      if (signal?.aborted) throw searchAborted()
      if (!apiKey) {
        throw new WebError(
          `SerpApi search has no API key for "${ref}". Export it in the launching environment, or store it through the credentials service.`,
          'WEB_PROVIDER_CREDENTIAL_MISSING',
        )
      }
      return await searchSerpApi(request, { ...options, apiKey }, signal)
    },
  })
}
