import React, { type ComponentType, type LazyExoticComponent } from 'react';
import type {
  EChartsVisualSpec,
  FunctionPlotVisualSpec,
  MafsVisualSpec,
  MarkmapVisualSpec,
  PlotlyVisualSpec,
  R3FVisualSpec,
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
  tier: 'Tier A' | 'Tier B';
  cognitiveRole: string;
}

export const VISUAL_ENGINE_META: Record<VisualKind, VisualEngineMeta> = {
  reactflow: {
    kind: 'reactflow',
    label: 'Architecture Graph',
    tier: 'Tier A',
    cognitiveRole: 'Systems, causal loops & delivery flows (ELK Worker)',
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
  mafs: {
    kind: 'mafs',
    label: 'Interactive 2D Model',
    tier: 'Tier A',
    cognitiveRole: 'Vectors, coordinate planes & parameter sensitivity',
  },
  function_plot: {
    kind: 'function_plot',
    label: 'Calculus Plot',
    tier: 'Tier A',
    cognitiveRole: 'Zoomable explicit, parametric, polar & implicit curves',
  },
  plotly: {
    kind: 'plotly',
    label: 'Scientific Plot',
    tier: 'Tier B',
    cognitiveRole: 'Violins, 2D contours, ternary & 3D response surfaces',
  },
  r3f: {
    kind: 'r3f',
    label: '3D Spatial Model',
    tier: 'Tier B',
    cognitiveRole: 'Interactive 3D lattices, fields & physical simulations',
  },
};

type AnyVisualEngineComponent = ComponentType<VisualEngineProps<VisualArtifactSpec>>;

/**
 * Strictly lazy-loaded engine registry.
 * ZERO engines are eagerly imported at startup — each dynamic import() maps to its own Vite chunk.
 */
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
  mafs: React.lazy(async () => {
    const mod = await import('./engines/MafsEngine');
    return {
      default: mod.MafsEngine as ComponentType<VisualEngineProps<MafsVisualSpec>> as AnyVisualEngineComponent,
    };
  }),
  function_plot: React.lazy(async () => {
    const mod = await import('./engines/FunctionPlotEngine');
    return {
      default: mod.FunctionPlotEngine as ComponentType<VisualEngineProps<FunctionPlotVisualSpec>> as AnyVisualEngineComponent,
    };
  }),
  plotly: React.lazy(async () => {
    const mod = await import('./engines/PlotlyEngine');
    return {
      default: mod.PlotlyEngine as ComponentType<VisualEngineProps<PlotlyVisualSpec>> as AnyVisualEngineComponent,
    };
  }),
  r3f: React.lazy(async () => {
    const mod = await import('./engines/R3FEngine');
    return {
      default: mod.R3FEngine as ComponentType<VisualEngineProps<R3FVisualSpec>> as AnyVisualEngineComponent,
    };
  }),
};
