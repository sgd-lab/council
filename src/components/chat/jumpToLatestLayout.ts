/**
 * Pure placement solver for the MessagesTimeline "Jump to latest" floating control.
 * Keeps the control genuinely compact (~84px pill at rest, 32×32 circular icon button
 * whenever a composer popover/slash menu is open) and shifts it away from open overlays
 * so it never collides with slash commands, @mentions, attach menus, or context meters.
 */

export type ComposerOverlaySide = 'none' | 'left' | 'center' | 'right';

export interface JumpToLatestLayout {
  /** 'pill' renders a compact "Latest ↓" chip (~84px); 'icon' renders a 32×32 circular ↓ button. */
  readonly mode: 'pill' | 'icon';
  /** Horizontal dock alignment within the timeline viewport. */
  readonly align: 'center' | 'right' | 'left';
  /** Positioning utility classes applied to the absolutely positioned button. */
  readonly positionClass: string;
}

export function resolveJumpToLatestLayout(params: {
  overlaySide: ComposerOverlaySide;
  compactPane?: boolean;
}): JumpToLatestLayout {
  const { overlaySide, compactPane = false } = params;

  if (overlaySide === 'left' || overlaySide === 'center') {
    return {
      mode: 'icon',
      align: 'right',
      positionClass: 'bottom-3 right-3',
    };
  }

  if (overlaySide === 'right') {
    return {
      mode: 'icon',
      align: 'left',
      positionClass: 'bottom-3 left-3',
    };
  }

  if (compactPane) {
    return {
      mode: 'icon',
      align: 'right',
      positionClass: 'bottom-3 right-3',
    };
  }

  return {
    mode: 'pill',
    align: 'center',
    positionClass: 'bottom-3 left-1/2 -translate-x-1/2',
  };
}

/**
 * Resolves the active overlay side from individual composer popover flags.
 * Priority favors full-width/center overlays (slash/mention list), then left-side
 * menus (+, routing mode, model, preset), then right-side menus (context meter).
 */
export function resolveActiveComposerOverlaySide(flags: {
  slashOrMentionOpen: boolean;
  plusMenuOpen: boolean;
  modeMenuOpen: boolean;
  modelPickerOpen: boolean;
  presetPickerOpen: boolean;
  rightOverlayOpen?: boolean;
}): ComposerOverlaySide {
  if (flags.slashOrMentionOpen) return 'center';
  if (flags.plusMenuOpen || flags.modeMenuOpen || flags.modelPickerOpen || flags.presetPickerOpen) {
    return 'left';
  }
  if (flags.rightOverlayOpen) return 'right';
  return 'none';
}
