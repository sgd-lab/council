import crypto from 'node:crypto';
import { Router } from 'express';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import { BudgetExceededError } from '../costLedger';
import { DispatchModeLimitError } from './DispatchModeLimit';
import type { Orchestrator } from './Orchestrator';
import type { ModelSelection, OrchestrationCommand } from './types';

function makeCommandId(raw: unknown, prefix: string): string {
  return typeof raw === 'string' && raw.trim()
    ? raw.trim()
    : `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

export function createOrchestrationRouter(orchestrator: Orchestrator): Router {
  const router = Router();

  router.get('/api/orchestration/stats', (_req, res) => {
    res.json(orchestrator.getStats());
  });

  router.get('/api/orchestration/threads', async (req, res) => {
    try {
      const threads = await orchestrator.listThreads({
        councilId: typeof req.query.councilId === 'string' ? req.query.councilId : undefined,
        parentThreadId:
          typeof req.query.parentThreadId === 'string' ? req.query.parentThreadId : undefined,
        limit:
          typeof req.query.limit === 'string' && Number.isFinite(Number(req.query.limit))
            ? Math.max(1, Math.min(500, Math.floor(Number(req.query.limit))))
            : undefined,
      });
      res.json({ threads });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list threads.' });
    }
  });

  router.post('/api/orchestration/threads', async (req, res) => {
    try {
      const model = String(req.body?.model ?? 'gemini-4-hydrogen').trim();
      const provider = getProviderFromModelId(model);
      const modelSelection: ModelSelection = req.body?.modelSelection ?? {
        instanceId: `byok:${provider}`,
        provider,
        model,
        thinkingLevel: req.body?.thinkingLevel,
      };
      const threadId =
        typeof req.body?.threadId === 'string' && req.body.threadId.trim()
          ? req.body.threadId.trim()
          : `thr-${crypto.randomBytes(6).toString('hex')}`;
      const result = await orchestrator.dispatch({
        type: 'thread.create',
        commandId: makeCommandId(req.body?.commandId, 'cmd-create'),
        threadId,
        councilId: String(req.body?.councilId ?? threadId),
        title: String(req.body?.title ?? 'Research Thread'),
        modelSelection,
        runtimeMode: req.body?.runtimeMode,
        interactionMode: req.body?.interactionMode,
        parentThreadId: req.body?.parentThreadId ?? null,
        delegated: Boolean(req.body?.delegated),
        role: req.body?.role ?? null,
        brief: req.body?.brief ?? null,
        budgetCapUsd:
          typeof req.body?.budgetCapUsd === 'number' &&
          Number.isFinite(req.body.budgetCapUsd) &&
          req.body.budgetCapUsd > 0
            ? req.body.budgetCapUsd
            : null,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create thread.' });
    }
  });

  router.get('/api/orchestration/threads/:threadId', async (req, res) => {
    try {
      const projection = await orchestrator.getThreadProjection(req.params.threadId);
      if (!projection) {
        res.status(404).json({ error: 'Thread not found.' });
        return;
      }
      res.json(projection);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load thread.' });
    }
  });

  router.get('/api/orchestration/threads/:threadId/family', async (req, res) => {
    try {
      const family = await orchestrator.getThreadFamily(req.params.threadId);
      if (!family.root) {
        res.status(404).json({ error: 'Thread not found.' });
        return;
      }
      res.json(family);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load thread family.' });
    }
  });

  router.get('/api/orchestration/threads/:threadId/subagents', async (req, res) => {
    try {
      const data = await orchestrator.getSubagentFamily(req.params.threadId);
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load subagents.' });
    }
  });

  router.get('/api/orchestration/councils/:councilId/subagents', async (req, res) => {
    try {
      const data = await orchestrator.getCouncilSubagents(req.params.councilId);
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load council subagents.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/steer', async (req, res) => {
    try {
      const text = String(req.body?.text ?? '').trim();
      if (!text) {
        res.status(400).json({ error: 'text is required.' });
        return;
      }
      const result = await orchestrator.dispatch({
        type: 'thread.steer',
        commandId: makeCommandId(req.body?.commandId, 'cmd-steer'),
        threadId: req.params.threadId,
        messageId:
          typeof req.body?.messageId === 'string' && req.body.messageId.trim()
            ? req.body.messageId.trim()
            : `msg-${crypto.randomBytes(6).toString('hex')}`,
        text,
        attachments: Array.isArray(req.body?.attachments) ? req.body.attachments : undefined,
        modelSelection: req.body?.modelSelection,
      });
      res.status(202).json(result);
    } catch (err) {
      const status =
        err instanceof BudgetExceededError
          ? 402
          : err instanceof DispatchModeLimitError
            ? 403
            : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Steer failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/stop', async (req, res) => {
    try {
      const result = await orchestrator.dispatch({
        type: 'thread.interrupt',
        commandId: makeCommandId(req.body?.commandId, 'cmd-stop'),
        threadId: req.params.threadId,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : 'Stopped by user',
        cascadeChildren: false,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Stop failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/retry', async (req, res) => {
    try {
      const result = await orchestrator.retrySubagentThread({
        threadId: req.params.threadId,
        modelSelection: req.body?.modelSelection,
        promptOverride:
          typeof req.body?.promptOverride === 'string' ? req.body.promptOverride : undefined,
        commandId: makeCommandId(req.body?.commandId, 'cmd-retry'),
      });
      res.status(202).json(result);
    } catch (err) {
      const status =
        err instanceof BudgetExceededError
          ? 402
          : err instanceof DispatchModeLimitError
            ? 403
            : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Retry failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/stop-wave', async (req, res) => {
    try {
      const wavePhase =
        typeof req.body?.wavePhase === 'string' && req.body.wavePhase.trim()
          ? req.body.wavePhase.trim()
          : undefined;
      const result = await orchestrator.dispatch({
        type: 'thread.interrupt',
        commandId: makeCommandId(req.body?.commandId, 'cmd-stop-wave'),
        threadId: req.params.threadId,
        reason:
          typeof req.body?.reason === 'string'
            ? req.body.reason
            : wavePhase
              ? `Wave "${wavePhase}" stopped by user`
              : 'Wave stopped by user',
        cascadeChildren: true,
        wavePhase,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Stop wave failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/requests/:requestId/respond', async (req, res) => {
    try {
      const rawDecision = String(req.body?.decision ?? 'answered').trim();
      const decision: 'approved' | 'rejected' | 'answered' =
        rawDecision === 'approved' || rawDecision === 'rejected' ? rawDecision : 'answered';
      const result = await orchestrator.dispatch({
        type: 'runtime-request.respond',
        commandId: makeCommandId(req.body?.commandId, 'cmd-rreq'),
        threadId: req.params.threadId,
        requestId: req.params.requestId,
        decision,
        response: typeof req.body?.response === 'string' ? req.body.response : undefined,
        answeredBy: typeof req.body?.answeredBy === 'string' ? req.body.answeredBy : 'user',
        attachments: Array.isArray(req.body?.attachments) ? req.body.attachments : undefined,
      });
      res.json(result);
    } catch (err) {
      const status = err instanceof DispatchModeLimitError ? 403 : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Request response failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/dispatch', async (req, res) => {
    try {
      const text = String(req.body?.text ?? '').trim();
      if (!text) {
        res.status(400).json({ error: 'text is required.' });
        return;
      }
      const result = await orchestrator.dispatch({
        type: 'message.dispatch',
        commandId: makeCommandId(req.body?.commandId, 'cmd-dispatch'),
        threadId: req.params.threadId,
        messageId:
          typeof req.body?.messageId === 'string' && req.body.messageId.trim()
            ? req.body.messageId.trim()
            : `msg-${crypto.randomBytes(6).toString('hex')}`,
        text,
        modelSelection: req.body?.modelSelection,
      });
      res.status(202).json(result);
    } catch (err) {
      const status =
        err instanceof BudgetExceededError
          ? 402
          : err instanceof DispatchModeLimitError
            ? 403
            : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Dispatch failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/interrupt', async (req, res) => {
    try {
      const result = await orchestrator.dispatch({
        type: 'thread.interrupt',
        commandId: makeCommandId(req.body?.commandId, 'cmd-int'),
        threadId: req.params.threadId,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
        cascadeChildren: req.body?.cascadeChildren !== false,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Interrupt failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/model', async (req, res) => {
    try {
      const modelSelection = req.body?.modelSelection as ModelSelection | undefined;
      if (!modelSelection?.model || !modelSelection?.instanceId) {
        res.status(400).json({ error: 'modelSelection.{instanceId, model} is required.' });
        return;
      }
      const result = await orchestrator.dispatch({
        type: 'thread.model.switch',
        commandId: makeCommandId(req.body?.commandId, 'cmd-model'),
        threadId: req.params.threadId,
        modelSelection,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Model switch failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/fork', async (req, res) => {
    try {
      const targetThreadId =
        typeof req.body?.targetThreadId === 'string' && req.body.targetThreadId.trim()
          ? req.body.targetThreadId.trim()
          : `thr-${crypto.randomBytes(6).toString('hex')}`;
      const result = await orchestrator.dispatch({
        type: 'thread.fork',
        commandId: makeCommandId(req.body?.commandId, 'cmd-fork'),
        sourceThreadId: req.params.threadId,
        targetThreadId,
        upToRunId: typeof req.body?.upToRunId === 'string' ? req.body.upToRunId : undefined,
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        modelSelection: req.body?.modelSelection,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Fork failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/rollback', async (req, res) => {
    try {
      const targetRunOrdinal = Number(req.body?.targetRunOrdinal ?? 0);
      if (!Number.isInteger(targetRunOrdinal) || targetRunOrdinal < 0) {
        res.status(400).json({ error: 'targetRunOrdinal must be a non-negative integer.' });
        return;
      }
      const result = await orchestrator.dispatch({
        type: 'thread.rollback',
        commandId: makeCommandId(req.body?.commandId, 'cmd-rb'),
        threadId: req.params.threadId,
        targetRunOrdinal,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Rollback failed.' });
    }
  });

  router.post('/api/orchestration/threads/:threadId/delegate', async (req, res) => {
    try {
      const parent = await orchestrator.projectionStore.getThread(req.params.threadId, true);
      if (!parent) {
        res.status(404).json({ error: 'Parent thread not found.' });
        return;
      }
      const result = await orchestrator.delegateTasks({
        parentThreadId: parent.id,
        councilId: String(req.body?.councilId ?? parent.councilId),
        budgetCapUsd:
          typeof req.body?.budgetCapUsd === 'number' &&
          Number.isFinite(req.body.budgetCapUsd) &&
          req.body.budgetCapUsd > 0
            ? req.body.budgetCapUsd
            : parent.budgetCapUsd,
        defaultModelSelection: req.body?.defaultModelSelection ?? parent.modelSelection,
        tasks: Array.isArray(req.body?.tasks) ? req.body.tasks : [],
        model: typeof req.body?.model === 'string' ? req.body.model : undefined,
        role: typeof req.body?.role === 'string' ? req.body.role : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      const status =
        err instanceof BudgetExceededError
          ? 402
          : err instanceof DispatchModeLimitError
            ? 403
            : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Delegation failed.' });
    }
  });

  router.post('/api/orchestration/commands', async (req, res) => {
    try {
      const command = req.body as OrchestrationCommand | undefined;
      if (!command || typeof command.type !== 'string') {
        res.status(400).json({ error: 'Valid orchestration command body is required.' });
        return;
      }
      const result = await orchestrator.dispatch(command);
      res.json(result);
    } catch (err) {
      const status =
        err instanceof BudgetExceededError
          ? 402
          : err instanceof DispatchModeLimitError
            ? 403
            : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Command failed.' });
    }
  });

  return router;
}
