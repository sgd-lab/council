import {
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { cn } from '../../lib/utils';
import {
  createHoverMenuGroupController,
  DEFAULT_HOVER_CLOSE_GRACE_MS,
  DEFAULT_HOVER_OPEN_DELAY_MS,
  isFineHoverPointer,
  isInSafeTriangleCorridor,
  type HoverMenuGroupController,
  type Point2D,
} from '../../lib/hoverIntent';

const HoverMenuGroupContext = createContext<HoverMenuGroupController | null>(null);

export interface HoverMenuGroupProviderProps {
  children: ReactNode;
  initialOpenDelayMs?: number;
  closeGraceMs?: number;
}

/**
 * Shared toolbar hover-group provider: once any HoverMenu inside this group
 * is open, gliding horizontally to a sibling trigger switches at 0ms delay.
 */
export function HoverMenuGroupProvider({
  children,
  initialOpenDelayMs = DEFAULT_HOVER_OPEN_DELAY_MS,
  closeGraceMs = DEFAULT_HOVER_CLOSE_GRACE_MS,
}: HoverMenuGroupProviderProps) {
  const controller = useMemo(
    () =>
      createHoverMenuGroupController({
        initialOpenDelayMs,
        closeGraceMs,
      }),
    [initialOpenDelayMs, closeGraceMs],
  );

  return (
    <HoverMenuGroupContext.Provider value={controller}>
      {children}
    </HoverMenuGroupContext.Provider>
  );
}

export interface HoverMenuProps {
  /** Unique identifier within a HoverMenuGroupProvider (auto-generated if omitted). */
  menuId?: string;
  /** Optional controlled open state. */
  open?: boolean;
  /** Optional controlled open change handler. */
  onOpenChange?: (open: boolean) => void;
  /** Preferred side; automatically flips to opposite edge when near viewport boundary. */
  side?: PopoverPrimitive.Positioner.Props['side'];
  align?: PopoverPrimitive.Positioner.Props['align'];
  sideOffset?: number;
  collisionPadding?: number;
  /** Hover open delay when no sibling in group is open (ms). */
  openDelayMs?: number;
  /** Close grace timeout while moving through the safe triangle (ms). */
  closeGraceMs?: number;
  /** Disable hover-open (falls back to click/keyboard only). */
  disableHover?: boolean;
  /** Trigger element (rendered via Base UI PopoverTrigger). */
  trigger: ReactElement;
  /** Popup body content. */
  children: ReactNode | ((controls: { close: () => void; pinned: boolean }) => ReactNode);
  /** Extra classes for the popup surface. */
  popupClassName?: string;
  /** ARIA label for the popup surface. */
  ariaLabel?: string;
}

/**
 * Pointer-aware HoverMenu built on @base-ui/react Popover:
 * - Auto-opens on mouse hover (`(hover: hover) and (pointer: fine)` only)
 * - Automatic viewport drop-down / drop-up collision flipping with origin-aware slide
 * - 2D safe-triangle diagonal corridor so moving toward menu items never collapses the menu
 * - Zero-delay horizontal scrub across siblings inside HoverMenuGroupProvider
 * - Click-to-pin locks the menu open until Escape or click-outside
 * - Full touch tap-to-toggle and keyboard parity
 */
export function HoverMenu({
  menuId: providedId,
  open: controlledOpen,
  onOpenChange,
  side = 'bottom',
  align = 'end',
  sideOffset = 6,
  collisionPadding = 8,
  openDelayMs = DEFAULT_HOVER_OPEN_DELAY_MS,
  closeGraceMs = DEFAULT_HOVER_CLOSE_GRACE_MS,
  disableHover = false,
  trigger,
  children,
  popupClassName,
  ariaLabel,
}: HoverMenuProps) {
  const autoId = useId();
  const menuId = providedId ?? autoId;
  const group = useContext(HoverMenuGroupContext);

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [pinned, setPinned] = useState(false);

  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const triggerWrapRef = useRef<HTMLSpanElement | null>(null);
  const leavePointRef = useRef<Point2D | null>(null);
  const pointerInsideRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const setOpenState = useCallback(
    (next: boolean, nextPinned = false) => {
      clearTimers();
      setPinned(next ? nextPinned : false);
      if (!isControlled) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
      if (group) {
        if (next) {
          group.open(menuId, { pinned: nextPinned });
        } else {
          group.close(menuId);
        }
      }
    },
    [clearTimers, group, isControlled, menuId, onOpenChange],
  );

  // Sync with sibling menu switches in the same HoverMenuGroupProvider
  useEffect(() => {
    if (!group) return;
    return group.subscribe((state) => {
      if (state.activeId !== menuId && isOpen) {
        clearTimers();
        setPinned(false);
        if (!isControlled) {
          setUncontrolledOpen(false);
        }
        onOpenChange?.(false);
      }
    });
  }, [clearTimers, group, isControlled, isOpen, menuId, onOpenChange]);

  // Close transient hover menu when outer container scrolls
  useEffect(() => {
    if (!isOpen || pinned) return;
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && popupRef.current && popupRef.current.contains(target)) {
        return;
      }
      setOpenState(false, false);
    };
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll, { capture: true });
    };
  }, [isOpen, pinned, setOpenState]);

  // Safe-triangle pointer tracking during close grace period
  useEffect(() => {
    if (!isOpen || pinned) return;
    const handlePointerMove = (e: PointerEvent) => {
      if (!leavePointRef.current || !popupRef.current || pointerInsideRef.current) return;
      const rect = popupRef.current.getBoundingClientRect();
      const cursor: Point2D = { x: e.clientX, y: e.clientY };
      if (isInSafeTriangleCorridor(cursor, leavePointRef.current, rect)) {
        if (closeTimerRef.current !== null) {
          window.clearTimeout(closeTimerRef.current);
        }
        closeTimerRef.current = window.setTimeout(() => {
          if (!pointerInsideRef.current) {
            setOpenState(false, false);
          }
        }, closeGraceMs);
      }
    };
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
    };
  }, [closeGraceMs, isOpen, pinned, setOpenState]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const scheduleOpen = useCallback(
    (pointerType: string) => {
      if (disableHover || !isFineHoverPointer(pointerType)) return;
      pointerInsideRef.current = true;
      leavePointRef.current = null;
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (isOpen) return;
      const delay = group ? group.getOpenDelayMs(menuId) : openDelayMs;
      if (delay <= 0) {
        setOpenState(true, false);
      } else {
        clearTimers();
        openTimerRef.current = window.setTimeout(() => {
          setOpenState(true, false);
        }, delay);
      }
    },
    [clearTimers, disableHover, group, isOpen, menuId, openDelayMs, setOpenState],
  );

  const scheduleClose = useCallback(
    (e: ReactPointerEvent) => {
      if (disableHover || !isFineHoverPointer(e.pointerType)) return;
      pointerInsideRef.current = false;
      if (pinned) return;
      leavePointRef.current = { x: e.clientX, y: e.clientY };
      if (openTimerRef.current !== null) {
        window.clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      if (!isOpen) return;
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
      closeTimerRef.current = window.setTimeout(() => {
        if (!pointerInsideRef.current) {
          setOpenState(false, false);
        }
      }, closeGraceMs);
    },
    [closeGraceMs, disableHover, isOpen, pinned, setOpenState],
  );

  const suppressNextCloseRef = useRef(false);

  const handleTriggerClick = useCallback(() => {
    if (isOpen && pinned) {
      setOpenState(false, false);
    } else if (isOpen && !pinned) {
      // Base UI Trigger toggles open -> false on click; suppress that close so click pins the menu.
      suppressNextCloseRef.current = true;
      setOpenState(true, true);
    } else {
      setOpenState(true, true);
    }
  }, [isOpen, pinned, setOpenState]);

  const handleRootOpenChange = useCallback(
    (next: boolean) => {
      if (!next && suppressNextCloseRef.current) {
        suppressNextCloseRef.current = false;
        return;
      }
      suppressNextCloseRef.current = false;
      if (!next) {
        setOpenState(false, false);
      } else {
        setOpenState(true, true);
      }
    },
    [setOpenState],
  );

  const closeMenu = useCallback(() => {
    setOpenState(false, false);
  }, [setOpenState]);

  return (
    <PopoverPrimitive.Root open={isOpen} onOpenChange={handleRootOpenChange}>
      <span
        ref={triggerWrapRef}
        className="inline-flex"
        onPointerEnter={(e) => scheduleOpen(e.pointerType)}
        onPointerLeave={scheduleClose}
      >
        {isValidElement(trigger) ? (
          <PopoverPrimitive.Trigger
            render={trigger}
            onClick={handleTriggerClick}
          />
        ) : (
          <PopoverPrimitive.Trigger onClick={handleTriggerClick}>
            {trigger}
          </PopoverPrimitive.Trigger>
        )}
      </span>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          className="z-[92]"
        >
          <PopoverPrimitive.Popup
            ref={popupRef}
            data-slot="hover-menu-popup"
            data-pinned={pinned ? 'true' : 'false'}
            aria-label={ariaLabel}
            onPointerEnter={(e) => {
              if (!isFineHoverPointer(e.pointerType)) return;
              pointerInsideRef.current = true;
              leavePointRef.current = null;
              if (closeTimerRef.current !== null) {
                window.clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
              }
            }}
            onPointerLeave={scheduleClose}
            className={cn(
              'rounded-xl popover-surface border border-hairline-strong text-ink outline-none',
              'origin-[var(--transform-origin)] transition-[opacity,transform] duration-140 ease-out',
              'data-[starting-style]:opacity-0 data-[starting-style]:scale-[0.97]',
              'data-[side=bottom]:data-[starting-style]:-translate-y-1',
              'data-[side=top]:data-[starting-style]:translate-y-1',
              'data-[side=right]:data-[starting-style]:-translate-x-1',
              'data-[side=left]:data-[starting-style]:translate-x-1',
              'data-[ending-style]:opacity-0 data-[ending-style]:scale-[0.97]',
              popupClassName,
            )}
          >
            {typeof children === 'function'
              ? children({ close: closeMenu, pinned })
              : children}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
