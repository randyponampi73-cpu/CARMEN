export interface StreamChunkCoalescer {
  push: (chunk: string) => void;
  reset: (nextText?: string) => void;
  flushNow: () => void;
  cancel: () => void;
  getText: () => string;
}

/**
 * Coalesces rapid token chunks into bounded UI flushes (default ~20 fps / 48ms)
 * so high-throughput streams (e.g. 5,000+ tokens) never block the main thread
 * with thousands of synchronous React renders.
 */
export function createStreamChunkCoalescer(
  onFlush: (fullText: string) => void,
  intervalMs = 48
): StreamChunkCoalescer {
  let text = '';
  let dirty = false;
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
    push(chunk: string) {
      if (!chunk) return;
      text += chunk;
      dirty = true;
      schedule();
    },
    reset(nextText = '') {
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
