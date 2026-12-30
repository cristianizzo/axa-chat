import {
  DEFAULT_CODEX_MODEL,
  type CodexModelId,
} from 'src/config/codex.js'
import type { ModelName } from './model.js'
import type { APIProvider } from './providers.js'

// Ollama, DeepSeek, Kimi, Grok and OpenUncensored have no column in the builtin
// config table — they don't use the Anthropic model ID rewriting scheme.
// getBuiltinModelStrings falls back to firstParty for Ollama; the others use
// their own catalogs entirely. Note this is not about the request shape: Kimi
// and OpenUncensored speak Anthropic and still belong here, because the table
// maps one Claude model
// across backends and there is no Kimi model that is Claude Sonnet 4.5 under
// another name. Grok's translating fetch adapter rewrites any inbound `claude-*`
// id to grok-4.6, so there is no Grok column to keep in sync either.
//
// Declared as a value, not just a type argument, because the fallback in
// getBuiltinModelStrings has to make the same distinction at runtime and used
// to do it with a second, hand-maintained copy of this list.
const PROVIDERS_WITHOUT_MODEL_CONFIG = [
  'ollama',
  'deepseek',
  'kimi',
  'grok',
  'openuncensored',
] as const satisfies readonly APIProvider[]

/** A provider that is a column in {@link ModelConfig}. */
export type ModelConfigProvider = Exclude<
  APIProvider,
  (typeof PROVIDERS_WITHOUT_MODEL_CONFIG)[number]
>

export type ModelConfig = Record<ModelConfigProvider, ModelName>

/**
 * Whether the config table has a column for this provider.
 *
 * A new {@link APIProvider} cannot slip past this: leaving it out of
 * {@link PROVIDERS_WITHOUT_MODEL_CONFIG} makes it a required column, and every
 * `satisfies ModelConfig` below fails to compile until it has one.
 *
 * @param provider - The provider to test
 * @returns Whether {@link ModelConfig} can be indexed by it
 */
export function hasModelConfigColumn(
  provider: APIProvider,
): provider is ModelConfigProvider {
  return !(PROVIDERS_WITHOUT_MODEL_CONFIG as readonly string[]).includes(
    provider,
  )
}

// @[MODEL LAUNCH]: Add a new CLAUDE_*_CONFIG constant here. Double check the correct model strings
// here since the pattern may change.

export const CLAUDE_3_7_SONNET_CONFIG = {
  firstParty: 'claude-3-7-sonnet-20250219',
  bedrock: 'us.anthropic.claude-3-7-sonnet-20250219-v1:0',
  vertex: 'claude-3-7-sonnet@20250219',
  foundry: 'claude-3-7-sonnet',
  openai: 'claude-3-7-sonnet-20250219',
} as const satisfies ModelConfig

export const CLAUDE_3_5_V2_SONNET_CONFIG = {
  firstParty: 'claude-3-5-sonnet-20241022',
  bedrock: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
  vertex: 'claude-3-5-sonnet-v2@20241022',
  foundry: 'claude-3-5-sonnet',
  openai: 'claude-3-5-sonnet-20241022',
} as const satisfies ModelConfig

export const CLAUDE_3_5_HAIKU_CONFIG = {
  firstParty: 'claude-3-5-haiku-20241022',
  bedrock: 'us.anthropic.claude-3-5-haiku-20241022-v1:0',
  vertex: 'claude-3-5-haiku@20241022',
  foundry: 'claude-3-5-haiku',
  openai: 'claude-3-5-haiku-20241022',
} as const satisfies ModelConfig

export const CLAUDE_HAIKU_4_5_CONFIG = {
  firstParty: 'claude-haiku-4-5-20251001',
  bedrock: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  vertex: 'claude-haiku-4-5@20251001',
  foundry: 'claude-haiku-4-5',
  openai: 'claude-haiku-4-5-20251001',
} as const satisfies ModelConfig

export const CLAUDE_SONNET_4_CONFIG = {
  firstParty: 'claude-sonnet-4-20250514',
  bedrock: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
  vertex: 'claude-sonnet-4@20250514',
  foundry: 'claude-sonnet-4',
  openai: 'claude-sonnet-4-20250514',
} as const satisfies ModelConfig

export const CLAUDE_SONNET_4_5_CONFIG = {
  firstParty: 'claude-sonnet-4-5-20250929',
  bedrock: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
  vertex: 'claude-sonnet-4-5@20250929',
  foundry: 'claude-sonnet-4-5',
  openai: 'claude-sonnet-4-5-20250929',
} as const satisfies ModelConfig

export const CLAUDE_OPUS_4_CONFIG = {
  firstParty: 'claude-opus-4-20250514',
  bedrock: 'us.anthropic.claude-opus-4-20250514-v1:0',
  vertex: 'claude-opus-4@20250514',
  foundry: 'claude-opus-4',
  openai: 'claude-opus-4-20250514',
} as const satisfies ModelConfig

export const CLAUDE_OPUS_4_1_CONFIG = {
  firstParty: 'claude-opus-4-1-20250805',
  bedrock: 'us.anthropic.claude-opus-4-1-20250805-v1:0',
  vertex: 'claude-opus-4-1@20250805',
  foundry: 'claude-opus-4-1',
  openai: 'claude-opus-4-1-20250805',
} as const satisfies ModelConfig

export const CLAUDE_OPUS_4_5_CONFIG = {
  firstParty: 'claude-opus-4-5-20251101',
  bedrock: 'us.anthropic.claude-opus-4-5-20251101-v1:0',
  vertex: 'claude-opus-4-5@20251101',
  foundry: 'claude-opus-4-5',
  openai: 'claude-opus-4-5-20251101',
} as const satisfies ModelConfig

export const CLAUDE_OPUS_4_6_CONFIG = {
  firstParty: 'claude-opus-4-6',
  bedrock: 'us.anthropic.claude-opus-4-6-v1',
  vertex: 'claude-opus-4-6',
  foundry: 'claude-opus-4-6',
  openai: 'claude-opus-4-6',
} as const satisfies ModelConfig

export const CLAUDE_SONNET_4_6_CONFIG = {
  firstParty: 'claude-sonnet-4-6',
  bedrock: 'us.anthropic.claude-sonnet-4-6',
  vertex: 'claude-sonnet-4-6',
  foundry: 'claude-sonnet-4-6',
  openai: 'claude-sonnet-4-6',
} as const satisfies ModelConfig

export const CLAUDE_OPUS_4_7_CONFIG = {
  firstParty: 'claude-opus-4-7',
  bedrock: 'anthropic.claude-opus-4-7',
  vertex: 'claude-opus-4-7',
  foundry: 'claude-opus-4-7',
  openai: 'claude-opus-4-7',
} as const satisfies ModelConfig

export const CLAUDE_OPUS_4_8_CONFIG = {
  firstParty: 'claude-opus-4-8',
  bedrock: 'anthropic.claude-opus-4-8',
  vertex: 'claude-opus-4-8',
  foundry: 'claude-opus-4-8',
  openai: 'claude-opus-4-8',
} as const satisfies ModelConfig

export const CLAUDE_SONNET_5_CONFIG = {
  firstParty: 'claude-sonnet-5',
  bedrock: 'anthropic.claude-sonnet-5',
  vertex: 'claude-sonnet-5',
  foundry: 'claude-sonnet-5',
  openai: 'claude-sonnet-5',
} as const satisfies ModelConfig

export const CLAUDE_FABLE_5_CONFIG = {
  firstParty: 'claude-fable-5',
  bedrock: 'anthropic.claude-fable-5',
  vertex: 'claude-fable-5',
  foundry: 'claude-fable-5',
  openai: 'claude-fable-5',
} as const satisfies ModelConfig

export const CLAUDE_FABLE_5_1_CONFIG = {
  firstParty: 'claude-fable-5-1',
  bedrock: 'anthropic.claude-fable-5-1',
  vertex: 'claude-fable-5-1',
  foundry: 'claude-fable-5-1',
  openai: 'claude-fable-5-1',
} as const satisfies ModelConfig

// Bedrock: Anthropic's model docs publish only the `global.` cross-region
// inference profile for Fable 5.2 (no bare `anthropic.` foundation ID), so the
// fallback carries that form. Runtime resolution still prefers a matching
// profile from the account's own list (modelStrings.ts findFirstMatch).
export const CLAUDE_FABLE_5_2_CONFIG = {
  firstParty: 'claude-fable-5-2',
  bedrock: 'global.anthropic.claude-fable-5-2',
  vertex: 'claude-fable-5-2',
  foundry: 'claude-fable-5-2',
  openai: 'claude-fable-5-2',
} as const satisfies ModelConfig

export const CLAUDE_MYTHOS_5_CONFIG = {
  firstParty: 'claude-mythos-5',
  bedrock: 'anthropic.claude-mythos-5',
  vertex: 'claude-mythos-5',
  foundry: 'claude-mythos-5',
  openai: 'claude-mythos-5',
} as const satisfies ModelConfig

export const CLAUDE_OPUS_5_CONFIG = {
  firstParty: 'claude-opus-5',
  bedrock: 'anthropic.claude-opus-5',
  vertex: 'claude-opus-5',
  foundry: 'claude-opus-5',
  openai: 'claude-opus-5',
} as const satisfies ModelConfig

export const CLAUDE_OPUS_5_5_CONFIG = {
  firstParty: 'claude-opus-5-5',
  bedrock: 'anthropic.claude-opus-5-5',
  vertex: 'claude-opus-5-5',
  foundry: 'claude-opus-5-5',
  openai: 'claude-opus-5-5',
} as const satisfies ModelConfig

export const CLAUDE_SONNET_5_5_CONFIG = {
  firstParty: 'claude-sonnet-5-5',
  bedrock: 'anthropic.claude-sonnet-5-5',
  vertex: 'claude-sonnet-5-5',
  foundry: 'claude-sonnet-5-5',
  openai: 'claude-sonnet-5-5',
} as const satisfies ModelConfig

export const CLAUDE_HAIKU_5_5_CONFIG = {
  firstParty: 'claude-haiku-5-5',
  bedrock: 'anthropic.claude-haiku-5-5',
  vertex: 'claude-haiku-5-5',
  foundry: 'claude-haiku-5-5',
  openai: 'claude-haiku-5-5',
} as const satisfies ModelConfig

// Opus 5.6 / Sonnet 5.6 / Mythos 5.1 / Mythos 5.2: the Bedrock client is
// AnthropicBedrock, which talks to bedrock-runtime (services/api/client.ts),
// and Anthropic's model docs publish these models there only as the `global.`
// cross-region inference profile. A bare `anthropic.` ID is either absent or,
// for Mythos 5.1, the bedrock-mantle form, which bedrock-runtime does not
// serve. So the fallback uses the `global.` form.
export const CLAUDE_OPUS_5_6_CONFIG = {
  firstParty: 'claude-opus-5-6',
  bedrock: 'global.anthropic.claude-opus-5-6',
  vertex: 'claude-opus-5-6',
  foundry: 'claude-opus-5-6',
  openai: 'claude-opus-5-6',
} as const satisfies ModelConfig

export const CLAUDE_SONNET_5_6_CONFIG = {
  firstParty: 'claude-sonnet-5-6',
  bedrock: 'global.anthropic.claude-sonnet-5-6',
  vertex: 'claude-sonnet-5-6',
  foundry: 'claude-sonnet-5-6',
  openai: 'claude-sonnet-5-6',
} as const satisfies ModelConfig

export const CLAUDE_MYTHOS_5_1_CONFIG = {
  firstParty: 'claude-mythos-5-1',
  bedrock: 'global.anthropic.claude-mythos-5-1',
  vertex: 'claude-mythos-5-1',
  foundry: 'claude-mythos-5-1',
  openai: 'claude-mythos-5-1',
} as const satisfies ModelConfig

export const CLAUDE_MYTHOS_5_2_CONFIG = {
  firstParty: 'claude-mythos-5-2',
  bedrock: 'global.anthropic.claude-mythos-5-2',
  vertex: 'claude-mythos-5-2',
  foundry: 'claude-mythos-5-2',
  openai: 'claude-mythos-5-2',
} as const satisfies ModelConfig

// Mythos Preview: limited availability (Cyber Verification Program) and
// published only on the Claude API, so firstParty is the one documented ID.
// Anthropic publishes no Bedrock, Vertex or Foundry ID for it; the other
// columns follow the house pattern so the registry's substring invariant holds,
// and like any unpublished fallback (see the NOTE below) a request with one
// gets the provider's model-not-found error.
export const CLAUDE_MYTHOS_PREVIEW_CONFIG = {
  firstParty: 'claude-mythos-preview',
  bedrock: 'anthropic.claude-mythos-preview',
  vertex: 'claude-mythos-preview',
  foundry: 'claude-mythos-preview',
  openai: 'claude-mythos-preview',
} as const satisfies ModelConfig

// NOTE: Bedrock IDs for new models use the dateless format (e.g. 'anthropic.claude-opus-4-8')
// matching the pattern from Anthropic docs. The modelStrings.ts findFirstMatch() will resolve
// these against actual Bedrock inference profiles at runtime. If a model is not yet available
// on Bedrock, the fallback ID is used and the API will return an appropriate error.

// OpenAI Codex models
/**
 * Codex models use the same ID on every provider, unlike Claude models whose ID
 * is rewritten per provider. Accepting a {@link CodexModelId} ties these configs
 * to the Codex registry, so an ID that is not actually offered fails the build.
 *
 * @param id - The Codex model ID
 * @returns A ModelConfig carrying that ID for every provider
 */
function codexConfig<T extends CodexModelId>(id: T) {
  return {
    firstParty: id,
    bedrock: id,
    vertex: id,
    foundry: id,
    openai: id,
  } as const satisfies ModelConfig
}

export const GPT_5_6_SOL_CONFIG = codexConfig('gpt-5.6-sol')
export const GPT_5_6_TERRA_CONFIG = codexConfig(DEFAULT_CODEX_MODEL)
export const GPT_5_6_LUNA_CONFIG = codexConfig('gpt-5.6-luna')
export const GPT_5_5_CONFIG = codexConfig('gpt-5.5')
export const GPT_5_2_CONFIG = codexConfig('gpt-5.2')

// @[MODEL LAUNCH]: Register the new config here.
export const ALL_MODEL_CONFIGS = {
  haiku35: CLAUDE_3_5_HAIKU_CONFIG,
  haiku45: CLAUDE_HAIKU_4_5_CONFIG,
  sonnet35: CLAUDE_3_5_V2_SONNET_CONFIG,
  sonnet37: CLAUDE_3_7_SONNET_CONFIG,
  sonnet40: CLAUDE_SONNET_4_CONFIG,
  sonnet45: CLAUDE_SONNET_4_5_CONFIG,
  sonnet46: CLAUDE_SONNET_4_6_CONFIG,
  opus40: CLAUDE_OPUS_4_CONFIG,
  opus41: CLAUDE_OPUS_4_1_CONFIG,
  opus45: CLAUDE_OPUS_4_5_CONFIG,
  opus46: CLAUDE_OPUS_4_6_CONFIG,
  opus47: CLAUDE_OPUS_4_7_CONFIG,
  opus48: CLAUDE_OPUS_4_8_CONFIG,
  opus5: CLAUDE_OPUS_5_CONFIG,
  opus55: CLAUDE_OPUS_5_5_CONFIG,
  opus56: CLAUDE_OPUS_5_6_CONFIG,
  sonnet5: CLAUDE_SONNET_5_CONFIG,
  sonnet55: CLAUDE_SONNET_5_5_CONFIG,
  sonnet56: CLAUDE_SONNET_5_6_CONFIG,
  haiku55: CLAUDE_HAIKU_5_5_CONFIG,
  fable5: CLAUDE_FABLE_5_CONFIG,
  fable51: CLAUDE_FABLE_5_1_CONFIG,
  fable52: CLAUDE_FABLE_5_2_CONFIG,
  mythos5: CLAUDE_MYTHOS_5_CONFIG,
  mythos51: CLAUDE_MYTHOS_5_1_CONFIG,
  mythos52: CLAUDE_MYTHOS_5_2_CONFIG,
  mythosPreview: CLAUDE_MYTHOS_PREVIEW_CONFIG,
  // OpenAI Codex models
  gpt56sol: GPT_5_6_SOL_CONFIG,
  gpt56terra: GPT_5_6_TERRA_CONFIG,
  gpt56luna: GPT_5_6_LUNA_CONFIG,
  gpt55: GPT_5_5_CONFIG,
  gpt52: GPT_5_2_CONFIG,
} as const satisfies Record<string, ModelConfig>

export type ModelKey = keyof typeof ALL_MODEL_CONFIGS

/** Union of all canonical first-party model IDs, e.g. 'claude-opus-4-6' | 'claude-sonnet-4-5-20250929' | … */
export type CanonicalModelId =
  (typeof ALL_MODEL_CONFIGS)[ModelKey]['firstParty']

/** Runtime list of canonical model IDs — used by comprehensiveness tests. */
export const CANONICAL_MODEL_IDS = Object.values(ALL_MODEL_CONFIGS).map(
  c => c.firstParty,
) as [CanonicalModelId, ...CanonicalModelId[]]

/** Map canonical ID → internal short key. Used to apply settings-based modelOverrides. */
export const CANONICAL_ID_TO_KEY: Record<CanonicalModelId, ModelKey> =
  Object.fromEntries(
    (Object.entries(ALL_MODEL_CONFIGS) as [ModelKey, ModelConfig][]).map(
      ([key, cfg]) => [cfg.firstParty, key],
    ),
  ) as Record<CanonicalModelId, ModelKey>
