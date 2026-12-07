import { z } from 'zod';
import { isSafeExternalUrl } from '../../council/protocol';
import type { PrismaCounts } from '../../council/types';
import {
  EDITORIAL_CHART_PALETTE,
  isSlopPlaceholder,
  normalizeSourceIds,
} from '../../council/visualPrimitives';
import { isSafeMathExpression } from './safeMath';

export interface CouncilFigureSpec {
  imageUrl: string;
  caption: string;
  alt?: string;
  sourceId?: string;
  publisher?: string;
}

export interface LegacyChartSeries {
  key: string;
  label: string;
  unit?: string;
  renderAs?: 'bar' | 'line' | 'area';
  color?: string;
}

export interface LegacyChartSpec {
  type:
    | 'bar'
    | 'grouped_bar'
    | 'stacked_bar'
    | 'line'
    | 'area'
    | 'composed'
    | 'scatter'
    | 'radar'
    | 'donut';
  title: string;
  subtitle?: string;
  xKey: string;
  xLabel?: string;
  yLabel?: string;
  unit?: string;
  series: LegacyChartSeries[];
  data: Array<Record<string, string | number>>;
  sourceIds: string[];
  note?: string;
}

export interface LegacyDiagramNode {
  id: string;
  label: string;
  sublabel?: string;
  metric?: string;
  detail?: string;
  lane?: string;
  layer?: number;
  tone?: 'primary' | 'accent' | 'neutral' | 'constraint' | 'outcome';
  sourceIds?: string[];
}

export interface LegacyDiagramEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface LegacyDiagramSpec {
  kind: 'architecture' | 'flow' | 'pipeline' | 'comparison' | 'timeline';
  title: string;
  subtitle?: string;
  direction?: 'LR' | 'TB';
  nodes: LegacyDiagramNode[];
  edges: LegacyDiagramEdge[];
  sourceIds: string[];
  note?: string;
}

export function parseCouncilFigureSpec(rawJson: string): {
  spec: CouncilFigureSpec | null;
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      spec: null,
      error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { spec: null, error: 'Figure spec must be an object' };
  }
  const obj = parsed as Record<string, unknown>;
  const imageUrl = String(obj.imageUrl ?? obj.url ?? '').trim();
  const caption = String(obj.caption ?? '').trim();
  if (!imageUrl || !isSafeExternalUrl(imageUrl)) {
    return { spec: null, error: 'Figure requires a valid https imageUrl' };
  }
  if (!caption || caption.length < 6 || isSlopPlaceholder(caption)) {
    return { spec: null, error: 'Figure requires a descriptive caption' };
  }

  const rawSource = String(obj.sourceId ?? '').trim().replace(/^\[|\]$/g, '');
  const sourceId = /^ev-\d+$/i.test(rawSource) ? rawSource.toLowerCase() : undefined;

  return {
    spec: {
      imageUrl,
      caption,
      alt: typeof obj.alt === 'string' && obj.alt.trim() ? obj.alt.trim() : caption,
      sourceId,
      publisher:
        typeof obj.publisher === 'string' && obj.publisher.trim()
          ? obj.publisher.trim()
          : undefined,
    },
  };
}

export const VISUAL_KINDS = [
  'reactflow',
  'markmap',
  'echarts',
  'mafs',
  'function_plot',
  'plotly',
  'r3f',
] as const;

export type VisualKind = (typeof VISUAL_KINDS)[number];

const UNSAFE_JSON_STRING =
  /(<\s*script|<\s*iframe|javascript:|vbscript:|on\w+\s*=|^\s*function\s*\(|=>\s*\{|\beval\s*\(|\bnew\s+Function\b)/i;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function assertSafePureJson(value: unknown, depth = 0): boolean {
  if (depth > 14) return false;
  if (value === null || value === undefined) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (typeof value === 'string') return !UNSAFE_JSON_STRING.test(value);
  if (Array.isArray(value)) {
    return value.length <= 2000 && value.every((item) => assertSafePureJson(item, depth + 1));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 200) return false;
    return entries.every(([k, v]) => !FORBIDDEN_KEYS.has(k) && assertSafePureJson(v, depth + 1));
  }
  return false;
}

const SourceIdsSchema = z
  .array(z.string())
  .optional()
  .default([])
  .transform((arr) => normalizeSourceIds(arr));

const NonSlopTitleSchema = z
  .string()
  .trim()
  .min(4, 'Visual title must be specific (at least 4 characters)')
  .max(140)
  .refine((v) => !isSlopPlaceholder(v), 'Visual title cannot be a generic placeholder');

export const VisualProvenanceSchema = z.object({
  status: z.enum(['data_bound', 'illustrative_unverified']),
  dataRef: z.string().trim().max(120).optional(),
  sourceLabel: z.string().trim().max(140).optional(),
  verifiedNumericMatches: z.number().int().min(0).optional(),
  totalNumericPoints: z.number().int().min(0).optional(),
});

const BaseVisualFields = {
  id: z.string().trim().min(1).max(64).optional(),
  title: NonSlopTitleSchema,
  subtitle: z.string().trim().max(220).optional(),
  note: z.string().trim().max(320).optional(),
  sourceIds: SourceIdsSchema,
  height: z.number().int().min(220).max(760).optional(),
  dataRef: z.string().trim().max(120).optional(),
  provenance: VisualProvenanceSchema.optional(),
};

export const ReactFlowNodeToneSchema = z.enum([
  'primary',
  'accent',
  'neutral',
  'constraint',
  'outcome',
]);

export const ReactFlowNodeSpecSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z
    .string()
    .trim()
    .min(1)
    .max(72)
    .refine((v) => !isSlopPlaceholder(v), 'Node label cannot be a generic placeholder'),
  sublabel: z.string().trim().max(96).optional(),
  metric: z.string().trim().max(42).optional(),
  detail: z.string().trim().max(360).optional(),
  lane: z.string().trim().max(48).optional(),
  tone: ReactFlowNodeToneSchema.optional().default('neutral'),
  sourceIds: SourceIdsSchema,
  position: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
    })
    .optional()
    .default({ x: 0, y: 0 }),
});

export const ReactFlowEdgeSpecSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  source: z.string().trim().min(1).max(64),
  target: z.string().trim().min(1).max(64),
  label: z.string().trim().max(44).optional(),
  dashed: z.boolean().optional().default(false),
  animated: z.boolean().optional().default(false),
});

export const ReactFlowVisualSpecSchema = z
  .object({
    kind: z.literal('reactflow'),
    ...BaseVisualFields,
    direction: z.enum(['LR', 'TB']).optional().default('LR'),
    nodes: z.array(ReactFlowNodeSpecSchema).min(2).max(24),
    edges: z.array(ReactFlowEdgeSpecSchema).min(1).max(48),
  })
  .superRefine((val, ctx) => {
    const ids = new Set(val.nodes.map((n) => n.id));
    if (ids.size !== val.nodes.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'React Flow node IDs must be unique',
        path: ['nodes'],
      });
    }
    const validEdges = val.edges.filter(
      (e) => e.source !== e.target && ids.has(e.source) && ids.has(e.target),
    );
    if (validEdges.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'React Flow graph requires at least one edge linking declared nodes',
        path: ['edges'],
      });
    }
  });

export const MarkmapVisualSpecSchema = z.object({
  kind: z.literal('markmap'),
  ...BaseVisualFields,
  markdown: z
    .string()
    .trim()
    .min(18, 'Markmap requires structured Markdown hierarchy')
    .max(12000)
    .refine(
      (md) => !/(<\s*script|<\s*iframe|javascript:|onerror\s*=|onload\s*=)/i.test(md),
      'Markmap Markdown cannot contain raw scripts or event handlers',
    )
    .refine(
      (md) => md.split('\n').filter((l) => /^\s*(#{1,6}\s+|[-*+]\s+)/.test(l)).length >= 3,
      'Markmap requires at least 3 hierarchical headings or bullet branches',
    ),
  initialExpandLevel: z.number().int().min(1).max(6).optional().default(3),
  notes: z.record(z.string(), z.string().max(320)).optional(),
});

export const EChartsVisualSpecSchema = z.object({
  kind: z.literal('echarts'),
  ...BaseVisualFields,
  unit: z.string().trim().max(24).optional(),
  option: z
    .record(z.string(), z.unknown())
    .refine((opt) => assertSafePureJson(opt), 'ECharts option must be pure JSON without functions or scripts')
    .refine(
      (opt) =>
        Array.isArray(opt.series)
          ? opt.series.length > 0
          : Boolean(opt.series && typeof opt.series === 'object'),
      'ECharts option must include at least one series',
    ),
  tabularData: z
    .object({
      columns: z.array(z.string().trim().min(1)).min(2).max(10),
      rows: z.array(z.array(z.union([z.string(), z.number()]))).min(1).max(40),
    })
    .optional(),
});

const MafsSliderSchema = z.object({
  id: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,15}$/),
  label: z.string().trim().min(1).max(32),
  min: z.number().finite(),
  max: z.number().finite(),
  step: z.number().positive().optional().default(0.1),
  initial: z.number().finite(),
  unit: z.string().trim().max(12).optional(),
});

const MafsFunctionSchema = z.object({
  expr: z.string().trim().min(1).max(160).refine(isSafeMathExpression, 'Unsafe math expression'),
  label: z.string().trim().max(48).optional(),
  color: z.string().trim().max(24).optional(),
  dashed: z.boolean().optional().default(false),
});

const MafsVectorSchema = z.object({
  tail: z.tuple([z.number().finite(), z.number().finite()]).optional().default([0, 0]),
  tip: z.tuple([z.number().finite(), z.number().finite()]),
  label: z.string().trim().max(32).optional(),
  color: z.string().trim().max(24).optional(),
  draggable: z.boolean().optional().default(false),
});

const MafsPointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  label: z.string().trim().max(36).optional(),
  color: z.string().trim().max(24).optional(),
  draggable: z.boolean().optional().default(false),
});

const MafsSegmentSchema = z.object({
  from: z.tuple([z.number().finite(), z.number().finite()]),
  to: z.tuple([z.number().finite(), z.number().finite()]),
  color: z.string().trim().max(24).optional(),
  dashed: z.boolean().optional().default(false),
});

export const MafsVisualSpecSchema = z
  .object({
    kind: z.literal('mafs'),
    ...BaseVisualFields,
    xDomain: z.tuple([z.number().finite(), z.number().finite()]).optional().default([-6, 6]),
    yDomain: z.tuple([z.number().finite(), z.number().finite()]).optional().default([-4, 4]),
    xLabel: z.string().trim().max(32).optional(),
    yLabel: z.string().trim().max(32).optional(),
    sliders: z.array(MafsSliderSchema).max(4).optional().default([]),
    functions: z.array(MafsFunctionSchema).max(6).optional().default([]),
    vectors: z.array(MafsVectorSchema).max(8).optional().default([]),
    points: z.array(MafsPointSchema).max(12).optional().default([]),
    segments: z.array(MafsSegmentSchema).max(12).optional().default([]),
  })
  .refine(
    (v) => v.functions.length + v.vectors.length + v.points.length + v.segments.length > 0,
    'Mafs visual requires at least one function, vector, point, or segment',
  );

const FunctionPlotDatumSchema = z.object({
  fn: z.string().trim().min(1).max(160).refine(isSafeMathExpression, 'Unsafe function expression').optional(),
  x: z.string().trim().min(1).max(160).refine(isSafeMathExpression, 'Unsafe parametric x').optional(),
  y: z.string().trim().min(1).max(160).refine(isSafeMathExpression, 'Unsafe parametric y').optional(),
  r: z.string().trim().min(1).max(160).refine(isSafeMathExpression, 'Unsafe polar r').optional(),
  fnType: z.enum(['linear', 'parametric', 'implicit', 'polar']).optional().default('linear'),
  label: z.string().trim().max(48).optional(),
  color: z.string().trim().max(24).optional(),
  closed: z.boolean().optional().default(false),
  derivative: z
    .object({
      fn: z.string().trim().min(1).max(160).refine(isSafeMathExpression, 'Unsafe derivative expression'),
      updateOnMouseMove: z.boolean().optional().default(true),
    })
    .optional(),
});

export const FunctionPlotVisualSpecSchema = z.object({
  kind: z.literal('function_plot'),
  ...BaseVisualFields,
  xDomain: z.tuple([z.number().finite(), z.number().finite()]).optional().default([-8, 8]),
  yDomain: z.tuple([z.number().finite(), z.number().finite()]).optional().default([-5, 5]),
  xLabel: z.string().trim().max(40).optional(),
  yLabel: z.string().trim().max(40).optional(),
  grid: z.boolean().optional().default(true),
  data: z.array(FunctionPlotDatumSchema).min(1).max(8),
  annotations: z
    .array(
      z.object({
        x: z.number().finite().optional(),
        y: z.number().finite().optional(),
        text: z.string().trim().min(1).max(48),
      }),
    )
    .max(8)
    .optional()
    .default([]),
});

export const PlotlyVisualSpecSchema = z.object({
  kind: z.literal('plotly'),
  ...BaseVisualFields,
  plotType: z
    .enum(['violin', 'contour', 'surface', 'scatter3d', 'ternary', 'box', 'heatmap'])
    .optional()
    .default('surface'),
  data: z
    .array(
      z
        .record(z.string(), z.unknown())
        .refine((t) => assertSafePureJson(t), 'Plotly trace must be pure JSON'),
    )
    .min(1)
    .max(12),
  layout: z
    .record(z.string(), z.unknown())
    .refine((l) => assertSafePureJson(l), 'Plotly layout must be pure JSON')
    .optional()
    .default({}),
});

const Vec3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

const R3FNodeSchema = z.object({
  id: z.string().trim().min(1).max(48),
  label: z.string().trim().min(1).max(48),
  position: Vec3Schema,
  shape: z.enum(['sphere', 'cube', 'cylinder', 'octahedron', 'torus']).optional().default('sphere'),
  radius: z.number().positive().max(3).optional().default(0.32),
  color: z.string().trim().max(24).optional(),
  detail: z.string().trim().max(200).optional(),
});

const R3FLinkSchema = z.object({
  from: z.string().trim().min(1).max(48),
  to: z.string().trim().min(1).max(48),
  color: z.string().trim().max(24).optional(),
  radius: z.number().positive().max(0.25).optional().default(0.045),
});

const R3FVectorSchema = z.object({
  origin: Vec3Schema,
  direction: Vec3Schema,
  label: z.string().trim().max(36).optional(),
  color: z.string().trim().max(24).optional(),
});

const R3FOrbitSchema = z.object({
  radius: z.number().positive().max(8),
  tiltDeg: z.number().finite().min(-90).max(90).optional().default(0),
  speed: z.number().finite().min(-4).max(4).optional().default(0.6),
  bodyLabel: z.string().trim().max(36).optional(),
  bodyColor: z.string().trim().max(24).optional(),
});

export const R3FVisualSpecSchema = z.object({
  kind: z.literal('r3f'),
  ...BaseVisualFields,
  sceneType: z
    .enum(['lattice', 'orbital', 'vector_field', 'surface', 'assembly'])
    .optional()
    .default('assembly'),
  cameraPosition: Vec3Schema.optional().default([5.5, 4.2, 6.2]),
  showAxes: z.boolean().optional().default(true),
  showGrid: z.boolean().optional().default(true),
  surfaceExpr: z
    .string()
    .trim()
    .max(160)
    .refine(isSafeMathExpression, 'Unsafe 3D surface expression')
    .optional(),
  nodes: z.array(R3FNodeSchema).max(48).optional().default([]),
  links: z.array(R3FLinkSchema).max(96).optional().default([]),
  vectors: z.array(R3FVectorSchema).max(32).optional().default([]),
  orbits: z.array(R3FOrbitSchema).max(8).optional().default([]),
});

export const VisualArtifactSpecSchema = z.discriminatedUnion('kind', [
  ReactFlowVisualSpecSchema,
  MarkmapVisualSpecSchema,
  EChartsVisualSpecSchema,
  MafsVisualSpecSchema,
  FunctionPlotVisualSpecSchema,
  PlotlyVisualSpecSchema,
  R3FVisualSpecSchema,
]);

export type ReactFlowVisualSpec = z.infer<typeof ReactFlowVisualSpecSchema>;
export type MarkmapVisualSpec = z.infer<typeof MarkmapVisualSpecSchema>;
export type EChartsVisualSpec = z.infer<typeof EChartsVisualSpecSchema>;
export type MafsVisualSpec = z.infer<typeof MafsVisualSpecSchema>;
export type FunctionPlotVisualSpec = z.infer<typeof FunctionPlotVisualSpecSchema>;
export type PlotlyVisualSpec = z.infer<typeof PlotlyVisualSpecSchema>;
export type R3FVisualSpec = z.infer<typeof R3FVisualSpecSchema>;
export type VisualArtifactSpec = z.infer<typeof VisualArtifactSpecSchema>;

export interface VisualParseResult {
  spec: VisualArtifactSpec | null;
  error?: string;
  issues?: string[];
}

export function parseVisualArtifactSpec(input: string | unknown): VisualParseResult {
  let rawObj: unknown = input;
  if (typeof input === 'string') {
    try {
      rawObj = JSON.parse(input);
    } catch (err) {
      return {
        spec: null,
        error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      };
    }
  }

  const parsed = VisualArtifactSpecSchema.safeParse(rawObj);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`,
    );
    return {
      spec: null,
      error: issues[0] || 'Visual specification failed schema validation',
      issues,
    };
  }

  return { spec: parsed.data };
}

export function repairVisualSpecLocally(rawText: string): string | null {
  const stripped = rawText
    .replace(/^```(?:json|council-visual)?\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .replace(/,\s*([}\]])/g, '$1')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = { ...(parsed as Record<string, unknown>) };

  if (!obj.kind) {
    const alias = String(obj.engine ?? obj.type ?? '').toLowerCase();
    if (VISUAL_KINDS.includes(alias as VisualKind)) {
      obj.kind = alias;
    }
  }

  if (obj.kind === 'reactflow' && Array.isArray(obj.edges)) {
    obj.edges = obj.edges.map((e) => {
      if (!e || typeof e !== 'object') return e;
      const edge = { ...(e as Record<string, unknown>) };
      if (!edge.source && edge.from) edge.source = edge.from;
      if (!edge.target && edge.to) edge.target = edge.to;
      return edge;
    });
  }

  const verified = parseVisualArtifactSpec(obj);
  if (!verified.spec) return null;
  return JSON.stringify(verified.spec, null, 2);
}

export function adaptLegacyChartToECharts(legacy: LegacyChartSpec): EChartsVisualSpec {
  const categories = legacy.data.map((row) => String(row[legacy.xKey] ?? ''));
  const unitSuffix = legacy.unit ? ` ${legacy.unit}` : '';

  const tabularColumns = [
    legacy.xLabel || legacy.xKey.charAt(0).toUpperCase() + legacy.xKey.slice(1),
    ...legacy.series.map((s) => `${s.label}${s.unit || legacy.unit ? ` (${s.unit || legacy.unit})` : ''}`),
  ];
  const tabularRows = legacy.data.map((row) => [
    String(row[legacy.xKey] ?? ''),
    ...legacy.series.map((s) => {
      const val = row[s.key];
      return typeof val === 'number' ? val : String(val ?? '—');
    }),
  ]);

  if (legacy.type === 'donut') {
    const primaryKey = legacy.series[0]?.key ?? 'value';
    return {
      kind: 'echarts',
      title: legacy.title,
      subtitle: legacy.subtitle,
      note: legacy.note,
      sourceIds: legacy.sourceIds,
      unit: legacy.unit,
      tabularData: { columns: tabularColumns, rows: tabularRows },
      option: {
        tooltip: { trigger: 'item' },
        legend: { bottom: 0 },
        series: [
          {
            name: legacy.series[0]?.label ?? legacy.title,
            type: 'pie',
            radius: ['46%', '72%'],
            center: ['50%', '46%'],
            avoidLabelOverlap: true,
            itemStyle: { borderRadius: 4, borderColor: '#FFFFFF', borderWidth: 2 },
            data: legacy.data.map((row, idx) => ({
              name: String(row[legacy.xKey] ?? `Item ${idx + 1}`),
              value: Number(row[primaryKey] ?? 0),
              itemStyle: { color: EDITORIAL_CHART_PALETTE[idx % EDITORIAL_CHART_PALETTE.length] },
            })),
          },
        ],
      },
    };
  }

  if (legacy.type === 'radar') {
    const maxVal = Math.max(
      1,
      ...legacy.data.flatMap((row) => legacy.series.map((s) => Number(row[s.key] ?? 0))),
    );
    return {
      kind: 'echarts',
      title: legacy.title,
      subtitle: legacy.subtitle,
      note: legacy.note,
      sourceIds: legacy.sourceIds,
      unit: legacy.unit,
      tabularData: { columns: tabularColumns, rows: tabularRows },
      option: {
        tooltip: { trigger: 'item' },
        legend: { top: 0 },
        radar: {
          indicator: categories.map((name) => ({ name, max: Math.ceil(maxVal * 1.15) })),
          radius: '64%',
        },
        series: [
          {
            type: 'radar',
            data: legacy.series.map((s, idx) => ({
              name: s.label,
              value: legacy.data.map((row) => Number(row[s.key] ?? 0)),
              lineStyle: { color: s.color || EDITORIAL_CHART_PALETTE[idx % EDITORIAL_CHART_PALETTE.length], width: 2 },
              itemStyle: { color: s.color || EDITORIAL_CHART_PALETTE[idx % EDITORIAL_CHART_PALETTE.length] },
              areaStyle: { opacity: 0.12 },
            })),
          },
        ],
      },
    };
  }

  if (legacy.type === 'scatter') {
    const yKey = legacy.series[0]?.key ?? 'y';
    return {
      kind: 'echarts',
      title: legacy.title,
      subtitle: legacy.subtitle,
      note: legacy.note,
      sourceIds: legacy.sourceIds,
      unit: legacy.unit,
      tabularData: { columns: tabularColumns, rows: tabularRows },
      option: {
        tooltip: { trigger: 'item' },
        grid: { left: 48, right: 24, top: 32, bottom: 40, containLabel: true },
        xAxis: { type: 'value', name: legacy.xLabel || legacy.xKey },
        yAxis: { type: 'value', name: legacy.yLabel || legacy.series[0]?.label },
        series: [
          {
            name: legacy.series[0]?.label ?? legacy.title,
            type: 'scatter',
            symbolSize: 11,
            data: legacy.data.map((row) => [Number(row[legacy.xKey] ?? 0), Number(row[yKey] ?? 0)]),
            itemStyle: { color: EDITORIAL_CHART_PALETTE[1] },
          },
        ],
      },
    };
  }

  const isArea = legacy.type === 'area';
  const isLine = legacy.type === 'line' || isArea;
  const isStacked = legacy.type === 'stacked_bar';

  const series = legacy.series.map((s, idx) => {
    const color = s.color || EDITORIAL_CHART_PALETTE[idx % EDITORIAL_CHART_PALETTE.length];
    const resolvedType =
      legacy.type === 'composed'
        ? s.renderAs === 'line' || s.renderAs === 'area'
          ? 'line'
          : 'bar'
        : isLine
          ? 'line'
          : 'bar';

    const base: Record<string, unknown> = {
      name: s.label,
      type: resolvedType,
      data: legacy.data.map((row) => {
        const raw = row[s.key];
        return typeof raw === 'number' ? raw : null;
      }),
      itemStyle: {
        color,
        ...(resolvedType === 'bar' ? { borderRadius: isStacked ? [0, 0, 0, 0] : [4, 4, 0, 0] } : {}),
      },
    };

    if (resolvedType === 'bar') {
      base.barMaxWidth = 42;
      if (isStacked) base.stack = 'total';
    } else {
      base.smooth = 0.18;
      base.symbol = 'circle';
      base.symbolSize = 7;
      base.lineStyle = { width: 2.2, color };
      if (isArea || s.renderAs === 'area') {
        base.areaStyle = { opacity: 0.12, color };
      }
    }

    return base;
  });

  return {
    kind: 'echarts',
    title: legacy.title,
    subtitle: legacy.subtitle,
    note: legacy.note,
    sourceIds: legacy.sourceIds,
    unit: legacy.unit,
    tabularData: { columns: tabularColumns, rows: tabularRows },
    option: {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: isLine ? 'line' : 'shadow' },
      },
      legend: legacy.series.length > 1 ? { top: 0, left: 0 } : undefined,
      grid: {
        left: 16,
        right: 18,
        top: legacy.series.length > 1 ? 38 : 18,
        bottom: 18,
        containLabel: true,
      },
      xAxis: {
        type: 'category',
        data: categories,
        axisLabel: { hideOverlap: true },
      },
      yAxis: {
        type: 'value',
        name: legacy.yLabel || (unitSuffix ? unitSuffix.trim() : undefined),
        axisLabel: { hideOverlap: true },
      },
      series,
    },
  };
}

export function adaptLegacyDiagramToReactFlow(legacy: LegacyDiagramSpec): ReactFlowVisualSpec {
  return {
    kind: 'reactflow',
    title: legacy.title,
    subtitle: legacy.subtitle,
    note: legacy.note,
    sourceIds: legacy.sourceIds,
    direction: legacy.direction ?? 'LR',
    nodes: legacy.nodes.map((n) => ({
      id: n.id,
      label: n.label,
      sublabel: n.sublabel,
      metric: n.metric,
      detail: n.detail,
      lane: n.lane,
      tone: n.tone ?? 'neutral',
      sourceIds: n.sourceIds ?? [],
      position: { x: 0, y: 0 },
    })),
    edges: legacy.edges.map((e, idx) => ({
      id: `edge-${idx}-${e.from}-${e.to}`,
      source: e.from,
      target: e.to,
      label: e.label,
      dashed: Boolean(e.dashed),
      animated: false,
    })),
  };
}

const LEGACY_CHART_TYPES = new Set<LegacyChartSpec['type']>([
  'bar',
  'grouped_bar',
  'stacked_bar',
  'line',
  'area',
  'composed',
  'scatter',
  'radar',
  'donut',
]);

const LEGACY_DIAGRAM_TONES = new Set<NonNullable<LegacyDiagramNode['tone']>>([
  'primary',
  'accent',
  'neutral',
  'constraint',
  'outcome',
]);

/**
 * Upgrades legacy `council-chart` or `council-diagram` JSON blocks from older saved
 * sessions into the unified `VisualArtifactSpec` (`echarts` or `reactflow`) schema.
 */
export function upgradeLegacyVisualBlock(
  blockType: 'council-chart' | 'council-diagram',
  rawJson: string,
): VisualArtifactSpec | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  if (blockType === 'council-chart') {
    const title = String(obj.title ?? '').trim();
    if (!title || title.length < 4 || isSlopPlaceholder(title)) return null;
    const rawType = String(obj.type ?? 'bar').trim().toLowerCase() as LegacyChartSpec['type'];
    const type: LegacyChartSpec['type'] = LEGACY_CHART_TYPES.has(rawType) ? rawType : 'bar';
    const xKey = String(obj.xKey ?? 'label').trim() || 'label';

    const series: LegacyChartSeries[] = (Array.isArray(obj.series) ? obj.series : [])
      .slice(0, 6)
      .map((s, idx): LegacyChartSeries | null => {
        if (!s || typeof s !== 'object') return null;
        const sObj = s as Record<string, unknown>;
        const key = String(sObj.key ?? '').trim();
        const label = String(sObj.label ?? key).trim();
        if (!key || !label || isSlopPlaceholder(label)) return null;
        const renderAs: LegacyChartSeries['renderAs'] =
          sObj.renderAs === 'bar' || sObj.renderAs === 'line' || sObj.renderAs === 'area'
            ? sObj.renderAs
            : undefined;
        return {
          key,
          label,
          unit: typeof sObj.unit === 'string' && sObj.unit.trim() ? sObj.unit.trim() : undefined,
          renderAs,
          color: EDITORIAL_CHART_PALETTE[idx % EDITORIAL_CHART_PALETTE.length],
        };
      })
      .filter((s): s is LegacyChartSeries => Boolean(s));

    if (series.length === 0) return null;

    const data: Array<Record<string, string | number>> = [];
    for (const row of (Array.isArray(obj.data) ? obj.data : []).slice(0, 24)) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const r = row as Record<string, unknown>;
      const xValRaw = r[xKey] ?? r.label ?? r.name ?? r.x;
      if (xValRaw === undefined || xValRaw === null) continue;
      const xValStr = String(xValRaw).trim();
      if (!xValStr || isSlopPlaceholder(xValStr)) continue;
      const cleanRow: Record<string, string | number> = {
        [xKey]: type === 'scatter' && Number.isFinite(Number(xValRaw)) ? Number(xValRaw) : xValStr,
      };
      let hasNum = false;
      for (const s of series) {
        const num = typeof r[s.key] === 'number' ? (r[s.key] as number) : Number(r[s.key]);
        if (Number.isFinite(num)) {
          cleanRow[s.key] = num;
          hasNum = true;
        }
      }
      if (hasNum) data.push(cleanRow);
    }

    if (data.length < 2) return null;

    const adapted = adaptLegacyChartToECharts({
      type,
      title,
      subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.trim() || undefined : undefined,
      xKey,
      xLabel: typeof obj.xLabel === 'string' ? obj.xLabel.trim() || undefined : undefined,
      yLabel: typeof obj.yLabel === 'string' ? obj.yLabel.trim() || undefined : undefined,
      unit: typeof obj.unit === 'string' ? obj.unit.trim() || undefined : undefined,
      series,
      data,
      sourceIds: normalizeSourceIds(obj.sourceIds ?? obj.sources),
      note: typeof obj.note === 'string' ? obj.note.trim() || undefined : undefined,
    });
    return parseVisualArtifactSpec(adapted).spec;
  }

  const title = String(obj.title ?? '').trim();
  if (!title || title.length < 4 || isSlopPlaceholder(title)) return null;
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const seen = new Set<string>();
  const nodes: LegacyDiagramNode[] = [];
  for (const rawNode of rawNodes.slice(0, 16)) {
    if (!rawNode || typeof rawNode !== 'object') continue;
    const n = rawNode as Record<string, unknown>;
    const id = String(n.id ?? '').trim();
    const label = String(n.label ?? '').trim();
    if (!id || !label || seen.has(id) || isSlopPlaceholder(label)) continue;
    seen.add(id);
    const rawTone = String(n.tone ?? 'neutral').trim().toLowerCase() as NonNullable<
      LegacyDiagramNode['tone']
    >;
    nodes.push({
      id,
      label,
      sublabel: typeof n.sublabel === 'string' ? n.sublabel.trim() || undefined : undefined,
      metric: typeof n.metric === 'string' ? n.metric.trim() || undefined : undefined,
      detail: typeof n.detail === 'string' ? n.detail.trim() || undefined : undefined,
      lane: typeof n.lane === 'string' ? n.lane.trim() || undefined : undefined,
      tone: LEGACY_DIAGRAM_TONES.has(rawTone) ? rawTone : 'neutral',
      sourceIds: normalizeSourceIds(n.sourceIds ?? n.sources),
    });
  }
  if (nodes.length < 2) return null;

  const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];
  const edges: LegacyDiagramEdge[] = [];
  for (const rawEdge of rawEdges.slice(0, 32)) {
    if (!rawEdge || typeof rawEdge !== 'object') continue;
    const e = rawEdge as Record<string, unknown>;
    const from = String(e.from ?? e.source ?? '').trim();
    const to = String(e.to ?? e.target ?? '').trim();
    if (!from || !to || from === to || !seen.has(from) || !seen.has(to)) continue;
    const rawLabel = typeof e.label === 'string' ? e.label.trim() : '';
    edges.push({
      from,
      to,
      label: rawLabel && !isSlopPlaceholder(rawLabel) ? rawLabel : undefined,
      dashed: Boolean(e.dashed),
    });
  }
  if (edges.length < 1) return null;

  const topSources = normalizeSourceIds(obj.sourceIds ?? obj.sources);
  const nodeSources = nodes.flatMap((n) => n.sourceIds ?? []);
  const adapted = adaptLegacyDiagramToReactFlow({
    kind: 'architecture',
    title,
    subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.trim() || undefined : undefined,
    direction: obj.direction === 'TB' ? 'TB' : 'LR',
    nodes,
    edges,
    sourceIds: Array.from(new Set([...topSources, ...nodeSources])),
    note: typeof obj.note === 'string' ? obj.note.trim() || undefined : undefined,
  });
  return parseVisualArtifactSpec(adapted).spec;
}


/**
 * Builds a publication-ready PRISMA 2020 Systematic Review Flow Diagram spec
 * for ReactFlowEngine / VisualRenderer from PRISMA screening counts.
 */
export function buildPrismaFlowSpec(
  counts: PrismaCounts,
  options?: {
    title?: string;
    subtitle?: string;
    exclusionReasons?: Array<{ reason: string; count: number }>;
  },
): ReactFlowVisualSpec {
  const duplicatesRemoved = Math.max(0, counts.identified - counts.deduplicated);
  const topExclusionDetail =
    options?.exclusionReasons && options.exclusionReasons.length > 0
      ? options.exclusionReasons
          .slice(0, 4)
          .map((r) => `${r.reason} (n=${r.count})`)
          .join('; ')
      : `Excluded during systematic screening (n=${counts.excluded})`;

  const nodes: ReactFlowVisualSpec['nodes'] = [
    {
      id: 'prisma-identified',
      label: 'Records Identified',
      sublabel: 'Databases, registers & vault',
      metric: `n = ${counts.identified}`,
      lane: 'Identification',
      tone: 'primary',
      sourceIds: [],
      position: { x: 0, y: 0 },
    },
    {
      id: 'prisma-deduplicated',
      label: 'Records After Deduplication',
      sublabel: duplicatesRemoved > 0 ? `${duplicatesRemoved} duplicate(s) removed` : 'No duplicates removed',
      metric: `n = ${counts.deduplicated}`,
      lane: 'Identification',
      tone: 'neutral',
      sourceIds: [],
      position: { x: 0, y: 0 },
    },
    {
      id: 'prisma-screened',
      label: 'Records Screened',
      sublabel: counts.unscreened > 0 ? `${counts.unscreened} pending review` : 'All deduplicated records screened',
      metric: `n = ${counts.screened}`,
      lane: 'Screening',
      tone: 'accent',
      sourceIds: [],
      position: { x: 0, y: 0 },
    },
    {
      id: 'prisma-excluded',
      label: 'Records Excluded',
      sublabel: 'Failed inclusion/exclusion criteria',
      metric: `n = ${counts.excluded}`,
      detail: topExclusionDetail,
      lane: 'Screening',
      tone: 'constraint',
      sourceIds: [],
      position: { x: 0, y: 0 },
    },
    {
      id: 'prisma-included',
      label: 'Studies Included in Synthesis',
      sublabel: 'Passed full screening criteria',
      metric: `n = ${counts.included}`,
      lane: 'Included',
      tone: 'outcome',
      sourceIds: [],
      position: { x: 0, y: 0 },
    },
  ];

  const edges: ReactFlowVisualSpec['edges'] = [
    {
      id: 'e-id-dedup',
      source: 'prisma-identified',
      target: 'prisma-deduplicated',
      label: duplicatesRemoved > 0 ? `-${duplicatesRemoved} dup` : 'unique',
      dashed: false,
      animated: false,
    },
    {
      id: 'e-dedup-screen',
      source: 'prisma-deduplicated',
      target: 'prisma-screened',
      dashed: false,
      animated: false,
    },
    {
      id: 'e-screen-excl',
      source: 'prisma-screened',
      target: 'prisma-excluded',
      label: `Excluded (${counts.excluded})`,
      dashed: true,
      animated: false,
    },
    {
      id: 'e-screen-incl',
      source: 'prisma-screened',
      target: 'prisma-included',
      label: `Included (${counts.included})`,
      dashed: false,
      animated: false,
    },
  ];

  if (counts.maybe > 0) {
    nodes.push({
      id: 'prisma-maybe',
      label: 'Awaiting Full-Text Resolution',
      sublabel: 'Marked Maybe for human review',
      metric: `n = ${counts.maybe}`,
      lane: 'Screening',
      tone: 'neutral',
      sourceIds: [],
      position: { x: 0, y: 0 },
    });
    edges.push({
      id: 'e-screen-maybe',
      source: 'prisma-screened',
      target: 'prisma-maybe',
      label: `Maybe (${counts.maybe})`,
      dashed: true,
      animated: false,
    });
  }

  return {
    kind: 'reactflow',
    title: options?.title || 'PRISMA 2020 Systematic Screening Flow',
    subtitle:
      options?.subtitle ||
      `Identified: ${counts.identified} · Screened: ${counts.screened} · Included: ${counts.included}`,
    direction: 'TB',
    height: 440,
    sourceIds: [],
    dataRef: 'prisma:screening',
    provenance: {
      status: 'data_bound',
      dataRef: 'prisma:screening',
      sourceLabel: 'PRISMA 2020 Screening Ledger',
      verifiedNumericMatches: 5,
      totalNumericPoints: 5,
    },
    nodes,
    edges,
  };
}
