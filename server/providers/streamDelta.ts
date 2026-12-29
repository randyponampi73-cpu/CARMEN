/**
 * Normalizes streaming text chunks from upstream LLM providers/gateways.
 *
 * Some OpenAI-compatible relays and proxies occasionally emit cumulative text
 * (the entire response generated so far) inside `delta.content` / `chunk.text`
 * instead of incremental deltas. Left unchecked, naive concatenation duplicates
 * previously emitted text (e.g. "items items → budgetsgets").
 *
 * Short repeated tokens (e.g. "l" + "l", "0" + "0", "ha" + "ha", "\n\n") are
 * preserved verbatim: cumulative stripping only activates once accumulated text
 * has at least `minCumulativeLength` characters and the incoming chunk starts
 * with the exact accumulated prefix (or once cumulative mode is locked in for
 * the current stream).
 */
export interface StreamTextDeltaNormalizer {
  push(incoming: string): string;
  getAccumulated(): string;
  isCumulativeMode(): boolean;
}

export function createStreamTextDeltaNormalizer(
  options?: { minCumulativeLength?: number }
): StreamTextDeltaNormalizer {
  const minCumulativeLength =
    typeof options?.minCumulativeLength === 'number' && options.minCumulativeLength >= 1
      ? Math.floor(options.minCumulativeLength)
      : 4;
  let accumulated = '';
  let cumulativeMode = false;

  return {
    push(incoming: string): string {
      if (!incoming) return '';

      if (!accumulated) {
        accumulated = incoming;
        return incoming;
      }

      if (cumulativeMode) {
        if (incoming.startsWith(accumulated)) {
          const delta = incoming.slice(accumulated.length);
          accumulated = incoming;
          return delta;
        }
        // Exact replay of an earlier prefix inside cumulative mode
        if (accumulated.startsWith(incoming)) {
          return '';
        }
        // Upstream switched back to incremental chunks mid-stream
        cumulativeMode = false;
        accumulated += incoming;
        return incoming;
      }

      if (
        accumulated.length >= minCumulativeLength &&
        incoming.length >= accumulated.length &&
        incoming.startsWith(accumulated)
      ) {
        cumulativeMode = true;
        const delta = incoming.slice(accumulated.length);
        accumulated = incoming;
        return delta;
      }

      accumulated += incoming;
      return incoming;
    },

    getAccumulated(): string {
      return accumulated;
    },

    isCumulativeMode(): boolean {
      return cumulativeMode;
    },
  };
}
