import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'

export type SerpApiEngine = 'search_index' | 'google_light'

export interface SerpApiSearchOptions {
  readonly apiKey: string
  readonly engine: SerpApiEngine
  /** Two-letter country code. */
  readonly gl?: string | undefined
  /** Language code. */
  readonly hl?: string | undefined
}

interface SerpApiResponse {
  readonly error?: string
  readonly search_metadata?: { readonly status?: string }
  readonly search_information?: { readonly organic_results_state?: string }
  readonly organic_results?: readonly {
    readonly link?: string
    readonly title?: string
    readonly snippet?: string
    readonly date?: string
  }[]
}

const ENDPOINT = 'https://serpapi.com/search.json'

/**
 * Run one SerpApi search.
 * @param request - the query and the optional result limit.
 * @param options - the API key, engine, and localization.
 * @param signal - cancels the request.
 * @returns the organic results; empty when the search matched nothing.
 * @throws {@link WebError} `WEB_ABORTED` on cancellation, otherwise `WEB_PROVIDER_ERROR`. SerpApi takes its key in the
 *   URL, which `fetch` errors can quote, so messages are redacted and a transport error is never attached as `cause`.
 */
export async function searchSerpApi(
  request: WebSearchRequest, options: SerpApiSearchOptions, signal?: AbortSignal,
): Promise<WebSearchResult> {
  const url = new URL(ENDPOINT)
  url.searchParams.set('engine', options.engine)
  url.searchParams.set('q', request.query)
  if (options.gl) url.searchParams.set('gl', options.gl)
  if (options.hl) url.searchParams.set('hl', options.hl)
  // Google Light has no result-count parameter; dsh-web truncates its results.
  if (options.engine === 'search_index' && request.maxResults !== undefined) {
    url.searchParams.set('num', String(request.maxResults))
  }
  url.searchParams.set('api_key', options.apiKey)

  const fail = (message: string): WebError =>
    new WebError(redact(message, options.apiKey), 'WEB_PROVIDER_ERROR')

  let response: Response
  let body: string
  try {
    response = await fetch(url, { redirect: 'error', headers: { accept: 'application/json' }, signal: signal ?? null })
    body = await response.text()
  } catch (error: unknown) {
    if (signal?.aborted) throw searchAborted()
    const reason = error instanceof Error && error.cause instanceof Error ? error.cause : error
    throw fail(`SerpApi request failed: ${reason instanceof Error ? reason.message : String(reason)}`)
  }

  const payload = parseObject(body)
  if (!response.ok) {
    throw fail(`SerpApi error (HTTP ${response.status})${payload?.error ? `: ${payload.error}` : ''}`)
  }
  if (payload === undefined) throw fail('SerpApi returned a response that is not a JSON object')
  return { sources: organicSources(payload, fail), truncated: false }
}

/**
 * The `WEB_ABORTED` error dsh-web expects from a cancelled search.
 * @returns the error, without the caller's abort reason, which is not redacted.
 */
export function searchAborted(): WebError {
  return new WebError('SerpApi search aborted', 'WEB_ABORTED')
}

function organicSources(payload: SerpApiResponse, fail: (message: string) => WebError): WebSearchSource[] {
  const failed = payload.search_metadata?.status === 'Error'
  // Google engines report "no results" as an `error` string on a successful search.
  if (!failed && payload.search_information?.organic_results_state === 'Fully empty') return []
  if (failed || payload.error) throw fail(`SerpApi search failed: ${payload.error ?? 'unknown error'}`)

  const sources: WebSearchSource[] = []
  for (const { link, title, snippet, date } of payload.organic_results ?? []) {
    if (!link) continue
    sources.push({
      url: link,
      ...title ? { title } : {},
      ...snippet ? { snippet } : {},
      // Google Light dates can be relative ("3 days ago"); `publishedAt` must be ISO 8601.
      ...date && /^\d{4}-\d{2}-\d{2}/.test(date) ? { publishedAt: date } : {},
    })
  }
  return sources
}

function parseObject(body: string): SerpApiResponse | undefined {
  try {
    const value: unknown = JSON.parse(body)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
  } catch (_notJson) {
    return undefined
  }
}

/** Replace the key in `text`, with each character matched either literally or percent-encoded. */
function redact(text: string, apiKey: string): string {
  const pattern = Array.from(apiKey, (char) => {
    const encoded = Array.from(Buffer.from(char), byte => `%${byte.toString(16).padStart(2, '0')}`).join('')
    return `(?:${char.replace(/[\\^$.*+?()[\]{}|]/, '\\$&')}|${encoded}${char === ' ' ? '|\\+' : ''})`
  }).join('')
  return text.replace(new RegExp(pattern, 'gi'), '[REDACTED]')
}
