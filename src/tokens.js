// Rough token estimates. We don't ship a tokenizer, so this is a heuristic:
// about 4 characters per token for English prose and Markdown. The UI always
// labels these numbers as estimates.

export const CHARS_PER_TOKEN = 4;

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
