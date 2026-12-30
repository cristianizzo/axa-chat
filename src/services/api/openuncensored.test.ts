import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * The OpenUncensored account: registration, model resolution, what reaches the
 * wire, and what a turn is priced at.
 *
 * Every expected number that is not a plain constant is a measurement from the
 * live endpoint (see config/openuncensored.ts), restated here rather than
 * derived from the module under test, so an edit that drifts from what was
 * measured fails.
 *
 * Hermetic in the same way as utils/model/requestCompat.test.ts: a throwaway
 * CLAUDE_CONFIG_DIR and bare mode before anything that can read config or the
 * keychain is evaluated, and every env key touched is restored — not deleted —
 * in afterAll, because bun runs all test files in one process. No request
 * leaves the machine: the client's innermost fetch is pointed at a local stub.
 */
const FILE_ENV_KEYS = [
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_TEST_FIXTURES_ROOT',
  'CLAUDE_CODE_SIMPLE',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_DISABLE_THINKING',
  'CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'USER_TYPE',
]
const ENV_BEFORE_FILE = Object.fromEntries(
  FILE_ENV_KEYS.map(k => [k, process.env[k]]),
)
const HAD_MACRO = 'MACRO' in globalThis

process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'axa-ou-'))
process.env.CLAUDE_CODE_SIMPLE = '1'
// Under NODE_ENV=test services/vcr.ts records every turn that goes through
// queryModel to `fixtures/` and replays it on the next run instead of sending
// it. Its default root is the working directory — the checkout. Pointed at a
// fresh directory, nothing is written into the tree and nothing is replayed.
process.env.CLAUDE_CODE_TEST_FIXTURES_ROOT = mkdtempSync(
  join(tmpdir(), 'axa-ou-fixtures-'),
)
// Present on purpose: none of it may reach the stub.
process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-key'
process.env.ANTHROPIC_AUTH_TOKEN = 'anthropic-token-not-a-key'
for (const k of [
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_DISABLE_THINKING',
  'CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'USER_TYPE',
]) {
  delete process.env[k]
}
;(globalThis as { MACRO?: unknown }).MACRO ??= {
  VERSION: '0.0.0-test',
  BUILD_TIME: new Date().toISOString(),
}

const {
  ALL_PROVIDERS,
  PROVIDERS,
  canProviderServeModel,
  getCatalogContextWindowForModel,
  getProvider,
  getProviderModelCatalog,
  getProviderModelCatalogForModel,
  inferProviderFromCredentials,
  isAuthProviderId,
  isModelOwnedByACatalog,
  resolveClaudeModelForProvider,
  resolveProviderAlias,
  API_KEY_PATTERN,
} = await import('../../config/providers/index.js')
const {
  DEFAULT_OPENUNCENSORED_MODEL,
  OPENUNCENSORED_BASE_URL,
  OPENUNCENSORED_MODELS,
  isClaudeModelId,
  resolveModelForOpenUncensored,
} = await import('../../config/openuncensored.js')
const { KIMI_BASE_URL, KIMI_MODELS } = await import('../../config/kimi.js')
const { GROK_MODELS } = await import('../../config/grok.js')
const { DEEPSEEK_MODELS } = await import('../../config/deepseek.js')
const { DEFAULT_CODEX_MODEL } = await import('../../config/codex.js')
const { setActiveAuthProviderForSession } = await import(
  '../../utils/activeAuthProvider.js'
)
const { getGlobalConfig, saveGlobalConfig } = await import(
  '../../utils/config.js'
)
const { getOpenUncensoredAuth, isOpenUncensoredSubscriber } = await import(
  '../../utils/auth.js'
)
const { getAPIProvider } = await import('../../utils/model/providers.js')
const {
  getDefaultMainLoopModelSetting,
  getDisplayModelForActiveProvider,
  getSmallFastModel,
  isServableByActiveProvider,
} = await import('../../utils/model/model.js')
const { getContextWindowForModel, getModelMaxOutputTokens } = await import(
  '../../utils/context.js'
)
const { modelSupportsThinking } = await import('../../utils/thinking.js')
const { calculateUSDCost, getServedModelForCost } = await import(
  '../../utils/modelCost.js'
)
const { stripForeignSignatureBlocks } = await import(
  '../../utils/foreignSignatures.js'
)
const { getTotalCostUSD, hasUnknownModelCost, resetCostState } = await import(
  '../../bootstrap/state.js'
)
const { queryModelWithoutStreaming } = await import('./claude.js')
const { getAnthropicClient, headersForThirdPartyHost } = await import(
  './client.js'
)
const { shapeOpenUncensoredBody } = await import('./openuncensored-fetch.js')

const OU = 'openuncensored' as const
const DEFAULT_ID = 'deepseek-v4.1-flash-1214-uncensored'
// An ID the endpoint lists and the picker does not.
const UNLISTED_ID = 'mythomax-l2-13b'
// Shaped like a real key (`ou-` + 59), and not one.
const TEST_KEY = `ou-${'t'.repeat(59)}`

const realFetch = globalThis.fetch
const configBefore = { ...getGlobalConfig() }
const unknownCostBefore = hasUnknownModelCost()

function useOpenUncensored(): void {
  saveGlobalConfig(c => ({ ...c, openUncensoredAuth: { apiKey: TEST_KEY } }))
  setActiveAuthProviderForSession(OU)
}

beforeEach(() => {
  useOpenUncensored()
})

afterAll(() => {
  globalThis.fetch = realFetch
  saveGlobalConfig(c => {
    const { openUncensoredAuth: _removed, ...rest } = c
    return { ...rest, ...configBefore }
  })
  delete (getGlobalConfig() as { openUncensoredAuth?: unknown })
    .openUncensoredAuth
  if (configBefore.openUncensoredAuth) {
    saveGlobalConfig(c => ({
      ...c,
      openUncensoredAuth: configBefore.openUncensoredAuth,
    }))
  }
  setActiveAuthProviderForSession('anthropic')
  if (!unknownCostBefore && hasUnknownModelCost()) resetCostState()
  for (const [k, v] of Object.entries(ENV_BEFORE_FILE)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  if (!HAD_MACRO) delete (globalThis as { MACRO?: unknown }).MACRO
})

describe('registration', () => {
  test('is in the registry under its own ID', () => {
    expect(isAuthProviderId(OU)).toBe(true)
    expect(PROVIDERS[OU].id).toBe(OU)
    expect(ALL_PROVIDERS.filter(p => p.id === OU)).toHaveLength(1)
    expect(getProvider(OU).apiProvider).toBe('openuncensored')
    expect(getProvider(OU).label).toBe('OpenUncensored')
  })

  test('/switch-account resolves the ID and its aliases, case-insensitively', () => {
    for (const arg of ['openuncensored', 'OpenUncensored', 'ou', ' uncensored ']) {
      expect(resolveProviderAlias(arg)).toBe(OU)
    }
    // Control: no alias is loose enough to swallow another provider's name.
    expect(resolveProviderAlias('kimi')).toBe('kimi')
    expect(resolveProviderAlias('open')).toBeUndefined()
  })

  test('the login stores its key under its own config field and nothing else', () => {
    const login = getProvider(OU).apiKeyLogin!
    expect(API_KEY_PATTERN.test(TEST_KEY)).toBe(true)
    const before = { kimiAuth: { apiKey: 'kimi-key' } } as never
    const after = login.storeCredentials(before, TEST_KEY)
    expect(after.openUncensoredAuth).toEqual({ apiKey: TEST_KEY })
    expect(after.kimiAuth).toEqual({ apiKey: 'kimi-key' })
    expect(getProvider(OU).hasCredentials(after)).toBe(true)
    expect(getProvider(OU).hasCredentials(before)).toBe(false)
    expect(inferProviderFromCredentials({ openUncensoredAuth: { apiKey: TEST_KEY } } as never)).toBe(OU)
  })

  test('logout drops that field and leaves the other accounts', () => {
    const logout = getProvider(OU).logout
    if (logout.kind !== 'configKey') throw new Error('expected configKey')
    const cleared = logout.clearCredentials({
      openUncensoredAuth: { apiKey: TEST_KEY },
      kimiAuth: { apiKey: 'kimi-key' },
    } as never)
    expect('openUncensoredAuth' in cleared).toBe(false)
    expect(cleared.kimiAuth).toEqual({ apiKey: 'kimi-key' })
  })

  test('the active account resolves to it once selected', () => {
    expect(getAPIProvider()).toBe('openuncensored')
    expect(getOpenUncensoredAuth()).toEqual({ apiKey: TEST_KEY })
    expect(isOpenUncensoredSubscriber()).toBe(true)
    setActiveAuthProviderForSession('kimi')
    expect(isOpenUncensoredSubscriber()).toBe(false)
  })

  test('the catalog is the six picker models with the DeepSeek flash as default', () => {
    const catalog = getProviderModelCatalog(OU)!
    expect(catalog.models.map(m => m.id)).toEqual([
      'deepseek-v4.1-flash-1214-uncensored',
      'deepseek-v4.1-flash-1214-uncensored-thinking',
      'glm-5.4-uncensored',
      'kimi-k3.1-pro-uncensored',
      'qwen4-35b-a3b-uncensored',
      'qwen4-35b-a3b-uncensored-thinking',
    ])
    expect(catalog.defaultModel).toBe(DEFAULT_ID)
    expect(DEFAULT_OPENUNCENSORED_MODEL).toBe(DEFAULT_ID)
    expect(getDefaultMainLoopModelSetting()).toBe(DEFAULT_ID)
    expect(getSmallFastModel()).toBe(DEFAULT_ID)
    expect(catalog.supportsToolSearch).toBe(false)
  })
})

describe('Claude IDs and aliases resolve to the default model', () => {
  test.each([
    'sonnet',
    'opus',
    'haiku',
    'fable',
    'mythos',
    'best',
    'opusplan',
    'opus[1m]',
    'Sonnet',
    'claude-sonnet-4-5',
    'claude-opus-5-6[1m]',
    'claude-haiku-4-5-20251001',
    'us.anthropic.claude-opus-4-6-v1:0',
    'claude-3-5-haiku@20241022',
    'arn:aws:bedrock:us-east-1:1:inference-profile/us.anthropic.claude-sonnet-4-6',
  ])('%s', id => {
    expect(isClaudeModelId(id)).toBe(true)
    expect(resolveClaudeModelForProvider(id, OU)).toBe(DEFAULT_ID)
  })

  test('an empty model is the default too', () => {
    expect(resolveModelForOpenUncensored(undefined)).toBe(DEFAULT_ID)
    expect(resolveModelForOpenUncensored('')).toBe(DEFAULT_ID)
  })

  test('decided by whose the ID is, not by a family-name substring', () => {
    // `mythos` and `opus` are tiers; IDs that merely contain them are not.
    for (const id of ['mythomax-l2-13b', 'mythos-rp-7b', 'magnum-opus-12b']) {
      expect(isClaudeModelId(id)).toBe(false)
      expect(resolveClaudeModelForProvider(id, OU)).toBe(id)
    }
  })

  test('the account pill shows what will be served', () => {
    expect(getDisplayModelForActiveProvider('claude-sonnet-4-5')).toBe(DEFAULT_ID)
    expect(getDisplayModelForActiveProvider(UNLISTED_ID)).toBe(UNLISTED_ID)
  })
})

describe('other IDs pass through unchanged', () => {
  test.each(OPENUNCENSORED_MODELS.map(m => m.id))('catalog member %s', id => {
    expect(resolveClaudeModelForProvider(id, OU)).toBe(id)
    expect(canProviderServeModel(OU, id)).toBe(true)
    expect(isServableByActiveProvider(id)).toBe(true)
  })

  test.each([
    UNLISTED_ID,
    'llama-4-70b-abliterated',
    'Some/Org-Model:free',
    'deepseek-v4.1-flash-1214-uncensored-v2',
  ])('unlisted %s', id => {
    expect(resolveClaudeModelForProvider(id, OU)).toBe(id)
    expect(canProviderServeModel(OU, id)).toBe(true)
    expect(isServableByActiveProvider(id)).toBe(true)
  })

  test("another account's model is not presumed theirs", () => {
    const foreign = [
      KIMI_MODELS[0].id,
      GROK_MODELS[0].id,
      DEEPSEEK_MODELS[0].id,
      DEFAULT_CODEX_MODEL,
      // Retired by Kimi: owned, though no longer served by anyone.
      'moonshot-v1-8k',
    ]
    for (const id of foreign) {
      expect(isModelOwnedByACatalog(id)).toBe(true)
      expect(canProviderServeModel(OU, id)).toBe(false)
      expect(isServableByActiveProvider(id)).toBe(false)
      expect(resolveClaudeModelForProvider(id, OU)).toBe(DEFAULT_ID)
    }
  })

  test('a Claude ID is not servable, so a pinned one heals to the default', () => {
    expect(canProviderServeModel(OU, 'claude-sonnet-4-5')).toBe(false)
    expect(isServableByActiveProvider('claude-sonnet-4-5')).toBe(false)
    // Aliases always pass: each provider resolves them itself.
    expect(isServableByActiveProvider('sonnet')).toBe(true)
  })
})

describe('accepting unlisted IDs does not become a global ownership claim', () => {
  test('no catalog claims an unlisted ID', () => {
    expect(getProviderModelCatalog(OU)!.acceptsModel(UNLISTED_ID)).toBe(false)
    expect(getProviderModelCatalogForModel(UNLISTED_ID)).toBeUndefined()
    expect(isModelOwnedByACatalog(UNLISTED_ID)).toBe(false)
    expect(getCatalogContextWindowForModel(UNLISTED_ID)).toBeUndefined()
  })

  test('an Anthropic session keeps a custom model ID, and refuses a catalog one', () => {
    setActiveAuthProviderForSession('anthropic')
    expect(isServableByActiveProvider('my-proxy-model')).toBe(true)
    expect(isServableByActiveProvider(DEFAULT_ID)).toBe(false)
  })

  test('providers that list everything they serve are unchanged', () => {
    for (const provider of ['kimi', 'grok', 'deepseek', 'openai-codex'] as const) {
      expect(canProviderServeModel(provider, UNLISTED_ID)).toBe(false)
      expect(canProviderServeModel(provider, DEFAULT_ID)).toBe(false)
      const own = getProviderModelCatalog(provider)!.defaultModel
      expect(canProviderServeModel(provider, own)).toBe(true)
    }
    // No catalog: the caller's own rule applies.
    expect(canProviderServeModel('anthropic', UNLISTED_ID)).toBeUndefined()
    expect(canProviderServeModel('ollama', UNLISTED_ID)).toBeUndefined()
  })

  test('a Kimi session does not adopt an OpenUncensored ID', () => {
    setActiveAuthProviderForSession('kimi')
    expect(isServableByActiveProvider(DEFAULT_ID)).toBe(false)
    expect(isServableByActiveProvider(UNLISTED_ID)).toBe(false)
  })
})

describe('limits', () => {
  test('1M context for the catalog, 131,072 for GLM, the generic window for unlisted IDs', () => {
    expect(getContextWindowForModel(DEFAULT_ID)).toBe(1_000_000)
    expect(getContextWindowForModel('qwen4-35b-a3b-uncensored-thinking')).toBe(1_000_000)
    expect(getContextWindowForModel('glm-5.4-uncensored')).toBe(131_072)
    expect(getContextWindowForModel(UNLISTED_ID)).toBe(200_000)
    // Control: another catalog's window is untouched by the per-model lookup.
    expect(getContextWindowForModel(KIMI_MODELS[0].id)).toBe(
      getProviderModelCatalog('kimi')!.contextWindow,
    )
  })

  test('output tokens fit inside the smallest window', () => {
    const limits = getModelMaxOutputTokens('glm-5.4-uncensored')
    expect(limits).toEqual({ default: 32_000, upperLimit: 64_000 })
    expect(limits.upperLimit).toBeLessThan(131_072)
  })

  test('thinking is offered for every model here, and for no fork provider besides', () => {
    for (const id of [DEFAULT_ID, 'glm-5.4-uncensored', UNLISTED_ID, 'claude-sonnet-4-5']) {
      expect(modelSupportsThinking(id)).toBe(true)
    }
    // Control: the same non-Claude ID under Kimi is still unsupported.
    setActiveAuthProviderForSession('kimi')
    expect(modelSupportsThinking(DEFAULT_ID)).toBe(false)
  })
})

describe('request body shaping', () => {
  test('a Claude ID becomes the default and an absent thinking field is disabled', () => {
    expect(
      shapeOpenUncensoredBody({ model: 'claude-haiku-4-5-20251001', max_tokens: 12 }),
    ).toEqual({
      model: DEFAULT_ID,
      max_tokens: 12,
      thinking: { type: 'disabled' },
    })
  })

  test('a thinking field the caller set is left exactly as it was', () => {
    const enabled = { type: 'enabled', budget_tokens: 31_999 }
    const body = { model: DEFAULT_ID, thinking: enabled }
    // Same object back: nothing to re-serialise.
    expect(shapeOpenUncensoredBody(body)).toBe(body)
    const disabled = { model: DEFAULT_ID, thinking: { type: 'disabled' } }
    expect(shapeOpenUncensoredBody(disabled)).toBe(disabled)
  })

  test('does not mutate what it was given', () => {
    const body = { model: 'sonnet' }
    shapeOpenUncensoredBody(body)
    expect(body).toEqual({ model: 'sonnet' })
  })
})

describe('requests through the client builder', () => {
  type Seen = {
    method: string
    path: string
    search: string
    headers: Headers
    body: Record<string, unknown>
  }

  /**
   * Runs `fn` with a stub standing in for api.openuncensored.com.
   *
   * The stub is reached by rewriting the host in the client's innermost fetch,
   * so the SDK, the count-tokens shim and the shaping wrapper all run exactly
   * as they do in a session, and the path the SDK built from the real base URL
   * is the one asserted on.
   */
  async function withStub(
    fn: (client: Awaited<ReturnType<typeof getAnthropicClient>>, seen: Seen[]) => Promise<void>,
  ): Promise<void> {
    const seen: Seen[] = []
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url)
        const body = (await req.json()) as Record<string, unknown>
        seen.push({
          method: req.method,
          path: url.pathname,
          search: url.search,
          headers: req.headers,
          body,
        })
        // The shape measured from the endpoint, `cost` included.
        return Response.json({
          id: 'msg_stub',
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [{ type: 'text', text: 'OK' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: {
            input_tokens: 9,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 2,
            cost: 0.00000561,
          },
        })
      },
    })
    const hostsRequested: string[] = []
    try {
      const client = await getAnthropicClient({
        maxRetries: 0,
        fetchOverride: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : String(input))
          hostsRequested.push(url.origin)
          return realFetch(
            `http://127.0.0.1:${server.port}${url.pathname}${url.search}`,
            init,
          )
        }) as never,
      })
      await fn(client, seen)
      // Every request the SDK made was addressed to the provider's own host.
      for (const origin of hostsRequested) {
        expect(origin).toBe(OPENUNCENSORED_BASE_URL)
      }
    } finally {
      await server.stop(true)
    }
  }

  const messages = [{ role: 'user' as const, content: 'Reply with exactly: OK' }]

  test('POSTs to /v1/messages — not /v1/v1/messages — with the stored key as Bearer', async () => {
    await withStub(async (client, seen) => {
      const reply = await client.beta.messages.create({
        model: DEFAULT_ID,
        max_tokens: 12,
        messages,
      })
      expect(reply.content).toEqual([{ type: 'text', text: 'OK' }] as never)
      expect(seen).toHaveLength(1)
      expect(seen[0]!.method).toBe('POST')
      expect(seen[0]!.path).toBe('/v1/messages')
      expect(seen[0]!.headers.get('authorization')).toBe(`Bearer ${TEST_KEY}`)
    })
  })

  test('no Anthropic credential from the environment goes with it', async () => {
    expect(process.env.ANTHROPIC_API_KEY).toBe('sk-ant-test-not-a-key')
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe('anthropic-token-not-a-key')
    await withStub(async (client, seen) => {
      await client.beta.messages.create({ model: DEFAULT_ID, max_tokens: 12, messages })
      const headers = seen[0]!.headers
      expect(headers.get('x-api-key')).toBeNull()
      const all = JSON.stringify([...headers.entries()])
      expect(all).not.toContain('sk-ant-test-not-a-key')
      expect(all).not.toContain('anthropic-token-not-a-key')
    })
  })

  test('a Claude ID on the way out is replaced, and thinking is switched off explicitly', async () => {
    await withStub(async (client, seen) => {
      await client.beta.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 12,
        messages,
      })
      expect(seen[0]!.body.model).toBe(DEFAULT_ID)
      expect(seen[0]!.body.thinking).toEqual({ type: 'disabled' })
      // Everything else is the caller's, untouched.
      expect(seen[0]!.body.max_tokens).toBe(12)
      expect(seen[0]!.body.messages).toEqual(messages)
    })
  })

  test('an unlisted ID and a caller-set thinking budget are sent as written', async () => {
    await withStub(async (client, seen) => {
      await client.beta.messages.create({
        model: UNLISTED_ID,
        max_tokens: 300,
        thinking: { type: 'enabled', budget_tokens: 250 },
        messages,
      })
      expect(seen[0]!.body.model).toBe(UNLISTED_ID)
      expect(seen[0]!.body.thinking).toEqual({ type: 'enabled', budget_tokens: 250 })
    })
  })

  test('count_tokens is answered locally and never reaches the endpoint', async () => {
    await withStub(async (client, seen) => {
      const counted = await client.beta.messages.countTokens({
        model: DEFAULT_ID,
        messages: [{ role: 'user', content: 'lorem ipsum dolor sit amet '.repeat(40) }],
      })
      expect(counted.input_tokens).toBeGreaterThan(0)
      expect(seen).toHaveLength(0)
    })
  })

  test('without a stored key the provider builds no client of its own', async () => {
    saveGlobalConfig(c => ({ ...c, openUncensoredAuth: undefined }))
    await withStub(async client => {
      // The fallback is the default Anthropic client, which is what surfaces
      // the auth error — it must not be pointed at the provider's host.
      expect(String(client.baseURL)).not.toContain('openuncensored')
    })
  })
})

describe('cost', () => {
  const usage = (
    input: number,
    output: number,
    cacheRead = 0,
    cacheWrite = 0,
  ) =>
    ({
      input_tokens: input,
      output_tokens: output,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
    }) as never

  test('the default model at the rates the endpoint billed', () => {
    // 32 input + 13 output tokens were billed $0.00002772.
    expect(calculateUSDCost(DEFAULT_ID, usage(32, 13))).toBeCloseTo(0.00002772, 12)
    // $0.33 and $1.32 per million.
    expect(calculateUSDCost(DEFAULT_ID, usage(1_000_000, 0))).toBeCloseTo(0.33, 9)
    expect(calculateUSDCost(DEFAULT_ID, usage(0, 1_000_000))).toBeCloseTo(1.32, 9)
  })

  test('cache reads at the measured $0.015 per million', () => {
    // 256 cached tokens added $0.00000384 to a bill.
    expect(calculateUSDCost(DEFAULT_ID, usage(0, 0, 256))).toBeCloseTo(0.00000384, 12)
  })

  test('a cache write, never observed, is priced as plain input', () => {
    expect(calculateUSDCost(DEFAULT_ID, usage(0, 0, 0, 1_000_000))).toBeCloseTo(0.33, 9)
  })

  test('the -thinking ID bills the same', () => {
    // 37 input + 20 output tokens were billed $0.00003861.
    expect(
      calculateUSDCost('deepseek-v4.1-flash-1214-uncensored-thinking', usage(37, 20)),
    ).toBeCloseTo(0.00003861, 12)
  })

  test('priced models do not mark the session cost as unknown', () => {
    resetCostState()
    calculateUSDCost(DEFAULT_ID, usage(10, 10))
    calculateUSDCost('deepseek-v4.1-flash-1214-uncensored-thinking', usage(10, 10))
    expect(hasUnknownModelCost()).toBe(false)
  })

  test('a Claude alias is priced as the model that served it, not as Claude', () => {
    resetCostState()
    // Sonnet 4.5 is $3 per million input; the request went out as the default.
    const served = getServedModelForCost('claude-sonnet-4-5')
    expect(served).toBe(DEFAULT_ID)
    expect(calculateUSDCost(served, usage(1_000_000, 0))).toBeCloseTo(0.33, 9)
    expect(hasUnknownModelCost()).toBe(false)
    // Control: on an Anthropic account the same ID keeps Claude's price.
    setActiveAuthProviderForSession('anthropic')
    expect(getServedModelForCost('claude-sonnet-4-5')).toBe('claude-sonnet-4-5')
    expect(calculateUSDCost('claude-sonnet-4-5', usage(1_000_000, 0))).toBeCloseTo(3, 9)
  })

  test('the price is fixed when the request is sent, not when the usage arrives', () => {
    // A response still streaming from OpenUncensored when the account moves
    // to Anthropic (this window, or any other: the active account is shared
    // config) is billed by the provider that is serving it.
    const sentOnOpenUncensored = getServedModelForCost('claude-sonnet-4-5')
    setActiveAuthProviderForSession('anthropic')
    expect(
      calculateUSDCost(sentOnOpenUncensored, usage(1_000_000, 0)),
    ).toBeCloseTo(0.33, 9)

    // And the other way round: sent to Anthropic, account moves here.
    const sentOnAnthropic = getServedModelForCost('claude-sonnet-4-5')
    setActiveAuthProviderForSession(OU)
    expect(calculateUSDCost(sentOnAnthropic, usage(1_000_000, 0))).toBeCloseTo(3, 9)
  })

  test('a priced ID costs the same whatever account is active', () => {
    // The half that makes the test above mean something: pricing itself must
    // not look at the active account, or the captured ID would be re-mapped.
    for (const provider of [OU, 'anthropic', 'deepseek', 'openai-codex'] as const) {
      setActiveAuthProviderForSession(provider)
      expect(calculateUSDCost('claude-sonnet-4-5', usage(1_000_000, 0))).toBeCloseTo(3, 9)
      expect(calculateUSDCost(DEFAULT_ID, usage(1_000_000, 0))).toBeCloseTo(0.33, 9)
    }
  })

  test.each([
    'glm-5.4-uncensored',
    'kimi-k3.1-pro-uncensored',
    'qwen4-35b-a3b-uncensored',
    'qwen4-35b-a3b-uncensored-thinking',
    UNLISTED_ID,
  ])('%s has no invented price and takes the unknown-cost path', id => {
    resetCostState()
    calculateUSDCost(id, usage(10, 10))
    expect(hasUnknownModelCost()).toBe(true)
  })
})

describe('a transcript resumed under another backend', () => {
  // What a turn on OpenUncensored leaves in the transcript: the endpoint
  // returns thinking with `signature: ""` (measured), under whatever model ID
  // served it.
  const turn = (model: string, signature: string | undefined) =>
    ({
      type: 'assistant',
      uuid: `${model}-${signature}`,
      message: {
        role: 'assistant',
        model,
        content: [
          {
            type: 'thinking',
            thinking: 'weighing it',
            ...(signature !== undefined && { signature }),
          },
          { type: 'text', text: 'done' },
        ],
      },
    }) as never
  const user = { type: 'user', uuid: 'u', message: { role: 'user', content: 'hi' } } as never
  const blockTypes = (messages: unknown[]) =>
    (messages as { type: string; message: { content: { type: string }[] } }[])
      .filter(m => m.type === 'assistant')
      .map(m => m.message.content.map(b => b.type))

  // A new process: nothing in it ran /switch-account, so the in-session strip
  // never happened and only the request-time one stands between the
  // transcript and the API.
  test('an unlisted ID\'s unsigned thinking does not reach Anthropic', () => {
    setActiveAuthProviderForSession('anthropic')
    // The precondition that makes this the hard case: nothing owns the ID, so
    // the recorded model cannot mark the message as foreign.
    expect(isModelOwnedByACatalog(UNLISTED_ID)).toBe(false)
    expect(isServableByActiveProvider(UNLISTED_ID)).toBe(true)

    const transcript = [user, turn(UNLISTED_ID, '')]
    expect(blockTypes(stripForeignSignatureBlocks(transcript))).toEqual([['text']])
  })

  test('a block with no signature field at all goes the same way', () => {
    setActiveAuthProviderForSession('anthropic')
    expect(
      blockTypes(stripForeignSignatureBlocks([turn(UNLISTED_ID, undefined)])),
    ).toEqual([['text']])
  })

  test('Anthropic keeps the thinking it signed, and its redacted thinking', () => {
    setActiveAuthProviderForSession('anthropic')
    const signed = turn('claude-sonnet-4-5', 'EqQBCkYIAxgC')
    const redacted = {
      type: 'assistant',
      uuid: 'r',
      message: {
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [
          { type: 'redacted_thinking', data: 'opaque' },
          { type: 'text', text: 'done' },
        ],
      },
    } as never
    const transcript = [signed, redacted]
    // Untouched means the same array: the prompt-cache prefix is unchanged.
    expect(stripForeignSignatureBlocks(transcript)).toBe(transcript)
  })

  test('only the unsigned block is dropped from a mixed transcript', () => {
    setActiveAuthProviderForSession('anthropic')
    const signed = turn('claude-sonnet-4-5', 'EqQBCkYIAxgC')
    const out = stripForeignSignatureBlocks([signed, turn(UNLISTED_ID, '')])
    expect(blockTypes(out)).toEqual([['thinking', 'text'], ['text']])
    expect(out[0]).toBe(signed)
  })

  test.each([
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_FOUNDRY',
  ])('%s: dropped too, whatever account is logged in', flag => {
    process.env[flag] = '1'
    try {
      expect(
        blockTypes(stripForeignSignatureBlocks([turn(UNLISTED_ID, '')])),
      ).toEqual([['text']])
    } finally {
      delete process.env[flag]
    }
  })

  test('OpenUncensored gets its own unsigned thinking back', () => {
    // Measured: the endpoint accepts a replayed empty-signature block.
    const transcript = [turn(UNLISTED_ID, ''), turn(DEFAULT_ID, '')]
    expect(stripForeignSignatureBlocks(transcript)).toBe(transcript)
  })

  test('a custom ANTHROPIC_BASE_URL is left alone', () => {
    setActiveAuthProviderForSession('anthropic')
    process.env.ANTHROPIC_BASE_URL = 'https://proxy.example.test'
    try {
      const transcript = [turn(UNLISTED_ID, '')]
      expect(stripForeignSignatureBlocks(transcript)).toBe(transcript)
    } finally {
      delete process.env.ANTHROPIC_BASE_URL
    }
  })

  test('a catalog ID is still stripped whole, by its recorded model', () => {
    // The path that already worked, and must keep working behind a proxy too.
    setActiveAuthProviderForSession('anthropic')
    process.env.ANTHROPIC_BASE_URL = 'https://proxy.example.test'
    try {
      expect(
        blockTypes(stripForeignSignatureBlocks([turn(DEFAULT_ID, '')])),
      ).toEqual([['text']])
    } finally {
      delete process.env.ANTHROPIC_BASE_URL
    }
  })
})

describe('cost of a turn, through the request path', () => {
  /**
   * One streamed turn through queryModel, answered by an in-memory SSE
   * response that reports a million input tokens. `midStream` runs after
   * message_start has been delivered and before the usage arrives.
   */
  async function costOfATurn(
    model: string,
    // Distinct per call: a recorded turn is keyed on its messages, and a
    // repeat would be replayed from the recording without a request.
    prompt: string,
    midStream: () => void,
    // Runs while the first attempt is being refused with a 429, so the turn is
    // answered by a retry on the client that attempt was sent with.
    duringRefusal?: () => void,
  ) {
    const events: [string, unknown][] = [
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            // As measured: no usage until message_delta.
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        },
      ],
      [
        'content_block_start',
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ],
      [
        'content_block_delta',
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
      ],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { input_tokens: 1_000_000, output_tokens: 0 },
        },
      ],
      ['message_stop', { type: 'message_stop' }],
    ]
    const sent: string[] = []
    const encoder = new TextEncoder()
    const before = getTotalCostUSD()
    await queryModelWithoutStreaming({
      messages: [
        { type: 'user', uuid: 'u', message: { role: 'user', content: prompt } },
      ] as never,
      systemPrompt: [] as never,
      thinkingConfig: { type: 'disabled' } as never,
      tools: [],
      signal: new AbortController().signal,
      options: {
        getToolPermissionContext: async () => ({}) as never,
        model,
        isNonInteractiveSession: true,
        querySource: 'sdk' as never,
        agents: [],
        hasAppendSystemPrompt: false,
        mcpTools: [],
        fetchOverride: (async (_input: unknown, init?: RequestInit) => {
          sent.push(JSON.parse(String(init?.body)).model)
          if (duringRefusal && sent.length === 1) {
            duringRefusal()
            return new Response(
              JSON.stringify({
                type: 'error',
                error: { type: 'rate_limit_error', message: 'slow down' },
              }),
              { status: 429, headers: { 'content-type': 'application/json' } },
            )
          }
          let next = 0
          return new Response(
            new ReadableStream({
              pull(controller) {
                if (next === events.length) return controller.close()
                if (next === 1) midStream()
                const [name, data] = events[next++]!
                controller.enqueue(
                  encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`),
                )
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          )
        }) as never,
      },
    })
    return { cost: getTotalCostUSD() - before, sent }
  }

  test('a Claude ID on this account is billed as the model that served it', async () => {
    const { cost, sent } = await costOfATurn('claude-sonnet-4-5', 'first', () => {})
    expect(sent).toEqual([DEFAULT_ID])
    // $0.33 for a million input tokens, not Sonnet's $3.
    expect(cost).toBeCloseTo(0.33, 9)
  })

  test('the account moving mid-stream does not reprice the response', async () => {
    const { cost, sent } = await costOfATurn('claude-sonnet-4-5', 'second', () =>
      setActiveAuthProviderForSession('anthropic'),
    )
    expect(sent).toEqual([DEFAULT_ID])
    expect(cost).toBeCloseTo(0.33, 9)
  })

  test('nor does the account moving between a refused attempt and its retry', async () => {
    // A 429 is retried on the client the first attempt was built with, so the
    // retry is still served here whatever the active account has become.
    const { cost, sent } = await costOfATurn(
      'claude-sonnet-4-5',
      'third',
      () => {},
      () => setActiveAuthProviderForSession('anthropic'),
    )
    expect(sent).toEqual([DEFAULT_ID, DEFAULT_ID])
    expect(cost).toBeCloseTo(0.33, 9)
  })

  test('the client factory reports the account it built from, not the one active when it was called', async () => {
    // The factory awaits before it picks an adapter. Moving the account right
    // after the call starts lands in that gap, so what was active at the call
    // (this account) is not what the client talks to — and the price has to
    // follow the client.
    let reported: string | undefined
    const building = getAnthropicClient({
      maxRetries: 0,
      onServingAccount: account => {
        reported = account
      },
    })
    setActiveAuthProviderForSession('anthropic')
    const client = await building
    expect(client.baseURL).not.toContain('openuncensored')
    expect(reported).toBe('anthropic')

    // Control: left alone, it is this account on both counts.
    setActiveAuthProviderForSession(OU)
    const own = await getAnthropicClient({
      maxRetries: 0,
      onServingAccount: account => {
        reported = account
      },
    })
    expect(own.baseURL).toContain('openuncensored')
    expect(reported).toBe(OU)
  })
})

describe('headers addressed to Anthropic, on a client that talks to another host', () => {
  // Names in mixed case on purpose: the variable is free-form text.
  const CUSTOM = [
    'X-Api-Key: sk-ant-custom-not-a-key',
    'authorization: Bearer custom-bearer-not-a-key',
    'Proxy-Authorization: Basic custom-proxy-not-a-key',
    'COOKIE: session=custom-cookie-not-a-key',
    'X-Gateway-Token: custom-gateway-not-a-key',
    'User-Agent: custom-agent',
  ].join('\n')
  const SECRETS = [
    'sk-ant-custom-not-a-key',
    'custom-bearer-not-a-key',
    'custom-proxy-not-a-key',
    'custom-cookie-not-a-key',
    'custom-gateway-not-a-key',
    'sk-ant-test-not-a-key',
    'anthropic-token-not-a-key',
  ]

  /** One request through the real client; the headers and host it went out with. */
  async function headersOfARequest(model: string) {
    let headers: Headers | undefined
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        headers = req.headers
        return Response.json({
          id: 'msg_stub',
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: 'OK' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        })
      },
    })
    const origins: string[] = []
    process.env.ANTHROPIC_CUSTOM_HEADERS = CUSTOM
    try {
      const client = await getAnthropicClient({
        maxRetries: 0,
        fetchOverride: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : String(input))
          origins.push(url.origin)
          return realFetch(`http://127.0.0.1:${server.port}${url.pathname}`, init)
        }) as never,
      })
      await client.beta.messages.create({
        model,
        max_tokens: 12,
        messages: [{ role: 'user', content: 'hi' }],
      })
    } finally {
      delete process.env.ANTHROPIC_CUSTOM_HEADERS
      await server.stop(true)
    }
    return { headers: headers!, origins }
  }

  function expectNothingOfAnthropics(headers: Headers, ownKey: string): void {
    // The provider's own key, and only that, is the credential.
    expect(headers.get('authorization')).toBe(`Bearer ${ownKey}`)
    expect(headers.get('x-api-key')).toBeNull()
    expect(headers.get('proxy-authorization')).toBeNull()
    expect(headers.get('cookie')).toBeNull()
    expect(headers.get('x-gateway-token')).toBeNull()
    expect(headers.get('user-agent')).not.toBe('custom-agent')
    const all = JSON.stringify([...headers.entries()])
    for (const secret of SECRETS) expect(all).not.toContain(secret)
    // The built-in ones still go.
    expect(headers.get('x-app')).toBe('cli')
  }

  test('OpenUncensored is sent none of ANTHROPIC_CUSTOM_HEADERS', async () => {
    const { headers, origins } = await headersOfARequest(DEFAULT_ID)
    expect(origins).toEqual([OPENUNCENSORED_BASE_URL])
    expectNothingOfAnthropics(headers, TEST_KEY)
  })

  test('nor is Kimi, which is built the same way', async () => {
    saveGlobalConfig(c => ({ ...c, kimiAuth: { apiKey: 'kimi-key-not-a-key' } }))
    setActiveAuthProviderForSession('kimi')
    try {
      const { headers, origins } = await headersOfARequest(KIMI_MODELS[0]!.id)
      expect(origins).toEqual([new URL(KIMI_BASE_URL).origin])
      expectNothingOfAnthropics(headers, 'kimi-key-not-a-key')
    } finally {
      saveGlobalConfig(c => {
        const { kimiAuth: _removed, ...rest } = c
        return rest as typeof c
      })
    }
  })

  test('control: an Anthropic account still gets every one of them', async () => {
    setActiveAuthProviderForSession('anthropic')
    const { headers, origins } = await headersOfARequest('claude-sonnet-4-5')
    expect(origins).toEqual(['https://api.anthropic.com'])
    expect(headers.get('x-gateway-token')).toBe('custom-gateway-not-a-key')
    expect(headers.get('cookie')).toBe('session=custom-cookie-not-a-key')
    expect(headers.get('user-agent')).toBe('custom-agent')
  })

  test('the credential names are dropped in any case, whatever else is passed', () => {
    expect(
      headersForThirdPartyHost({
        'x-app': 'cli',
        Authorization: 'a',
        'X-API-KEY': 'b',
        'x-api-key': 'c',
        'proxy-Authorization': 'd',
        Cookie: 'e',
      }),
    ).toEqual({ 'x-app': 'cli' })
  })
})

describe('thinking, decided for the model that serves the turn', () => {
  // Always-on on Anthropic: `disabled` is a 400 there and a budget is too.
  const ALWAYS_ON = 'claude-fable-5-1'

  /** The `thinking` field one turn through queryModel went out with. */
  async function thinkingSent(
    model: string,
    // Distinct per call — see costOfATurn.
    prompt: string,
    thinkingConfig: unknown,
  ) {
    const bodies: { model: string; thinking?: unknown }[] = []
    const encoder = new TextEncoder()
    const events: [string, unknown][] = [
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        },
      ],
      [
        'content_block_start',
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ],
      [
        'content_block_delta',
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
      ],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      ],
      ['message_stop', { type: 'message_stop' }],
    ]
    await queryModelWithoutStreaming({
      messages: [
        { type: 'user', uuid: 'u', message: { role: 'user', content: prompt } },
      ] as never,
      systemPrompt: [] as never,
      thinkingConfig: thinkingConfig as never,
      tools: [],
      signal: new AbortController().signal,
      options: {
        getToolPermissionContext: async () => ({}) as never,
        model,
        isNonInteractiveSession: true,
        querySource: 'sdk' as never,
        agents: [],
        hasAppendSystemPrompt: false,
        mcpTools: [],
        fetchOverride: (async (_input: unknown, init?: RequestInit) => {
          bodies.push(JSON.parse(String(init?.body)))
          let next = 0
          return new Response(
            new ReadableStream({
              pull(controller) {
                if (next === events.length) return controller.close()
                const [name, data] = events[next++]!
                controller.enqueue(
                  encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`),
                )
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          )
        }) as never,
      },
    })
    expect(bodies).toHaveLength(1)
    return bodies[0]!
  }

  test('thinking switched off stays off when the name asked for is an always-on Claude model', async () => {
    const body = await thinkingSent(ALWAYS_ON, 'thinking-off', { type: 'disabled' })
    expect(body.model).toBe(DEFAULT_ID)
    // Not { type: 'adaptive' }: the model serving this is not the one named.
    expect(body.thinking).toEqual({ type: 'disabled' })
  })

  test('CLAUDE_CODE_DISABLE_THINKING is honoured for the same request', async () => {
    process.env.CLAUDE_CODE_DISABLE_THINKING = '1'
    try {
      const body = await thinkingSent(ALWAYS_ON, 'thinking-env-off', { type: 'adaptive' })
      expect(body.model).toBe(DEFAULT_ID)
      expect(body.thinking).toEqual({ type: 'disabled' })
    } finally {
      delete process.env.CLAUDE_CODE_DISABLE_THINKING
    }
  })

  test('switched on, it goes as a budget — the form this endpoint was measured taking', async () => {
    const body = await thinkingSent(ALWAYS_ON, 'thinking-on', {
      type: 'enabled',
      budgetTokens: 2_000,
    })
    expect(body.model).toBe(DEFAULT_ID)
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 2_000 })
  })

  test('control: on an Anthropic account the same model keeps thinking on regardless', async () => {
    setActiveAuthProviderForSession('anthropic')
    process.env.CLAUDE_CODE_DISABLE_THINKING = '1'
    try {
      const body = await thinkingSent(ALWAYS_ON, 'thinking-anthropic', { type: 'disabled' })
      expect(body.model).toBe(ALWAYS_ON)
      expect(body.thinking).toEqual({ type: 'adaptive' })
    } finally {
      delete process.env.CLAUDE_CODE_DISABLE_THINKING
    }
  })
})
