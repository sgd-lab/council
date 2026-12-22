import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface VirtualWindowInput {
  totalCount: number;
  scrollTop: number;
  viewportHeight: number;
  estimatedRowHeight: number;
  overscan?: number;
  measuredHeights?: ReadonlyMap<number, number>;
}

export interface VirtualRowRange {
  startIndex: number;
  endIndex: number;
  visibleCount: number;
  totalHeight: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  rowOffsets: number[];
}

export interface VirtualRowsOptions {
  totalCount: number;
  estimatedRowHeight: number;
  overscan?: number;
  defaultViewportHeight?: number;
}

export type ScrollAlign = 'auto' | 'start' | 'center' | 'end';

export interface UseVirtualRowsResult {
  containerRef: React.RefObject<HTMLDivElement | null>;
  startIndex: number;
  endIndex: number;
  visibleCount: number;
  totalHeight: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  scrollTop: number;
  viewportHeight: number;
  onScroll: (event: React.UIEvent<HTMLDivElement>) => void;
  scrollToRow: (index: number, align?: ScrollAlign) => void;
  measureRowHeight: (index: number, height: number) => void;
  resetMeasurements: () => void;
}

const HEIGHT_CHANGE_DEADBAND_PX = 2;

function getRowHeight(
  index: number,
  estimatedRowHeight: number,
  measuredHeights?: ReadonlyMap<number, number>,
): number {
  const measured = measuredHeights?.get(index);
  if (typeof measured === 'number' && Number.isFinite(measured) && measured > 0) {
    return measured;
  }
  return estimatedRowHeight;
}

/**
 * Removes measured height entries whose index falls outside `[0, totalCount)`.
 * Returns `true` if any entry was removed.
 */
export function pruneMeasuredHeights(
  measuredHeights: Map<number, number>,
  totalCount: number,
): boolean {
  const safeTotal = Math.max(0, Math.floor(totalCount));
  let changed = false;
  for (const key of measuredHeights.keys()) {
    if (key < 0 || key >= safeTotal) {
      measuredHeights.delete(key);
      changed = true;
    }
  }
  return changed;
}

/**
 * Computes the net `scrollTop` compensation delta when a batch of row heights
 * changes. Only rows whose entire pre-update span lies strictly above `scrollTop`
 * contribute to the delta so visible content remains pinned without oscillation.
 */
export function computeScrollCompensationDelta(params: {
  totalCount: number;
  scrollTop: number;
  estimatedRowHeight: number;
  previousMeasuredHeights: ReadonlyMap<number, number>;
  updates: ReadonlyArray<{ readonly index: number; readonly height: number }>;
}): number {
  const { totalCount, scrollTop, estimatedRowHeight, previousMeasuredHeights, updates } = params;
  if (totalCount <= 0 || scrollTop <= 0 || updates.length === 0) return 0;

  const rowHeight = Math.max(16, estimatedRowHeight);
  const updateMap = new Map<number, number>();
  for (const u of updates) {
    if (u.index < 0 || u.index >= totalCount) continue;
    if (!Number.isFinite(u.height) || u.height <= 0) continue;
    const rounded = Math.round(u.height);
    const prev = previousMeasuredHeights.get(u.index);
    if (prev !== undefined && Math.abs(prev - rounded) < HEIGHT_CHANGE_DEADBAND_PX) continue;
    updateMap.set(u.index, rounded);
  }
  if (updateMap.size === 0) return 0;

  let offset = 0;
  let delta = 0;
  for (let i = 0; i < totalCount; i++) {
    const oldHeight = getRowHeight(i, rowHeight, previousMeasuredHeights);
    if (offset + oldHeight <= scrollTop) {
      const nextHeight = updateMap.get(i);
      if (nextHeight !== undefined) {
        delta += nextHeight - oldHeight;
      }
      offset += oldHeight;
    } else {
      break;
    }
  }
  return delta;
}

export function clampScrollTop(scrollTop: number, totalHeight: number, viewportHeight: number): number {
  const maxScroll = Math.max(0, totalHeight - Math.max(0, viewportHeight));
  if (!Number.isFinite(scrollTop)) return 0;
  return Math.max(0, Math.min(maxScroll, scrollTop));
}

export function computeVirtualWindow(input: VirtualWindowInput): VirtualRowRange {
  const totalCount = Math.max(0, Math.floor(input.totalCount));
  const rowHeight = Math.max(16, input.estimatedRowHeight);
  const overscan = Math.max(0, Math.floor(input.overscan ?? 6));
  const viewportHeight = Math.max(rowHeight, input.viewportHeight);
  const rawScrollTop = Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0;

  if (totalCount === 0) {
    return {
      startIndex: 0,
      endIndex: -1,
      visibleCount: 0,
      totalHeight: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      rowOffsets: [],
    };
  }

  const hasMeasured = Boolean(input.measuredHeights && input.measuredHeights.size > 0);
  if (!hasMeasured) {
    const totalHeight = totalCount * rowHeight;
    const scrollTop = clampScrollTop(rawScrollTop, totalHeight, viewportHeight);
    const rawStart = Math.floor(scrollTop / rowHeight);
    const rawEnd = Math.ceil((scrollTop + viewportHeight) / rowHeight) - 1;
    const startIndex = Math.max(0, Math.min(totalCount - 1, rawStart - overscan));
    const endIndex = Math.max(startIndex, Math.min(totalCount - 1, rawEnd + overscan));
    const visibleCount = endIndex - startIndex + 1;
    const topSpacerHeight = startIndex * rowHeight;
    const renderedHeight = visibleCount * rowHeight;
    const bottomSpacerHeight = Math.max(0, totalHeight - topSpacerHeight - renderedHeight);
    const rowOffsets = new Array<number>(visibleCount);
    for (let i = 0; i < visibleCount; i++) {
      rowOffsets[i] = (startIndex + i) * rowHeight;
    }
    return {
      startIndex,
      endIndex,
      visibleCount,
      totalHeight,
      topSpacerHeight,
      bottomSpacerHeight,
      rowOffsets,
    };
  }

  const prefixOffsets = new Array<number>(totalCount + 1);
  prefixOffsets[0] = 0;
  for (let i = 0; i < totalCount; i++) {
    prefixOffsets[i + 1] = prefixOffsets[i] + getRowHeight(i, rowHeight, input.measuredHeights);
  }
  const totalHeight = prefixOffsets[totalCount];
  const scrollTop = clampScrollTop(rawScrollTop, totalHeight, viewportHeight);

  let lo = 0;
  let hi = totalCount - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prefixOffsets[mid + 1] <= scrollTop) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const rawStart = lo;

  const viewportBottom = scrollTop + viewportHeight;
  let endLo = rawStart;
  let endHi = totalCount - 1;
  while (endLo < endHi) {
    const mid = (endLo + endHi) >>> 1;
    if (prefixOffsets[mid + 1] < viewportBottom) {
      endLo = mid + 1;
    } else {
      endHi = mid;
    }
  }
  const rawEnd = endLo;

  const startIndex = Math.max(0, rawStart - overscan);
  const endIndex = Math.min(totalCount - 1, rawEnd + overscan);
  const visibleCount = endIndex - startIndex + 1;
  const topSpacerHeight = prefixOffsets[startIndex];
  const bottomSpacerHeight = Math.max(0, totalHeight - prefixOffsets[endIndex + 1]);
  const rowOffsets = new Array<number>(visibleCount);
  for (let i = 0; i < visibleCount; i++) {
    rowOffsets[i] = prefixOffsets[startIndex + i];
  }

  return {
    startIndex,
    endIndex,
    visibleCount,
    totalHeight,
    topSpacerHeight,
    bottomSpacerHeight,
    rowOffsets,
  };
}

export function computeScrollToRowOffset(params: {
  index: number;
  totalCount: number;
  scrollTop: number;
  viewportHeight: number;
  estimatedRowHeight: number;
  align?: ScrollAlign;
  measuredHeights?: ReadonlyMap<number, number>;
}): number {
  const { totalCount, scrollTop, viewportHeight, estimatedRowHeight, align = 'auto', measuredHeights } = params;
  if (totalCount <= 0) return 0;
  const clampedIndex = Math.max(0, Math.min(totalCount - 1, Math.floor(params.index)));
  const rowHeight = Math.max(16, estimatedRowHeight);

  let rowTop = clampedIndex * rowHeight;
  let currentHeight = rowHeight;
  let totalHeight = totalCount * rowHeight;

  if (measuredHeights && measuredHeights.size > 0) {
    rowTop = 0;
    totalHeight = 0;
    for (let i = 0; i < totalCount; i++) {
      const h = getRowHeight(i, rowHeight, measuredHeights);
      if (i < clampedIndex) rowTop += h;
      if (i === clampedIndex) currentHeight = h;
      totalHeight += h;
    }
  }

  const rowBottom = rowTop + currentHeight;
  const maxScroll = Math.max(0, totalHeight - viewportHeight);

  let target = scrollTop;
  if (align === 'start') {
    target = rowTop;
  } else if (align === 'center') {
    target = rowTop - Math.max(0, (viewportHeight - currentHeight) / 2);
  } else if (align === 'end') {
    target = rowBottom - viewportHeight;
  } else {
    if (rowTop < scrollTop) {
      target = rowTop;
    } else if (rowBottom > scrollTop + viewportHeight) {
      target = rowBottom - viewportHeight;
    }
  }

  return Math.max(0, Math.min(maxScroll, Math.round(target)));
}

export function useVirtualRows({
  totalCount,
  estimatedRowHeight,
  overscan = 6,
  defaultViewportHeight = 560,
}: VirtualRowsOptions): UseVirtualRowsResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const measureRafRef = useRef<number | null>(null);
  const pendingScrollTopRef = useRef<number | null>(null);
  const pendingMeasuresRef = useRef<Map<number, number>>(new Map());
  const measuredHeightsRef = useRef<Map<number, number>>(new Map());
  const totalCountRef = useRef(totalCount);
  const estimatedHeightRef = useRef(estimatedRowHeight);
  const viewportHeightRef = useRef(defaultViewportHeight);
  const scrollTopRef = useRef(0);
  const programmaticScrollTopRef = useRef<number | null>(null);

  totalCountRef.current = totalCount;
  estimatedHeightRef.current = estimatedRowHeight;

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(defaultViewportHeight);
  const [measureVersion, setMeasureVersion] = useState(0);

  viewportHeightRef.current = viewportHeight;
  scrollTopRef.current = scrollTop;

  // Enforce overflow-anchor: none directly on every virtualized scroll container
  // so browser scroll anchoring never fights dynamic spacer adjustments.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    el.style.overflowAnchor = 'none';

    const updateHeight = () => {
      const next = el.clientHeight;
      if (next > 0) {
        viewportHeightRef.current = next;
        setViewportHeight((prev) => (prev === next ? prev : next));
      }
    };

    updateHeight();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Prune stale cached row measurements whenever the dataset shrinks.
  useEffect(() => {
    if (pruneMeasuredHeights(measuredHeightsRef.current, totalCount)) {
      setMeasureVersion((v) => v + 1);
    }
  }, [totalCount]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
      }
      if (measureRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(measureRafRef.current);
      }
    };
  }, []);

  const flushMeasurements = useCallback(() => {
    measureRafRef.current = null;
    const batch = pendingMeasuresRef.current;
    if (batch.size === 0) return;

    const updates: Array<{ index: number; height: number }> = [];
    for (const [index, height] of batch.entries()) {
      updates.push({ index, height });
    }
    batch.clear();

    const el = containerRef.current;
    const currentScrollTop = el ? el.scrollTop : scrollTopRef.current;
    const count = totalCountRef.current;
    const rowHeight = Math.max(16, estimatedHeightRef.current);

    const compensationDelta = computeScrollCompensationDelta({
      totalCount: count,
      scrollTop: currentScrollTop,
      estimatedRowHeight: rowHeight,
      previousMeasuredHeights: measuredHeightsRef.current,
      updates,
    });

    let changed = false;
    for (const { index, height } of updates) {
      if (index < 0 || index >= count) continue;
      if (!Number.isFinite(height) || height <= 0) continue;
      const rounded = Math.round(height);
      const prev = measuredHeightsRef.current.get(index);
      if (prev !== undefined && Math.abs(prev - rounded) < HEIGHT_CHANGE_DEADBAND_PX) continue;
      measuredHeightsRef.current.set(index, rounded);
      changed = true;
    }

    if (!changed) return;

    if (compensationDelta !== 0 && el && currentScrollTop > 0) {
      const nextTop = Math.max(0, Math.round(currentScrollTop + compensationDelta));
      if (Math.abs(nextTop - currentScrollTop) >= 1) {
        programmaticScrollTopRef.current = nextTop;
        el.scrollTop = nextTop;
        scrollTopRef.current = nextTop;
        setScrollTop((prev) => (Math.abs(prev - nextTop) < 1 ? prev : nextTop));
      }
    }

    setMeasureVersion((v) => v + 1);
  }, []);

  const onScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const rawTop = event.currentTarget.scrollTop;
    // Ignore the echo scroll event fired by our own height compensation write.
    if (
      programmaticScrollTopRef.current !== null &&
      Math.abs(rawTop - programmaticScrollTopRef.current) < 2
    ) {
      programmaticScrollTopRef.current = null;
      return;
    }
    programmaticScrollTopRef.current = null;
    pendingScrollTopRef.current = rawTop;
    if (scrollRafRef.current !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const nextTop = pendingScrollTopRef.current;
        pendingScrollTopRef.current = null;
        if (nextTop !== null) {
          scrollTopRef.current = nextTop;
          setScrollTop((prev) => (Math.abs(prev - nextTop) < 1 ? prev : nextTop));
        }
      });
    } else if (pendingScrollTopRef.current !== null) {
      const nextTop = pendingScrollTopRef.current;
      pendingScrollTopRef.current = null;
      scrollTopRef.current = nextTop;
      setScrollTop((prev) => (Math.abs(prev - nextTop) < 1 ? prev : nextTop));
    }
  }, []);

  const measureRowHeight = useCallback(
    (index: number, height: number) => {
      if (!Number.isFinite(height) || height <= 0) return;
      if (index < 0 || index >= totalCountRef.current) return;
      const rounded = Math.round(height);
      const prev = measuredHeightsRef.current.get(index);
      if (prev !== undefined && Math.abs(prev - rounded) < HEIGHT_CHANGE_DEADBAND_PX) return;
      pendingMeasuresRef.current.set(index, rounded);
      if (measureRafRef.current !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        measureRafRef.current = requestAnimationFrame(flushMeasurements);
      } else {
        flushMeasurements();
      }
    },
    [flushMeasurements],
  );

  const resetMeasurements = useCallback(() => {
    pendingMeasuresRef.current.clear();
    if (measureRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(measureRafRef.current);
      measureRafRef.current = null;
    }
    if (measuredHeightsRef.current.size === 0) return;
    measuredHeightsRef.current.clear();
    setMeasureVersion((v) => v + 1);
  }, []);

  const windowRange = useMemo(
    () =>
      computeVirtualWindow({
        totalCount,
        scrollTop,
        viewportHeight,
        estimatedRowHeight,
        overscan,
        measuredHeights: measuredHeightsRef.current,
      }),
    [totalCount, scrollTop, viewportHeight, estimatedRowHeight, overscan, measureVersion],
  );

  const scrollToRow = useCallback(
    (index: number, align: ScrollAlign = 'auto') => {
      const el = containerRef.current;
      const currentTop = el ? el.scrollTop : scrollTopRef.current;
      const currentViewport = el && el.clientHeight > 0 ? el.clientHeight : viewportHeightRef.current;
      const nextTop = computeScrollToRowOffset({
        index,
        totalCount: totalCountRef.current,
        scrollTop: currentTop,
        viewportHeight: currentViewport,
        estimatedRowHeight: estimatedHeightRef.current,
        align,
        measuredHeights: measuredHeightsRef.current,
      });
      if (el) {
        programmaticScrollTopRef.current = nextTop;
        el.scrollTop = nextTop;
      }
      pendingScrollTopRef.current = null;
      scrollTopRef.current = nextTop;
      setScrollTop((prev) => (Math.abs(prev - nextTop) < 1 ? prev : nextTop));
    },
    [],
  );

  return {
    containerRef,
    startIndex: windowRange.startIndex,
    endIndex: windowRange.endIndex,
    visibleCount: windowRange.visibleCount,
    totalHeight: windowRange.totalHeight,
    topSpacerHeight: windowRange.topSpacerHeight,
    bottomSpacerHeight: windowRange.bottomSpacerHeight,
    scrollTop,
    viewportHeight,
    onScroll,
    scrollToRow,
    measureRowHeight,
    resetMeasurements,
  };
}
