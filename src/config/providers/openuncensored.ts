import {
  DEFAULT_OPENUNCENSORED_MODEL,
  isClaudeModelId,
  OPENUNCENSORED_CONTEXT_WINDOW,
  OPENUNCENSORED_CONTEXT_WINDOW_BY_MODEL,
  OPENUNCENSORED_MAX_OUTPUT_TOKENS,
  OPENUNCENSORED_MODELS,
  OPENUNCENSORED_PROVIDER_ID,
  OPENUNCENSORED_SMALL_FAST_MODEL,
} from '../openuncensored.js'
import type { ProviderDescriptor } from './types.js'

export const OPENUNCENSORED_PROVIDER = {
  id: OPENUNCENSORED_PROVIDER_ID,
  label: 'OpenUncensored',
  // The banner's accounts line has 50 columns for every provider at once.
  shortLabel: 'Uncensored',
  description: 'Open-weight models from one aggregator key (pay-per-token)',
  apiProvider: 'openuncensored',
  aliases: ['ou', 'uncensored'],

  hasCredentials: config => !!config.openUncensoredAuth?.apiKey,

  logout: {
    kind: 'configKey',
    message: 'Successfully logged out from your OpenUncensored account.',
    clearCredentials: config => {
      const { openUncensoredAuth: _removed, ...rest } = config
      return rest
    },
  },

  apiKeyLogin: {
    prompt: 'Enter your OpenUncensored API key:',
    hint: 'Keys start with ou- and are issued at openuncensored.com',
    invalidMessage:
      "That doesn't look like a valid OpenUncensored API key. Check the value and try again.",
    storeCredentials: (config, apiKey) => ({
      ...config,
      openUncensoredAuth: { apiKey },
    }),
  },

  catalog: {
    models: OPENUNCENSORED_MODELS,
    defaultModel: DEFAULT_OPENUNCENSORED_MODEL,
    contextWindow: OPENUNCENSORED_CONTEXT_WINDOW,
    contextWindowByModel: OPENUNCENSORED_CONTEXT_WINDOW_BY_MODEL,
    maxOutputTokens: OPENUNCENSORED_MAX_OUTPUT_TOKENS,
    // Exact membership, although the endpoint serves some seventy IDs. This is
    // read for *every* session's model, not only this account's — it decides
    // whose context window an ID gets and whether Anthropic may adopt it — so
    // anything looser would claim other providers' models. The remaining IDs
    // are admitted by `servesUnlistedModel` below, which is only ever asked
    // about this provider.
    acceptsModel: model =>
      OPENUNCENSORED_MODELS.some(entry => entry.id === model),
    // The list has no prefix to test and changes too often to copy, so an ID
    // is presumed theirs unless it is recognisably Anthropic's. The registry
    // rules out the other catalogs' IDs before trusting this.
    servesUnlistedModel: model => !isClaudeModelId(model),
    smallFastModel: OPENUNCENSORED_SMALL_FAST_MODEL,
    // Measured: a `tool_reference` block is accepted (200) and then ignored —
    // the model called ToolSearch a second time with empty input instead of
    // the tool it had just been handed.
    supportsToolSearch: false,
  },
} as const satisfies ProviderDescriptor
