export interface VirtualWindowInput {
  itemCount: number;
  scrollTop: number;
  viewportHeight: number;
  estimatedItemHeight?: number;
  overscan?: number;
  measuredHeights?: Record<number, number>;
}

export interface VirtualWindowResult {
  startIndex: number;
  endIndex: number; // exclusive
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

/**
 * Computes a bounded visible window with top/bottom spacers for long scrollable lists
 * using measured item heights where available and a stable estimated height fallback.
 */
export function computeVirtualWindow({
  itemCount,
  scrollTop,
  viewportHeight,
  estimatedItemHeight = 120,
  overscan = 4,
  measuredHeights,
}: VirtualWindowInput): VirtualWindowResult {
  if (itemCount <= 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
    };
  }

  const safeEst = Math.max(24, estimatedItemHeight);
  const safeViewport = Math.max(100, viewportHeight);
  const safeScrollTop = Math.max(0, scrollTop);
  const offsets = new Float64Array(itemCount + 1);

  for (let i = 0; i < itemCount; i += 1) {
    const measured = measuredHeights?.[i];
    const h = typeof measured === 'number' && Number.isFinite(measured) && measured > 0 ? measured : safeEst;
    offsets[i + 1] = offsets[i] + h;
  }

  const totalHeightPx = offsets[itemCount];
  const visibleBottom = safeScrollTop + safeViewport;

  // Binary search first index whose bottom edge > safeScrollTop
  let lo = 0;
  let hi = itemCount - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= safeScrollTop) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const firstVisible = lo;

  let lastVisible = firstVisible;
  while (lastVisible < itemCount && offsets[lastVisible] < visibleBottom) {
    lastVisible += 1;
  }

  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(itemCount, lastVisible + overscan);
  const topSpacerPx = offsets[startIndex];
  const bottomSpacerPx = Math.max(0, totalHeightPx - offsets[endIndex]);

  return {
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
  };
}
