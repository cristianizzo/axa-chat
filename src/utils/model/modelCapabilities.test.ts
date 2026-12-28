import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Bedrock profile matching, max effort, structured-outputs capability, and
 * [1m]-tagged modelOverrides resolving to the right registry entry.
 *
 * Expected lists are copied from Anthropic's docs, not derived from the
 * registry, so a registry edit that drifts from the docs fails here:
 * - build-with-claude/effort, "Models that support max and xhigh": "Claude 4.7
 *   and later models support both levels. The only other models that support
 *   max are Claude Mythos Preview, Claude Opus 4.6, and Claude Sonnet 4.6."
 *   "Default effort level": Opus 5.6, Opus 5.5, Sonnet 5.6 and Haiku 5.5
 *   default to medium; every other model that supports effort, to high.
 * - build-with-claude/structured-outputs, "Availability": every model. JSON
 *   outputs (`output_config.format`) and strict tool use need no beta header.
 *
 * Hermetic setup as in requestCompat.test.ts: a throwaway CLAUDE_CONFIG_DIR
 * (a write to the real config hijacks a live session), bare mode with a fake
 * API key, and a fetch that records each request instead of sending it.
 */
process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'axa-modelcaps-'))
process.env.CLAUDE_CODE_SIMPLE = '1'
process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-key'
;(globalThis as { MACRO?: unknown }).MACRO ??= {
  VERSION: '0.0.0-test',
  BUILD_TIME: new Date().toISOString(),
}

const { setActiveAuthProviderForSession } = await import(
  '../activeAuthProvider.js'
)
const { findFirstMatch } = await import('./bedrock.js')
const { ALL_MODEL_CONFIGS } = await import('./configs.js')
const { MODEL_REGISTRY } = await import('./registry.js')
const {
  modelSupportsMaxEffort,
  resolveAppliedEffort,
  getApiDefaultEffortLevel,
} = await import('../effort.js')
const { modelSupportsStructuredOutputs, modelSendsStructuredOutputsBetaHeader } =
  await import('../betas.js')
const { STRUCTURED_OUTPUTS_BETA_HEADER } = await import(
  '../../constants/betas.js'
)
const { sideQuery } = await import('../sideQuery.js')
const { setFlagSettingsInline } = await import('../../bootstrap/state.js')
const { resetSettingsCache } = await import('../settings/settingsCache.js')
const { getCanonicalName } = await import('./model.js')
const { resolveRequestTemperature, rejectsForcedToolUse } = await import(
  './requestCompat.js'
)
const { getClassifierThinkingConfig } = await import(
  '../permissions/yoloClassifier.js'
)

const ENV_KEYS = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'USER_TYPE',
]

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k]
  setActiveAuthProviderForSession('anthropic')
})

describe('findFirstMatch: Bedrock profile matching', () => {
  const configs = Object.values(ALL_MODEL_CONFIGS)

  // Longer IDs first is the order that broke the plain substring test: the
  // later version is found before the earlier one it contains.
  const longestFirst = configs
    .map(c => c.bedrock)
    .sort((a, b) => b.length - a.length || b.localeCompare(a))

  test.each(configs.map(c => [c.firstParty, c.bedrock] as const))(
    '%s resolves to its own profile when longer IDs come first',
    (firstParty, bedrock) => {
      expect(findFirstMatch(longestFirst, firstParty)).toBe(bedrock)
      expect(findFirstMatch([...longestFirst].reverse(), firstParty)).toBe(
        bedrock,
      )
    },
  )

  test.each([
    ['claude-mythos-5', 'global.anthropic.claude-mythos-5-1'],
    ['claude-mythos-5', 'global.anthropic.claude-mythos-5-2'],
    ['claude-fable-5', 'anthropic.claude-fable-5-1'],
    ['claude-fable-5', 'global.anthropic.claude-fable-5-2'],
    ['claude-opus-5', 'anthropic.claude-opus-5-5'],
    ['claude-opus-5', 'global.anthropic.claude-opus-5-6'],
    ['claude-sonnet-5', 'anthropic.claude-sonnet-5-5'],
    ['claude-sonnet-5', 'global.anthropic.claude-sonnet-5-6'],
    ['claude-opus-4', 'us.anthropic.claude-opus-4-1-20250805-v1:0'],
  ])('%s does not match the later version %s', (id, profile) => {
    expect(findFirstMatch([profile], id)).toBeNull()
  })

  test.each([
    ['claude-mythos-5', 'global.anthropic.claude-mythos-5'],
    ['claude-opus-4-6', 'eu.anthropic.claude-opus-4-6-v1'],
    ['claude-sonnet-5', 'us.anthropic.claude-sonnet-5:0'],
    ['claude-opus-5', 'anthropic.claude-opus-5@20260101'],
    [
      'claude-haiku-4-5-20251001',
      'us.anthropic.claude-haiku-4-5-20251001-v1:0',
    ],
  ])('%s still matches its own profile %s', (id, profile) => {
    expect(findFirstMatch([profile], id)).toBe(profile)
  })

  test('skips a version-continued hit and takes a later boundary hit', () => {
    const profile =
      'arn:aws:bedrock:us-east-1::claude-opus-5-6/global.anthropic.claude-opus-5'
    expect(findFirstMatch([profile], 'claude-opus-5')).toBe(profile)
  })

  // The 3P not-found fallback (errors.ts) suggests mythos5 for a failing
  // Mythos 5.1. With 5.1 listed first, both used to resolve to the same
  // profile, so the suggestion sent the user back to what had just failed.
  test('Mythos 5 and Mythos 5.1 resolve to different profiles', () => {
    const profiles = [
      'global.anthropic.claude-mythos-5-1',
      'global.anthropic.claude-mythos-5',
      'global.anthropic.claude-mythos-5-2',
    ]
    const m5 = findFirstMatch(profiles, ALL_MODEL_CONFIGS.mythos5.firstParty)
    const m51 = findFirstMatch(profiles, ALL_MODEL_CONFIGS.mythos51.firstParty)
    expect(m5).toBe('global.anthropic.claude-mythos-5')
    expect(m51).toBe('global.anthropic.claude-mythos-5-1')
  })
})

// Every registered model at 4.7 or later, plus the two named pre-4.7 models.
const MAX_EFFORT = [
  'claude-opus-4-6',
  'claude-sonnet-4-6',
  'claude-opus-4-7',
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-opus-5-5',
  'claude-opus-5-6',
  'claude-sonnet-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5-6',
  'claude-haiku-5-5',
  'claude-fable-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
  'claude-mythos-5',
  'claude-mythos-5-1',
  'claude-mythos-5-2',
]
const NO_MAX_EFFORT = ['claude-opus-4-5', 'claude-sonnet-4-5', 'claude-haiku-4-5']

describe('max effort', () => {
  test('the two lists cover the whole registry', () => {
    expect([...MAX_EFFORT, ...NO_MAX_EFFORT].sort()).toEqual(
      MODEL_REGISTRY.map(d => d.canonical).sort(),
    )
  })

  test.each(MAX_EFFORT)('%s supports max, and an explicit max is kept', m => {
    expect(modelSupportsMaxEffort(m)).toBe(true)
    expect(resolveAppliedEffort(m, 'max')).toBe('max')
  })

  test.each(NO_MAX_EFFORT)('%s does not support max (control)', m => {
    expect(modelSupportsMaxEffort(m)).toBe(false)
    expect(resolveAppliedEffort(m, 'max')).toBe('high')
  })
})

describe('API default effort', () => {
  test.each([
    ['claude-opus-5-6', 'medium'],
    ['claude-opus-5-5', 'medium'],
    ['claude-sonnet-5-6', 'medium'],
    ['claude-haiku-5-5', 'medium'],
    ['claude-opus-5', 'high'],
    ['claude-sonnet-5-5', 'high'],
    ['claude-fable-5-2', 'high'],
    ['claude-mythos-5-1', 'high'],
  ] as const)('%s defaults to %s', (m, level) => {
    expect(getApiDefaultEffortLevel(m)).toBe(level)
  })
})

// The models that sent the structured-outputs beta header before the
// capability and the header were split. The header set must not change.
const HEADER_BEFORE_SPLIT = [
  'claude-haiku-4-5',
  'claude-opus-4-5',
  'claude-opus-4-6',
  'claude-sonnet-4-5',
  'claude-sonnet-4-6',
  'claude-haiku-5-5',
]

describe('structured outputs', () => {
  test.each(MODEL_REGISTRY.map(d => d.canonical))(
    '%s supports structured outputs (so strict: true survives)',
    m => {
      expect(modelSupportsStructuredOutputs(m)).toBe(true)
    },
  )

  test('the beta header goes to exactly the pre-split set', () => {
    const sent = MODEL_REGISTRY.map(d => d.canonical).filter(m =>
      modelSendsStructuredOutputsBetaHeader(m),
    )
    expect(sent.sort()).toEqual([...HEADER_BEFORE_SPLIT].sort())
  })

  test('unregistered Opus 4.1 keeps capability and header together', () => {
    expect(modelSupportsStructuredOutputs('claude-opus-4-1')).toBe(true)
    expect(modelSendsStructuredOutputsBetaHeader('claude-opus-4-1')).toBe(true)
  })

  test('Bedrock keeps both off, as before', () => {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    expect(modelSupportsStructuredOutputs('claude-opus-5-6')).toBe(false)
    expect(modelSendsStructuredOutputsBetaHeader('claude-opus-4-6')).toBe(false)
  })
})

// modelOverrides can map a model to an opaque deployment name. The [1m] tag a
// user appends to it used to defeat the exact-value override match, so every
// registry check fell back to its default: on Opus 5.6, temperature 0 and a
// forced tool_choice went out and the API answered 400.
describe('opaque modelOverrides with a [1m] tag', () => {
  function withOverrides(overrides: Record<string, string>) {
    setFlagSettingsInline({ modelOverrides: overrides })
    resetSettingsCache()
  }
  afterEach(() => {
    setFlagSettingsInline(null)
    resetSettingsCache()
  })

  test('tag appended to a bare override value resolves', () => {
    withOverrides({ 'claude-opus-5-6': 'Prod' })
    expect(getCanonicalName('Prod')).toBe('claude-opus-5-6')
    expect(getCanonicalName('Prod[1m]')).toBe('claude-opus-5-6')
  })

  test('request checks see Opus 5.6 through the tagged override', () => {
    withOverrides({ 'claude-opus-5-6': 'Prod' })
    expect(resolveRequestTemperature('Prod[1m]', 0)).toBeUndefined()
    expect(rejectsForcedToolUse('Prod[1m]')).toBe(true)
    expect(getApiDefaultEffortLevel('Prod[1m]')).toBe('medium')
    expect(getClassifierThinkingConfig('Prod[1m]')).toEqual([
      undefined,
      2048,
      undefined,
    ])
  })

  test('tag baked into the override value still resolves as written', () => {
    withOverrides({ 'claude-opus-5': 'arn:deploy/opus[1m]' })
    expect(getCanonicalName('arn:deploy/opus[1m]')).toBe('claude-opus-5')
  })

  test('an ID that resolves neither way is returned unchanged', () => {
    withOverrides({ 'claude-opus-5-6': 'Prod' })
    expect(getCanonicalName('Other[1m]')).toBe('other[1m]')
  })
})

describe('sideQuery output_format request shape', () => {
  const realFetch = globalThis.fetch
  afterAll(() => {
    globalThis.fetch = realFetch
  })

  async function send(model: string) {
    const sent: Array<{ body: Record<string, unknown>; betas: string }> = []
    globalThis.fetch = (async (
      _input: unknown,
      init?: { body?: unknown; headers?: unknown },
    ) => {
      const betas = new Headers(init?.headers as HeadersInit).get(
        'anthropic-beta',
      )
      sent.push({ body: JSON.parse(String(init?.body)), betas: betas ?? '' })
      return new Response(
        JSON.stringify({
          id: 'msg_test',
          type: 'message',
          role: 'assistant',
          model: 'test',
          content: [{ type: 'text', text: '{"ok":true}' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as unknown as typeof fetch
    await sideQuery({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      output_format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
          additionalProperties: false,
        },
      },
      maxRetries: 0,
      querySource: 'permission_explainer',
    })
    expect(sent).toHaveLength(1)
    return sent[0]!
  }

  test('Opus 5.6 sends output_config.format with no structured-outputs beta', async () => {
    const { body, betas } = await send('claude-opus-5-6')
    expect(body.output_config).toMatchObject({ format: { type: 'json_schema' } })
    expect(betas).not.toContain(STRUCTURED_OUTPUTS_BETA_HEADER)
  })

  test('Opus 4.6 still sends the beta header (control)', async () => {
    const { body, betas } = await send('claude-opus-4-6')
    expect(body.output_config).toMatchObject({ format: { type: 'json_schema' } })
    expect(betas).toContain(STRUCTURED_OUTPUTS_BETA_HEADER)
  })
})
