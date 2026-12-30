/**
 * The two fields OpenUncensored's `/v1/messages` cannot be left to ignore.
 *
 * Not a translating adapter: the endpoint speaks Anthropic's Messages API and
 * the request and the response stream both pass through untouched apart from
 * what is described here. It answered 200 to every Anthropic-only field it was
 * sent, so nothing is stripped. What it does act on:
 *
 * - `model`. A Claude ID is a 404 ("The model 'claude-sonnet-4-5' is not
 *   served here"), and Claude IDs reach the wire from well below `/model` —
 *   an agent definition with `model: sonnet`, skill frontmatter, any caller
 *   that asks for a tier by name. DeepSeek and Grok fix that inside their
 *   adapters; a provider without one has to do it somewhere, and this is the
 *   last point every request passes.
 *
 * - `thinking`. With the field absent the model reasons anyway, returns none
 *   of it, and bills it: measured on "Reply with exactly: OK", 35 input and 12
 *   output tokens against 9 and 2 with `{"type":"disabled"}`, and at
 *   `max_tokens: 12` two runs in three came back with an empty `content` and
 *   `stop_reason: "max_tokens"`. The callers that omit the field are the
 *   short, capped side queries — titles, summaries, classifiers — which is
 *   exactly where an empty reply does the most damage. So an absent field is
 *   sent as an explicit "disabled"; a field the caller did set is left alone.
 */

import { OPENUNCENSORED_PROVIDER_ID } from 'src/config/openuncensored.js'
import { resolveClaudeModelForProvider } from 'src/config/providers/index.js'

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/**
 * Applies the model and thinking shaping to a parsed request body.
 *
 * Exported for tests; returns the same object when nothing needed changing so
 * the caller can skip re-serialising it.
 *
 * @param body - A parsed `/v1/messages` request body
 * @returns The body to send
 */
export function shapeOpenUncensoredBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  let shaped = body
  if (typeof body.model === 'string') {
    const model = resolveClaudeModelForProvider(
      body.model,
      OPENUNCENSORED_PROVIDER_ID,
    )
    if (model !== body.model) {
      shaped = { ...shaped, model }
    }
  }
  if (shaped.thinking === undefined) {
    shaped = { ...shaped, thinking: { type: 'disabled' } }
  }
  return shaped
}

/**
 * Wraps a fetch so message requests carry a model the endpoint serves and an
 * explicit `thinking` setting.
 *
 * Keys off the request path alone, like the count-tokens shim it is composed
 * with, and passes anything it does not recognise — another path, a non-POST,
 * a body that is not the JSON string the SDK sends — straight to `inner`.
 *
 * @param inner - The fetch to delegate to
 * @returns A fetch suitable for the Anthropic SDK's `fetch` option
 */
export function createOpenUncensoredFetch(
  inner: FetchFn = globalThis.fetch,
): FetchFn {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (typeof init?.body !== 'string') {
      return inner(input, init)
    }
    const url = input instanceof Request ? input.url : String(input)
    let pathname: string
    try {
      pathname = new URL(url).pathname
    } catch {
      return inner(input, init)
    }
    if (!pathname.endsWith('/v1/messages')) {
      return inner(input, init)
    }

    let body: unknown
    try {
      body = JSON.parse(init.body)
    } catch {
      // Not ours to repair; the endpoint will say what is wrong with it.
      return inner(input, init)
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return inner(input, init)
    }

    const shaped = shapeOpenUncensoredBody(body as Record<string, unknown>)
    if (shaped === body) {
      return inner(input, init)
    }
    return inner(input, { ...init, body: JSON.stringify(shaped) })
  }
}
