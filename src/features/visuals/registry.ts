import React, { type ComponentType, type LazyExoticComponent } from 'react';
import type {
  EChartsVisualSpec,
  MarkmapVisualSpec,
  ReactFlowVisualSpec,
  VisualArtifactSpec,
  VisualKind,
} from './schemas';

export interface VisualEngineProps<TSpec extends VisualArtifactSpec = VisualArtifactSpec> {
  spec: TSpec;
  onInspectEvidence?: (evId: string) => void;
}

export interface VisualEngineMeta {
  kind: VisualKind;
  label: string;
  tier: 'Tier A';
  cognitiveRole: string;
}

export const CORE_VISUAL_KINDS: readonly VisualKind[] = [
  'echarts',
  'reactflow',
  'markmap',
] as const;

export const VISUAL_ENGINE_META: Record<VisualKind, VisualEngineMeta> = {
  reactflow: {
    kind: 'reactflow',
    label: 'Architecture Graph',
    tier: 'Tier A',
    cognitiveRole: 'Systems, causal loops, PRISMA & delivery flows (ELK Worker)',
  },
  markmap: {
    kind: 'markmap',
    label: 'Concept Taxonomy',
    tier: 'Tier A',
    cognitiveRole: 'Collapsible Markdown hierarchies & literature trees',
  },
  echarts: {
    kind: 'echarts',
    label: 'Data Figure',
    tier: 'Tier A',
    cognitiveRole: 'Quantitative comparisons, time series, Sankey & heatmaps',
  },
};

type AnyVisualEngineComponent = ComponentType<VisualEngineProps<VisualArtifactSpec>>;

export const VISUAL_ENGINE_REGISTRY: Record<
  VisualKind,
  LazyExoticComponent<AnyVisualEngineComponent>
> = {
  reactflow: React.lazy(async () => {
    const mod = await import('./engines/ReactFlowEngine');
    return {
      default: mod.ReactFlowEngine as ComponentType<VisualEngineProps<ReactFlowVisualSpec>> as AnyVisualEngineComponent,
    };
  }),
  markmap: React.lazy(async () => {
    const mod = await import('./engines/MarkmapEngine');
    return {
      default: mod.MarkmapEngine as ComponentType<VisualEngineProps<MarkmapVisualSpec>> as AnyVisualEngineComponent,
    };
  }),
  echarts: React.lazy(async () => {
    const mod = await import('./engines/EChartsEngine');
    return {
      default: mod.EChartsEngine as ComponentType<VisualEngineProps<EChartsVisualSpec>> as AnyVisualEngineComponent,
    };
  }),
};
