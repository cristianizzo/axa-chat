// If the messages are a small fraction of the threshold, the context is over it
// because of fixed overhead (system prompt, tool schemas, MCP), not because of
// the conversation. Compacting then cannot help: it only burns a full-context
// summary call per turn. The check is stateless on purpose, so it holds across
// query() calls and does not block compaction when large tool results refill
// the context.
export const MIN_COMPACTABLE_FRACTION = 0.25

export function isCompactionFutile(messageTokens: number, threshold: number): boolean {
  return messageTokens < threshold * MIN_COMPACTABLE_FRACTION
}
