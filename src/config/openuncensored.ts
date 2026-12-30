/**
 * OpenUncensored configuration.
 *
 * Deliberately dependency-free, like config/kimi.ts and config/deepseek.ts — it
 * is imported by the auth-provider registry, the networking layer and
 * `/switch-account`, so it must not drag runtime dependencies into those graphs.
 *
 * OpenUncensored is an aggregator: one key, around seventy open-weight models
 * routed to several upstream hosts. It publishes an Anthropic-shaped
 * `/v1/messages` beside its OpenAI-shaped `/v1/chat/completions`, so — like
 * Kimi and unlike DeepSeek or Grok — the SDK client talks to it directly and
 * there is no translating adapter.
 *
 * Every "measured" below is a live request against api.openuncensored.com on
 * 2026-12-29, not documentation. The endpoint is unusually permissive: it
 * answered 200 to every Anthropic-only field it was sent (`anthropic-beta`,
 * `?beta=true`, `betas`, `metadata`, `output_config`, `context_management`,
 * `cache_control` with `ttl`/`scope`, `defer_loading`, a ten-million
 * `max_tokens`), so nothing here exists to avoid a 400. What does need shaping
 * is the two things it cannot ignore: the model ID and the `thinking` field —
 * see {@link resolveModelForOpenUncensored} and
 * services/api/openuncensored-fetch.ts.
 */

/** Provider identifier used in config storage to distinguish these credentials. */
export const OPENUNCENSORED_PROVIDER_ID = 'openuncensored' as const

/**
 * The host, with no path.
 *
 * The Anthropic SDK appends `/v1/messages` to its base URL, and that is exactly
 * where the endpoint lives — `/anthropic/v1/messages` is a 404, so this is not
 * the Kimi shape of a dedicated prefix. Adding `/v1` here would produce
 * `/v1/v1/messages`.
 */
export const OPENUNCENSORED_BASE_URL = 'https://api.openuncensored.com'

/**
 * The models `/model` offers for this account.
 *
 * A curated subset: `GET /v1/models` listed 71 IDs when this was written, with
 * no shared prefix or suffix, and most are small role-play fine-tunes with no
 * use in a coding agent. An ID that is not listed here is still served — see
 * the catalog's `servesUnlistedModel` — it just is not offered.
 *
 * Context sizes and modalities are as that endpoint reported them. The
 * DeepSeek pair is the one exercised in depth (streaming, tools, thinking,
 * images, caching). Qwen, Kimi and GLM each answered one short request, and
 * the Qwen `-thinking` ID is listed on the strength of the model list alone.
 */
export const OPENUNCENSORED_MODELS = [
  {
    id: 'deepseek-v4.1-flash-1214-uncensored',
    label: 'DeepSeek V4.1 Flash Uncensored',
    description: 'Fast 1M-context model with image input — the default workhorse.',
  },
  {
    id: 'deepseek-v4.1-flash-1214-uncensored-thinking',
    label: 'DeepSeek V4.1 Flash Uncensored (thinking)',
    description: 'The same model under its reasoning-first ID.',
  },
  {
    id: 'glm-5.4-uncensored',
    label: 'GLM 5.4 Uncensored',
    description: 'Text-only, 131k context. Reasons whether asked to or not.',
  },
  {
    id: 'kimi-k3.1-pro-uncensored',
    label: 'Kimi K3.1 Pro Uncensored',
    description: '1M context with image input — the most expensive of the six.',
  },
  {
    id: 'qwen4-35b-a3b-uncensored',
    label: 'Qwen4 35B Uncensored',
    description: '1M context with image input — the cheapest of the six.',
  },
  {
    id: 'qwen4-35b-a3b-uncensored-thinking',
    label: 'Qwen4 35B Uncensored (thinking)',
    description: 'The same model under its reasoning-first ID.',
  },
] as const satisfies readonly { id: string; label: string; description: string }[]

export type OpenUncensoredModelId = (typeof OPENUNCENSORED_MODELS)[number]['id']

/** The model used when an account is first set up or no preference is stored. */
export const DEFAULT_OPENUNCENSORED_MODEL: OpenUncensoredModelId =
  'deepseek-v4.1-flash-1214-uncensored'

/**
 * What stands in for Haiku on background work.
 *
 * The default model rather than the cheaper Qwen: it is the one whose
 * behaviour on short, tool-less, thinking-disabled requests has actually been
 * measured (a 2-token "OK" for 9 input tokens), and at $0.33 per million input
 * tokens there is little left to save by dropping a tier.
 */
export const OPENUNCENSORED_SMALL_FAST_MODEL: OpenUncensoredModelId =
  DEFAULT_OPENUNCENSORED_MODEL

/**
 * The aliases `/model` and agent definitions use for Claude tiers.
 *
 * Matched exactly, never as substrings: this provider serves
 * `mythomax-l2-13b`, which a `includes('mytho')`-style family test — the shape
 * DeepSeek's and Grok's resolvers use — would be one typo away from claiming.
 */
const CLAUDE_TIER_ALIASES: readonly string[] = [
  'opus',
  'sonnet',
  'haiku',
  'fable',
  'mythos',
  'best',
  'opusplan',
]

/**
 * Whether an ID names a Claude model, in any of the spellings this CLI emits:
 * a first-party ID, a Bedrock ID or ARN (`us.anthropic.claude-…`), a Vertex ID
 * (`claude-…@date`), or a bare tier alias, each optionally tagged `[1m]`.
 *
 * `claude` as a substring is safe here in a way a family name is not: it is
 * Anthropic's product name, and none of the 71 IDs this endpoint lists
 * contains it.
 *
 * @param model - A model ID or alias
 * @returns Whether it is Anthropic's to serve
 */
export function isClaudeModelId(model: string): boolean {
  const lower = model
    .trim()
    .toLowerCase()
    .replace(/\[[12]m\]$/, '')
  return lower.includes('claude') || CLAUDE_TIER_ALIASES.includes(lower)
}

/**
 * The model OpenUncensored will actually be asked for.
 *
 * Three cases, decided by whose the ID is rather than by what it starts with —
 * there is no `ou-`-style prefix to test, so the `startsWith` passthrough
 * DeepSeek and Grok use has nothing to hold on to:
 *
 * - a Claude ID or tier alias becomes {@link DEFAULT_OPENUNCENSORED_MODEL}.
 *   The endpoint 404s those ("The model 'claude-sonnet-4-5' is not served
 *   here", measured), and they reach the wire from more places than `/model`:
 *   agent definitions with `model: sonnet`, skill frontmatter, and every
 *   caller that asks for a tier by name.
 * - an ID another registered catalog owns (passed in as `isForeign`) also
 *   becomes the default, for the same reason.
 * - anything else is returned untouched, catalog member or not. The model list
 *   is too large and too fluid to enumerate, so an ID nobody else claims is
 *   presumed to be one of theirs and the endpoint is left to say otherwise.
 *
 * Dependency-free on purpose: the registry and the fetch wrapper both call
 * this. `isForeign` is a parameter rather than an import because the answer
 * lives in the registry (./providers/index.ts), which imports this module.
 *
 * @param model - The requested model ID, or nothing
 * @param isForeign - Whether some other provider's catalog claims the ID
 * @returns The ID to put on the wire
 */
export function resolveModelForOpenUncensored(
  model: string | null | undefined,
  isForeign: (model: string) => boolean = () => false,
): string {
  if (!model) return DEFAULT_OPENUNCENSORED_MODEL
  if (OPENUNCENSORED_MODELS.some(entry => entry.id === model)) return model
  if (isClaudeModelId(model) || isForeign(model)) {
    return DEFAULT_OPENUNCENSORED_MODEL
  }
  return model
}

// ── Limits ──────────────────────────────────────────────────────────

/**
 * Context window for the catalog's models, as `GET /v1/models` reports it
 * (`context_length: 1000000` for five of the six).
 *
 * Unlike Kimi's, this is the headline figure and not headline-minus-output:
 * whether `max_tokens` is drawn from the same budget is unmeasured, because
 * finding out means sending a million tokens. Autocompact already holds back
 * the output reservation and its own buffer, so the session compacts well
 * short of the edge either way.
 */
export const OPENUNCENSORED_CONTEXT_WINDOW = 1_000_000

/**
 * The exceptions to {@link OPENUNCENSORED_CONTEXT_WINDOW}.
 *
 * GLM 5.4 reports 131,072. Sizing it at a million would mean autocompact never
 * fires and the session runs into the endpoint's hard limit instead.
 */
export const OPENUNCENSORED_CONTEXT_WINDOW_BY_MODEL: Readonly<
  Partial<Record<OpenUncensoredModelId, number>>
> = {
  'glm-5.4-uncensored': 131_072,
}

/**
 * Output-token limits.
 *
 * Not a measured cap — the endpoint does not validate `max_tokens` at all (it
 * accepted 10,000,000), so there is no error to probe for and the real ceiling
 * depends on whichever upstream host a request is routed to. These are the
 * conservative values the Claude models use, which also fit inside GLM's 131k
 * window with room to spare.
 */
export const OPENUNCENSORED_MAX_OUTPUT_TOKENS = {
  default: 32_000,
  upperLimit: 64_000,
} as const

// ── Pricing ─────────────────────────────────────────────────────────

/**
 * USD per million tokens for the models whose price has been checked against
 * what the endpoint actually billed.
 *
 * Every response carries a `usage.cost`, so these are arithmetic rather than a
 * price list: 32 input + 13 output tokens cost $0.00002772, which is exactly
 * 32 × 0.33 + 13 × 1.32 per million; and two requests that each read 256
 * tokens from cache cost $0.00000384 more than their uncached tokens account
 * for, which is $0.015 per million. The `-thinking` ID billed at the same
 * input and output rates (37 + 20 tokens, $0.00003861).
 *
 * No cache-write rate was observable — `cache_creation_input_tokens` was 0 on
 * every response, with or without `cache_control` — so writes are priced as
 * plain input.
 *
 * The other four catalog models are deliberately absent. `GET /v1/models`
 * quotes list prices for them, but none has been billed here, and an
 * unverified price shown as exact is worse than the existing unknown-cost
 * marker.
 */
export const OPENUNCENSORED_MODEL_PRICING: Readonly<
  Partial<
    Record<
      OpenUncensoredModelId,
      { input: number; output: number; cacheRead: number }
    >
  >
> = {
  'deepseek-v4.1-flash-1214-uncensored': {
    input: 0.33,
    output: 1.32,
    cacheRead: 0.015,
  },
  'deepseek-v4.1-flash-1214-uncensored-thinking': {
    input: 0.33,
    output: 1.32,
    cacheRead: 0.015,
  },
}
