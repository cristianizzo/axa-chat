// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { getInitialMainLoopModel } from '../../bootstrap/state.js'
import { getActiveAuthProvider } from '../activeAuthProvider.js'
import { getProviderModelCatalog } from 'src/config/providers/index.js'
import {
  getOllamaAuth,
  isClaudeAISubscriber,
  isCodexSubscriber,
  isDeepSeekSubscriber,
  isGrokSubscriber,
  isOpenUncensoredSubscriber,
  isKimiSubscriber,
  isMaxSubscriber,
  isOllamaSubscriber,
  isTeamPremiumSubscriber,
} from '../auth.js'
import { getModelStrings } from './modelStrings.js'
import {
  COST_HAIKU_35,
  COST_HAIKU_45,
  formatModelPricing,
  getModelPricingString,
} from '../modelCost.js'
import { getSettings_DEPRECATED } from '../settings/settings.js'
import { checkOpus1mAccess, checkSonnet1mAccess } from './check1mAccess.js'
import { getAPIProvider } from './providers.js'
import { isModelAllowed } from './modelAllowlist.js'
import {
  getCanonicalName,
  getClaudeAiUserDefaultModelDescription,
  getDefaultSonnetModel,
  getDefaultOpusModel,
  getDefaultFableModel,
  getDefaultHaikuModel,
  getDefaultMainLoopModel,
  getDefaultMainLoopModelSetting,
  getMarketingNameForModel,
  getUserSpecifiedModelSetting,
  isOpus1mMergeEnabled,
  getOpus46PricingSuffix,
  renderDefaultModelSetting,
  type ModelName,
  type ModelSetting,
} from './model.js'
import { has1mContext } from '../context.js'
import { getGlobalConfig } from '../config.js'
import { getModelDescriptor } from './registry.js'

// @[MODEL LAUNCH]: Update all the available and default model option strings below.

export type ModelOption = {
  value: ModelSetting
  label: string
  description: string
  descriptionForModel?: string
}

/**
 * The ` · $2/$10 per Mtok` tail of a picker entry, derived from the model the
 * entry actually resolves to instead of a hardcoded tier — a hardcoded one goes
 * stale at the next price change or when the user pins an older version through
 * ANTHROPIC_DEFAULT_SONNET_MODEL. Empty for 3P providers, which bill through
 * their own contracts, and for any model with no pricing on record.
 * Mirrors getOpus46PricingSuffix, which owns the Opus fast-mode tiers.
 */
function getPricingSuffix(model: ModelName): string {
  if (getAPIProvider() !== 'firstParty') return ''
  const pricing = getModelPricingString(model)
  return pricing ? ` · ${pricing}` : ''
}

export function getDefaultOptionForUser(fastMode = false): ModelOption {
  if (process.env.USER_TYPE === 'ant') {
    const currentModel = renderDefaultModelSetting(
      getDefaultMainLoopModelSetting(),
    )
    return {
      value: null,
      label: 'Default (recommended)',
      description: `Use the default model for Ants (currently ${currentModel})`,
      descriptionForModel: `Default model (currently ${currentModel})`,
    }
  }

  // Subscribers
  if (isClaudeAISubscriber()) {
    return {
      value: null,
      label: 'Default (recommended)',
      description: getClaudeAiUserDefaultModelDescription(fastMode),
    }
  }

  // PAYG
  return {
    value: null,
    label: 'Default (recommended)',
    description: `Use the default model (currently ${renderDefaultModelSetting(getDefaultMainLoopModelSetting())})${getPricingSuffix(getDefaultMainLoopModel())}`,
  }
}

function getCustomSonnetOption(): ModelOption | undefined {
  const is3P = getAPIProvider() !== 'firstParty'
  const customSonnetModel = process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  // When a 3P user has a custom sonnet model string, show it directly
  if (is3P && customSonnetModel) {
    const is1m = has1mContext(customSonnetModel)
    return {
      value: 'sonnet',
      label:
        process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME ?? customSonnetModel,
      description:
        process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION ??
        `Custom Sonnet model${is1m ? ' (1M context)' : ''}`,
      descriptionForModel: `${process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION ?? `Custom Sonnet model${is1m ? ' with 1M context' : ''}`} (${customSonnetModel})`,
    }
  }
}

// ── Helpers to resolve the current marketing name for each model family ──
function defaultSonnetName(): string {
  return getMarketingNameForModel(getDefaultSonnetModel()) ?? 'Sonnet'
}
function defaultOpusName(): string {
  return getMarketingNameForModel(getDefaultOpusModel()) ?? 'Opus'
}
function defaultHaikuName(): string {
  return getMarketingNameForModel(getDefaultHaikuModel()) ?? 'Haiku'
}

// @[MODEL LAUNCH]: Options derive labels dynamically via defaultSonnetName()/defaultOpusName().
// Add new version entries to getAllVersionOptions() for the picker.
function getSonnetOption(): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  const sonnetModel = getDefaultSonnetModel()
  const name = defaultSonnetName()
  return {
    value: is3P ? sonnetModel : 'sonnet',
    label: 'Sonnet',
    description: `${name} · Best for everyday tasks${getPricingSuffix(sonnetModel)}`,
    descriptionForModel:
      `${name} - best for everyday tasks. Generally recommended for most coding tasks`,
  }
}

function getCustomOpusOption(): ModelOption | undefined {
  const is3P = getAPIProvider() !== 'firstParty'
  const customOpusModel = process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  // When a 3P user has a custom opus model string, show it directly
  if (is3P && customOpusModel) {
    const is1m = has1mContext(customOpusModel)
    return {
      value: 'opus',
      label: process.env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME ?? customOpusModel,
      description:
        process.env.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION ??
        `Custom Opus model${is1m ? ' (1M context)' : ''}`,
      descriptionForModel: `${process.env.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION ?? `Custom Opus model${is1m ? ' with 1M context' : ''}`} (${customOpusModel})`,
    }
  }
}

function getOpus41Option(): ModelOption {
  return {
    value: 'opus',
    label: 'Opus 4.1',
    description: `Opus 4.1 · Legacy`,
    descriptionForModel: 'Opus 4.1 - legacy version',
  }
}

function getOpusOption(fastMode = false): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  const opusModel = getDefaultOpusModel()
  const name = defaultOpusName()
  return {
    value: is3P ? opusModel : 'opus',
    label: 'Opus',
    description: `${name} · Most capable for complex work${getOpus46PricingSuffix(fastMode)}`,
    descriptionForModel: `${name} - most capable for complex work`,
  }
}

export function getSonnet1MOption(): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  const sonnetModel = getDefaultSonnetModel()
  const name = defaultSonnetName()
  return {
    value: is3P ? sonnetModel + '[1m]' : 'sonnet[1m]',
    label: 'Sonnet (1M context)',
    description: `${name} for long sessions${getPricingSuffix(sonnetModel)}`,
    descriptionForModel:
      `${name} with 1M context window - for long sessions with large codebases`,
  }
}

export function getOpus1MOption(fastMode = false): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  const opusModel = getDefaultOpusModel()
  const name = defaultOpusName()
  return {
    value: is3P ? opusModel + '[1m]' : 'opus[1m]',
    label: 'Opus (1M context)',
    description: `${name} for long sessions${getOpus46PricingSuffix(fastMode)}`,
    descriptionForModel:
      `${name} with 1M context window - for long sessions with large codebases`,
  }
}

function getCustomHaikuOption(): ModelOption | undefined {
  const is3P = getAPIProvider() !== 'firstParty'
  const customHaikuModel = process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
  // When a 3P user has a custom haiku model string, show it directly
  if (is3P && customHaikuModel) {
    return {
      value: 'haiku',
      label: process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME ?? customHaikuModel,
      description:
        process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION ??
        'Custom Haiku model',
      descriptionForModel: `${process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION ?? 'Custom Haiku model'} (${customHaikuModel})`,
    }
  }
}

function getHaiku45Option(): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  return {
    value: 'haiku',
    label: 'Haiku',
    description: `Haiku 4.5 · Fastest for quick answers${is3P ? '' : ` · ${formatModelPricing(COST_HAIKU_45)}`}`,
    descriptionForModel:
      'Haiku 4.5 - fastest for quick answers. Lower cost but less capable than Sonnet.',
  }
}

function getHaiku35Option(): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  return {
    value: 'haiku',
    label: 'Haiku',
    description: `Haiku 3.5 for simple tasks${is3P ? '' : ` · ${formatModelPricing(COST_HAIKU_35)}`}`,
    descriptionForModel:
      'Haiku 3.5 - faster and lower cost, but less capable than Sonnet. Use for simple tasks.',
  }
}

function getHaikuOption(): ModelOption {
  // Return correct Haiku option based on provider
  const haikuModel = getDefaultHaikuModel()
  return haikuModel === getModelStrings().haiku45
    ? getHaiku45Option()
    : getHaiku35Option()
}

// Derive picker options from the provider model catalog so the picker can
// never drift from the list the fetch adapter recognises.
function getCatalogModelOptions(provider: ReturnType<typeof getActiveAuthProvider>): ModelOption[] {
  const catalog = getProviderModelCatalog(provider)
  if (!catalog) return []
  return catalog.models.map(m => ({
    value: m.id,
    label: m.label,
    description: `${m.label} · ${m.description}`,
    descriptionForModel: `${m.label} - ${m.description}`,
  }))
}

function getMaxOpusOption(fastMode = false): ModelOption {
  const name = defaultOpusName()
  return {
    value: 'opus',
    label: 'Opus',
    description: `${name} · Most capable for complex work${fastMode ? getOpus46PricingSuffix(true) : ''}`,
  }
}

export function getMaxSonnet1MOption(): ModelOption {
  const billingInfo = isClaudeAISubscriber() ? ' · Billed as extra usage' : ''
  const name = defaultSonnetName()
  return {
    value: 'sonnet[1m]',
    label: 'Sonnet (1M context)',
    description: `${name} with 1M context${billingInfo}${getPricingSuffix(getDefaultSonnetModel())}`,
  }
}

export function getMaxOpus1MOption(fastMode = false): ModelOption {
  const billingInfo = isClaudeAISubscriber() ? ' · Billed as extra usage' : ''
  const name = defaultOpusName()
  return {
    value: 'opus[1m]',
    label: 'Opus (1M context)',
    description: `${name} with 1M context${billingInfo}${getOpus46PricingSuffix(fastMode)}`,
  }
}

function getMergedOpus1MOption(fastMode = false): ModelOption {
  const is3P = getAPIProvider() !== 'firstParty'
  const opusModel = getDefaultOpusModel()
  const name = defaultOpusName()
  return {
    value: is3P ? opusModel + '[1m]' : 'opus[1m]',
    label: 'Opus (1M context)',
    description: `${name} with 1M context · Most capable for complex work${!is3P && fastMode ? getOpus46PricingSuffix(fastMode) : ''}`,
    descriptionForModel:
      `${name} with 1M context - most capable for complex work`,
  }
}

function getMaxSonnetOption(): ModelOption {
  const name = defaultSonnetName()
  return {
    value: 'sonnet',
    label: 'Sonnet',
    description: `${name} · Best for everyday tasks`,
  }
}

function getMaxHaikuOption(): ModelOption {
  const name = defaultHaikuName()
  return {
    value: 'haiku',
    label: 'Haiku',
    description: `${name} · Fastest for quick answers`,
  }
}

function getOpusPlanOption(): ModelOption {
  const opusName = defaultOpusName()
  const sonnetName = defaultSonnetName()
  return {
    value: 'opusplan',
    label: 'Opus Plan Mode',
    description: `Use ${opusName} in plan mode, ${sonnetName} otherwise`,
  }
}

// ── Model family & version structure for two-level picker ──────────────

export type ModelFamily = {
  key: string
  label: string
  description: string
  versions: ModelOption[]
}

export function getModelFamilies(): ModelFamily[] {
  const s = getModelStrings()
  return [
    {
      key: 'opus',
      label: 'Opus',
      description: '$4/$20 · Most capable for complex work',
      versions: [
        { value: s.opus56, label: 'Opus 5.6', description: '1M context · 128k output · Latest, most capable' },
        { value: s.opus55, label: 'Opus 5.5', description: '1M context · 128k output · Previous version' },
        { value: s.opus5, label: 'Opus 5', description: '1M context · 128k output · Previous version' },
        { value: s.opus48, label: 'Opus 4.8', description: '1M context · 128k output · Previous default' },
        { value: s.opus47, label: 'Opus 4.7', description: '1M context · 128k output · Agentic coding' },
        { value: s.opus46, label: 'Opus 4.6', description: '1M context · 128k output' },
      ],
    },
    {
      key: 'sonnet',
      label: 'Sonnet',
      description: '$2/$10 · Best speed/intelligence balance',
      versions: [
        { value: s.sonnet56, label: 'Sonnet 5.6', description: '1M context · 128k output · Latest' },
        { value: s.sonnet55, label: 'Sonnet 5.5', description: '1M context · 128k output · Previous version' },
        { value: s.sonnet5, label: 'Sonnet 5', description: '1M context · 128k output · Previous version' },
        { value: s.sonnet46, label: 'Sonnet 4.6', description: '1M context · 128k output · Previous default' },
      ],
    },
    {
      key: 'fable',
      label: 'Fable',
      description: '$8/$40 · Next-gen long-running agents',
      versions: [
        { value: s.fable52, label: 'Fable 5.2', description: '1M context · 128k output · Latest, most advanced' },
        { value: s.fable51, label: 'Fable 5.1', description: '1M context · 128k output · Previous version' },
        { value: s.fable5, label: 'Fable 5', description: '1M context · 128k output · Previous version' },
      ],
    },
    {
      key: 'haiku',
      label: 'Haiku',
      description: '$0.10/$0.50 · Fastest for quick answers',
      versions: [
        { value: s.haiku55, label: 'Haiku 5.5', description: '1M context · 128k output · Latest' },
        { value: s.haiku45, label: 'Haiku 4.5', description: '200k context · 64k output' },
      ],
    },
  ]
}

/** Family option values — intercepted by the two-level picker to show versions. */
export const FAMILY_PREFIX = '__family_'

// @[MODEL LAUNCH]: Add new families to getModelOptionsBase() and getModelFamilies().
function getModelOptionsBase(fastMode = false): ModelOption[] {
  if (process.env.USER_TYPE === 'ant') {
    const antModelOptions: ModelOption[] = getAntModels().map(m => ({
      value: m.alias,
      label: m.label,
      description: m.description ?? `[ANT-ONLY] ${m.label} (${m.model})`,
    }))
    return [
      getDefaultOptionForUser(),
      ...antModelOptions,
    ]
  }

  // An Ollama account serves exactly the one model recorded on it — never the
  // Claude families below, which this provider cannot serve. This base list
  // is used by non-picker consumers (ConfigTool, prompt.ts); the /model
  // picker itself bypasses it entirely via OllamaModelPicker
  // (components/ModelPicker.tsx), which fetches the daemon's full local
  // catalog and can switch the stored model with /model, not just /login.
  if (isOllamaSubscriber()) {
    const model = getOllamaAuth()?.model
    if (model) {
      return [
        {
          value: model,
          label: model,
          description: 'Served by Ollama · change it with /model or /login',
        },
      ]
    }
    return [getDefaultOptionForUser(fastMode)]
  }

  // Codex, DeepSeek, Kimi, Grok and OpenUncensored: show only what their
  // catalog declares.
  // Codex gets a "Default (recommended)" entry since it has a known preferred
  // model; the others show their models directly without a redundant default
  // alias.
  if (isCodexSubscriber()) {
    return [getDefaultOptionForUser(), ...getCatalogModelOptions(getActiveAuthProvider())]
  }

  if (
    isDeepSeekSubscriber() ||
    isKimiSubscriber() ||
    isGrokSubscriber() ||
    isOpenUncensoredSubscriber()
  ) {
    return getCatalogModelOptions(getActiveAuthProvider())
  }

  // All Claude users (subscribers + PAYG): Default + family pickers
  const families = getModelFamilies()
  const familyOptions: ModelOption[] = families.map(f => ({
    value: `${FAMILY_PREFIX}${f.key}`,
    label: f.label,
    description: `${f.description} · Select version`,
  }))

  return [
    getDefaultOptionForUser(fastMode),
    ...familyOptions,
  ]
}

// @[MODEL LAUNCH]: Add the new model ID to the appropriate family pattern below
// so the "newer version available" hint works correctly.
/**
 * Map a full model name to its family alias and the marketing name of the
 * version the alias currently resolves to. Used to detect when a user has
 * a specific older version pinned and a newer one is available.
 */
function getModelFamilyInfo(
  model: string,
): { alias: string; currentVersionName: string } | null {
  const canonical = getCanonicalName(model)

  // Registry-first: 4.5+/5-series models map to their family via the registry,
  // so opus-5 (which breaks the 'claude-opus-4' prefix) is handled correctly.
  // `canonical` (above) is override-resolved so an ARN override still matches.
  const descriptor = getModelDescriptor(canonical)
  const family = descriptor?.family

  // Sonnet family
  if (
    family === 'sonnet' ||
    canonical.includes('claude-sonnet-4-6') ||
    canonical.includes('claude-sonnet-4-5') ||
    canonical.includes('claude-sonnet-4-') ||
    canonical.includes('claude-3-7-sonnet') ||
    canonical.includes('claude-3-5-sonnet')
  ) {
    const currentName = getMarketingNameForModel(getDefaultSonnetModel())
    if (currentName) {
      return { alias: 'Sonnet', currentVersionName: currentName }
    }
  }

  // Opus family
  if (family === 'opus' || canonical.includes('claude-opus-4')) {
    const currentName = getMarketingNameForModel(getDefaultOpusModel())
    if (currentName) {
      return { alias: 'Opus', currentVersionName: currentName }
    }
  }

  // Fable family
  if (family === 'fable') {
    const currentName = getMarketingNameForModel(getDefaultFableModel())
    if (currentName) {
      return { alias: 'Fable', currentVersionName: currentName }
    }
  }

  // Haiku family
  if (
    family === 'haiku' ||
    canonical.includes('claude-haiku') ||
    canonical.includes('claude-3-5-haiku')
  ) {
    const currentName = getMarketingNameForModel(getDefaultHaikuModel())
    if (currentName) {
      return { alias: 'Haiku', currentVersionName: currentName }
    }
  }

  return null
}

/**
 * Returns a ModelOption for a known Anthropic model with a human-readable
 * label, and an upgrade hint if a newer version is available via the alias.
 * Returns null if the model is not recognized.
 */
function getKnownModelOption(model: string): ModelOption | null {
  const marketingName = getMarketingNameForModel(model)
  if (!marketingName) return null

  const familyInfo = getModelFamilyInfo(model)
  if (!familyInfo) {
    return {
      value: model,
      label: marketingName,
      description: model,
    }
  }

  // Check if the alias currently resolves to a different (newer) version
  if (marketingName !== familyInfo.currentVersionName) {
    return {
      value: model,
      label: marketingName,
      description: `Newer version available · select ${familyInfo.alias} for ${familyInfo.currentVersionName}`,
    }
  }

  // Same version as the alias — just show the friendly name
  return {
    value: model,
    label: marketingName,
    description: model,
  }
}

/**
 * Model options for the /model picker UI — quick picks (family defaults).
 * Version selection is handled by the two-level picker via getModelFamilies().
 */
export function getModelPickerOptions(fastMode = false): ModelOption[] {
  return getModelOptionsInternal(fastMode)
}

/**
 * Model options for non-picker consumers (config, settings, CLI).
 * Strips __family_* sentinel values that are only meaningful in the picker UI.
 */
export function getModelOptions(fastMode = false): ModelOption[] {
  return getModelOptionsInternal(fastMode).filter(
    opt => !(typeof opt.value === 'string' && opt.value.startsWith(FAMILY_PREFIX)),
  )
}

function getModelOptionsInternal(fastMode = false): ModelOption[] {
  const options = getModelOptionsBase(fastMode)

  // Ollama, DeepSeek, Kimi, Grok and OpenUncensored serve only their
  // provider-specific model lists. Skip Anthropic-specific augmentation and
  // allowlist filtering below, which could otherwise add unservable Claude
  // models to their pickers.
  if (
    isOllamaSubscriber() ||
    isDeepSeekSubscriber() ||
    isKimiSubscriber() ||
    isGrokSubscriber() ||
    isOpenUncensoredSubscriber()
  ) {
    // A provider that takes IDs beyond its catalog can be running one the
    // picker does not list (`/model <id>`). Show it, or the picker opens with
    // nothing selected and reads as if the choice had been lost.
    const current = getUserSpecifiedModelSetting()
    const catalog = getProviderModelCatalog(getActiveAuthProvider())
    if (
      typeof current === 'string' &&
      catalog?.servesUnlistedModel?.(current) &&
      !options.some(existing => existing.value === current)
    ) {
      options.push({
        value: current,
        label: current,
        description: 'Custom model',
      })
    }
    return options
  }

  // Add the custom model from the ANTHROPIC_CUSTOM_MODEL_OPTION env var
  const envCustomModel = process.env.ANTHROPIC_CUSTOM_MODEL_OPTION
  if (
    envCustomModel &&
    !options.some(existing => existing.value === envCustomModel)
  ) {
    options.push({
      value: envCustomModel,
      label: process.env.ANTHROPIC_CUSTOM_MODEL_OPTION_NAME ?? envCustomModel,
      description:
        process.env.ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION ??
        `Custom model (${envCustomModel})`,
    })
  }

  // Append additional model options fetched during bootstrap
  for (const opt of getGlobalConfig().additionalModelOptionsCache ?? []) {
    if (!options.some(existing => existing.value === opt.value)) {
      options.push(opt)
    }
  }

  // Add custom model from either the current model value or the initial one
  // if it is not already in the options.
  let customModel: ModelSetting = null
  const currentMainLoopModel = getUserSpecifiedModelSetting()
  const initialMainLoopModel = getInitialMainLoopModel()
  if (currentMainLoopModel !== undefined && currentMainLoopModel !== null) {
    customModel = currentMainLoopModel
  } else if (initialMainLoopModel !== null) {
    customModel = initialMainLoopModel
  }
  if (customModel === null || options.some(opt => opt.value === customModel)) {
    return filterModelOptionsByAllowlist(options)
  } else if (customModel === 'opusplan') {
    return filterModelOptionsByAllowlist([...options, getOpusPlanOption()])
  } else if (customModel === 'opus' && getAPIProvider() === 'firstParty') {
    return filterModelOptionsByAllowlist([
      ...options,
      getMaxOpusOption(fastMode),
    ])
  } else if (customModel === 'opus[1m]' && getAPIProvider() === 'firstParty') {
    return filterModelOptionsByAllowlist([
      ...options,
      getMergedOpus1MOption(fastMode),
    ])
  } else {
    // Try to show a human-readable label for known Anthropic models, with an
    // upgrade hint if the alias now resolves to a newer version.
    const knownOption = getKnownModelOption(customModel)
    if (knownOption) {
      options.push(knownOption)
    } else {
      options.push({
        value: customModel,
        label: customModel,
        description: 'Custom model',
      })
    }
    return filterModelOptionsByAllowlist(options)
  }
}

/**
 * Filter model options by the availableModels allowlist.
 * Always preserves the "Default" option (value: null).
 */
function filterModelOptionsByAllowlist(options: ModelOption[]): ModelOption[] {
  const settings = getSettings_DEPRECATED() || {}
  if (!settings.availableModels) {
    return options // No restrictions
  }
  return options.filter(
    opt =>
      opt.value === null || (opt.value !== null && isModelAllowed(opt.value)),
  )
}
