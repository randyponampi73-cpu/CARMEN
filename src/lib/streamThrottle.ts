export interface StreamChunkMeta {
  seq?: number;
  offset?: number;
}

export interface StreamChunkCoalescer {
  push: (chunk: string, meta?: StreamChunkMeta) => void;
  reset: (nextText?: string, meta?: { seq?: number }) => void;
  flushNow: () => void;
  cancel: () => void;
  getText: () => string;
}

/**
 * Coalesces rapid token chunks into bounded UI flushes (default ~20 fps / 48ms)
 * so high-throughput streams (e.g. 5,000+ tokens) never block the main thread
 * with thousands of synchronous React renders.
 *
 * When the server provides monotonic `seq` / canonical `offset` metadata,
 * duplicate or overlapping replayed chunks (e.g. across proxy reconnects)
 * are dropped or trimmed cleanly.
 */
export function createStreamChunkCoalescer(
  onFlush: (fullText: string) => void,
  intervalMs = 48
): StreamChunkCoalescer {
  let text = '';
  let dirty = false;
  let lastSeq = 0;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let rafId: number | null = null;

  const clearScheduled = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const commit = () => {
    clearScheduled();
    if (!dirty) return;
    dirty = false;
    onFlush(text);
  };

  const schedule = () => {
    if (timerId !== null || rafId !== null) return;
    if (typeof requestAnimationFrame === 'function' && intervalMs <= 20) {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        commit();
      });
      return;
    }
    timerId = setTimeout(() => {
      timerId = null;
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          commit();
        });
      } else {
        commit();
      }
    }, Math.max(16, intervalMs));
  };

  return {
    push(chunk: string, meta?: StreamChunkMeta) {
      if (!chunk) return;
      if (typeof meta?.seq === 'number' && Number.isFinite(meta.seq)) {
        if (meta.seq <= lastSeq) return;
        lastSeq = meta.seq;
      }
      let nextChunk = chunk;
      if (typeof meta?.offset === 'number' && Number.isFinite(meta.offset) && meta.offset >= 0) {
        if (meta.offset < text.length) {
          const overlap = text.length - meta.offset;
          if (overlap >= nextChunk.length) return;
          nextChunk = nextChunk.slice(overlap);
        }
      }
      if (!nextChunk) return;
      text += nextChunk;
      dirty = true;
      schedule();
    },
    reset(nextText = '', meta?: { seq?: number }) {
      if (typeof meta?.seq === 'number' && Number.isFinite(meta.seq)) {
        if (meta.seq <= lastSeq) return;
        lastSeq = meta.seq;
      }
      clearScheduled();
      text = nextText;
      dirty = false;
      onFlush(text);
    },
    flushNow() {
      commit();
    },
    cancel() {
      clearScheduled();
      dirty = false;
    },
    getText() {
      return text;
    },
  };
}
