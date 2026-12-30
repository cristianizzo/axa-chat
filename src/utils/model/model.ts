// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
/**
 * Ensure that any model codenames introduced here are also added to
 * scripts/excluded-strings.txt to avoid leaking them. Wrap any codename string
 * literals with process.env.USER_TYPE === 'ant' for Bun to remove the codenames
 * during dead code elimination
 */
import { getMainLoopModelOverride } from '../../bootstrap/state.js'
import {
  getActiveAuthProvider,
  getStoredModelForProvider,
} from '../activeAuthProvider.js'
import {
  getOllamaAuth,
  getSubscriptionType,
  isClaudeAISubscriber,
  isMaxSubscriber,
  isOllamaSubscriber,
  isProSubscriber,
  isTeamPremiumSubscriber,
} from '../auth.js'
import { getAntModelOverrideConfig, resolveAntModel } from './antModels.js'
import { findCodexModelId } from 'src/config/codex.js'
import {
  canProviderServeModel,
  getProviderModelCatalog,
  getProviderModelCatalogForModel,
  isModelOwnedByACatalog,
  resolveClaudeModelForProvider,
} from 'src/config/providers/index.js'
import { getModelDescriptor } from './registry.js'
import {
  has1mContext,
  is1mContextDisabled,
  modelSupports1M,
} from '../context.js'
import { isEnvTruthy } from '../envUtils.js'
import { getResolvedInferenceProfileBackingModel } from './inferenceProfileBacking.js'
import { getModelStrings, resolveOverriddenModel } from './modelStrings.js'
import { formatModelPricing, getOpus46CostTier } from '../modelCost.js'
import { getSettings_DEPRECATED } from '../settings/settings.js'
import type { PermissionMode } from '../permissions/PermissionMode.js'
import { getAPIProvider, isActiveAccountServingRequests } from './providers.js'
import { LIGHTNING_BOLT } from '../../constants/figures.js'
import { isModelAllowed } from './modelAllowlist.js'
import { type ModelAlias, isModelAlias } from './aliases.js'
import { capitalize } from '../stringUtils.js'

export type ModelShortName = string
export type ModelName = string
export type ModelSetting = ModelName | ModelAlias | null

/**
 * The model for background work: session titles, away summaries, WebFetch page
 * extraction, token estimation, prompt hooks.
 *
 * Haiku is only the right answer on Anthropic. Every other provider 404s on a
 * `claude-*` ID, so this has to resolve against the active account — and the
 * Anthropic default has to stay last, because reaching it means no provider
 * claimed the request and Anthropic is what this CLI is.
 *
 * @returns A model ID the active provider will actually serve
 */
export function getSmallFastModel(): ModelName {
  // First: an explicit override outranks anything inferred. It is also how a
  // Bedrock or Vertex deployment names its Haiku, which is not the ID below.
  if (process.env.ANTHROPIC_SMALL_FAST_MODEL) {
    return process.env.ANTHROPIC_SMALL_FAST_MODEL
  }
  // Everything below reads the logged-in account, which is only the right
  // source when that account is what serves the request. CLAUDE_CODE_USE_*
  // routing wins in getAnthropicClient() before the per-account branches are
  // reached, so an operator running Bedrock with, say, a Kimi account still
  // configured would otherwise get a Kimi ID sent to Bedrock. Haiku is correct
  // for the cloud backends: they are Anthropic-model endpoints, and the config
  // table maps the ID onto each one's naming.
  if (!isActiveAccountServingRequests()) {
    return getDefaultHaikuModel()
  }
  // Ollama accounts serve exactly the one model they recorded. There is no
  // cheaper tier to drop to, so the choice is that model or a guaranteed 404.
  if (isOllamaSubscriber()) {
    const ollamaModel = getOllamaAuth()?.model
    if (ollamaModel) return ollamaModel
  }
  const catalog = getProviderModelCatalog(getActiveAuthProvider())
  if (catalog) {
    return catalog.smallFastModel
  }
  return getDefaultHaikuModel()
}

export function isNonCustomOpusModel(model: ModelName): boolean {
  return (
    model === getModelStrings().opus40 ||
    model === getModelStrings().opus41 ||
    model === getModelStrings().opus45 ||
    model === getModelStrings().opus46 ||
    model === getModelStrings().opus47 ||
    model === getModelStrings().opus48 ||
    model === getModelStrings().opus5 ||
    model === getModelStrings().opus55 ||
    model === getModelStrings().opus56
  )
}

/**
 * Whether a model carried in ambient configuration can be served by the account
 * the session is signed in with.
 *
 * Ambient config outlives the account it was written for. A settings.json pinned
 * to `"model": "claude-opus-5"` sits at priority 4, above the built-in default,
 * so logging in with a ChatGPT subscription used to keep requesting Opus — and
 * every turn failed with "not supported when using Codex with a ChatGPT account".
 * The same is true in reverse for a `gpt-*` ID left behind against Anthropic.
 *
 * Aliases always pass: 'opus'/'sonnet'/'haiku' name a capability tier, not a
 * provider, and each provider resolves them to something it actually serves.
 * Only a concrete ID pins a provider, so only a concrete ID can be wrong.
 *
 * @param model - A model ID or alias from ANTHROPIC_MODEL or settings
 * @returns Whether the active provider can serve it
 */
export function isServableByActiveProvider(model: string): boolean {
  if (isModelAlias(model)) {
    return true
  }
  // Ollama serves exactly the one model its account recorded, and nothing else
  // serves that ID. Check both directions so a stray Ollama model left in
  // settings is rejected once another provider is active, and vice versa.
  const ollamaModel = getOllamaAuth()?.model
  if (isOllamaSubscriber()) {
    return model === ollamaModel
  }
  if (ollamaModel && model === ollamaModel) {
    return false
  }
  // For providers whose full catalog is registered, check the active provider's
  // catalog and reject models from other catalogs.
  // (A catalog may also take IDs it does not list — canProviderServeModel.)
  const servedByCatalog = canProviderServeModel(getActiveAuthProvider(), model)
  if (servedByCatalog !== undefined) {
    return servedByCatalog
  }
  // The active provider has no catalog — must be Anthropic/Ollama, which can
  // serve anything except what demonstrably belongs to a catalog provider.
  // Ownership rather than servability: an ID a catalog has retired is equally
  // not ours, and calling it servable would let its thinking blocks through to
  // the wrong credentials.
  return !isModelOwnedByACatalog(model)
}

/**
 * Whether the active provider once served this model but no longer does.
 *
 * Ownership, not servability — {@link isServableByActiveProvider} answers the
 * latter and deliberately says no to these IDs, so that a session pinned to one
 * heals to the provider's default instead of 404ing every turn. The gap between
 * the two answers is exactly the set this reports.
 *
 * Exists for utils/foreignSignatures.ts, which cannot tell "a model this
 * account retired" apart from "a model another account owns" without it, and
 * would strip the session's own thinking blocks in the first case.
 *
 * @param model - A concrete model ID, typically read off a transcript record
 * @returns Whether the active provider's catalog recognises it as retired
 */
export function isRetiredModelOfActiveProvider(model: string): boolean {
  const activeCatalog = getProviderModelCatalog(getActiveAuthProvider())
  return activeCatalog?.wasRetiredModel?.(model) ?? false
}

/**
 * Helper to get the model from /model (including via /config), the --model flag, environment variable,
 * or the saved settings. The returned value can be a model alias if that's what the user specified.
 * Undefined if the user didn't configure anything, in which case we fall back to
 * the default (null).
 *
 * Priority order within this function:
 * 1. Model override during session (from /model command) - highest priority
 * 2. Model override at startup (from --model flag)
 * 3. ANTHROPIC_MODEL environment variable
 * 4. Settings (from user's saved settings)
 */
export function getUserSpecifiedModelSetting(): ModelSetting | undefined {
  let specifiedModel: ModelSetting | undefined

  // A session /model choice (or --model flag) is made for whichever provider was
  // active at the time. If the provider later changes — e.g. /login picks Ollama,
  // which never runs switch-account's clear step — a concrete model ID can become
  // unservable, and every turn then fails against a backend that 404s it. Treat a
  // non-servable override as absent so resolution falls through to the ambient
  // model and then the new provider's default. null ("use default") and aliases
  // (resolved per-provider) always pass.
  const modelOverride = getMainLoopModelOverride()
  const overrideUsable =
    modelOverride !== undefined &&
    (typeof modelOverride !== 'string' ||
      isServableByActiveProvider(modelOverride))

  if (overrideUsable) {
    specifiedModel = modelOverride
  } else {
    const settings = getSettings_DEPRECATED() || {}
    const ambientModel =
      process.env.ANTHROPIC_MODEL || settings.model || undefined
    specifiedModel =
      ambientModel && !isServableByActiveProvider(ambientModel)
        ? undefined
        : ambientModel
  }

  // Ignore the user-specified model if it's not in the availableModels allowlist.
  if (specifiedModel && !isModelAllowed(specifiedModel)) {
    return undefined
  }

  return specifiedModel
}

/**
 * Get the main loop model to use for the current session.
 *
 * Model Selection Priority Order:
 * 1. Model override during session (from /model command) - highest priority
 * 2. Model override at startup (from --model flag)
 * 3. ANTHROPIC_MODEL environment variable
 * 4. Settings (from user's saved settings)
 * 5. Built-in default
 *
 * @returns The resolved model name to use
 */
export function getMainLoopModel(): ModelName {
  const model = getUserSpecifiedModelSetting()
  if (model !== undefined && model !== null) {
    return parseUserSpecifiedModel(model)
  }
  return getDefaultMainLoopModel()
}

/**
 * The model the REPL should switch to when the active account changes.
 *
 * Returns the model the target account last used, but only if the account can
 * actually serve it — a concrete ID recorded for one provider (e.g. an Ollama
 * model, or `claude-opus-5`) must never be carried into another that would
 * 404 it. When there is no usable stored model, returns null ("use the
 * provider's default"), so resolution falls through to
 * getDefaultMainLoopModelSetting rather than leaking a stale choice.
 *
 * Callers assign the result straight to AppState.mainLoopModel on switch/login.
 *
 * @returns The stored model to adopt, or null to use the provider default
 */
export function resolveModelForActiveProvider(): ModelName | null {
  const stored = getStoredModelForProvider(getActiveAuthProvider())
  if (stored && isServableByActiveProvider(stored)) {
    return stored
  }
  return null
}

/**
 * The model ID the active account will actually serve for a given model, for
 * display only.
 *
 * `useMainLoopModel()` returns the *requested* model — for a third-party
 * account a Claude-family ID like `claude-opus-4-6` — but the fetch adapter
 * translates that to the provider's own model at the network boundary. The
 * account pill must show the served model, not the Claude ID it never sends.
 * This resolves the same way the adapters do, so the pill and the wire cannot
 * disagree.
 *
 * Identity when the logged-in account is not what serves requests (Bedrock /
 * Vertex / Foundry) — those deployments name their own models and the account's
 * translation is irrelevant.
 *
 * @param model - A model ID already parsed from any alias
 * @returns The provider-native model ID to display
 */
export function getDisplayModelForActiveProvider(model: ModelName): ModelName {
  if (!isActiveAccountServingRequests()) {
    return model
  }
  return resolveClaudeModelForProvider(model, getActiveAuthProvider())
}

export function getBestModel(): ModelName {
  return getDefaultOpusModel()
}

// @[MODEL LAUNCH]: Update the default Opus model (3P providers may lag so keep defaults unchanged).
export function getDefaultOpusModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_OPUS_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  }
  // 3P providers (Bedrock, Vertex, Foundry) — kept as a separate branch
  // since 3P availability lags firstParty.
  if (getAPIProvider() !== 'firstParty') {
    return getModelStrings().opus46
  }
  return getModelStrings().opus56
}

// @[MODEL LAUNCH]: Update the default Sonnet model (3P providers may lag so keep defaults unchanged).
export function getDefaultSonnetModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_SONNET_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  }
  return getBuiltInSonnetModel()
}

// The Sonnet this provider actually serves, ignoring
// ANTHROPIC_DEFAULT_SONNET_MODEL. Split out so getRefusalFallbackModel can
// reject a misconfigured override without re-deriving the 3P branch and
// letting the two copies drift.
function getBuiltInSonnetModel(): ModelName {
  // Default to Sonnet 4.6 for 3P since they may not have Sonnet 5.6 yet
  if (getAPIProvider() !== 'firstParty') {
    return getModelStrings().sonnet46
  }
  return getModelStrings().sonnet56
}

// Whether two model IDs name the same model. The same model can be spelled
// several ways (first-party ID, provider-prefixed ID, a Bedrock ARN supplied
// via modelOverrides), so a raw string comparison reports "different" for what
// is really one model — which would make a fallback retry the model that just
// failed. Canonical names are version-specific, so Opus 4.6 and Opus 4.8 stay
// distinct.
export function isSameModel(a: ModelName, b: ModelName): boolean {
  return getCanonicalName(a) === getCanonicalName(b)
}

// When a model declines a request as a possible Usage Policy violation
// (stop_reason: "refusal"), retry the turn on a more compliant model. This is
// internal and needs no --fallback-model flag: Opus-family models refuse where
// Sonnet complies (empirically ~100% of AUP refusals are Opus, 0 Sonnet).
//
// The step is one model at a time, and query.ts re-enters here after each
// switch, so the returns below form a chain — but only for Opus 5.6, Opus 5.5
// and Opus 5, which go Opus 5.6 -> Opus 5.5 -> Opus 5 -> Opus 4.8 -> Sonnet.
// Trying the version directly below the one that refused first keeps the
// capability drop as
// small as the refusal allows: each step declines a different (narrower) set
// of prompts than the one above it, so most refusals never reach the Sonnet
// step. Every other Opus is a single hop to Sonnet. Returns undefined when
// there is no distinct fallback left, which lets the refusal surface
// terminally.
export function getRefusalFallbackModel(model: ModelName): ModelName | undefined {
  // Detect Opus on the canonical name, not the raw ID: modelOverrides can map
  // an Opus model to an arbitrary provider string (a Bedrock ARN, say) with no
  // "opus" in it, and a substring check on the raw ID would skip the fallback
  // for precisely the users who configured an override.
  const canonical = getCanonicalName(model)
  if (!canonical.includes('opus')) {
    return undefined
  }

  // The intermediate steps are gated on Opus 5.6, Opus 5.5 and Opus 5
  // specifically, not on the Opus family: "the version below the one that
  // refused" only names Opus 5.5 for Opus 5.6, Opus 5 for Opus 5.5, and Opus 4.8
  // for Opus 5. Testing `model !== opus48`
  // instead would send an Opus 4.1 or 4.6 refusal *up* to 4.8 — a cross-version
  // switch to a model the user did not pick, and on 3P (where Opus 4.6 is the
  // default) the common case rather than an edge one. Every other Opus goes
  // straight to Sonnet, as before.
  //
  // Opus 5.5, Opus 5 and Opus 4.8 are all servable on every provider (see
  // CLAUDE_OPUS_5_5_CONFIG / CLAUDE_OPUS_5_CONFIG / CLAUDE_OPUS_4_8_CONFIG), so
  // unlike getDefaultOpusModel there's no 3P-lag branch to take at any step.
  const strings = getModelStrings()
  if (getCanonicalName(strings.opus56) === canonical) {
    return carry1mTag(strings.opus55, model)
  }
  if (getCanonicalName(strings.opus55) === canonical) {
    return carry1mTag(strings.opus5, model)
  }
  if (getCanonicalName(strings.opus5) === canonical) {
    return carry1mTag(strings.opus48, model)
  }

  // The Sonnet step has to actually leave the Opus family, and
  // getDefaultSonnetModel() returns ANTHROPIC_DEFAULT_SONNET_MODEL verbatim —
  // which a misconfiguration can point at an Opus model. Unchecked, that closes
  // a cycle the chain didn't have before: Opus 5 -> Opus 4.8 -> "Sonnet"
  // (= Opus 5) -> Opus 4.8 -> ... query.ts only declines a switch when the
  // target equals the *current* model, so an alternating pair never trips that
  // guard and retries forever, one API call per hop. The ternary rejects the
  // override in that case, which is what actually breaks the cycle; the
  // equality check after it is main's terminal guard, kept as-is so a Sonnet
  // that somehow resolves to the refusing model still surfaces terminally
  // rather than being handed back as its own replacement.
  //
  // The replacement is getBuiltInSonnetModel(), not strings.sonnet56, so it
  // respects the same 3P-lag branch getDefaultSonnetModel would have taken —
  // otherwise a Bedrock/Vertex/Foundry session gets handed a Sonnet 5.6 those
  // providers may not serve yet, swapping a refusal for a 404.
  const sonnetOverride = getDefaultSonnetModel()
  const sonnet = getCanonicalName(sonnetOverride).includes('opus')
    ? getBuiltInSonnetModel()
    : sonnetOverride
  return getCanonicalName(sonnet) === canonical
    ? undefined
    : carry1mTag(sonnet, model)
}

function strip1mTag(model: ModelName): ModelName {
  return model.replace(/\[1m\]$/i, '')
}

// Carry a refusing model's [1m] tag onto its replacement. The fallback retries
// the *same* conversation, so a 1M session that dropped to a bare (200k) model
// would fail on context length instead of answering — turning "we tried another
// model" into a hard error, and only for the long sessions that most need the
// retry. Guarded on the target actually supporting 1M, since the tag is a
// request the target must honour, not a property of the source.
function carry1mTag(target: ModelName, refusingModel: ModelName): ModelName {
  if (!has1mContext(refusingModel) || !modelSupports1M(target)) {
    return target
  }
  // Strip before appending: targets are normally bare, but
  // getDefaultSonnetModel() returns ANTHROPIC_DEFAULT_SONNET_MODEL verbatim, so
  // a user who tagged that value would otherwise get 'model[1m][1m]'. Done by
  // strip-then-append rather than an early return on has1mContext(target),
  // because has1mContext is false under CLAUDE_CODE_DISABLE_1M_CONTEXT and
  // would leave the literal suffix in place while reporting it absent.
  return `${strip1mTag(target)}[1m]`
}

// @[MODEL LAUNCH]: Update the default Fable model.
/**
 * The version the `fable` alias resolves to. Unlike Opus and Sonnet there is no
 * 3P-lag branch: every Fable config in ALL_MODEL_CONFIGS carries a Bedrock,
 * Vertex and Foundry ID, so the current version is servable everywhere.
 */
export function getDefaultFableModel(): ModelName {
  return getModelStrings().fable52
}

// @[MODEL LAUNCH]: Update the default Mythos model.
/**
 * The version the `mythos` alias resolves to. Same reasoning as
 * {@link getDefaultFableModel}: every Mythos config carries a Bedrock, Vertex
 * and Foundry ID, so there is no 3P-lag branch.
 */
export function getDefaultMythosModel(): ModelName {
  return getModelStrings().mythos52
}

// @[MODEL LAUNCH]: Update the default Haiku model (3P providers may lag so keep defaults unchanged).
export function getDefaultHaikuModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
  }

  // Haiku 5.5 is available on all platforms (first-party, Foundry, Bedrock, Vertex)
  return getModelStrings().haiku55
}

/**
 * Get the model to use for runtime, depending on the runtime context.
 * @param params Subset of the runtime context to determine the model to use.
 * @returns The model to use
 */
export function getRuntimeMainLoopModel(params: {
  permissionMode: PermissionMode
  mainLoopModel: string
  exceeds200kTokens?: boolean
}): ModelName {
  const { permissionMode, mainLoopModel, exceeds200kTokens = false } = params

  // opusplan uses Opus in plan mode without [1m] suffix.
  if (
    getUserSpecifiedModelSetting() === 'opusplan' &&
    permissionMode === 'plan' &&
    !exceeds200kTokens
  ) {
    return getDefaultOpusModel()
  }

  // sonnetplan by default
  if (getUserSpecifiedModelSetting() === 'haiku' && permissionMode === 'plan') {
    return getDefaultSonnetModel()
  }

  return mainLoopModel
}

/**
 * Get the default main loop model setting.
 *
 * This handles the built-in default:
 * - Opus for Max and Team Premium users
 * - Sonnet 4.6 for all other users (including Team Standard, Pro, Enterprise)
 *
 * @returns The default model setting to use
 */
export function getDefaultMainLoopModelSetting(): ModelName | ModelAlias {
  // Ollama serves exactly the one model its account recorded, so that is the
  // only sensible default — there is no tier to pick from.
  if (isOllamaSubscriber()) {
    return getOllamaAuth()?.model ?? getDefaultSonnetModel()
  }

  // For catalog providers (Codex, DeepSeek, any future addition), use the
  // catalog's declared default rather than a hardcoded constant.
  const catalog = getProviderModelCatalog(getActiveAuthProvider())
  if (catalog) {
    return catalog.defaultModel
  }

  // Ants default to defaultModel from flag config, or Opus 1M if not configured
  if (process.env.USER_TYPE === 'ant') {
    return (
      getAntModelOverrideConfig()?.defaultModel ??
      getDefaultOpusModel() + '[1m]'
    )
  }

  // Max users get Opus as default
  if (isMaxSubscriber()) {
    return getDefaultOpusModel() + (isOpus1mMergeEnabled() ? '[1m]' : '')
  }

  // Team Premium gets Opus (same as Max)
  if (isTeamPremiumSubscriber()) {
    return getDefaultOpusModel() + (isOpus1mMergeEnabled() ? '[1m]' : '')
  }

  // PAYG (1P and 3P), Enterprise, Team Standard, and Pro get Sonnet as default
  // Note that PAYG (3P) may default to an older Sonnet model
  return getDefaultSonnetModel()
}

/**
 * Synchronous operation to get the default main loop model to use
 * (bypassing any user-specified values).
 */
export function getDefaultMainLoopModel(): ModelName {
  return parseUserSpecifiedModel(getDefaultMainLoopModelSetting())
}

// @[MODEL LAUNCH]: Add a canonical name mapping for the new model below.
/**
 * Pure string-match that strips date/provider suffixes from a first-party model
 * name. Input must already be a 1P-format ID (e.g. 'claude-3-7-sonnet-20250219',
 * 'us.anthropic.claude-opus-4-6-v1:0'). Does not touch settings, so safe at
 * module top-level (see MODEL_COSTS in modelCost.ts).
 */
export function firstPartyNameToCanonical(name: ModelName): ModelShortName {
  name = name.toLowerCase()
  // Registry-first: 4.5+/5-series models declare their canonical name. Falls
  // through to the legacy ladder below for pre-4.5 and non-Claude models.
  const descriptor = getModelDescriptor(name)
  if (descriptor) {
    return descriptor.canonical
  }
  // Special cases for Claude 4+ models to differentiate versions
  // Order matters: check more specific versions first (4-5 before 4)
  if (name.includes('claude-fable-5-2')) {
    return 'claude-fable-5-2'
  }
  if (name.includes('claude-fable-5-1')) {
    return 'claude-fable-5-1'
  }
  if (name.includes('claude-fable-5')) {
    return 'claude-fable-5'
  }
  if (name.includes('claude-mythos-5-2')) {
    return 'claude-mythos-5-2'
  }
  if (name.includes('claude-mythos-5-1')) {
    return 'claude-mythos-5-1'
  }
  if (name.includes('claude-mythos-5')) {
    return 'claude-mythos-5'
  }
  if (name.includes('claude-opus-4-8')) {
    return 'claude-opus-4-8'
  }
  if (name.includes('claude-opus-4-7')) {
    return 'claude-opus-4-7'
  }
  if (name.includes('claude-opus-4-6')) {
    return 'claude-opus-4-6'
  }
  if (name.includes('claude-opus-4-5')) {
    return 'claude-opus-4-5'
  }
  if (name.includes('claude-opus-4-1')) {
    return 'claude-opus-4-1'
  }
  if (name.includes('claude-opus-4')) {
    return 'claude-opus-4'
  }
  if (name.includes('claude-sonnet-5')) {
    return 'claude-sonnet-5'
  }
  if (name.includes('claude-sonnet-4-6')) {
    return 'claude-sonnet-4-6'
  }
  if (name.includes('claude-sonnet-4-5')) {
    return 'claude-sonnet-4-5'
  }
  if (name.includes('claude-sonnet-4')) {
    return 'claude-sonnet-4'
  }
  if (name.includes('claude-haiku-4-5')) {
    return 'claude-haiku-4-5'
  }
  // Claude 3.x models use a different naming scheme (claude-3-{family})
  if (name.includes('claude-3-7-sonnet')) {
    return 'claude-3-7-sonnet'
  }
  if (name.includes('claude-3-5-sonnet')) {
    return 'claude-3-5-sonnet'
  }
  if (name.includes('claude-3-5-haiku')) {
    return 'claude-3-5-haiku'
  }
  if (name.includes('claude-3-opus')) {
    return 'claude-3-opus'
  }
  if (name.includes('claude-3-sonnet')) {
    return 'claude-3-sonnet'
  }
  if (name.includes('claude-3-haiku')) {
    return 'claude-3-haiku'
  }
  // OpenAI Codex models: the canonical form is the bare model ID. Read from the
  // registry so all of them resolve, not just the three that were listed here.
  const codexId = findCodexModelId(name)
  if (codexId) {
    return codexId
  }
  const match = name.match(/(claude-(\d+-\d+-)?\w+)/)
  if (match && match[1]) {
    return match[1]
  }
  // Fall back to the original name if no pattern matches
  return name
}

/**
 * Maps a full model string to a shorter canonical version that's unified across 1P and 3P providers.
 * For example, 'claude-3-5-haiku-20241022' and 'us.anthropic.claude-3-5-haiku-20241022-v1:0'
 * would both be mapped to 'claude-3-5-haiku'.
 * @param fullModelName The full model name (e.g., 'claude-3-5-haiku-20241022')
 * @returns The short name (e.g., 'claude-3-5-haiku') if found, or the original name if no mapping exists
 *
 * Tolerates a `[1m]` tag on either side of a modelOverrides value.
 * resolveOverriddenModel matches an override *value* exactly, so the tag can
 * defeat that match from either direction, and stripping unconditionally only
 * trades one failure for the other:
 *   - tag appended by the user to a bare override value ({"claude-opus-5-6":
 *     "Prod"} used as 'Prod[1m]') — resolves only once stripped.
 *   - tag baked into the override value ({"claude-opus-5": "arn:...[1m]"}) —
 *     resolves only while intact.
 * So the ID is tried as written, and the stripped form only when that resolved
 * nothing. This lives here rather than at the callers because every
 * registry-keyed check (temperature, forced tool use, effort, thinking,
 * structured outputs, context window) needs it: an opaque override that misses
 * here gets every capability default, and on Opus 5.6 that means sending the
 * temperature and forced tool_choice the API rejects. An ID that resolves
 * neither way is returned as before, lowercased with its tag.
 */
export function getCanonicalName(fullModelName: ModelName): ModelShortName {
  const asWritten = canonicalNameAsWritten(fullModelName)
  if (asWritten !== fullModelName.toLowerCase()) {
    return asWritten
  }
  const untagged = strip1mTag(fullModelName)
  if (untagged !== fullModelName) {
    const stripped = canonicalNameAsWritten(untagged)
    if (stripped !== untagged.toLowerCase()) {
      return stripped
    }
  }
  // A Bedrock application inference profile ARN names no model. Only when no
  // modelOverrides entry claimed it under either spelling above (an explicit
  // mapping wins) does the backing model resolved by
  // resolveBedrockRequestModel stand in for it; the lookup ignores the [1m]
  // tag, so `arn` and `arn[1m]` agree. Until that resolution has run, or if it
  // failed, the ARN resolves to nothing as before.
  const backing = getResolvedInferenceProfileBackingModel(fullModelName)
  return backing ? firstPartyNameToCanonical(backing) : asWritten
}

// Resolve overridden model IDs (e.g. Bedrock ARNs) back to canonical names.
// The resolved ID is always 1P-format, so firstPartyNameToCanonical handles it.
// firstPartyNameToCanonical returns its input lowercased when no pattern
// matched, which is what getCanonicalName's "resolved nothing" tests for.
// Deliberately override-only: getCanonicalName consults the inference-profile
// backing model after both override spellings, never from here, or a tagged
// ARN would reach the backing model before the untagged override was tried.
function canonicalNameAsWritten(fullModelName: ModelName): ModelShortName {
  return firstPartyNameToCanonical(resolveOverriddenModel(fullModelName))
}

// @[MODEL LAUNCH]: Update the default model description strings shown to users.
/**
 * Describes the model this session gets when the user has picked no model.
 *
 * Resolved against the active account, in the same order as
 * getDefaultMainLoopModelSetting — the two must agree, or the UI names one
 * model and the request sends another. The Anthropic tier checks stay last,
 * because reaching them means no other provider claimed the session.
 *
 * The Codex special case this replaces was the only non-Anthropic branch, so
 * Ollama, DeepSeek and Kimi sessions all fell through to the tier checks below.
 * Those read the *stored* claude.ai subscription, which a `/switch-account`
 * does not clear, so `/model` and `/status` announced "Opus 5 · Most capable
 * for complex work" while Moonshot served every request.
 */
export function getClaudeAiUserDefaultModelDescription(
  fastMode = false,
): string {
  // Ollama serves exactly the one model its account recorded, and it is
  // discovered at login rather than listed in a catalog, so there is no label
  // or blurb to show beyond the ID itself.
  if (isOllamaSubscriber()) {
    const model = getOllamaAuth()?.model
    if (model) {
      return model
    }
  }

  const catalog = getProviderModelCatalog(getActiveAuthProvider())
  if (catalog) {
    const entry = catalog.models.find(model => model.id === catalog.defaultModel)
    return entry
      ? `${entry.label} · ${entry.description}`
      : catalog.defaultModel
  }

  if (isMaxSubscriber() || isTeamPremiumSubscriber()) {
    const contextNote = isOpus1mMergeEnabled() ? ' (1M context)' : ''
    return `Opus 5.6${contextNote} · Most capable for complex work${fastMode ? getOpus46PricingSuffix(true) : ''}`
  }
  return 'Sonnet 5.6 · Best for everyday tasks'
}

export function renderDefaultModelSetting(
  setting: ModelName | ModelAlias,
): string {
  if (setting === 'opusplan') {
    const opusName = renderModelName(parseUserSpecifiedModel('opus'))
    const sonnetName = renderModelName(parseUserSpecifiedModel('sonnet'))
    return `${opusName} in plan mode, else ${sonnetName}`
  }
  return renderModelName(parseUserSpecifiedModel(setting))
}

export function getOpus46PricingSuffix(fastMode: boolean): string {
  if (getAPIProvider() !== 'firstParty') return ''
  const pricing = formatModelPricing(getOpus46CostTier(fastMode))
  const fastModeIndicator = fastMode ? ` (${LIGHTNING_BOLT})` : ''
  return ` ·${fastModeIndicator} ${pricing}`
}

export function isOpus1mMergeEnabled(): boolean {
  if (
    is1mContextDisabled() ||
    isProSubscriber() ||
    getAPIProvider() !== 'firstParty'
  ) {
    return false
  }
  // Fail closed when a subscriber's subscription type is unknown. The VS Code
  // config-loading subprocess can have OAuth tokens with valid scopes but no
  // subscriptionType field (stale or partial refresh). Without this guard,
  // isProSubscriber() returns false for such users and the merge leaks
  // opus[1m] into the model dropdown — the API then rejects it with a
  // misleading "rate limit reached" error.
  if (isClaudeAISubscriber() && getSubscriptionType() === null) {
    return false
  }
  return true
}

export function renderModelSetting(setting: ModelName | ModelAlias): string {
  if (setting === 'opusplan') {
    return 'Opus Plan'
  }
  if (isModelAlias(setting)) {
    return capitalize(setting)
  }
  return renderModelName(setting)
}

// @[MODEL LAUNCH]: Add display name cases for the new model (base + [1m] variant if applicable).
/**
 * Returns a human-readable display name for known public models, or null
 * if the model is not recognized as a public model.
 */
export function getPublicModelDisplayName(model: ModelName): string | null {
  // Catalog providers (Codex, DeepSeek, …): labels come from the catalog so
  // the picker and rendered names always agree. Unlisted gpt-* IDs are
  // deliberate Codex passthroughs with no label, so show verbatim.
  const catalogEntry = getProviderModelCatalogForModel(model)
  if (catalogEntry) {
    const found = catalogEntry.models.find(m => m.id === model)
    return found ? found.label : model
  }

  // Registry-first: 4.5+/5-series models derive their display name (and 1M
  // variant) from the registry. Match on canonical so a settings modelOverrides
  // ARN still resolves; keep the [1m] check on the original string.
  const descriptor = getModelDescriptor(getCanonicalName(model))
  if (descriptor) {
    const is1m = has1mContext(model)
    return is1m && descriptor.supports1M
      ? `${descriptor.displayName} (1M context)`
      : descriptor.displayName
  }

  switch (model) {
    case getModelStrings().fable5:
      return 'Fable 5'
    case getModelStrings().fable5 + '[1m]':
      return 'Fable 5 (1M context)'
    case getModelStrings().mythos5:
      return 'Mythos 5'
    case getModelStrings().mythos5 + '[1m]':
      return 'Mythos 5 (1M context)'
    case getModelStrings().opus48:
      return 'Opus 4.8'
    case getModelStrings().opus48 + '[1m]':
      return 'Opus 4.8 (1M context)'
    case getModelStrings().opus47:
      return 'Opus 4.7'
    case getModelStrings().opus47 + '[1m]':
      return 'Opus 4.7 (1M context)'
    case getModelStrings().sonnet5:
      return 'Sonnet 5'
    case getModelStrings().sonnet5 + '[1m]':
      return 'Sonnet 5 (1M context)'
    case getModelStrings().opus46:
      return 'Opus 4.6'
    case getModelStrings().opus46 + '[1m]':
      return 'Opus 4.6 (1M context)'
    case getModelStrings().opus45:
      return 'Opus 4.5'
    case getModelStrings().opus41:
      return 'Opus 4.1'
    case getModelStrings().opus40:
      return 'Opus 4'
    case getModelStrings().sonnet46 + '[1m]':
      return 'Sonnet 4.6 (1M context)'
    case getModelStrings().sonnet46:
      return 'Sonnet 4.6'
    case getModelStrings().sonnet45 + '[1m]':
      return 'Sonnet 4.5 (1M context)'
    case getModelStrings().sonnet45:
      return 'Sonnet 4.5'
    case getModelStrings().sonnet40:
      return 'Sonnet 4'
    case getModelStrings().sonnet40 + '[1m]':
      return 'Sonnet 4 (1M context)'
    case getModelStrings().sonnet37:
      return 'Sonnet 3.7'
    case getModelStrings().sonnet35:
      return 'Sonnet 3.5'
    case getModelStrings().haiku45:
      return 'Haiku 4.5'
    case getModelStrings().haiku35:
      return 'Haiku 3.5'
    default:
      return null
  }
}

function maskModelCodename(baseName: string): string {
  // Mask only the first dash-separated segment (the codename), preserve the rest
  // e.g. capybara-v2-fast → cap*****-v2-fast
  const [codename = '', ...rest] = baseName.split('-')
  const masked =
    codename.slice(0, 3) + '*'.repeat(Math.max(0, codename.length - 3))
  return [masked, ...rest].join('-')
}

export function renderModelName(model: ModelName): string {
  const publicName = getPublicModelDisplayName(model)
  if (publicName) {
    return publicName
  }
  if (process.env.USER_TYPE === 'ant') {
    const resolved = parseUserSpecifiedModel(model)
    const antModel = resolveAntModel(model)
    if (antModel) {
      const baseName = antModel.model.replace(/\[1m\]$/i, '')
      const masked = maskModelCodename(baseName)
      const suffix = has1mContext(resolved) ? '[1m]' : ''
      return masked + suffix
    }
    if (resolved !== model) {
      return `${model} (${resolved})`
    }
    return resolved
  }
  return model
}

/**
 * Returns a safe author name for public display (e.g., in git commit trailers).
 * Returns "Claude {ModelName}" for publicly known models, or "Claude ({model})"
 * for unknown/internal models so the exact model name is preserved.
 *
 * @param model The full model name
 * @returns "Claude {ModelName}" for public models, or "Claude ({model})" for non-public models
 */
export function getPublicModelName(model: ModelName): string {
  const publicName = getPublicModelDisplayName(model)
  if (publicName) {
    if (model.includes('gpt-') || model.includes('codex')) {
      return publicName
    }
    return `Claude ${publicName}`
  }
  return `Claude (${model})`
}

/**
 * Returns a full model name for use in this session, possibly after resolving
 * a model alias.
 *
 * This function intentionally does not support version numbers to align with
 * the model switcher.
 *
 * Supports [1m] suffix on any model alias (e.g., haiku[1m], sonnet[1m]) to enable
 * 1M context window without requiring each variant to be in MODEL_ALIASES.
 *
 * @param modelInput The model alias or name provided by the user.
 */
export function parseUserSpecifiedModel(
  modelInput: ModelName | ModelAlias,
): ModelName {
  const modelInputTrimmed = modelInput.trim()
  const normalizedModel = modelInputTrimmed.toLowerCase()

  const has1mTag = has1mContext(normalizedModel)
  const modelString = has1mTag
    ? normalizedModel.replace(/\[1m]$/i, '').trim()
    : normalizedModel

  if (isModelAlias(modelString)) {
    switch (modelString) {
      case 'opusplan':
        return getDefaultSonnetModel() + (has1mTag ? '[1m]' : '') // Sonnet is default, Opus in plan mode
      case 'sonnet':
        return getDefaultSonnetModel() + (has1mTag ? '[1m]' : '')
      case 'haiku':
        return getDefaultHaikuModel() + (has1mTag ? '[1m]' : '')
      case 'opus':
        return getDefaultOpusModel() + (has1mTag ? '[1m]' : '')
      case 'fable':
        return getDefaultFableModel() + (has1mTag ? '[1m]' : '')
      case 'mythos':
        return getDefaultMythosModel() + (has1mTag ? '[1m]' : '')
      case 'best':
        return getBestModel()
      default:
    }
  }

  // Opus 4/4.1 are no longer available on the first-party API (same as
  // Claude.ai) — silently remap to the current Opus default. The 'opus'
  // alias already resolves to 4.6, so the only users on these explicit
  // strings pinned them in settings/env/--model/SDK before 4.5 launched.
  // 3P providers may not yet have 4.6 capacity, so pass through unchanged.
  if (
    getAPIProvider() === 'firstParty' &&
    isLegacyOpusFirstParty(modelString) &&
    isLegacyModelRemapEnabled()
  ) {
    return getDefaultOpusModel() + (has1mTag ? '[1m]' : '')
  }

  if (process.env.USER_TYPE === 'ant') {
    const has1mAntTag = has1mContext(normalizedModel)
    const baseAntModel = normalizedModel.replace(/\[1m]$/i, '').trim()

    const antModel = resolveAntModel(baseAntModel)
    if (antModel) {
      const suffix = has1mAntTag ? '[1m]' : ''
      return antModel.model + suffix
    }

    // Fall through to the alias string if we cannot load the config. The API calls
    // will fail with this string, but we should hear about it through feedback and
    // can tell the user to restart/wait for flag cache refresh to get the latest values.
  }

  // Preserve original case for custom model names (e.g., Azure Foundry deployment IDs)
  // Only strip [1m] suffix if present, maintaining case of the base model
  if (has1mTag) {
    return modelInputTrimmed.replace(/\[1m\]$/i, '').trim() + '[1m]'
  }
  return modelInputTrimmed
}

/**
 * Resolves a skill's `model:` frontmatter against the current model, carrying
 * the `[1m]` suffix over when the target family supports it.
 *
 * A skill author writing `model: opus` means "use opus-class reasoning" — not
 * "downgrade to 200K". If the user is on opus[1m] at 230K tokens and invokes a
 * skill with `model: opus`, passing the bare alias through drops the effective
 * context window from 1M to 200K, which trips autocompact at 23% apparent usage
 * and surfaces "Context limit reached" even though nothing overflowed.
 *
 * We only carry [1m] when the target actually supports it (sonnet/opus). A skill
 * with `model: haiku` on a 1M session still downgrades — haiku has no 1M variant,
 * so the autocompact that follows is correct. Skills that already specify [1m]
 * are left untouched.
 */
export function resolveSkillModelOverride(
  skillModel: string,
  currentModel: string,
): string {
  if (has1mContext(skillModel) || !has1mContext(currentModel)) {
    return skillModel
  }
  // modelSupports1M matches on canonical IDs ('claude-opus-4-6', 'claude-sonnet-4');
  // a bare 'opus' alias falls through getCanonicalName unmatched. Resolve first.
  if (modelSupports1M(parseUserSpecifiedModel(skillModel))) {
    return skillModel + '[1m]'
  }
  return skillModel
}

const LEGACY_OPUS_FIRSTPARTY = [
  'claude-opus-4-20250514',
  'claude-opus-4-1-20250805',
  'claude-opus-4-0',
  'claude-opus-4-1',
]

function isLegacyOpusFirstParty(model: string): boolean {
  return LEGACY_OPUS_FIRSTPARTY.includes(model)
}

/**
 * Opt-out for the legacy Opus 4.0/4.1 → current Opus remap.
 */
export function isLegacyModelRemapEnabled(): boolean {
  return !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP)
}

export function modelDisplayString(model: ModelSetting): string {
  if (model === null) {
    if (process.env.USER_TYPE === 'ant') {
      return `Default for Ants (${renderDefaultModelSetting(getDefaultMainLoopModelSetting())})`
    } else if (isClaudeAISubscriber()) {
      return `Default (${getClaudeAiUserDefaultModelDescription()})`
    }
    return `Default (${getDefaultMainLoopModel()})`
  }
  const resolvedModel = parseUserSpecifiedModel(model)
  return model === resolvedModel ? resolvedModel : `${model} (${resolvedModel})`
}

// @[MODEL LAUNCH]: Add a marketing name mapping for the new model below.
export function getMarketingNameForModel(modelId: string): string | undefined {
  if (getAPIProvider() === 'foundry') {
    // deployment ID is user-defined in Foundry, so it may have no relation to the actual model
    return undefined
  }

  const has1m = has1mContext(modelId)
  const canonical = getCanonicalName(modelId)

  // Registry-first: 4.5+/5-series marketing names (and 1M variant) come from
  // the registry. Legacy/GPT models fall through to the checks below.
  const descriptor = getModelDescriptor(canonical)
  if (descriptor) {
    return has1m && descriptor.supports1M
      ? `${descriptor.displayName} (with 1M context)`
      : descriptor.displayName
  }

  if (canonical.includes('claude-fable-5')) {
    return has1m ? 'Fable 5 (with 1M context)' : 'Fable 5'
  }
  if (canonical.includes('claude-mythos-5')) {
    return has1m ? 'Mythos 5 (with 1M context)' : 'Mythos 5'
  }
  if (canonical.includes('claude-opus-4-8')) {
    return has1m ? 'Opus 4.8 (with 1M context)' : 'Opus 4.8'
  }
  if (canonical.includes('claude-opus-4-7')) {
    return has1m ? 'Opus 4.7 (with 1M context)' : 'Opus 4.7'
  }
  if (canonical.includes('claude-sonnet-5')) {
    return has1m ? 'Sonnet 5 (with 1M context)' : 'Sonnet 5'
  }
  if (canonical.includes('claude-opus-4-6')) {
    return has1m ? 'Opus 4.6 (with 1M context)' : 'Opus 4.6'
  }
  if (canonical.includes('claude-opus-4-5')) {
    return 'Opus 4.5'
  }
  if (canonical.includes('claude-opus-4-1')) {
    return 'Opus 4.1'
  }
  if (canonical.includes('claude-opus-4')) {
    return 'Opus 4'
  }
  if (canonical.includes('claude-sonnet-4-6')) {
    return has1m ? 'Sonnet 4.6 (with 1M context)' : 'Sonnet 4.6'
  }
  if (canonical.includes('claude-sonnet-4-5')) {
    return has1m ? 'Sonnet 4.5 (with 1M context)' : 'Sonnet 4.5'
  }
  if (canonical.includes('claude-sonnet-4')) {
    return has1m ? 'Sonnet 4 (with 1M context)' : 'Sonnet 4'
  }
  if (canonical.includes('claude-3-7-sonnet')) {
    return 'Claude 3.7 Sonnet'
  }
  if (canonical.includes('claude-3-5-sonnet')) {
    return 'Claude 3.5 Sonnet'
  }
  if (canonical.includes('claude-haiku-4-5')) {
    return 'Haiku 4.5'
  }
  if (canonical.includes('claude-3-5-haiku')) {
    return 'Claude 3.5 Haiku'
  }
  // Catalog providers (Codex, DeepSeek, …). Returning undefined here degrades
  // the system prompt, so cover every model the picker offers.
  const catalogEntry = getProviderModelCatalogForModel(canonical)
  if (catalogEntry) {
    return catalogEntry.models.find(m => m.id === canonical)?.label
  }

  return undefined
}

export function normalizeModelStringForAPI(model: string): string {
  return model.replace(/\[(1|2)m\]/gi, '')
}
