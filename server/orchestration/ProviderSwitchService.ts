import type { ProviderAdapterRegistry } from './ProviderAdapterRegistry';
import {
  decideProviderSessionTransition,
  modelSelectionsEqual,
  type ProviderSessionTransition,
} from './ProviderSessionTransitionPolicy';
import type { ModelSelection, ProviderSessionId, ThreadId, ThreadProjection } from './types';

export interface ProviderSwitchPlan {
  readonly instanceChanged: boolean;
  readonly releaseProviderSessionIds: ReadonlyArray<ProviderSessionId>;
  readonly transition: ProviderSessionTransition;
}

export class ProviderSwitchPlanError extends Error {
  readonly code = 'PROVIDER_SWITCH_PLAN_ERROR';
  readonly threadId: ThreadId;
  readonly targetProviderInstanceId: string;

  constructor(threadId: ThreadId, targetProviderInstanceId: string, reason: string) {
    super(
      `Cannot switch thread "${threadId}" to provider instance "${targetProviderInstanceId}": ${reason}`,
    );
    this.name = 'ProviderSwitchPlanError';
    this.threadId = threadId;
    this.targetProviderInstanceId = targetProviderInstanceId;
  }
}

function isLiveProviderSession(
  session: ThreadProjection['providerSessions'][number],
): boolean {
  return session.status !== 'stopped' && session.status !== 'error';
}

export class ProviderSwitchService {
  private readonly registry: ProviderAdapterRegistry;

  constructor(registry: ProviderAdapterRegistry) {
    this.registry = registry;
  }

  async plan(input: {
    readonly projection: Pick<
      ThreadProjection,
      'thread' | 'providerSessions' | 'providerThreads'
    >;
    readonly targetModelSelection: ModelSelection;
  }): Promise<ProviderSwitchPlan> {
    const { projection, targetModelSelection } = input;
    const current = projection.thread.modelSelection;
    const instanceChanged = current.instanceId !== targetModelSelection.instanceId;

    const currentInstance = this.registry.has(current.instanceId)
      ? await this.registry.getMetadata(current.instanceId)
      : null;
    const targetInstance = this.registry.has(targetModelSelection.instanceId)
      ? await this.registry.getMetadata(targetModelSelection.instanceId)
      : null;
    const targetAdapter = this.registry.has(targetModelSelection.instanceId)
      ? this.registry.get(targetModelSelection.instanceId)
      : null;

    const currentSessions = projection.providerSessions
      .filter((s) => s.providerInstanceId === current.instanceId)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const currentSession = currentSessions.find(isLiveProviderSession);
    const negotiatedCapabilities =
      currentSession?.capabilities ?? currentSessions[0]?.capabilities;
    const currentProviderThread = projection.providerThreads.find(
      (pt) =>
        pt.id === projection.thread.activeProviderThreadId &&
        pt.providerInstanceId === current.instanceId &&
        pt.nativeThreadRef !== null,
    );

    const selectionTransition =
      current.instanceId === targetModelSelection.instanceId &&
      !modelSelectionsEqual(current, targetModelSelection) &&
      targetAdapter !== null &&
      currentInstance !== null &&
      (currentSession !== undefined || currentProviderThread !== undefined)
        ? negotiatedCapabilities === undefined
          ? ({ type: 'apply_on_next_turn' } as const)
          : await targetAdapter.planSelectionTransition({
              current,
              target: targetModelSelection,
              sessionCapabilities: negotiatedCapabilities,
            })
        : undefined;

    const workspace =
      projection.thread.worktreePath ?? currentSession?.cwd ?? '<research-workspace>';

    const transition =
      targetInstance === null || targetAdapter === null
        ? ({
            type: 'reject',
            reason: 'The target provider instance is unavailable.',
          } as const)
        : decideProviderSessionTransition({
            current:
              currentInstance === null ||
              (currentSession === undefined && currentProviderThread === undefined)
                ? null
                : {
                    driver: currentInstance.driver,
                    continuationIdentity: {
                      driverKind: currentInstance.driver,
                      continuationKey: currentInstance.continuationKey,
                    },
                    modelSelection: current,
                    runtimeMode: projection.thread.runtimeMode,
                    interactionMode: projection.thread.interactionMode,
                    workspace,
                  },
            target: {
              driver: targetInstance.driver,
              continuationIdentity: {
                driverKind: targetInstance.driver,
                continuationKey: targetInstance.continuationKey,
              },
              modelSelection: targetModelSelection,
              runtimeMode: projection.thread.runtimeMode,
              interactionMode: projection.thread.interactionMode,
              workspace,
              available: targetInstance.enabled,
            },
            ...(selectionTransition === undefined ? {} : { selectionTransition }),
          });

    if (transition.type === 'reject') {
      throw new ProviderSwitchPlanError(
        projection.thread.id,
        targetModelSelection.instanceId,
        transition.reason,
      );
    }

    const releaseProviderSessionIds = projection.providerSessions
      .filter((s) => {
        if (!isLiveProviderSession(s)) return false;
        if (transition.type === 'restart_and_resume') {
          return s.id === currentSession?.id;
        }
        if (transition.type === 'create_with_handoff') {
          return s.providerInstanceId !== targetModelSelection.instanceId;
        }
        return false;
      })
      .map((s) => s.id);

    return {
      instanceChanged,
      releaseProviderSessionIds,
      transition,
    };
  }
}
