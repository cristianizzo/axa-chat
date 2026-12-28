import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Sampling-parameter and forced-tool-use rules for Claude models.
 *
 * Expected lists are copied from Anthropic's docs, not derived from the
 * registry, so a registry edit that drifts from the docs fails here:
 * - thinking/reference/configuration, "Sampling parameters": on
 *   anthropic-version 2023-06-01, 4.7 and later accept temperature only 1.
 * - tool-use/define-tools, "Forcing tool use": the eight models below return a
 *   400 for tool_choice `tool` and `any` regardless of thinking.
 *
 * Hermetic setup, before any module that can touch config or credentials is
 * evaluated: a throwaway CLAUDE_CONFIG_DIR (a write to the real config hijacks
 * a live session), and bare mode with a fake API key so the client never reads
 * the keychain or refreshes an OAuth token. The network is replaced by a fetch
 * that records the request body.
 *
 * bun test runs every file in one process, so everything this file changes in
 * process.env is put back to its value from before the file loaded (restored,
 * not deleted) in afterAll. Without that, the Bedrock tests below left
 * CLAUDE_CODE_USE_BEDROCK set and later files resolved models for Bedrock.
 */
const ENV_KEYS = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'AWS_REGION',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'CLAUDE_CODE_TEST_FIXTURES_ROOT',
  'CLAUDE_CODE_DISABLE_THINKING',
  'CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'USER_TYPE',
]
const FILE_ENV_KEYS = [
  ...ENV_KEYS,
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_SIMPLE',
  'ANTHROPIC_API_KEY',
]
type EnvSnapshot = Record<string, string | undefined>
function snapshotEnv(keys: readonly string[]): EnvSnapshot {
  return Object.fromEntries(keys.map(k => [k, process.env[k]]))
}
function restoreEnv(snapshot: EnvSnapshot): void {
  for (const [k, v] of Object.entries(snapshot)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}
const ENV_BEFORE_FILE = snapshotEnv(FILE_ENV_KEYS)
const HAD_MACRO = 'MACRO' in globalThis

process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'axa-reqcompat-'))
process.env.CLAUDE_CODE_SIMPLE = '1'
process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-key'
// Build-time define the request logger reads; cli.tsx installs the same
// fallback for unbundled runs.
;(globalThis as { MACRO?: unknown }).MACRO ??= {
  VERSION: '0.0.0-test',
  BUILD_TIME: new Date().toISOString(),
}

const { setActiveAuthProviderForSession } = await import(
  '../activeAuthProvider.js'
)
const { MODEL_REGISTRY, acceptsCustomTemperature, supportsForcedToolUse } =
  await import('./registry.js')
const { resolveRequestTemperature, resolveRequestToolChoice } = await import(
  './requestCompat.js'
)
const { sideQuery } = await import('../sideQuery.js')
const { classifyYoloAction, formatActionForClassifier } = await import(
  '../permissions/yoloClassifier.js'
)
const { getEmptyToolPermissionContext } = await import('../../Tool.js')
const { queryModelWithoutStreaming } = await import(
  '../../services/api/claude.js'
)
const { asSystemPrompt } = await import('../systemPromptType.js')
const { countMessagesTokensWithAPI, countTokensViaHaikuFallback } =
  await import('../../services/tokenEstimation.js')
const {
  INFERENCE_PROFILE_RETRY_MS,
  resetInferenceProfileLookupsForTesting,
  resolveBedrockRequestModel,
} = await import('./bedrock.js')
const { toolToAPISchema } = await import('../api.js')
const { getCanonicalName } = await import('./model.js')
const { setFlagSettingsInline } = await import('../../bootstrap/state.js')
const { resetSettingsCache } = await import('../settings/settingsCache.js')
const { clearToolSchemaCache } = await import('../toolSchemaCache.js')
const { getGlobalConfig, saveGlobalConfig } = await import('../config.js')
const { z } = await import('zod/v4')

const realFetch = globalThis.fetch
let sentBodies: Array<Record<string, unknown>> = []

function sseReply(text: string): Response {
  const events: Array<[string, unknown]> = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg_test',
          type: 'message',
          role: 'assistant',
          model: 'test',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
    ],
    [
      'content_block_start',
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
    ],
    [
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ]
  return new Response(
    events
      .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
      .join(''),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
}

function installCapturingFetch(replyText: string): void {
  sentBodies = []
  globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body))
    sentBodies.push(body)
    if (body.stream) return sseReply(replyText)
    return new Response(
      JSON.stringify({
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'test',
        content: [{ type: 'text', text: replyText }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as unknown as typeof fetch
}

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k]
  setActiveAuthProviderForSession('anthropic')
})

afterAll(() => {
  globalThis.fetch = realFetch
  restoreEnv(ENV_BEFORE_FILE)
  if (!HAD_MACRO) delete (globalThis as { MACRO?: unknown }).MACRO
  // Profile resolutions are process-wide; a later file must not inherit the
  // backing models (or the failed lookups) this file's stub server produced.
  resetInferenceProfileLookupsForTesting()
  clearToolSchemaCache()
})

// "Claude 4.7 and later models" — every registered model at or past 4.7.
const FIXED_TEMPERATURE = [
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
  // Mythos Preview's own page: temperature only 1, top_p only 0.99.
  'claude-mythos-preview',
]
// Accept 0–1 with thinking off. Sonnet 4.5 is pre-4.7 too.
const CUSTOM_TEMPERATURE = [
  'claude-opus-4-6',
  'claude-sonnet-4-6',
  'claude-opus-4-5',
  'claude-haiku-4-5',
  'claude-sonnet-4-5',
]
const NO_FORCED_TOOL_USE = [
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-mythos-5-2',
  'claude-mythos-5-1',
  'claude-opus-5-6',
  'claude-opus-5-5',
  'claude-sonnet-5-6',
  'claude-sonnet-5-5',
]

describe('acceptsCustomTemperature', () => {
  test.each(FIXED_TEMPERATURE)('%s accepts only the default', model => {
    expect(acceptsCustomTemperature(model)).toBe(false)
  })
  test.each(CUSTOM_TEMPERATURE)('%s accepts a custom temperature', model => {
    expect(acceptsCustomTemperature(model)).toBe(true)
  })
  test('the two lists cover every registered model', () => {
    expect(
      MODEL_REGISTRY.map(d => d.canonical).sort(),
    ).toEqual([...FIXED_TEMPERATURE, ...CUSTOM_TEMPERATURE].sort())
  })
  test.each(['claude-opus-4-1', 'gpt-5.2-codex', 'deepseek-chat', 'grok-4'])(
    'unregistered %s keeps the caller value',
    model => {
      expect(acceptsCustomTemperature(model)).toBe(true)
    },
  )
})

describe('supportsForcedToolUse', () => {
  test('exactly the eight documented models reject it', () => {
    expect(
      MODEL_REGISTRY.filter(d => !d.supportsForcedToolUse)
        .map(d => d.canonical)
        .sort(),
    ).toEqual([...NO_FORCED_TOOL_USE].sort())
  })
  test.each(NO_FORCED_TOOL_USE)('%s rejects forced tool use', model => {
    expect(supportsForcedToolUse(model)).toBe(false)
  })
  // Fable 5 and Mythos 5 are not on the docs list; the others are controls.
  test.each([
    'claude-fable-5',
    'claude-mythos-5',
    'claude-opus-5',
    'claude-sonnet-5',
    'claude-haiku-5-5',
    'claude-opus-4-6',
    'claude-opus-4-1',
  ])('%s accepts forced tool use', model => {
    expect(supportsForcedToolUse(model)).toBe(true)
  })
})

describe('resolveRequestTemperature', () => {
  test('drops 0 for Opus 5.6 on Anthropic', () => {
    expect(resolveRequestTemperature('claude-opus-5-6', 0)).toBeUndefined()
  })
  test('drops it for a Bedrock ID behind the cloud override', () => {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    expect(
      resolveRequestTemperature('global.anthropic.claude-opus-5-6', 0),
    ).toBeUndefined()
  })
  test('control: Opus 4.6 keeps temperature 0', () => {
    expect(resolveRequestTemperature('claude-opus-4-6', 0)).toBe(0)
  })
  test('a non-Anthropic backend keeps it even for a Claude-family ID', () => {
    // DeepSeek/Grok/Codex translate Claude IDs and read `temperature` off the
    // body; they are not bound by Anthropic's sampling rules.
    setActiveAuthProviderForSession('deepseek')
    expect(resolveRequestTemperature('claude-opus-5-6', 0)).toBe(0)
  })
})

describe('resolveRequestToolChoice', () => {
  const forced = { type: 'tool' as const, name: 'explain_command' }
  test('downgrades a forced tool to auto with an instruction on Opus 5.6', () => {
    const r = resolveRequestToolChoice('claude-opus-5-6', forced)
    expect(r.toolChoice).toEqual({ type: 'auto' })
    expect(r.instruction).toContain('explain_command')
  })
  test('downgrades `any` too', () => {
    const r = resolveRequestToolChoice('claude-sonnet-5-6', { type: 'any' })
    expect(r.toolChoice).toEqual({ type: 'auto' })
    expect(r.instruction).toBeDefined()
  })
  test('control: Fable 5 keeps the forced tool', () => {
    expect(resolveRequestToolChoice('claude-fable-5', forced)).toEqual({
      toolChoice: forced,
    })
  })
  test('leaves auto alone', () => {
    expect(
      resolveRequestToolChoice('claude-opus-5-6', { type: 'auto' }),
    ).toEqual({ toolChoice: { type: 'auto' } })
  })
  test('a non-Anthropic backend keeps the forced tool', () => {
    setActiveAuthProviderForSession('grok')
    expect(resolveRequestToolChoice('claude-opus-5-6', forced)).toEqual({
      toolChoice: forced,
    })
  })
})

describe('sideQuery request shape', () => {
  const tool = {
    name: 'explain_command',
    description: 'x',
    input_schema: { type: 'object' as const, properties: {} },
  }
  async function send(model: string) {
    installCapturingFetch('ok')
    await sideQuery({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [tool],
      tool_choice: { type: 'tool', name: 'explain_command' },
      temperature: 0,
      maxRetries: 0,
      querySource: 'permission_explainer',
    })
    expect(sentBodies).toHaveLength(1)
    return sentBodies[0]!
  }

  test('claude-opus-5-6: no temperature, no forced tool_choice', async () => {
    const body = await send('claude-opus-5-6')
    expect(body.model).toBe('claude-opus-5-6')
    expect('temperature' in body).toBe(false)
    expect('top_p' in body).toBe(false)
    expect(body.tool_choice).toEqual({ type: 'auto' })
    const system = body.system as Array<{ text: string }>
    expect(system.at(-1)!.text).toContain('`explain_command` tool')
  })

  test('control: claude-opus-4-6 keeps temperature 0 and the forced tool', async () => {
    const body = await send('claude-opus-4-6')
    expect(body.temperature).toBe(0)
    expect(body.tool_choice).toEqual({
      type: 'tool',
      name: 'explain_command',
    })
  })
})

describe('auto mode classifier routing', () => {
  const bash = {
    name: 'Bash',
    aliases: [],
    toAutoClassifierInput: (i: { command: string }) => i.command,
  } as never
  async function classify(model: string, reply: string) {
    process.env.ANTHROPIC_MODEL = model
    installCapturingFetch(reply)
    return classifyYoloAction(
      [],
      formatActionForClassifier('Bash', { command: 'ls' }),
      [bash],
      getEmptyToolPermissionContext(),
      new AbortController().signal,
    )
  }

  test('Opus 5.6 takes the XML path: no tool_choice, no temperature', async () => {
    const result = await classify('claude-opus-5-6', '<block>no</block>')
    expect(sentBodies.length).toBeGreaterThan(0)
    for (const body of sentBodies) {
      expect('tool_choice' in body).toBe(false)
      expect('tools' in body).toBe(false)
      expect('temperature' in body).toBe(false)
    }
    expect(result.shouldBlock).toBe(false)
  })

  test('Opus 5.6: a reply with no verdict blocks, never allows', async () => {
    const result = await classify('claude-opus-5-6', 'I am not sure.')
    expect(result.shouldBlock).toBe(true)
  })

  test('control: Fable 5 keeps the forced tool path', async () => {
    await classify('claude-fable-5', 'no tool call')
    expect(sentBodies).toHaveLength(1)
    expect(sentBodies[0]!.tool_choice).toEqual({
      type: 'tool',
      name: 'classify_result',
    })
  })
})

describe('main request builder (claude.ts) request shape', () => {
  // Same options as the skill-improvement and API-query hooks, which ask for
  // temperature 0 with thinking disabled.
  async function send(
    model: string,
    toolChoice?: { type: 'tool'; name: string },
    {
      thinkingConfig = { type: 'disabled' },
      effortValue,
    }: {
      thinkingConfig?: { type: 'disabled' } | { type: 'adaptive' }
      effortValue?: 'low' | 'high' | 'max'
    } = {},
  ) {
    installCapturingFetch('done')
    // Under NODE_ENV=test this path goes through the VCR, which replays a
    // fixture keyed on the messages and otherwise writes one under the cwd. A
    // fresh empty root per call forces a real (captured) request and keeps
    // fixtures out of the checkout.
    process.env.CLAUDE_CODE_TEST_FIXTURES_ROOT = mkdtempSync(
      join(tmpdir(), 'axa-reqcompat-vcr-'),
    )
    await queryModelWithoutStreaming({
      messages: [],
      systemPrompt: asSystemPrompt(['test']),
      thinkingConfig,
      tools: [],
      signal: new AbortController().signal,
      options: {
        getToolPermissionContext: async () => getEmptyToolPermissionContext(),
        model,
        toolChoice,
        isNonInteractiveSession: true,
        hasAppendSystemPrompt: false,
        temperatureOverride: 0,
        effortValue,
        agents: [],
        querySource: 'skill_improvement_apply',
        mcpTools: [],
      },
    } as never)
    expect(sentBodies.length).toBeGreaterThan(0)
    return sentBodies.at(-1)!
  }

  test('Haiku 5.5 with thinking off: no temperature', async () => {
    const body = await send('claude-haiku-5-5')
    expect('temperature' in body).toBe(false)
  })

  test('control: Haiku 4.5 with thinking off keeps temperature 0', async () => {
    const body = await send('claude-haiku-4-5')
    expect(body.temperature).toBe(0)
  })

  // WebSearchTool's shape: a forced tool through the main builder.
  test('Opus 5.6: a forced tool_choice goes out as auto', async () => {
    const body = await send('claude-opus-5-6', {
      type: 'tool',
      name: 'web_search',
    })
    expect(body.tool_choice).toEqual({ type: 'auto' })
    expect('temperature' in body).toBe(false)
  })

  test('control: Fable 5 keeps the forced tool_choice', async () => {
    const body = await send('claude-fable-5', {
      type: 'tool',
      name: 'web_search',
    })
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'web_search' })
  })

  // Opus 4.5 has effort but no adaptive thinking: effort rides alongside a
  // budget, and `max`, which it lacks, goes out as `high`.
  test('Opus 4.5: output_config.effort alongside budget thinking', async () => {
    const body = await send('claude-opus-4-5', undefined, {
      thinkingConfig: { type: 'adaptive' },
      effortValue: 'max',
    })
    expect(body.output_config).toMatchObject({ effort: 'high' })
    expect(body.thinking).toMatchObject({ type: 'enabled' })
  })

  test('control: Haiku 4.5 sends no effort', async () => {
    const body = await send('claude-haiku-4-5', undefined, {
      thinkingConfig: { type: 'adaptive' },
      effortValue: 'low',
    })
    expect(
      (body.output_config as Record<string, unknown> | undefined)?.effort,
    ).toBeUndefined()
  })

  // CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING asks for a budget. That is only
  // honoured where the API accepts `enabled`; elsewhere it is a 400, so the
  // request keeps adaptive thinking.
  describe('with CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING', () => {
    beforeEach(() => {
      process.env.CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING = '1'
    })

    test.each([
      // Reject `enabled`, and are not always-on: these used to get a budget.
      ['claude-opus-4-7', 'adaptive'],
      ['claude-opus-4-8', 'adaptive'],
      ['claude-opus-5', 'adaptive'],
      ['claude-sonnet-5', 'adaptive'],
      ['claude-haiku-5-5', 'adaptive'],
      // Always-on and reject `enabled`: unchanged.
      ['claude-fable-5', 'adaptive'],
      // Always-on but accept `enabled`: the opt-out is honoured.
      ['claude-mythos-preview', 'enabled'],
      // Accept both: the opt-out is honoured, as before.
      ['claude-opus-4-6', 'enabled'],
    ] as const)('%s sends %s thinking', async (model, type) => {
      const body = await send(model, undefined, {
        thinkingConfig: { type: 'adaptive' },
      })
      expect((body.thinking as { type: string }).type).toBe(type)
    })
  })

  test('Mythos Preview: thinking off still sends adaptive, and no temperature', async () => {
    const body = await send('claude-mythos-preview')
    expect(body.thinking).toEqual({ type: 'adaptive' })
    expect('temperature' in body).toBe(false)
  })
})

// Token counting replays the conversation, thinking blocks included, so it has
// to send a `thinking` parameter, and the same thinking-types table applies.
describe('token count request shape', () => {
  async function count(model: string) {
    installCapturingFetch('unused')
    process.env.ANTHROPIC_MODEL = model
    process.env.CLAUDE_CODE_TEST_FIXTURES_ROOT = mkdtempSync(
      join(tmpdir(), 'axa-reqcompat-vcr-'),
    )
    await countMessagesTokensWithAPI(
      [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'hm', signature: 'sig' },
            { type: 'text', text: 'hello' },
          ],
        },
        { role: 'user', content: 'again' },
      ],
      [],
    )
    expect(sentBodies).toHaveLength(1)
    return sentBodies[0]!
  }

  test.each([
    ['claude-opus-5', 'adaptive'],
    ['claude-haiku-5-5', 'adaptive'],
    ['claude-mythos-preview', 'enabled'],
    // Control: accepts a budget, so the shape is unchanged.
    ['claude-opus-4-6', 'enabled'],
  ] as const)('%s counts with %s thinking', async (model, type) => {
    const body = await count(model)
    expect((body.thinking as { type: string }).type).toBe(type)
  })
})

/**
 * Bedrock counts through the AWS SDK, not fetch. A local server stands in for
 * both Bedrock endpoints the path calls: GetInferenceProfile (control plane,
 * resolves an application inference profile to its backing model) and
 * CountTokens (runtime, carries the request body under test). An application
 * profile ARN names no model, so only the resolved backing model can tell the
 * registry whether a budget is accepted.
 */
describe('Bedrock token count with an application inference profile', () => {
  async function countViaProfile(profileId: string, backingModel: string) {
    const countBodies: Array<Record<string, unknown>> = []
    const countedModelIds: string[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const path = decodeURIComponent(new URL(req.url).pathname)
        if (req.method === 'GET' && path.startsWith('/inference-profiles/')) {
          return Response.json({
            inferenceProfileId: profileId,
            models: [
              {
                modelArn: `arn:aws:bedrock:us-east-1::foundation-model/${backingModel}`,
              },
            ],
          })
        }
        const m = path.match(/^\/model\/(.+)\/count-tokens$/)
        if (req.method === 'POST' && m) {
          countedModelIds.push(m[1]!)
          const { input } = (await req.json()) as {
            input: { invokeModel: { body: string } }
          }
          countBodies.push(
            JSON.parse(Buffer.from(input.invokeModel.body, 'base64').toString()),
          )
          return Response.json({ inputTokens: 42 })
        }
        return new Response('unexpected', { status: 404 })
      },
    })
    const envBefore = snapshotEnv(ENV_KEYS)
    try {
      process.env.CLAUDE_CODE_USE_BEDROCK = '1'
      process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH = '1'
      process.env.ANTHROPIC_BEDROCK_BASE_URL = `http://127.0.0.1:${server.port}`
      process.env.AWS_REGION = 'us-east-1'
      process.env.ANTHROPIC_MODEL = `arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/${profileId}`
      process.env.CLAUDE_CODE_TEST_FIXTURES_ROOT = mkdtempSync(
        join(tmpdir(), 'axa-reqcompat-vcr-'),
      )
      const tokens = await countMessagesTokensWithAPI(
        [
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'hm', signature: 'sig' },
              { type: 'text', text: 'hello' },
            ],
          },
          { role: 'user', content: 'again' },
        ],
        [],
      )
      return { tokens, countBodies, countedModelIds }
    } finally {
      restoreEnv(envBefore)
      server.stop(true)
    }
  }

  test('a profile backed by Opus 5 counts with adaptive thinking', async () => {
    const { tokens, countBodies, countedModelIds } = await countViaProfile(
      'opus5profile',
      'anthropic.claude-opus-5-v1:0',
    )
    expect(countedModelIds).toEqual(['anthropic.claude-opus-5-v1:0'])
    expect(countBodies).toHaveLength(1)
    expect(countBodies[0]!.thinking).toEqual({ type: 'adaptive' })
    expect(tokens).toBe(42)
  })

  // Control: same path, a backing model that accepts a budget keeps one.
  test('a profile backed by Opus 4.6 counts with a thinking budget', async () => {
    const { countBodies } = await countViaProfile(
      'opus46profile',
      'anthropic.claude-opus-4-6-v1:0',
    )
    expect(countBodies).toHaveLength(1)
    expect((countBodies[0]!.thinking as { type: string }).type).toBe('enabled')
  })
})

/**
 * The main request builder, sideQuery and the auto-mode classifier on Bedrock
 * with an application inference profile ARN as the model. The ARN names no
 * model; every per-model rule (thinking type, temperature, forced tool_choice)
 * has to come from the profile's backing model, resolved through
 * GetInferenceProfile before the request is built.
 *
 * A local server answers GetInferenceProfile (the AWS SDK control-plane
 * client, which does not go through fetch) and counts the lookups; the
 * Messages request itself goes through the capturing fetch. Each test uses its
 * own profile ID, because a resolved lookup is cached per process on purpose.
 */
describe('Bedrock application inference profile on the request path', () => {
  type Stub = { lookups: string[]; arn: (id: string) => string }
  async function withProfileStub(
    backingByProfile: Record<string, string | null>,
    fn: (stub: Stub) => Promise<void>,
  ) {
    const lookups: string[] = []
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const path = decodeURIComponent(new URL(req.url).pathname)
        const m = path.match(/^\/inference-profiles\/(.+)$/)
        if (req.method === 'GET' && m) {
          const id = m[1]!.slice(m[1]!.lastIndexOf('/') + 1)
          lookups.push(id)
          const backing = backingByProfile[id]
          if (!backing) {
            // A 4xx, which the SDK does not retry, so `lookups` counts our
            // calls rather than its retry attempts.
            return new Response('{"message":"denied"}', {
              status: 403,
              headers: { 'x-amzn-errortype': 'AccessDeniedException' },
            })
          }
          return Response.json({
            inferenceProfileId: id,
            models: [
              {
                modelArn: `arn:aws:bedrock:us-east-1::foundation-model/${backing}`,
              },
            ],
          })
        }
        return new Response('unexpected', { status: 404 })
      },
    })
    // Snapshot every key a test body may also set (ANTHROPIC_MODEL,
    // DISABLE_ADAPTIVE, ...), not just the four set here.
    const envBefore = snapshotEnv(ENV_KEYS)
    try {
      process.env.CLAUDE_CODE_USE_BEDROCK = '1'
      process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH = '1'
      process.env.ANTHROPIC_BEDROCK_BASE_URL = `http://127.0.0.1:${server.port}`
      process.env.AWS_REGION = 'us-east-1'
      await fn({
        lookups,
        arn: id =>
          `arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/${id}`,
      })
    } finally {
      restoreEnv(envBefore)
      server.stop(true)
    }
  }

  async function mainRequest(
    model: string,
    thinkingConfig: { type: 'disabled' } | { type: 'adaptive' },
  ) {
    installCapturingFetch('done')
    process.env.CLAUDE_CODE_TEST_FIXTURES_ROOT = mkdtempSync(
      join(tmpdir(), 'axa-reqcompat-vcr-'),
    )
    await queryModelWithoutStreaming({
      messages: [],
      systemPrompt: asSystemPrompt(['test']),
      thinkingConfig,
      tools: [],
      signal: new AbortController().signal,
      options: {
        getToolPermissionContext: async () => getEmptyToolPermissionContext(),
        model,
        toolChoice: { type: 'tool', name: 'web_search' },
        isNonInteractiveSession: true,
        hasAppendSystemPrompt: false,
        temperatureOverride: 0,
        agents: [],
        querySource: 'skill_improvement_apply',
        mcpTools: [],
      },
    } as never)
    expect(sentBodies.length).toBeGreaterThan(0)
    return sentBodies.at(-1)!
  }

  test('main builder: Opus 5.6 profile gets adaptive thinking, no temperature, no forced tool', async () => {
    await withProfileStub(
      { opus56main: 'anthropic.claude-opus-5-6' },
      async ({ arn, lookups }) => {
        const body = await mainRequest(arn('opus56main'), { type: 'disabled' })
        expect(body.thinking).toEqual({ type: 'adaptive' })
        expect('temperature' in body).toBe(false)
        expect(body.tool_choice).toEqual({ type: 'auto' })

        // Cached: a second turn on the same profile makes no second lookup.
        await mainRequest(arn('opus56main'), { type: 'disabled' })
        expect(lookups).toEqual(['opus56main'])
      },
    )
  })

  test.each([
    // Opus 5 rejects a budget, so the opt-out cannot apply.
    ['opus5optout', 'anthropic.claude-opus-5-v1:0', 'adaptive'],
    // Control: Opus 4.6 accepts a budget and honours the opt-out.
    ['opus46optout', 'anthropic.claude-opus-4-6-v1:0', 'enabled'],
  ] as const)(
    'main builder with DISABLE_ADAPTIVE: %s (%s) sends %s thinking',
    async (id, backing, type) => {
      process.env.CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING = '1'
      await withProfileStub({ [id]: backing }, async ({ arn }) => {
        const body = await mainRequest(arn(id), { type: 'adaptive' })
        const thinking = body.thinking as {
          type: string
          budget_tokens?: number
        }
        expect(thinking.type).toBe(type)
        if (type === 'enabled') {
          expect(thinking.budget_tokens).toBeGreaterThan(0)
        }
      })
    },
  )

  async function sideRequest(model: string) {
    installCapturingFetch('ok')
    await sideQuery({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [
        {
          name: 'explain_command',
          description: 'x',
          input_schema: { type: 'object' as const, properties: {} },
        },
      ],
      tool_choice: { type: 'tool', name: 'explain_command' },
      temperature: 0,
      maxRetries: 0,
      querySource: 'permission_explainer',
    })
    expect(sentBodies).toHaveLength(1)
    return sentBodies[0]!
  }

  test('sideQuery: Opus 5.6 profile drops temperature and the forced tool', async () => {
    await withProfileStub(
      { opus56side: 'anthropic.claude-opus-5-6' },
      async ({ arn }) => {
        const body = await sideRequest(arn('opus56side'))
        expect('temperature' in body).toBe(false)
        expect(body.tool_choice).toEqual({ type: 'auto' })
      },
    )
  })

  test('sideQuery control: Opus 4.6 profile keeps temperature 0 and the forced tool', async () => {
    await withProfileStub(
      { opus46side: 'anthropic.claude-opus-4-6-v1:0' },
      async ({ arn }) => {
        const body = await sideRequest(arn('opus46side'))
        expect(body.temperature).toBe(0)
        expect(body.tool_choice).toEqual({
          type: 'tool',
          name: 'explain_command',
        })
      },
    )
  })

  test('classifier: Opus 5.6 profile takes the XML path (no tool_choice)', async () => {
    await withProfileStub(
      { opus56yolo: 'anthropic.claude-opus-5-6' },
      async ({ arn }) => {
        process.env.ANTHROPIC_MODEL = arn('opus56yolo')
        installCapturingFetch('<block>no</block>')
        await classifyYoloAction(
          [],
          formatActionForClassifier('Bash', { command: 'ls' }),
          [
            {
              name: 'Bash',
              aliases: [],
              toAutoClassifierInput: (i: { command: string }) => i.command,
            } as never,
          ],
          getEmptyToolPermissionContext(),
          new AbortController().signal,
        )
        expect(sentBodies.length).toBeGreaterThan(0)
        for (const body of sentBodies) {
          expect('tool_choice' in body).toBe(false)
          expect('temperature' in body).toBe(false)
        }
      },
    )
  })

  test('a failed lookup falls back without throwing, and is retried after the retry interval', async () => {
    const backing: Record<string, string | null> = { flakyprofile: null }
    await withProfileStub(backing, async ({ arn, lookups }) => {
      const body = await sideRequest(arn('flakyprofile'))
      // Unregistered model string: the request goes out as it did before.
      expect(body.temperature).toBe(0)
      expect(body.tool_choice).toEqual({
        type: 'tool',
        name: 'explain_command',
      })
      // Inside the retry interval a failing profile costs no further call.
      await sideRequest(arn('flakyprofile'))
      expect(lookups).toEqual(['flakyprofile'])

      // The failure was transient (an expired SSO session, throttling): the
      // profile now resolves, and once the interval has passed the next
      // request looks it up again and gets the backing model's rules.
      backing.flakyprofile = 'anthropic.claude-opus-5-6'
      setSystemTime(new Date(Date.now() + INFERENCE_PROFILE_RETRY_MS + 1_000))
      try {
        const after = await sideRequest(arn('flakyprofile'))
        expect(lookups).toEqual(['flakyprofile', 'flakyprofile'])
        expect('temperature' in after).toBe(false)
        expect(after.tool_choice).toEqual({ type: 'auto' })
        // Resolved now, so cached for good: no third call.
        await sideRequest(arn('flakyprofile'))
        expect(lookups).toHaveLength(2)
      } finally {
        setSystemTime()
      }
    })
  })

  test('two concurrent requests share one GetInferenceProfile call', async () => {
    await withProfileStub(
      { concurrentprofile: 'anthropic.claude-opus-5-6' },
      async ({ arn, lookups }) => {
        const [a, b] = await Promise.all([
          resolveBedrockRequestModel(arn('concurrentprofile')),
          resolveBedrockRequestModel(`${arn('concurrentprofile')}[1m]`),
        ])
        expect(a).toBe('anthropic.claude-opus-5-6')
        expect(b).toBe('anthropic.claude-opus-5-6')
        expect(lookups).toEqual(['concurrentprofile'])
      },
    )
  })

  // An explicit modelOverrides entry outranks the resolved backing model, and
  // the [1m] tag must not change which one wins. Here the profile is really
  // backed by Opus 4.6 and the user's override says Opus 5.6.
  describe('modelOverrides vs the resolved backing model', () => {
    afterEach(() => {
      setFlagSettingsInline(null)
      resetSettingsCache()
    })

    test.each([
      // [profile id, override (keyed by spelling), expected for arn, for arn[1m]]
      ['precplain', 'plain', 'claude-opus-5-6', 'claude-opus-5-6'],
      // Control: no override, so the backing model answers for both.
      ['precnone', 'none', 'claude-opus-4-6', 'claude-opus-4-6'],
    ] as const)(
      '%s: override on %s ARN -> arn=%s, arn[1m]=%s',
      async (id, override, plainExpected, taggedExpected) => {
        await withProfileStub(
          { [id]: 'anthropic.claude-opus-4-6-v1:0' },
          async ({ arn }) => {
            if (override === 'plain') {
              setFlagSettingsInline({
                modelOverrides: { 'claude-opus-5-6': arn(id) },
              })
              resetSettingsCache()
            }
            await resolveBedrockRequestModel(arn(id))
            expect(getCanonicalName(arn(id))).toBe(plainExpected)
            expect(getCanonicalName(`${arn(id)}[1m]`)).toBe(taggedExpected)
          },
        )
      },
    )
  })

  // countTokensViaHaikuFallback picks its own model (Sonnet on Bedrock when
  // the messages carry thinking), so it resolves that model's profile itself.
  test.each([
    ['opus56fallback', 'anthropic.claude-opus-5-6', 'adaptive'],
    // Control: a backing model that accepts a budget keeps one.
    ['opus46fallback', 'anthropic.claude-opus-4-6-v1:0', 'enabled'],
  ] as const)(
    'count_tokens fallback: %s (%s) counts with %s thinking',
    async (id, backingModel, type) => {
      await withProfileStub({ [id]: backingModel }, async ({ arn }) => {
        process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = arn(id)
        installCapturingFetch('ok')
        await countTokensViaHaikuFallback(
          [
            { role: 'user', content: 'hi' },
            {
              role: 'assistant',
              content: [
                { type: 'thinking', thinking: 'hm', signature: 'sig' },
                { type: 'text', text: 'hello' },
              ],
            },
            { role: 'user', content: 'again' },
          ],
          [],
        )
        expect(sentBodies).toHaveLength(1)
        expect((sentBodies[0]!.thinking as { type: string }).type).toBe(type)
      })
    },
  )

  // The tool-schema cache is session-scoped. A strict tool rendered against
  // an unresolved profile (e.g. by /context before the first request) must not
  // pin `strict` off once the profile resolves.
  test.each([
    ['opus56strict', 'anthropic.claude-opus-5-6', true],
    // Control: a backing model without structured outputs never gets strict.
    ['haiku35strict', 'anthropic.claude-3-5-haiku-20241022-v1:0', false],
  ] as const)(
    'tool schema: %s (%s) strict=%p after the profile resolves',
    async (id, backingModel, strict) => {
      const overridesBefore = getGlobalConfig().growthBookOverrides
      clearToolSchemaCache()
      try {
        await withProfileStub({ [id]: backingModel }, async ({ arn }) => {
          // tengu_tool_pear on, through the documented config override.
          process.env.USER_TYPE = 'ant'
          saveGlobalConfig(c => ({
            ...c,
            growthBookOverrides: {
              ...c.growthBookOverrides,
              tengu_tool_pear: true,
            },
          }))
          const tool = {
            name: `StrictProbe_${id}`,
            strict: true,
            inputSchema: z.object({ a: z.string() }),
            prompt: async () => 'probe',
          } as never
          const options = {
            getToolPermissionContext: async () =>
              getEmptyToolPermissionContext(),
            tools: [],
            agents: [],
            model: arn(id),
          } as never
          const early = await toolToAPISchema(tool, options)
          expect('strict' in early).toBe(false)

          await resolveBedrockRequestModel(arn(id))
          const later = await toolToAPISchema(tool, options)
          expect('strict' in later).toBe(strict)
        })
      } finally {
        saveGlobalConfig(c => ({ ...c, growthBookOverrides: overridesBefore }))
        clearToolSchemaCache()
      }
    },
  )
})
