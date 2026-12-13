// Min turns between two autocompacts. A compaction leaves a few k tokens of
// messages, so being over the threshold again within a few turns means the
// overhead is outside the messages (system prompt, tool schemas, MCP) and
// compacting cannot help: it only burns a full-context summary call per turn.
export const MIN_TURNS_BETWEEN_AUTOCOMPACTS = 10

export function isRecompactingTooSoon(
  tracking: { compacted: boolean; turnCounter: number } | undefined,
): boolean {
  return !!tracking?.compacted && tracking.turnCounter < MIN_TURNS_BETWEEN_AUTOCOMPACTS
}
