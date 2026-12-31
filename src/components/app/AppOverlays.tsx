import { lazy, Suspense } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { LibraryCollection, LibraryImportResult } from '../../council/client';
import type {
  CouncilMember,
  CouncilSession,
  MemberRole,
  ModelCatalogEntry,
} from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import { resolveToastTone } from '../../design/statusAndOptimisticHelpers';
import type { CommandPaletteAction } from '../CommandPalette';
import { KeyboardShortcutsModal } from '../KeyboardShortcutsModal';
import { WhatsNewModal } from '../WhatsNewModal';
import { ActionableErrorBanner } from '../ActionableErrorBanner';
import type { ToastNotice } from './workspaceNavigation';
import { useSpeechStore } from '../../speech/speechStore';

const ImportSourcesModal = lazy(() =>
  import('../ImportSourcesModal').then((m) => ({ default: m.ImportSourcesModal })),
);
const SpawnPieceModal = lazy(() =>
  import('../Modals').then((m) => ({ default: m.SpawnPieceModal })),
);
const CommandPalette = lazy(() =>
  import('../CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
const SpeechSetupModal = lazy(() =>
  import('../chat/SpeechSetupModal').then((m) => ({ default: m.SpeechSetupModal })),
);

export interface AppOverlaysProps {
  importModalOpen: boolean;
  onCloseImportModal: () => void;
  councilId: string | null;
  libraryCollections: LibraryCollection[];
  onImportedSources: (result: LibraryImportResult, summary: string) => void;
  commandOpen: boolean;
  onCloseCommand: () => void;
  commandActions: CommandPaletteAction[];
  inspectedMember: CouncilMember | null;
  models: ModelCatalogEntry[];
  nowLine?: string;
  onClosePieceDrawer: () => void;
  onSwitchModel: (name: string, model: string) => Promise<void>;
  onRunTurn: (name: string) => Promise<void>;
  onKillPiece: (name: string) => Promise<void>;
  session: CouncilSession | null;
  showSpawnModal: boolean;
  onCloseSpawnModal: () => void;
  onSpawnPiece: (payload: {
    name: string;
    role: MemberRole;
    brief: string;
    channels: string[];
    ownedSections?: string[];
    fork?: string;
    n?: number;
  }) => Promise<void>;
  shortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  whatsNewOpen?: boolean;
  onCloseWhatsNew?: () => void;
  globalError?: string | null;
  onDismissGlobalError?: () => void;
  onOpenProvidersSettings?: () => void;
  onOpenPrivacySettings?: () => void;
  onOpenSpeechSettings?: () => void;
  toastNotice: ToastNotice | null;
  onDismissToast: () => void;
  onToastHoverChange: (hovered: boolean) => void;
}

export function AppOverlays({
  importModalOpen,
  onCloseImportModal,
  councilId,
  libraryCollections,
  onImportedSources,
  commandOpen,
  onCloseCommand,
  commandActions,
  inspectedMember,
  models,
  nowLine,
  onClosePieceDrawer,
  onSwitchModel,
  onRunTurn,
  onKillPiece,
  session,
  showSpawnModal,
  onCloseSpawnModal,
  onSpawnPiece,
  shortcutsOpen,
  onCloseShortcuts,
  whatsNewOpen = false,
  onCloseWhatsNew,
  globalError = null,
  onDismissGlobalError,
  onOpenProvidersSettings,
  onOpenPrivacySettings,
  onOpenSpeechSettings,
  toastNotice,
  onDismissToast,
  onToastHoverChange,
}: AppOverlaysProps) {
  const speechSetupOpen = useSpeechStore((s) => s.setupModalOpen);
  const closeSpeechSetup = useSpeechStore((s) => s.closeSetupModal);

  return (
    <>
      {importModalOpen && (
        <Suspense fallback={null}>
          <ImportSourcesModal
            open={importModalOpen}
            onClose={onCloseImportModal}
            councilId={councilId}
            collections={libraryCollections}
            onImported={onImportedSources}
          />
        </Suspense>
      )}

      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={commandOpen}
            onClose={onCloseCommand}
            actions={commandActions}
          />
        </Suspense>
      )}

      {session && showSpawnModal && (
        <Suspense fallback={null}>
          <SpawnPieceModal
            open={showSpawnModal}
            session={session}
            onClose={onCloseSpawnModal}
            onSpawn={onSpawnPiece}
          />
        </Suspense>
      )}

      <KeyboardShortcutsModal open={shortcutsOpen} onClose={onCloseShortcuts} />
      {onCloseWhatsNew && <WhatsNewModal open={whatsNewOpen} onClose={onCloseWhatsNew} />}

      {speechSetupOpen && (
        <Suspense fallback={null}>
          <SpeechSetupModal
            open={speechSetupOpen}
            onClose={closeSpeechSetup}
            onOpenSpeechSettings={() => onOpenSpeechSettings?.()}
          />
        </Suspense>
      )}

      {globalError && (
        <div className="print:hidden fixed top-12 left-1/2 -translate-x-1/2 z-50 w-full max-w-lg px-4">
          <ActionableErrorBanner
            error={globalError}
            handlers={{
              open_providers: onOpenProvidersSettings,
              open_privacy: onOpenPrivacySettings,
            }}
            onDismiss={onDismissGlobalError}
            testId="global-load-error-banner"
          />
        </div>
      )}

      <AnimatePresence>
        {toastNotice && (() => {
          const tone = resolveToastTone(toastNotice.message, toastNotice.tone);
          const ToneIcon =
            tone === 'success'
              ? CheckCircle2
              : tone === 'error'
                ? AlertCircle
                : tone === 'warn'
                  ? AlertTriangle
                  : Info;
          const toneIconClass =
            tone === 'success'
              ? 'text-signal-done'
              : tone === 'error'
                ? 'text-signal-error'
                : tone === 'warn'
                  ? 'text-signal-warn'
                  : 'text-accent';
          const toneBorderClass =
            tone === 'error'
              ? 'border-error-border'
              : tone === 'warn'
                ? 'border-signal-warn/40'
                : tone === 'success'
                  ? 'border-done-border'
                  : 'border-hairline-strong';
          return (
            <motion.div
              key={toastNotice.id}
              role={tone === 'error' ? 'alert' : 'status'}
              aria-live={tone === 'error' ? 'assertive' : 'polite'}
              data-testid="workspace-toast"
              data-toast-tone={tone}
              initial={{ opacity: 0, y: 14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={COUNCIL_MOTION.springSnappy}
              onMouseEnter={() => onToastHoverChange(true)}
              onMouseLeave={() => onToastHoverChange(false)}
              className={`print:hidden fixed bottom-[76px] lg:bottom-5 left-3 right-3 sm:left-auto sm:right-5 z-[60] sm:max-w-sm surface-glass-strong text-foreground border ${toneBorderClass} shadow-[var(--shadow-popover)] rounded-xl px-3.5 py-2.5 flex items-center gap-2.5 text-[12.5px]`}
            >
              <ToneIcon className={`size-4 shrink-0 ${toneIconClass}`} aria-hidden="true" />
              <span className="leading-snug flex-1 min-w-0 break-words font-medium">{toastNotice.message}</span>
              {toastNotice.action && (
                <button
                  type="button"
                  data-testid="workspace-toast-action"
                  onClick={() => {
                    toastNotice.action?.onClick();
                    onDismissToast();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-recessed hover:bg-hover text-foreground border border-hairline font-semibold text-[11.5px] transition-colors shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                  {toastNotice.action.label}
                </button>
              )}
              <button
                type="button"
                onClick={onDismissToast}
                aria-label="Dismiss notification"
                className="size-6 rounded-md inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-recessed transition-all shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </motion.div>
          );
        })()}
      </AnimatePresence>
    </>
  );
}
