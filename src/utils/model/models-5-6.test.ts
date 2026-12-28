import { beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Catalog coverage for Opus 5.6 / Sonnet 5.6 / Fable 5.2 / Mythos 5.1 / Mythos 5.2.
 *
 * CLAUDE_CONFIG_DIR must point at a throwaway dir before any module that can
 * touch config is evaluated — a write to the real config hijacks a live
 * session — so everything below is imported dynamically after it is set.
 */
process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'axa-models56-'))

const { setActiveAuthProviderForSession } = await import(
  '../activeAuthProvider.js'
)
const { getModelCosts } = await import('../modelCost.js')
const { getContextWindowForModel, getModelMaxOutputTokens, modelSupports1M } =
  await import('../context.js')
const { CONTEXT_1M_BETA_HEADER } = await import('../../constants/betas.js')
const { getModelDescriptor, isAlwaysOnThinkingModel } = await import(
  './registry.js'
)
const { getRefusalFallbackModel, parseUserSpecifiedModel, getCanonicalName } =
  await import('./model.js')
const { getDisplayedEffortLevel, getModelDefaultEffortLevel } = await import(
  '../effort.js'
)
const { ALL_MODEL_CONFIGS } = await import('./configs.js')
const { isUltrathinkEnabled } = await import('../thinking.js')
const { getClassifierThinkingConfig } = await import(
  '../permissions/yoloClassifier.js'
)

const ENV_KEYS = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_DISABLE_1M_CONTEXT',
  'USER_TYPE',
]

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k]
  setActiveAuthProviderForSession('anthropic')
})

const usage = { input_tokens: 0, output_tokens: 0 } as never

describe('pricing', () => {
  test.each([
    ['claude-opus-5-6', 4, 20, 0.2],
    ['claude-sonnet-5-6', 2, 10, 0.1],
    ['claude-fable-5-2', 8, 40, 0.2],
    ['claude-fable-5-1', 10, 50, 0.25],
    ['claude-mythos-5-1', 10, 50, 0.25],
    ['claude-mythos-5-2', 8, 40, 0.2],
  ])('%s costs $%d/$%d, cache read $%d', (model, input, output, read) => {
    const c = getModelCosts(model, usage)
    expect(c.inputTokens).toBe(input)
    expect(c.outputTokens).toBe(output)
    expect(c.promptCacheReadTokens).toBe(read)
  })

  test('a provider-prefixed Bedrock ID prices like the first-party ID', () => {
    expect(getModelCosts('global.anthropic.claude-opus-5-6', usage)).toEqual(
      getModelCosts('claude-opus-5-6', usage),
    )
  })
})

describe('context window and output', () => {
  test.each([
    'claude-opus-5-6',
    'claude-sonnet-5-6',
    'claude-fable-5-2',
    'claude-mythos-5-1',
    'claude-mythos-5-2',
  ])('%s supports 1M context', model => {
    expect(modelSupports1M(model)).toBe(true)
    expect(getContextWindowForModel(model, [CONTEXT_1M_BETA_HEADER])).toBe(
      1_000_000,
    )
    expect(getContextWindowForModel(`${model}[1m]`)).toBe(1_000_000)
  })

  test('Opus 5.6 output upper limit is 128K', () => {
    expect(getModelMaxOutputTokens('claude-opus-5-6').upperLimit).toBe(128_000)
  })
})

describe('registry substring ordering', () => {
  test.each([
    ['claude-opus-5-6', 'claude-opus-5-6'],
    ['claude-opus-5-5', 'claude-opus-5-5'],
    ['claude-opus-5', 'claude-opus-5'],
    ['global.anthropic.claude-opus-5-6', 'claude-opus-5-6'],
    ['claude-sonnet-5-6', 'claude-sonnet-5-6'],
    ['claude-sonnet-5-5', 'claude-sonnet-5-5'],
    ['claude-mythos-5-2', 'claude-mythos-5-2'],
    ['claude-mythos-5-1', 'claude-mythos-5-1'],
    ['claude-mythos-5', 'claude-mythos-5'],
    ['claude-fable-5-2', 'claude-fable-5-2'],
  ])('%s resolves to the %s descriptor', (id, canonical) => {
    expect(getModelDescriptor(id)?.canonical).toBe(canonical)
    expect(getCanonicalName(id)).toBe(canonical)
  })
})

describe('always-on thinking', () => {
  test.each([
    'claude-opus-5-6',
    'claude-opus-5-5',
    'claude-sonnet-5-6',
    'claude-sonnet-5-5',
    'claude-fable-5-2',
    'claude-mythos-5-1',
    'claude-mythos-5-2',
  ])('%s is always-on', model => {
    expect(isAlwaysOnThinkingModel(model)).toBe(true)
    // The auto-mode classifier must not send thinking:{type:'disabled'}, and
    // must not send temperature 0 either: with thinking on the API accepts
    // only temperature 1, so the field is omitted.
    expect(getClassifierThinkingConfig(model)).toEqual([
      undefined,
      2048,
      undefined,
    ])
  })

  test.each(['claude-opus-5', 'claude-haiku-5-5', 'claude-opus-4-6'])(
    '%s is not always-on',
    model => {
      expect(isAlwaysOnThinkingModel(model)).toBe(false)
      expect(getClassifierThinkingConfig(model)).toEqual([false, 0, 0])
    },
  )
})

describe('aliases and defaults (first-party)', () => {
  test('opus → Opus 5.6, sonnet → Sonnet 5.6, mythos → Mythos 5.2', () => {
    expect(parseUserSpecifiedModel('opus')).toBe('claude-opus-5-6')
    expect(parseUserSpecifiedModel('sonnet')).toBe('claude-sonnet-5-6')
    expect(parseUserSpecifiedModel('mythos')).toBe('claude-mythos-5-2')
    expect(parseUserSpecifiedModel('opus[1m]')).toBe('claude-opus-5-6[1m]')
  })

  test('3P keeps the lagging defaults', () => {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    expect(parseUserSpecifiedModel('opus')).not.toContain('opus-5-6')
    expect(parseUserSpecifiedModel('sonnet')).not.toContain('sonnet-5-6')
  })

  test('refusal fallback steps Opus 5.6 down to Opus 5.5', () => {
    expect(getRefusalFallbackModel('claude-opus-5-6')).toBe('claude-opus-5-5')
    expect(getRefusalFallbackModel('claude-opus-5-6[1m]')).toBe(
      'claude-opus-5-5[1m]',
    )
  })
})

describe('displayed effort uses the model API default when none is sent', () => {
  test('Opus 5.6 / Sonnet 5.6 show medium, Fable 5.2 shows high', () => {
    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'unset'
    expect(getDisplayedEffortLevel('claude-opus-5-6', undefined)).toBe('medium')
    expect(getDisplayedEffortLevel('claude-sonnet-5-6', undefined)).toBe(
      'medium',
    )
    expect(getDisplayedEffortLevel('claude-fable-5-2', undefined)).toBe('high')
  })

  // The /model picker and the effort callout show "the model's default";
  // with nothing sent, they must agree with the status bar, which reads the
  // same registry field.
  //
  // `apiDefault` is the registry value, shown whenever no effort is sent.
  // `releaseDefault` is what the picker shows under the ULTRATHINK build flag
  // (release and dev-full builds), where every effort-capable model defaults
  // to medium (getDefaultEffortForModel). Fable 5.2 is the row where the two
  // differ; Opus 4.1 takes no effort, so the flag leaves it alone. ULTRATHINK
  // is a compile-time feature(): plain `bun test` checks the first arm,
  // `bun test --feature=ULTRATHINK` the second.
  test.each([
    ['claude-opus-5-6', 'medium', 'medium'],
    ['claude-sonnet-5-6', 'medium', 'medium'],
    ['claude-haiku-5-5', 'medium', 'medium'],
    ['claude-fable-5-2', 'high', 'medium'],
    ['claude-opus-4-1', 'high', 'high'],
  ] as const)(
    '%s model default effort is %s (%s under ULTRATHINK)',
    (model, apiDefault, releaseDefault) => {
      expect(getModelDefaultEffortLevel(model)).toBe(
        isUltrathinkEnabled() ? releaseDefault : apiDefault,
      )
      process.env.CLAUDE_CODE_EFFORT_LEVEL = 'unset'
      expect(getDisplayedEffortLevel(model, undefined)).toBe(apiDefault)
    },
  )
})

describe('Bedrock fallback IDs', () => {
  // AnthropicBedrock targets bedrock-runtime, where these models are
  // published only as the global cross-region inference profile.
  test.each(['opus56', 'sonnet56', 'mythos51', 'mythos52', 'fable52'] as const)(
    '%s uses the global. inference profile',
    key => {
      expect(ALL_MODEL_CONFIGS[key].bedrock).toStartWith('global.anthropic.')
    },
  )
})
