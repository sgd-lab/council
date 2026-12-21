import { lazy, Suspense } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import type { LibraryCollection, LibraryImportResult } from '../../council/client';
import type {
  CouncilMember,
  CouncilSession,
  MemberRole,
  ModelCatalogEntry,
} from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import type { CommandPaletteAction } from '../CommandPalette';
import { KeyboardShortcutsModal } from '../KeyboardShortcutsModal';
import { WhatsNewModal } from '../WhatsNewModal';
import { ActionableErrorBanner } from '../ActionableErrorBanner';
import type { ToastNotice } from './workspaceNavigation';

const ImportSourcesModal = lazy(() =>
  import('../ImportSourcesModal').then((m) => ({ default: m.ImportSourcesModal })),
);
const PieceInspectorDrawer = lazy(() =>
  import('../PieceInspectorDrawer').then((m) => ({ default: m.PieceInspectorDrawer })),
);
const SpawnPieceModal = lazy(() =>
  import('../Modals').then((m) => ({ default: m.SpawnPieceModal })),
);
const CommandPalette = lazy(() =>
  import('../CommandPalette').then((m) => ({ default: m.CommandPalette })),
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
  toastNotice,
  onDismissToast,
  onToastHoverChange,
}: AppOverlaysProps) {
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

      {inspectedMember && (
        <Suspense fallback={null}>
          <PieceInspectorDrawer
            member={inspectedMember}
            models={models}
            nowLine={nowLine}
            onClose={onClosePieceDrawer}
            onSwitchModel={onSwitchModel}
            onRunTurn={onRunTurn}
            onKillPiece={onKillPiece}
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
        {toastNotice && (
          <motion.div
            key={toastNotice.id}
            role="status"
            aria-live="polite"
            data-testid="workspace-toast"
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            transition={COUNCIL_MOTION.springSnappy}
            onMouseEnter={() => onToastHoverChange(true)}
            onMouseLeave={() => onToastHoverChange(false)}
            className="print:hidden fixed bottom-5 right-5 z-50 max-w-sm bg-ink text-paper shadow-[var(--shadow-popover)] rounded-xl px-4 py-2.5 flex items-center gap-3 text-[12.5px]"
          >
            <span className="leading-snug flex-1">{toastNotice.message}</span>
            {toastNotice.action && (
              <button
                type="button"
                data-testid="workspace-toast-action"
                onClick={() => {
                  toastNotice.action?.onClick();
                  onDismissToast();
                }}
                className="px-2 py-0.5 rounded-md bg-paper/15 hover:bg-paper/25 text-paper font-semibold text-[11.5px] transition-colors shrink-0"
              >
                {toastNotice.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={onDismissToast}
              aria-label="Dismiss notification"
              className="opacity-70 hover:opacity-100 transition-opacity shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
