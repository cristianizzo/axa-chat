// Autocompact is futile when the fixed overhead (system prompt, tool schemas,
// MCP) plus what a compaction leaves behind already reaches the threshold:
// the summary call is paid and the next turn is over the threshold again.
// Overhead is derived from the real request size minus the estimated messages.
// The check is stateless on purpose, so it holds across query() calls and does
// not block compaction when the conversation itself is what filled the context.
//
// shortcut: a compaction usually leaves a ~4k summary plus restored context;
// 8k is a rough upper estimate. Tune it if post-compact sizes drift.
export const POST_COMPACT_ESTIMATE_TOKENS = 8_000

export function isCompactionFutile(
  requestTokens: number,
  messageTokens: number,
  threshold: number,
): boolean {
  const overhead = requestTokens - messageTokens
  return overhead + POST_COMPACT_ESTIMATE_TOKENS >= threshold
}
