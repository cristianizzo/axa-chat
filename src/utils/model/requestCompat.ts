import { getCanonicalName } from './model.js'
import { type APIProvider, getAPIProvider } from './providers.js'
import {
  acceptsCustomTemperature,
  supportsForcedToolUse,
} from './registry.js'

/**
 * Request parameters some Claude models refuse, rewritten in one place.
 *
 * Callers ask for what they want — temperature 0 for a deterministic
 * classifier, a forced tool call for structured output — without knowing which
 * models reject it. `sideQuery()` and the main request builder in
 * `services/api/claude.ts` pass their parameters through here, so no caller has
 * to repeat the check.
 *
 * Both rules are properties of Anthropic's API serving a Claude model, so they
 * apply only when the backend is Anthropic's (first party or a cloud
 * deployment). The OpenAI-shaped providers translate a Claude-family ID into
 * their own model and read `temperature` and `tool_choice` from the body, so on
 * those backends the parameters pass through untouched.
 */

/**
 * Which backends serve Claude models through Anthropic's Messages API. An
 * exhaustive Record, so adding an APIProvider fails the build here instead of
 * silently getting one answer or the other.
 */
const SERVES_ANTHROPIC_MESSAGES_API: Record<APIProvider, boolean> = {
  firstParty: true,
  bedrock: true,
  vertex: true,
  foundry: true,
  openai: false,
  ollama: false,
  deepseek: false,
  kimi: false,
  grok: false,
  // Anthropic-shaped, but not serving Claude: the temperature and forced
  // tool_choice rules are Claude's, and both were measured accepted here.
  openuncensored: false,
}

function isAnthropicBackend(): boolean {
  return SERVES_ANTHROPIC_MESSAGES_API[getAPIProvider()]
}

/**
 * The temperature to actually send. Returns undefined, so the field is left
 * out and the API default of 1 applies, for a Claude model that only accepts
 * that default (registry `acceptsCustomTemperature: false`). Left out rather
 * than rewritten to 1: the server default is the only value those models
 * accept, so omitting it is equivalent and needs no per-model number. Nothing
 * in src/ sets top_p or top_k, so there is nothing else to strip; a top_p
 * injected through CLAUDE_CODE_EXTRA_BODY is the user's own and is left alone.
 *
 * @param model - The model the request is for, in any provider ID form
 * @param requested - What the caller asked for, or undefined for none
 * @returns The temperature to put on the wire, or undefined to omit it
 */
export function resolveRequestTemperature(
  model: string,
  requested: number | undefined,
): number | undefined {
  if (requested === undefined || !isAnthropicBackend()) {
    return requested
  }
  return acceptsCustomTemperature(getCanonicalName(model))
    ? requested
    : undefined
}

/**
 * Whether a forced tool call (`tool_choice` of type `tool` or `any`) would be
 * rejected for this request. Callers with a text-only alternative — the auto
 * mode classifier's XML path — use this to take it rather than rely on the
 * downgrade below.
 */
export function rejectsForcedToolUse(model: string): boolean {
  return isAnthropicBackend() && !supportsForcedToolUse(getCanonicalName(model))
}

type ToolChoiceLike = { type: string; name?: string }

/**
 * The tool_choice to actually send, plus an instruction to add to the system
 * prompt when the forced choice had to be downgraded.
 *
 * For a model that rejects forced tool use, `tool` and `any` become `auto` and
 * the instruction asks for the call instead. `auto` cannot guarantee it, so
 * every caller that forces a tool must already handle a reply without the
 * tool_use block — and a caller making a security decision must treat that as
 * a refusal, never as permission.
 *
 * @param model - The model the request is for, in any provider ID form
 * @param toolChoice - What the caller asked for
 * @returns What to send, and the instruction to append when it was downgraded
 */
export function resolveRequestToolChoice<T extends ToolChoiceLike>(
  model: string,
  toolChoice: T | undefined,
): { toolChoice: T | { type: 'auto' } | undefined; instruction?: string } {
  if (
    toolChoice === undefined ||
    (toolChoice.type !== 'tool' && toolChoice.type !== 'any') ||
    !rejectsForcedToolUse(model)
  ) {
    return { toolChoice }
  }
  const instruction =
    toolChoice.type === 'tool' && toolChoice.name
      ? `Respond only by calling the \`${toolChoice.name}\` tool. Do not reply with text.`
      : 'Respond only by calling one of the provided tools. Do not reply with text.'
  return { toolChoice: { type: 'auto' }, instruction }
}
