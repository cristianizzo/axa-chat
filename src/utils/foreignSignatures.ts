/**
 * Removing thinking blocks the account now serving the session did not sign.
 *
 * Kept in its own module for readability: it joins `utils/messages.ts` (which
 * knows what a signature-bearing block is) to `utils/model/model.ts` (which
 * knows which account is live), and both are large enough that someone looking
 * for this logic would not think to open either.
 *
 * Only one of those two could have hosted it. messages.ts already reaches
 * model.ts transitively, so putting it there would cost nothing structurally;
 * model.ts does not reach messages.ts except through a deliberately lazy
 * `await import` in services/api/count-tokens-shim.ts, so putting it there
 * would add a static edge and close a real cycle.
 */

import type { Message } from '../types/message.js'
import { stripSignatureBlocksWhere } from './messages.js'
import {
  isRetiredModelOfActiveProvider,
  isServableByActiveProvider,
} from './model/model.js'
import {
  getAPIProvider,
  isFirstPartyAnthropicBaseUrl,
} from './model/providers.js'

/**
 * Whether an assistant message was produced under a different provider than the
 * one now serving the session.
 *
 * A provider, not an account: the only evidence is the recorded model ID, so
 * re-logging into the *same* provider with a different key is invisible here.
 * The blocks are kept, the API rejects them, and getAssistantMessageFromError
 * names the recovery — an acknowledged limit, not an oversight.
 *
 * Acts only on positive evidence. `model` is typed as a string, but these
 * records are replayed from a transcript on disk — the very case this exists
 * for — so an old or SDK-authored one can arrive without it, and
 * isServableByActiveProvider throws on a non-string.
 *
 * "Cannot serve it" is the test, with one exception: an ID the active provider
 * itself retired is unservable but not foreign, and stripping it would throw
 * away the session's own thinking.
 */
function isFromAnotherAccount(model: unknown): boolean {
  if (typeof model !== 'string') return false
  if (isServableByActiveProvider(model)) return false
  return !isRetiredModelOfActiveProvider(model)
}

/**
 * Whether the backend about to receive the request signs its own thinking
 * blocks and therefore cannot have produced one without a signature.
 *
 * Anthropic's API and the three clouds that serve its models. A custom
 * `ANTHROPIC_BASE_URL` is left out on purpose: what sits behind a proxy is
 * unknown, it may be the very thing that emitted the unsigned block, and
 * OpenUncensored was measured accepting its own back.
 *
 * Asks about the backend, not the account — with CLAUDE_CODE_USE_BEDROCK set
 * the active account can be anything and the request still goes to Bedrock.
 */
function backendSignsItsThinking(): boolean {
  switch (getAPIProvider()) {
    case 'firstParty':
      return isFirstPartyAnthropicBaseUrl()
    case 'bedrock':
    case 'vertex':
    case 'foundry':
      return true
    default:
      return false
  }
}

/**
 * Drops thinking/redacted_thinking/connector_text left by an account that is no
 * longer the one serving this session.
 *
 * Their signatures are credential-bound, so replaying them 400s with
 * "Invalid `signature` in `thinking` block" on every turn until the transcript
 * is cleaned.
 *
 * `/login` and `/switch-account` already strip in-session, but the active
 * account lives in *global* config (utils/activeAuthProvider.ts): switching in
 * one window silently repoints every other running session, and a resumed
 * session adopts whatever account is current rather than the one that recorded
 * the transcript. Neither path runs those strips, so this has to happen on the
 * request itself, where it re-runs every turn and cannot go stale.
 *
 * Keyed on `message.model` so the current account keeps its own blocks:
 * stripping unconditionally would discard the extended thinking the model is
 * still reasoning from. A message whose origin cannot be established keeps its
 * blocks — that is today's behaviour, and getAssistantMessageFromError names
 * the recovery if the API then rejects them.
 *
 * One kind of block does establish its origin without the model's help: a
 * `thinking` block with an empty signature. Ollama and OpenUncensored return
 * those, and both serve model IDs no catalog owns, so `message.model` cannot
 * mark them foreign — while an Anthropic backend never issues one. When the
 * request is going to such a backend they are dropped from every message,
 * whatever it says its model was. Nothing is lost: with no signature there is
 * nothing for that backend to verify the reasoning against. Whether Anthropic
 * answers an empty signature with a 400 or lets it through was not measured;
 * the strip does not depend on which.
 *
 * @returns The input untouched when nothing is foreign, so a single-account
 * session keeps a byte-identical prefix and its prompt cache.
 */
export function stripForeignSignatureBlocks<T extends Message>(
  messages: T[],
): T[] {
  const dropUnsigned = backendSignsItsThinking()
  return stripSignatureBlocksWhere(messages, msg => {
    if (isFromAnotherAccount(msg.message.model)) return true
    return dropUnsigned ? 'unsigned' : false
  })
}
