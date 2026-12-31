import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { inspect } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import WebRuntime from '@deepseek-ai/dsh-web'
import * as plugin from '../src/index.ts'

const KEY = 'k3y+/ =&secret'
const LEAKS = [KEY, encodeURIComponent(KEY), new URLSearchParams({ k: KEY }).toString().slice(2), 'secret']

let requests: URL[] = []
let respond: (request: IncomingMessage, response: ServerResponse) => void
let origin: string
const contexts: Context[] = []
const realFetch = globalThis.fetch

const server = createServer((request, response) => {
  requests.push(new URL(request.url ?? '/', 'https://serpapi.com'))
  respond(request, response)
})

function json(body: unknown, status = 200): void {
  respond = (_request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }
}

before(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => { server.close() })

beforeEach(() => {
  requests = []
  delete process.env.SERPAPI_API_KEY
  // Requests go through real fetch to the fixture server, so redirects and aborts behave as they do in production.
  globalThis.fetch = (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://serpapi.com')
    return realFetch(origin + url.pathname + url.search, init)
  }
})
afterEach(async () => {
  globalThis.fetch = realFetch
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function mount(config: Record<string, unknown> = { apiKey: KEY }, credentials?: Record<string, string>): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(WebRuntime, {})
  if (credentials) {
    class Credentials extends CredentialProvider {
      async resolve(ref: string) {
        const value = credentials?.[ref]
        return value === undefined ? undefined : { value, source: 'test' }
      }
      async describe(ref: string) { return { configured: ref in credentials!, writable: false } }
      async set() {}
      async unset() {}
      async readRecord() { return undefined }
      async describeRecord() { return { configured: false, writable: false } }
      async listRecords() { return [] }
      async modifyRecord() { return undefined }
      async deleteRecord() {}
    }
    await ctx.plugin(Credentials)
  }
  await ctx.plugin(plugin, config)
  return ctx
}

async function failure(promise: Promise<unknown>): Promise<Error & { code: string }> {
  const error = await promise.then(() => assert.fail('expected a rejection'), (reason: unknown) => reason)
  const rendered = inspect(error, { depth: null, showHidden: true })
  for (const leak of LEAKS) assert.ok(!rendered.includes(leak), `leaked ${leak} in ${rendered}`)
  return error as Error & { code: string }
}

test('searches the Search Index by default and maps organic results', async () => {
  json({
    search_metadata: { status: 'Success' },
    organic_results: [
      { title: 'A', link: 'https://a.test', snippet: 'about a', date: '2026-12-24' },
      { title: 'No link' },
      { link: 'https://b.test', date: '3 days ago' },
    ],
  })
  const ctx = await mount()
  assert.deepEqual(await ctx.web.search({ query: 'a & b', maxResults: 5 }), {
    sources: [
      { url: 'https://a.test', title: 'A', snippet: 'about a', publishedAt: '2026-12-24' },
      { url: 'https://b.test' },
    ],
    truncated: false,
  })
  assert.equal(requests[0]?.pathname, '/search.json')
  assert.deepEqual(Object.fromEntries(requests[0]?.searchParams ?? []), {
    engine: 'search_index', q: 'a & b', num: '5', api_key: KEY,
  })
})

test('Google Light sends localization but no result count, and dsh-web truncates', async () => {
  json({ organic_results: [{ link: 'https://a.test' }, { link: 'https://b.test' }] })
  const ctx = await mount({ apiKey: KEY, engine: 'google_light', gl: 'de', hl: 'en' })
  const result = await ctx.web.search({ query: 'q', maxResults: 1 })
  assert.deepEqual(result, { sources: [{ url: 'https://a.test' }], truncated: true })
  assert.deepEqual(Object.fromEntries(requests[0]?.searchParams ?? []), {
    engine: 'google_light', q: 'q', gl: 'de', hl: 'en', api_key: KEY,
  })
})

test('an unknown engine is rejected at load', async () => {
  await assert.rejects(mount({ apiKey: KEY, engine: 'gogle' }), /engine/)
})

test('a search without results is empty', async () => {
  const google = await mount({ apiKey: KEY, engine: 'google_light' })
  json({
    search_metadata: { status: 'Success' },
    search_information: { organic_results_state: 'Fully empty' },
    error: 'Google hasn\'t returned any results for this query.',
  })
  assert.deepEqual((await google.web.search({ query: 'q' })).sources, [])
  assert.equal(requests[0]?.searchParams.get('engine'), 'google_light')

  const index = await mount({ apiKey: KEY, engine: 'search_index' })
  json({ search_metadata: { status: 'Success' }, organic_results: [] })
  assert.deepEqual((await index.web.search({ query: 'q' })).sources, [])
})

test('errors reported with HTTP 200 fail the search', async () => {
  const ctx = await mount()
  json({ search_metadata: { status: 'Success' }, error: `Unsupported value for ${KEY}` })
  assert.match((await failure(ctx.web.search({ query: 'q' }))).message, /^SerpApi search failed: Unsupported value for \[REDACTED\]$/)
  json({
    search_metadata: { status: 'Error' },
    search_information: { organic_results_state: 'Fully empty' },
    error: 'We could not process this search.',
  })
  assert.match((await failure(ctx.web.search({ query: 'q' }))).message, /could not process/)
})

test('HTTP and body errors are WEB_PROVIDER_ERROR without the key', async () => {
  const ctx = await mount()
  json({ error: `Invalid API key: ${encodeURIComponent(KEY)} ${LEAKS[2]}` }, 401)
  const unauthorized = await failure(ctx.web.search({ query: 'q' }))
  assert.equal(unauthorized.code, 'WEB_PROVIDER_ERROR')
  assert.equal(unauthorized.message, 'SerpApi error (HTTP 401): Invalid API key: [REDACTED] [REDACTED]')

  respond = (_request, response) => { response.writeHead(502).end('<html>bad gateway</html>') }
  assert.equal((await failure(ctx.web.search({ query: 'q' }))).message, 'SerpApi error (HTTP 502)')

  respond = (_request, response) => { response.end('<html></html>') }
  assert.match((await failure(ctx.web.search({ query: 'q' }))).message, /not a JSON object/)
})

test('transport errors never expose the request URL', async () => {
  const ctx = await mount()
  globalThis.fetch = (input) => {
    const cause = new Error(`connect failed for ${String(input)}`)
    return Promise.reject(new TypeError(`fetch failed: ${String(input)}`, { cause }))
  }
  const error = await failure(ctx.web.search({ query: 'q' }))
  assert.equal(error.code, 'WEB_PROVIDER_ERROR')
  assert.equal(error.cause, undefined)
})

for (const status of [301, 302, 303, 307, 308]) {
  test(`HTTP ${status} fails without contacting Location`, async () => {
    respond = (request, response) => { response.writeHead(status, { location: `/moved${request.url}` }).end() }
    const ctx = await mount()
    assert.equal((await failure(ctx.web.search({ query: 'q' }))).code, 'WEB_PROVIDER_ERROR')
    assert.deepEqual(requests.map(url => url.pathname), ['/search.json'])
  })
}

test('cancellation is WEB_ABORTED before and during the request', async () => {
  const ctx = await mount()
  json({ organic_results: [] })
  assert.equal((await failure(ctx.web.search({ query: 'q' }, AbortSignal.abort()))).code, 'WEB_ABORTED')
  assert.equal(requests.length, 0)

  const controller = new AbortController()
  respond = () => { controller.abort() }
  assert.equal((await failure(ctx.web.search({ query: 'q' }, controller.signal))).code, 'WEB_ABORTED')
  assert.equal(requests.length, 1)
})

test('a custom abort reason is not attached to the error', async () => {
  const ctx = await mount()
  const reason = new Error(`gave up on https://serpapi.com/search.json?api_key=${encodeURIComponent(KEY)}`)
  const controller = new AbortController()
  respond = () => { controller.abort(reason) }
  for (const signal of [controller.signal, AbortSignal.abort(reason)]) {
    const error = await failure(ctx.web.search({ query: 'q' }, signal))
    assert.equal(error.code, 'WEB_ABORTED')
    assert.equal(error.cause, undefined)
  }
})

test('reads the key from the credentials service, or the environment without one', async () => {
  json({ organic_results: [] })
  process.env.SERPAPI_API_KEY = 'from-env'
  await (await mount({})).web.search({ query: 'q' })
  await (await mount({}, { SERPAPI_API_KEY: ' from-store\n' })).web.search({ query: 'q' })
  await (await mount({ apiKeyEnv: 'OTHER_KEY' }, { OTHER_KEY: 'other' })).web.search({ query: 'q' })
  assert.deepEqual(requests.map(url => url.searchParams.get('api_key')), ['from-env', 'from-store', 'other'])
})

test('a missing key withholds the tool and fails before any request', async () => {
  for (const ctx of [await mount({}), await mount({}, {})]) {
    assert.equal(await ctx.web.searchReady(), false)
    assert.equal((await failure(ctx.web.search({ query: 'q' }))).code, 'WEB_PROVIDER_CREDENTIAL_MISSING')
  }
  assert.equal(requests.length, 0)
  assert.equal(await (await mount()).web.searchReady(), true)
})
