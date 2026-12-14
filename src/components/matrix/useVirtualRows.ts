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

export function computeVirtualWindow(input: VirtualWindowInput): VirtualRowRange {
  const totalCount = Math.max(0, Math.floor(input.totalCount));
  const rowHeight = Math.max(16, input.estimatedRowHeight);
  const overscan = Math.max(0, Math.floor(input.overscan ?? 6));
  const viewportHeight = Math.max(rowHeight, input.viewportHeight);
  const scrollTop = Math.max(0, input.scrollTop);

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
  const rafRef = useRef<number | null>(null);
  const pendingScrollTopRef = useRef<number | null>(null);
  const measuredHeightsRef = useRef<Map<number, number>>(new Map());

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(defaultViewportHeight);
  const [measureVersion, setMeasureVersion] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateHeight = () => {
      const next = el.clientHeight;
      if (next > 0) {
        setViewportHeight((prev) => (prev === next ? prev : next));
      }
    };

    updateHeight();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const onScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    pendingScrollTopRef.current = event.currentTarget.scrollTop;
    if (rafRef.current !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        if (pendingScrollTopRef.current !== null) {
          setScrollTop(pendingScrollTopRef.current);
        }
      });
    } else if (pendingScrollTopRef.current !== null) {
      setScrollTop(pendingScrollTopRef.current);
    }
  }, []);

  const measureRowHeight = useCallback((index: number, height: number) => {
    if (!Number.isFinite(height) || height <= 0) return;
    const rounded = Math.round(height);
    const prev = measuredHeightsRef.current.get(index);
    if (prev !== undefined && Math.abs(prev - rounded) < 2) return;
    measuredHeightsRef.current.set(index, rounded);
    setMeasureVersion((v) => v + 1);
  }, []);

  const resetMeasurements = useCallback(() => {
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
      const currentTop = el ? el.scrollTop : scrollTop;
      const currentViewport = el && el.clientHeight > 0 ? el.clientHeight : viewportHeight;
      const nextTop = computeScrollToRowOffset({
        index,
        totalCount,
        scrollTop: currentTop,
        viewportHeight: currentViewport,
        estimatedRowHeight,
        align,
        measuredHeights: measuredHeightsRef.current,
      });
      if (el) {
        el.scrollTop = nextTop;
      }
      setScrollTop(nextTop);
    },
    [totalCount, scrollTop, viewportHeight, estimatedRowHeight],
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
