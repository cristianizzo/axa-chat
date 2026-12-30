import type { BetaUsage as Usage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from 'src/services/analytics/index.js'
import { logEvent } from 'src/services/analytics/index.js'
import { setHasUnknownModelCost } from '../bootstrap/state.js'
import { isFastModeEnabled } from './fastMode.js'
import { isCodexModelId } from 'src/config/codex.js'
import { OPENUNCENSORED_MODEL_PRICING } from 'src/config/openuncensored.js'
import {
  CLAUDE_3_5_HAIKU_CONFIG,
  CLAUDE_3_5_V2_SONNET_CONFIG,
  CLAUDE_3_7_SONNET_CONFIG,
  CLAUDE_OPUS_4_1_CONFIG,
  CLAUDE_OPUS_4_6_CONFIG,
  CLAUDE_OPUS_4_CONFIG,
  CLAUDE_SONNET_4_CONFIG,
} from './model/configs.js'
import {
  firstPartyNameToCanonical,
  getCanonicalName,
  getDefaultMainLoopModelSetting,
  getDisplayModelForActiveProvider,
  type ModelShortName,
} from './model/model.js'
import {
  getModelDescriptor,
  MODEL_REGISTRY,
  type PricingTier,
} from './model/registry.js'

// @see https://platform.claude.com/docs/en/about-claude/pricing
export type ModelCosts = {
  inputTokens: number
  outputTokens: number
  promptCacheWriteTokens: number
  promptCacheReadTokens: number
  webSearchRequests: number
}

// Pricing tier for Sonnet 5: $2 input / $10 output per Mtok
export const COST_TIER_2_10 = {
  inputTokens: 2,
  outputTokens: 10,
  promptCacheWriteTokens: 2.5,
  promptCacheReadTokens: 0.2,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Standard pricing tier for Sonnet models: $3 input / $15 output per Mtok
export const COST_TIER_3_15 = {
  inputTokens: 3,
  outputTokens: 15,
  promptCacheWriteTokens: 3.75,
  promptCacheReadTokens: 0.3,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Opus 4/4.1: $15 input / $75 output per Mtok
export const COST_TIER_15_75 = {
  inputTokens: 15,
  outputTokens: 75,
  promptCacheWriteTokens: 18.75,
  promptCacheReadTokens: 1.5,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Opus 4.5: $5 input / $25 output per Mtok
export const COST_TIER_5_25 = {
  inputTokens: 5,
  outputTokens: 25,
  promptCacheWriteTokens: 6.25,
  promptCacheReadTokens: 0.5,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Fast mode pricing for Opus 4.6: $30 input / $150 output per Mtok
export const COST_TIER_30_150 = {
  inputTokens: 30,
  outputTokens: 150,
  promptCacheWriteTokens: 37.5,
  promptCacheReadTokens: 3,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 3.5: $0.80 input / $4 output per Mtok
export const COST_HAIKU_35 = {
  inputTokens: 0.8,
  outputTokens: 4,
  promptCacheWriteTokens: 1,
  promptCacheReadTokens: 0.08,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 4.5: $1 input / $5 output per Mtok
export const COST_HAIKU_45 = {
  inputTokens: 1,
  outputTokens: 5,
  promptCacheWriteTokens: 1.25,
  promptCacheReadTokens: 0.1,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Fable 5: $10 input / $50 output per Mtok
export const COST_TIER_10_50 = {
  inputTokens: 10,
  outputTokens: 50,
  promptCacheWriteTokens: 12.5,
  promptCacheReadTokens: 1,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Fable 5.1 and Mythos 5.1: $10 input / $50 output per Mtok.
// Same input/output as COST_TIER_10_50 (Fable 5 / Mythos 5), but cache reads
// are 2.5% of input ($0.25) rather than 10% ($1), so it is its own tier.
export const COST_FABLE_5_1 = {
  inputTokens: 10,
  outputTokens: 50,
  promptCacheWriteTokens: 12.5,
  promptCacheReadTokens: 0.25,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Fable 5.2 and Mythos 5.2: $8 input / $40 output per Mtok,
// cache write $10, cache read $0.20 (2.5% of input).
export const COST_FABLE_5_2 = {
  inputTokens: 8,
  outputTokens: 40,
  promptCacheWriteTokens: 10,
  promptCacheReadTokens: 0.2,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Opus 5.5 and Opus 5.6: $4 input / $20 output per Mtok. Distinct from
// COST_TIER_5_25 (Opus 4.5+) — both input/output and cache-read numbers
// differ, so this cannot reuse an existing tier.
export const COST_OPUS_5_5 = {
  inputTokens: 4,
  outputTokens: 20,
  promptCacheWriteTokens: 5,
  promptCacheReadTokens: 0.2,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Sonnet 5.5 and Sonnet 5.6: $2 input / $10 output per Mtok. Looks like
// COST_TIER_2_10 (Sonnet 5) at a glance, but the cache-read price differs
// ($0.10 vs $0.20), so it is kept as its own tier rather than reused.
export const COST_SONNET_5_5 = {
  inputTokens: 2,
  outputTokens: 10,
  promptCacheWriteTokens: 2.5,
  promptCacheReadTokens: 0.1,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 5.5, prompts <=100K tokens: $0.10 input / $0.50 output
// per Mtok.
//
// Anthropic's published pricing for this model has a second, higher tier for
// prompts >100K tokens ($0.50 input / $2.50 output / $0.625 5m-cache-write /
// $1 1h-cache-write / $0.05 cache-read per Mtok). ModelCosts (and every other
// pricing tier in this file) has no notion of prompt-length-dependent
// pricing, and no existing model in this catalog has that shape either — this
// is a genuinely new pricing mechanism, not something already modeled
// elsewhere. Rather than inventing a mechanism here, only the <=100K tier is
// registered; a long-prompt Haiku 5.5 turn is currently costed at this
// (cheaper) rate, which under-reports spend for prompts over 100K tokens.
// Flagging rather than guessing at the plumbing this would need
// (presumably threading prompt length through getModelCosts/calculateUSDCost).
export const COST_HAIKU_5_5 = {
  inputTokens: 0.1,
  outputTokens: 0.5,
  promptCacheWriteTokens: 0.125,
  promptCacheReadTokens: 0.01,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Codex is reached only through a ChatGPT OAuth session against
// chatgpt.com/backend-api (see services/api/codex-fetch-adapter.ts) — there is
// no metered API-key path in this fork. Usage is covered by the flat monthly
// subscription, so any per-token figure would be invented.
export const COST_SUBSCRIPTION_INCLUDED = {
  inputTokens: 0,
  outputTokens: 0,
  promptCacheWriteTokens: 0,
  promptCacheReadTokens: 0,
  webSearchRequests: 0,
} as const satisfies ModelCosts

const DEFAULT_UNKNOWN_MODEL_COST = COST_TIER_5_25

/** Maps a registry model's pricing tier name to its concrete costs. */
export const PRICING_TIER_COSTS: Record<PricingTier, ModelCosts> = {
  tier_2_10: COST_TIER_2_10,
  tier_3_15: COST_TIER_3_15,
  tier_5_25: COST_TIER_5_25,
  tier_15_75: COST_TIER_15_75,
  tier_10_50: COST_TIER_10_50,
  fable_51: COST_FABLE_5_1,
  fable_52: COST_FABLE_5_2,
  haiku_35: COST_HAIKU_35,
  haiku_45: COST_HAIKU_45,
  opus_55: COST_OPUS_5_5,
  sonnet_55: COST_SONNET_5_5,
  haiku_55: COST_HAIKU_5_5,
}

/**
 * Get the cost tier for Opus 4.6 based on fast mode.
 */
export function getOpus46CostTier(fastMode: boolean): ModelCosts {
  if (isFastModeEnabled() && fastMode) {
    return COST_TIER_30_150
  }
  return COST_TIER_5_25
}

// Costs from https://platform.claude.com/docs/en/about-claude/pricing
// Web search cost: $10 per 1000 requests = $0.01 per request
//
// Legacy (pre-4.5) models are listed explicitly here; 4.5+/5-series models are
// derived from the registry (single source of truth for their pricing tier), so
// a model launch adds a registry entry rather than editing this map.
export const MODEL_COSTS: Record<ModelShortName, ModelCosts> = {
  [firstPartyNameToCanonical(CLAUDE_3_5_HAIKU_CONFIG.firstParty)]:
    COST_HAIKU_35,
  [firstPartyNameToCanonical(CLAUDE_3_5_V2_SONNET_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_3_7_SONNET_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_CONFIG.firstParty)]: COST_TIER_15_75,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_1_CONFIG.firstParty)]:
    COST_TIER_15_75,
  // A descriptor with no published price (pricingTier null) is left out, so
  // it takes the unknown-model path in getModelCosts.
  ...Object.fromEntries(
    MODEL_REGISTRY.flatMap(d =>
      d.pricingTier ? [[d.canonical, PRICING_TIER_COSTS[d.pricingTier]]] : [],
    ),
  ),
  // OpenUncensored, for the models whose rates were read off real bills (see
  // config/openuncensored.ts). No cache-write rate was ever observable, so a
  // write is priced as the plain input it would otherwise have been. The
  // catalog's other models are absent on purpose and take the unknown-model
  // path. Keyed by the ID as served: these IDs have no canonical form.
  ...Object.fromEntries(
    Object.entries(OPENUNCENSORED_MODEL_PRICING).map(([id, price]) => [
      id,
      {
        inputTokens: price.input,
        outputTokens: price.output,
        promptCacheWriteTokens: price.input,
        promptCacheReadTokens: price.cacheRead,
        webSearchRequests: 0,
      } satisfies ModelCosts,
    ]),
  ),
}

/**
 * Calculates the USD cost based on token usage and model cost configuration
 */
function tokensToUSDCost(modelCosts: ModelCosts, usage: Usage): number {
  return (
    (usage.input_tokens / 1_000_000) * modelCosts.inputTokens +
    (usage.output_tokens / 1_000_000) * modelCosts.outputTokens +
    ((usage.cache_read_input_tokens ?? 0) / 1_000_000) *
      modelCosts.promptCacheReadTokens +
    ((usage.cache_creation_input_tokens ?? 0) / 1_000_000) *
      modelCosts.promptCacheWriteTokens +
    (usage.server_tool_use?.web_search_requests ?? 0) *
      modelCosts.webSearchRequests
  )
}

/**
 * The model a request is about to be served by, for pricing it later.
 *
 * On a third-party account a Claude ID or alias (an agent's `model: sonnet`)
 * is swapped for the provider's own model at the network boundary, and pricing
 * the response as Sonnet would report many times what the account was billed.
 * Identity for Anthropic and for the cloud backends.
 *
 * Call this when the request is sent and keep the answer; do not call it when
 * the response arrives. It reads the active account, and that is shared
 * config: `/switch-account` in this or any other window can move it while a
 * response is still streaming, and the usage would then be priced as a model
 * that never served it. {@link getModelCosts} deliberately takes the result
 * rather than doing this itself.
 *
 * @param model - The model the request names, before provider translation
 * @returns The ID to hand to {@link calculateUSDCost} for that request
 */
export function getServedModelForCost(model: string): string {
  return getDisplayModelForActiveProvider(model)
}

/**
 * Rates for a model ID. The ID is priced as given: it is never translated
 * through the active account here, so a priced model gets the same answer
 * whenever it is asked and whichever account is active by then. Pass the model
 * that was served — see {@link getServedModelForCost}. (An ID with no price at
 * all still falls back to the default model's rates and flags the session.)
 */
export function getModelCosts(model: string, usage: Usage): ModelCosts {
  const shortName = getCanonicalName(model)

  // Must run before the unknown-model fallback below, which would otherwise
  // price a Codex turn at the default main-loop model's rate ($5/$25 per Mtok)
  // and flag the whole session as having inaccurate costs.
  if (isCodexModelId(shortName)) {
    return COST_SUBSCRIPTION_INCLUDED
  }

  // Check if this is an Opus 4.6 model with fast mode active. Must run before
  // the registry lookup, which returns the flat (non-fast) tier for Opus 4.6.
  if (
    shortName === firstPartyNameToCanonical(CLAUDE_OPUS_4_6_CONFIG.firstParty)
  ) {
    const isFastMode = usage.speed === 'fast'
    return getOpus46CostTier(isFastMode)
  }

  // Registry-first: 4.5+/5-series models price via their declared tier.
  // `shortName` is override-resolved, so an ARN override prices correctly (and
  // doesn't trip the unknown-model telemetry below).
  // A descriptor without a published price falls through to the unknown-model
  // path below: it is priced at the default model's rate and the session is
  // flagged as having an inaccurate cost, rather than shown as exact.
  const descriptor = getModelDescriptor(shortName)
  if (descriptor?.pricingTier) {
    return PRICING_TIER_COSTS[descriptor.pricingTier]
  }

  const costs = MODEL_COSTS[shortName]
  if (!costs) {
    trackUnknownModelCost(model, shortName)
    return (
      MODEL_COSTS[getCanonicalName(getDefaultMainLoopModelSetting())] ??
      DEFAULT_UNKNOWN_MODEL_COST
    )
  }
  return costs
}

function trackUnknownModelCost(model: string, shortName: ModelShortName): void {
  logEvent('tengu_unknown_model_cost', {
    model: model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    shortName:
      shortName as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })
  setHasUnknownModelCost()
}

// Calculate the cost of a query in US dollars.
// If the model's costs are not found, use the default model's costs.
export function calculateUSDCost(resolvedModel: string, usage: Usage): number {
  const modelCosts = getModelCosts(resolvedModel, usage)
  return tokensToUSDCost(modelCosts, usage)
}

/**
 * Calculate cost from raw token counts without requiring a full BetaUsage object.
 * Useful for side queries (e.g. classifier) that track token counts independently.
 */
export function calculateCostFromTokens(
  model: string,
  tokens: {
    inputTokens: number
    outputTokens: number
    cacheReadInputTokens: number
    cacheCreationInputTokens: number
  },
): number {
  const usage: Usage = {
    input_tokens: tokens.inputTokens,
    output_tokens: tokens.outputTokens,
    cache_read_input_tokens: tokens.cacheReadInputTokens,
    cache_creation_input_tokens: tokens.cacheCreationInputTokens,
  } as Usage
  return calculateUSDCost(model, usage)
}

function formatPrice(price: number): string {
  // Format price: integers without decimals, others with 2 decimal places
  // e.g., 3 -> "$3", 0.8 -> "$0.80", 22.5 -> "$22.50"
  if (Number.isInteger(price)) {
    return `$${price}`
  }
  return `$${price.toFixed(2)}`
}

/**
 * Format model costs as a pricing string for display
 * e.g., "$3/$15 per Mtok"
 */
export function formatModelPricing(costs: ModelCosts): string {
  return `${formatPrice(costs.inputTokens)}/${formatPrice(costs.outputTokens)} per Mtok`
}

/**
 * Get formatted pricing string for a model
 * Accepts either a short name or full model name
 * Returns undefined if model is not found
 */
export function getModelPricingString(model: string): string | undefined {
  const shortName = getCanonicalName(model)
  const descriptor = getModelDescriptor(shortName)
  if (descriptor) {
    return descriptor.pricingTier
      ? formatModelPricing(PRICING_TIER_COSTS[descriptor.pricingTier])
      : undefined
  }
  const costs = MODEL_COSTS[shortName]
  if (!costs) return undefined
  return formatModelPricing(costs)
}
