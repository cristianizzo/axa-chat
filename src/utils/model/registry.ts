import {
  ALL_MODEL_CONFIGS,
  type ModelConfig,
  type ModelKey,
} from './configs.js'

/**
 * Data-driven model registry (P2: "dynamic model registration").
 *
 * Historically, every model capability (1M context, effort, thinking, pricing,
 * output limits, display names, knowledge cutoff) was derived by scattered
 * `model.includes('opus-4-x')` substring checks across ~10 files. That worked
 * only because every shipped model ID contained the `claude-opus-4` /
 * `claude-sonnet-4` prefix — an assumption `claude-opus-5` breaks.
 *
 * This registry makes each 4.5+/5-series model declare its capabilities once.
 * The `modelSupportsX` / name / cost / cutoff helpers consult the registry
 * first (via `getModelDescriptor`) and only fall back to the legacy substring
 * ladders for pre-4.5 models that aren't registered here. Adding a new model is
 * now a single entry below.
 *
 * Changing a value for an already-shipped model changes runtime behavior
 * directly (request shape, pricing, limits). Do it only deliberately, against
 * the published docs, and pin the new value in
 * `modelCapabilities.test.ts` / `requestCompat.test.ts` — e.g. Opus 4.5 gained
 * `effort` here after shipping without it.
 */

export type ModelFamilyName = 'opus' | 'sonnet' | 'haiku' | 'fable' | 'mythos'

/** Pricing tier name — mapped to concrete ModelCosts in modelCost.ts. */
export type PricingTier =
  | 'tier_2_10'
  | 'tier_3_15'
  | 'tier_5_25'
  | 'tier_15_75'
  | 'tier_10_50'
  | 'fable_51'
  | 'fable_52'
  | 'haiku_35'
  | 'haiku_45'
  | 'opus_55'
  | 'sonnet_55'
  | 'haiku_55'

export type ModelDescriptor = {
  /** Internal short key, mirrors ALL_MODEL_CONFIGS. */
  key: ModelKey
  /** Provider-specific model ID strings. */
  config: ModelConfig
  /**
   * Canonical short name (what firstPartyNameToCanonical returns), e.g.
   * 'claude-opus-4-8'. May differ from config.firstParty when the first-party
   * ID carries a date suffix (e.g. 'claude-opus-4-5-20251101').
   */
  canonical: string
  family: ModelFamilyName
  /** Human-readable name without any context-window suffix, e.g. 'Opus 4.8'. */
  displayName: string
  /**
   * Null when Anthropic publishes no per-token price for the model. Cost
   * lookups then treat it as an unknown model (modelCost.ts): it is priced at
   * the default model's rate and the session is flagged as having an
   * inaccurate cost, and no pricing string is shown.
   */
  pricingTier: PricingTier | null
  supports1M: boolean
  effort: boolean
  /**
   * Whether the model accepts `max` effort. Effort docs: "Claude 4.7 and later
   * models support both levels" (max and xhigh), and "the only other models
   * that support max are Claude Mythos Preview, Claude Opus 4.6, and Claude
   * Sonnet 4.6". Set from that list, not from a predecessor's entry.
   */
  maxEffort: boolean
  adaptiveThinking: boolean
  /**
   * True when the model's thinking cannot be turned off: the API rejects
   * `thinking: {type: 'disabled'}` with a 400. Callers that would otherwise
   * disable thinking (CLAUDE_CODE_DISABLE_THINKING, side queries) must send
   * adaptive thinking instead. Read via {@link isAlwaysOnThinkingModel}.
   *
   * Says nothing about `{type: 'enabled'}`: Mythos Preview rejects `disabled`
   * but accepts `enabled`, so the two are separate fields (see
   * {@link budgetThinking}).
   */
  alwaysOnThinking?: boolean
  /**
   * Whether the API accepts `thinking: {type: 'enabled', budget_tokens}`
   * (extended thinking). From the "Thinking types by model" table in the
   * thinking configuration docs: Extended for Mythos Preview, Opus 4.6,
   * Sonnet 4.6, Opus 4.5 and Haiku 4.5; a 400 for every other model there.
   * When false, a request that would otherwise fall back to a budget (the
   * CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING opt-out) is sent adaptive thinking
   * instead. Required so a new descriptor has to answer it. Read via
   * {@link acceptsBudgetThinking}.
   */
  budgetThinking: boolean
  /**
   * The effort level the API applies when no effort parameter is sent, where
   * Anthropic's model docs state it. Unset means not published, and display
   * falls back to 'high'. This is what the user sees, not what we send: we
   * still omit the parameter so the server default applies.
   */
  apiDefaultEffort?: 'medium' | 'high'
  /**
   * False when the API pins the sampling parameters: on anthropic-version
   * 2023-06-01, "Claude 4.7 and later models" accept temperature only 1 and
   * top_p only 0.99, and any other value is a 400 with or without thinking
   * (thinking configuration docs, "Sampling parameters"). True for the 4.5/4.6
   * generation, which accept 0–1 while thinking is off. Required rather than
   * optional so a new descriptor has to answer it. Read via
   * {@link acceptsCustomTemperature}; applied to outgoing requests by
   * `utils/model/requestCompat.ts`.
   */
  acceptsCustomTemperature: boolean
  /**
   * False when the API rejects a forced tool call — `tool_choice` of type
   * `tool` or `any` — with a 400 regardless of thinking settings (tool-use
   * docs, "Forcing tool use"). The docs list exactly Fable 5.2, Fable 5.1,
   * Mythos 5.2, Mythos 5.1, Opus 5.6, Opus 5.5, Sonnet 5.6 and Sonnet 5.5;
   * Fable 5 and Mythos 5 are not on it. Read via {@link supportsForcedToolUse};
   * applied to outgoing requests by `utils/model/requestCompat.ts`.
   */
  supportsForcedToolUse: boolean
  /**
   * Whether the model supports structured outputs: JSON outputs
   * (`output_config.format`) and strict tool use (`strict: true` on a tool).
   * The structured-outputs docs list support on every model in this registry.
   * Read via `modelSupportsStructuredOutputs()`, which also gates the
   * `strict: true` that `utils/api.ts` adds to opted-in tools, so a false here
   * silently drops schema enforcement rather than merely skipping a header.
   */
  structuredOutputs: boolean
  /**
   * Whether to send the structured-outputs beta header alongside the feature.
   * Kept separate from {@link structuredOutputs} because the two are
   * different questions: the feature is GA and neither `output_config.format`
   * nor strict tool use needs a header (structured-outputs and strict-tool-use
   * docs). True exactly on the models that already sent it before the split
   * (the 4.5/4.6 generation and Haiku 5.5); the others never have, so they
   * stay off rather than gaining a header with no documented effect on them.
   */
  structuredOutputsBetaHeader: boolean
  maxOutput: { readonly default: number; readonly upperLimit: number }
  /** Knowledge cutoff string for the system prompt, or null if none. */
  knowledgeCutoff: string | null
  /**
   * True for the single model that backs the premium "fast mode" (higher-speed
   * serving at premium pricing). Only one model has this at a time; moving fast
   * infra to a new model = moving this flag.
   */
  fastMode?: boolean
}

const OUT_64_128 = { default: 64_000, upperLimit: 128_000 } as const
const OUT_32_128 = { default: 32_000, upperLimit: 128_000 } as const
const OUT_32_64 = { default: 32_000, upperLimit: 64_000 } as const

/**
 * Registry of 4.5+/5-series models. Pre-4.5 models (3.x, 4.0, 4.1) are handled
 * by the legacy substring fallbacks and intentionally omitted.
 *
 * @[MODEL LAUNCH]: Add the new model's descriptor here — this replaces the
 * per-file substring edits that model launches used to require.
 */
export const MODEL_REGISTRY: readonly ModelDescriptor[] = [
  {
    key: 'haiku45',
    config: ALL_MODEL_CONFIGS.haiku45,
    canonical: 'claude-haiku-4-5',
    family: 'haiku',
    displayName: 'Haiku 4.5',
    pricingTier: 'haiku_45',
    supports1M: false,
    effort: false,
    maxEffort: false,
    adaptiveThinking: false,
    budgetThinking: true,
    acceptsCustomTemperature: true,
    supportsForcedToolUse: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: true,
    maxOutput: OUT_32_64,
    knowledgeCutoff: 'February 2025',
  },
  {
    key: 'opus45',
    config: ALL_MODEL_CONFIGS.opus45,
    canonical: 'claude-opus-4-5',
    family: 'opus',
    displayName: 'Opus 4.5',
    pricingTier: 'tier_5_25',
    supports1M: false,
    // The effort docs list Opus 4.5 as supporting effort, without max or
    // xhigh, and state that it works alongside budget_tokens. Opus 4.5 has no
    // adaptive thinking, so a request carries both output_config.effort and
    // thinking {type:'enabled', budget_tokens}; a stored `max` is clamped to
    // `high` by resolveAppliedEffort.
    effort: true,
    maxEffort: false,
    adaptiveThinking: false,
    budgetThinking: true,
    // Effort docs: the default is high when the parameter is omitted.
    apiDefaultEffort: 'high',
    acceptsCustomTemperature: true,
    supportsForcedToolUse: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: true,
    maxOutput: OUT_32_64,
    knowledgeCutoff: 'May 2025',
  },
  {
    key: 'opus46',
    config: ALL_MODEL_CONFIGS.opus46,
    canonical: 'claude-opus-4-6',
    family: 'opus',
    displayName: 'Opus 4.6',
    pricingTier: 'tier_5_25',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: true,
    acceptsCustomTemperature: true,
    supportsForcedToolUse: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: true,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'May 2025',
    fastMode: true,
  },
  {
    key: 'opus47',
    config: ALL_MODEL_CONFIGS.opus47,
    canonical: 'claude-opus-4-7',
    family: 'opus',
    displayName: 'Opus 4.7',
    pricingTier: 'tier_5_25',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'January 2025',
  },
  {
    key: 'opus48',
    config: ALL_MODEL_CONFIGS.opus48,
    canonical: 'claude-opus-4-8',
    family: 'opus',
    displayName: 'Opus 4.8',
    pricingTier: 'tier_5_25',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'January 2025',
  },
  {
    key: 'opus5',
    config: ALL_MODEL_CONFIGS.opus5,
    canonical: 'claude-opus-5',
    family: 'opus',
    displayName: 'Opus 5',
    pricingTier: 'tier_5_25',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: true,
    apiDefaultEffort: 'high',
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'May 2026',
  },
  {
    key: 'opus55',
    config: ALL_MODEL_CONFIGS.opus55,
    canonical: 'claude-opus-5-5',
    family: 'opus',
    displayName: 'Opus 5.5',
    pricingTier: 'opus_55',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: false,
    // Model docs: "Adaptive thinking is always on and can't be turned off."
    alwaysOnThinking: true,
    apiDefaultEffort: 'medium',
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'June 2026',
  },
  {
    key: 'opus56',
    config: ALL_MODEL_CONFIGS.opus56,
    canonical: 'claude-opus-5-6',
    family: 'opus',
    displayName: 'Opus 5.6',
    // $4/$20, cache write $5, cache read $0.20 — same numbers as Opus 5.5.
    pricingTier: 'opus_55',
    supports1M: true,
    effort: true,
    // Not stated on the model page; mirrors Opus 5.5.
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: false,
    alwaysOnThinking: true,
    apiDefaultEffort: 'medium',
    // Not stated on the model page; mirrors Opus 5.5.
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'October 2026',
  },
  {
    key: 'sonnet45',
    config: ALL_MODEL_CONFIGS.sonnet45,
    canonical: 'claude-sonnet-4-5',
    family: 'sonnet',
    displayName: 'Sonnet 4.5',
    pricingTier: 'tier_3_15',
    supports1M: true,
    effort: false,
    maxEffort: false,
    adaptiveThinking: false,
    // Not in the thinking-types table; extended thinking is its only mode.
    budgetThinking: true,
    acceptsCustomTemperature: true,
    supportsForcedToolUse: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: true,
    maxOutput: OUT_32_64,
    knowledgeCutoff: 'January 2025',
  },
  {
    key: 'sonnet46',
    config: ALL_MODEL_CONFIGS.sonnet46,
    canonical: 'claude-sonnet-4-6',
    family: 'sonnet',
    displayName: 'Sonnet 4.6',
    pricingTier: 'tier_3_15',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: true,
    acceptsCustomTemperature: true,
    supportsForcedToolUse: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: true,
    maxOutput: OUT_32_128,
    knowledgeCutoff: 'August 2025',
  },
  {
    key: 'sonnet5',
    config: ALL_MODEL_CONFIGS.sonnet5,
    canonical: 'claude-sonnet-5',
    family: 'sonnet',
    displayName: 'Sonnet 5',
    pricingTier: 'tier_2_10',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'January 2026',
  },
  {
    key: 'sonnet55',
    config: ALL_MODEL_CONFIGS.sonnet55,
    canonical: 'claude-sonnet-5-5',
    family: 'sonnet',
    displayName: 'Sonnet 5.5',
    pricingTier: 'sonnet_55',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: false,
    // Model docs: `thinking: {type: "disabled"}` returns a 400 on Sonnet 5.5.
    alwaysOnThinking: true,
    apiDefaultEffort: 'high',
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'June 2026',
  },
  {
    key: 'sonnet56',
    config: ALL_MODEL_CONFIGS.sonnet56,
    canonical: 'claude-sonnet-5-6',
    family: 'sonnet',
    displayName: 'Sonnet 5.6',
    // $2/$10, cache write $2.50, cache read $0.10 — same numbers as Sonnet 5.5.
    pricingTier: 'sonnet_55',
    supports1M: true,
    effort: true,
    // Not stated on the model page; mirrors Sonnet 5.5.
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: false,
    alwaysOnThinking: true,
    apiDefaultEffort: 'medium',
    // Not stated on the model page; mirrors Sonnet 5.5.
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'October 2026',
  },
  {
    key: 'haiku55',
    config: ALL_MODEL_CONFIGS.haiku55,
    canonical: 'claude-haiku-5-5',
    family: 'haiku',
    displayName: 'Haiku 5.5',
    pricingTier: 'haiku_55',
    supports1M: true,
    // Model docs: adaptive thinking with the effort parameter (default medium).
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: true,
    apiDefaultEffort: 'medium',
    structuredOutputs: true,
    structuredOutputsBetaHeader: true,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'June 2026',
  },
  {
    key: 'fable5',
    config: ALL_MODEL_CONFIGS.fable5,
    canonical: 'claude-fable-5',
    family: 'fable',
    displayName: 'Fable 5',
    pricingTier: 'tier_10_50',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: true,
    alwaysOnThinking: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'January 2026',
  },
  {
    key: 'fable51',
    config: ALL_MODEL_CONFIGS.fable51,
    canonical: 'claude-fable-5-1',
    family: 'fable',
    displayName: 'Fable 5.1',
    pricingTier: 'fable_51',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: false,
    alwaysOnThinking: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'June 2026',
  },
  {
    key: 'fable52',
    config: ALL_MODEL_CONFIGS.fable52,
    canonical: 'claude-fable-5-2',
    family: 'fable',
    displayName: 'Fable 5.2',
    pricingTier: 'fable_52',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: false,
    alwaysOnThinking: true,
    apiDefaultEffort: 'high',
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'June 2026',
  },
  {
    key: 'mythos5',
    config: ALL_MODEL_CONFIGS.mythos5,
    canonical: 'claude-mythos-5',
    family: 'mythos',
    displayName: 'Mythos 5',
    pricingTier: 'tier_10_50',
    supports1M: true,
    effort: true,
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: true,
    // Shares Fable 5's specifications (see below), including always-on thinking.
    alwaysOnThinking: true,
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    // Mythos 5 has no page of its own in the public model list; the Fable 5 page
    // states it shares Fable 5's specifications and pricing, which is where this
    // and the tier above come from.
    knowledgeCutoff: 'January 2026',
  },
  {
    key: 'mythos51',
    config: ALL_MODEL_CONFIGS.mythos51,
    canonical: 'claude-mythos-5-1',
    family: 'mythos',
    displayName: 'Mythos 5.1',
    // Same pricing as Fable 5.1 ($10/$50, cache read $0.25).
    pricingTier: 'fable_51',
    supports1M: true,
    effort: true,
    // Not stated on the model page; mirrors Fable.
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: false,
    alwaysOnThinking: true,
    apiDefaultEffort: 'high',
    // Not stated on the model page; mirrors Fable.
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'June 2026',
  },
  {
    key: 'mythos52',
    config: ALL_MODEL_CONFIGS.mythos52,
    canonical: 'claude-mythos-5-2',
    family: 'mythos',
    displayName: 'Mythos 5.2',
    // Same pricing as Fable 5.2 ($8/$40, cache read $0.20).
    pricingTier: 'fable_52',
    supports1M: true,
    effort: true,
    // Not stated on the model page; mirrors Fable.
    maxEffort: true,
    adaptiveThinking: true,
    budgetThinking: false,
    acceptsCustomTemperature: false,
    supportsForcedToolUse: false,
    alwaysOnThinking: true,
    apiDefaultEffort: 'high',
    // Not stated on the model page; mirrors Fable.
    structuredOutputs: true,
    structuredOutputsBetaHeader: false,
    maxOutput: OUT_64_128,
    knowledgeCutoff: 'June 2026',
  },
  // Mythos Preview: limited availability (Cyber Verification Program), on the
  // Claude API only, deprecated June 9, 2026 with retirement not yet announced.
  // Every value below is from Anthropic's docs except where a comment says
  // otherwise; none is copied from Mythos 5.x. No alias: `mythos` stays on the
  // newest generally available Mythos (5.2), and a gated preview should be
  // chosen by its full ID rather than reached by a family name.
  {
    key: 'mythosPreview',
    config: ALL_MODEL_CONFIGS.mythosPreview,
    canonical: 'claude-mythos-preview',
    family: 'mythos',
    displayName: 'Mythos Preview',
    // Unpublished: Anthropic lists no per-token price for Mythos Preview.
    // Null flags its cost as inaccurate instead of presenting a guess as exact.
    pricingTier: null,
    // 1M context at standard pricing.
    supports1M: true,
    effort: true,
    // Named in the effort docs as one of the non-4.7+ models that support max.
    maxEffort: true,
    // Thinking-types table: no `thinking` field or `adaptive` → adaptive;
    // `disabled` → 400; `enabled` → extended thinking. So adaptive is accepted,
    // thinking cannot be turned off, and a budget is still accepted.
    adaptiveThinking: true,
    budgetThinking: true,
    alwaysOnThinking: true,
    // temperature only 1 and top_p only 0.99.
    acceptsCustomTemperature: false,
    supportsForcedToolUse: true,
    // Effort docs: medium is the default only on Opus 5.6, Opus 5.5, Sonnet
    // 5.6 and Haiku 5.5; every other effort-capable model defaults to high.
    apiDefaultEffort: 'high',
    structuredOutputs: true,
    // Never sent the beta header before this entry existed; the feature needs
    // none (see structuredOutputsBetaHeader).
    structuredOutputsBetaHeader: false,
    // 128K max output (the 300K batch beta is not available on this model).
    maxOutput: OUT_64_128,
    // Unpublished.
    knowledgeCutoff: null,
  },
]

// Fail fast at module load on registry mistakes the type system can't catch.
// This fork has no test suite, so an inconsistent entry (mismatched key/config,
// a canonical that doesn't belong to its provider IDs, an inverted output range,
// or two fast-mode models) would otherwise ship as silently wrong pricing or
// capabilities. Turning those into a hard startup crash is the cheapest guard.
function assertRegistryInvariants(): void {
  let fastModeCount = 0
  for (const d of MODEL_REGISTRY) {
    if (ALL_MODEL_CONFIGS[d.key] !== d.config) {
      throw new Error(
        `[model registry] '${d.key}': config is not ALL_MODEL_CONFIGS['${d.key}']`,
      )
    }
    // getModelDescriptor matches by canonical substring against whatever
    // provider ID form it's given, so the canonical must be a substring of
    // EVERY provider's ID — not just firstParty — or capability resolution
    // silently breaks for that provider.
    for (const providerId of Object.values(d.config)) {
      if (!providerId.includes(d.canonical)) {
        throw new Error(
          `[model registry] '${d.key}': canonical '${d.canonical}' is not a substring of provider ID '${providerId}'`,
        )
      }
    }
    if (d.maxOutput.default > d.maxOutput.upperLimit) {
      throw new Error(
        `[model registry] '${d.key}': maxOutput.default ${d.maxOutput.default} exceeds upperLimit ${d.maxOutput.upperLimit}`,
      )
    }
    // An always-on model is sent adaptive thinking in place of `disabled`, so
    // it must be one that accepts adaptive thinking at all.
    if (d.alwaysOnThinking && !d.adaptiveThinking) {
      throw new Error(
        `[model registry] '${d.key}': alwaysOnThinking requires adaptiveThinking`,
      )
    }
    // A model that rejects a budget is sent adaptive thinking instead, so it
    // too must accept adaptive thinking, or it would have no thinking mode left.
    if (!d.budgetThinking && !d.adaptiveThinking) {
      throw new Error(
        `[model registry] '${d.key}': budgetThinking=false requires adaptiveThinking`,
      )
    }
    if (d.fastMode) {
      fastModeCount++
    }
  }
  if (fastModeCount > 1) {
    throw new Error(
      `[model registry] ${fastModeCount} descriptors have fastMode=true; expected at most 1`,
    )
  }
  // These families back user-facing "latest models" copy (getLatestModelForFamily);
  // a missing one would silently degrade the system prompt, so fail loudly here.
  for (const family of ['opus', 'sonnet', 'haiku'] as const) {
    if (!MODEL_REGISTRY.some(d => d.family === family)) {
      throw new Error(
        `[model registry] no descriptor for required family '${family}'`,
      )
    }
  }
}
assertRegistryInvariants()

// Order so the most specific canonical is matched first. If one canonical is a
// substring of another (e.g. a hypothetical 'claude-opus-5-1' vs 'claude-opus-5'),
// the container must be tried first regardless of length; length is the tiebreak
// otherwise. This keeps `getModelDescriptor`'s substring match unambiguous.
const REGISTRY_BY_SPECIFICITY = [...MODEL_REGISTRY].sort((a, b) => {
  if (a.canonical === b.canonical) {
    return 0
  }
  if (b.canonical.includes(a.canonical)) {
    return 1
  }
  if (a.canonical.includes(b.canonical)) {
    return -1
  }
  return b.canonical.length - a.canonical.length
})

/**
 * Resolve a model string to its registry descriptor, or undefined for
 * unregistered (pre-4.5) or non-Claude models.
 *
 * Matches by canonical substring, which works across every provider ID form
 * because each provider string for a model contains its canonical name
 * (e.g. 'anthropic.claude-opus-5' ⊃ 'claude-opus-5', and the dated first-party
 * ID 'claude-opus-4-5-20251101' ⊃ 'claude-opus-4-5'). Strips a trailing [1m]
 * tag so 1M variants resolve to the same descriptor.
 *
 * IMPORTANT: pass a resolved model string. This matcher does NOT resolve
 * settings `modelOverrides` (e.g. a Bedrock ARN mapped to 'claude-opus-5') — it
 * only strips a `[1m]` tag and matches by canonical substring. Keeping it free
 * of settings/modelStrings imports keeps this a leaf module (no import cycle).
 * Callers that may hold a raw override string should pass
 * `getCanonicalName(model)` so overrides resolve to the right descriptor.
 */
export function getModelDescriptor(
  model: string | undefined | null,
): ModelDescriptor | undefined {
  if (!model) {
    return undefined
  }
  const normalized = model
    .toLowerCase()
    .replace(/\[1m\]$/i, '')
    .trim()
  return REGISTRY_BY_SPECIFICITY.find(d => normalized.includes(d.canonical))
}

/**
 * Extract [major, minor] version from a canonical name, e.g.
 * 'claude-opus-5' → [5, 0], 'claude-opus-4-8' → [4, 8]. Compared as a tuple
 * (not major*100+minor) so a future two-digit minor can't collide across majors.
 */
function versionParts(canonical: string): [number, number] {
  const match = canonical.match(/-(\d+)(?:-(\d+))?$/)
  if (!match) {
    return [0, 0]
  }
  return [
    Number.parseInt(match[1] ?? '0', 10),
    match[2] ? Number.parseInt(match[2], 10) : 0,
  ]
}

/**
 * Newest registered (public) model in a family, e.g. 'opus' → Opus 5.
 * Used for user-facing "latest models" copy that must never reference an
 * internal codename, so it reads from the public registry rather than the
 * runtime default (which can be a codename for ants).
 */
export function getLatestModelForFamily(
  family: ModelFamilyName,
): ModelDescriptor | undefined {
  return MODEL_REGISTRY.filter(d => d.family === family).sort((a, b) => {
    const [aMajor, aMinor] = versionParts(a.canonical)
    const [bMajor, bMinor] = versionParts(b.canonical)
    return bMajor - aMajor || bMinor - aMinor
  })[0]
}

/**
 * True when the API rejects `thinking: {type: 'disabled'}` for this model.
 * Unregistered and non-Claude models return false. Same caveat as
 * {@link getModelDescriptor}: pass `getCanonicalName(model)` when the string may
 * be a raw settings override.
 */
export function isAlwaysOnThinkingModel(
  model: string | undefined | null,
): boolean {
  return getModelDescriptor(model)?.alwaysOnThinking === true
}

/**
 * Whether the API accepts `thinking: {type: 'enabled', budget_tokens}` for
 * this model. Unregistered and non-Claude models return true, keeping the
 * budget fallback they always had. Independent of
 * {@link isAlwaysOnThinkingModel}: Mythos Preview is always-on and still
 * accepts a budget. Same caveat as {@link getModelDescriptor} about raw
 * settings overrides.
 */
export function acceptsBudgetThinking(
  model: string | undefined | null,
): boolean {
  return getModelDescriptor(model)?.budgetThinking ?? true
}

/**
 * Whether a temperature other than the API default may be sent to this model.
 * Unregistered and non-Claude models return true, so they keep whatever the
 * caller asked for. Same caveat as {@link getModelDescriptor} about raw
 * settings overrides. This answers for the model only; whether the backend is
 * Anthropic's at all is decided in `requestCompat.ts`.
 */
export function acceptsCustomTemperature(
  model: string | undefined | null,
): boolean {
  return getModelDescriptor(model)?.acceptsCustomTemperature ?? true
}

/**
 * Whether this model accepts `tool_choice` of type `tool` or `any`.
 * Unregistered and non-Claude models return true. Same caveats as
 * {@link acceptsCustomTemperature}.
 */
export function supportsForcedToolUse(
  model: string | undefined | null,
): boolean {
  return getModelDescriptor(model)?.supportsForcedToolUse ?? true
}

/** The single model that currently backs premium fast mode, if any. */
export function getFastModeModelDescriptor(): ModelDescriptor | undefined {
  return MODEL_REGISTRY.find(d => d.fastMode === true)
}
