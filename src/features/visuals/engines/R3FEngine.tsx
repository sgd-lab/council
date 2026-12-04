import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Eye, EyeOff, Grid, Pause, Play, RotateCcw } from 'lucide-react';
import type { VisualEngineProps } from '../registry';
import type { R3FVisualSpec } from '../schemas';
import { compileMathExpression } from '../safeMath';

const SWISS_3D_COLORS = ['#1D4ED8', '#0F766E', '#B45309', '#6D28D9', '#334155', '#BE123C'];

function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return false;
    const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(renderer);
  } catch {
    return true;
  }
}

const StudioEnvironment: React.FC = () => {
  const { gl, scene } = useThree();

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;

    return () => {
      scene.environment = null;
      envTarget.dispose();
      roomEnv.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);

  return null;
};

interface CameraResetterProps {
  position: [number, number, number];
  resetNonce: number;
}

const CameraResetter: React.FC<CameraResetterProps> = ({ position, resetNonce }) => {
  const { camera, invalidate } = useThree();

  useEffect(() => {
    camera.position.set(position[0], position[1], position[2]);
    camera.lookAt(0, 0, 0);
    invalidate();
  }, [camera, invalidate, position, resetNonce]);

  return null;
};

interface ProceduralSurfaceProps {
  expr: string;
}

const ProceduralSurface: React.FC<ProceduralSurfaceProps> = ({ expr }) => {
  const geometry = useMemo(() => {
    const fn = compileMathExpression(expr);
    const segments = 36;
    const span = 5;
    const geom = new THREE.PlaneGeometry(span, span, segments, segments);
    geom.rotateX(-Math.PI / 2);

    const pos = geom.attributes.position;
    const heights: number[] = [];
    let minH = Infinity;
    let maxH = -Infinity;

    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const raw = fn ? fn({ x, y: z, z }) : 0;
      const h = Number.isFinite(raw) ? Math.max(-2.5, Math.min(2.5, raw)) : 0;
      pos.setY(i, h);
      heights.push(h);
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }

    const colors = new Float32Array(pos.count * 3);
    const low = new THREE.Color('#0F766E');
    const mid = new THREE.Color('#1D4ED8');
    const high = new THREE.Color('#B45309');
    const range = Math.max(0.001, maxH - minH);

    for (let i = 0; i < pos.count; i += 1) {
      const t = (heights[i] - minH) / range;
      const col = t < 0.5 ? low.clone().lerp(mid, t * 2) : mid.clone().lerp(high, (t - 0.5) * 2);
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.computeVertexNormals();
    return geom;
  }, [expr]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  return (
    <mesh geometry={geometry}>
      <meshStandardMaterial
        vertexColors
        roughness={0.42}
        metalness={0.08}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
};

interface OrbitBodyProps {
  radius: number;
  tiltDeg: number;
  speed: number;
  bodyColor: string;
  bodyLabel?: string;
  playing: boolean;
}

const OrbitBody: React.FC<OrbitBodyProps> = ({
  radius,
  tiltDeg,
  speed,
  bodyColor,
  bodyLabel,
  playing,
}) => {
  const satelliteRef = useRef<THREE.Group | null>(null);
  const angleRef = useRef(0.6);

  const ringPoints = useMemo(() => {
    const pts: Array<[number, number, number]> = [];
    const steps = 64;
    for (let i = 0; i <= steps; i += 1) {
      const theta = (i / steps) * Math.PI * 2;
      pts.push([Math.cos(theta) * radius, 0, Math.sin(theta) * radius]);
    }
    return pts;
  }, [radius]);

  useFrame((_, delta) => {
    if (!playing || !satelliteRef.current) return;
    const clamped = Math.min(delta, 0.05);
    angleRef.current += clamped * speed;
    satelliteRef.current.position.set(
      Math.cos(angleRef.current) * radius,
      0,
      Math.sin(angleRef.current) * radius,
    );
  });

  return (
    <group rotation={[THREE.MathUtils.degToRad(tiltDeg), 0, 0]}>
      <Line points={ringPoints} color="#94A3B8" lineWidth={1.25} />
      <group
        ref={satelliteRef}
        position={[Math.cos(0.6) * radius, 0, Math.sin(0.6) * radius]}
      >
        <mesh>
          <sphereGeometry args={[0.2, 24, 24]} />
          <meshStandardMaterial color={bodyColor} roughness={0.32} metalness={0.22} />
        </mesh>
        {bodyLabel ? (
          <Html position={[0, 0.36, 0]} center distanceFactor={10}>
            <span className="pointer-events-none whitespace-nowrap rounded border border-[#E4E7EC] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#111317] shadow-xs">
              {bodyLabel}
            </span>
          </Html>
        ) : null}
      </group>
    </group>
  );
};

interface VectorArrow3DProps {
  origin: [number, number, number];
  direction: [number, number, number];
  color: string;
  label?: string;
}

const VectorArrow3D: React.FC<VectorArrow3DProps> = ({ origin, direction, color, label }) => {
  const { midpoint, tip, quaternion, shaftLen } = useMemo(() => {
    const start = new THREE.Vector3(...origin);
    const dir = new THREE.Vector3(...direction);
    const length = Math.max(0.25, dir.length());
    const unit = dir.clone().normalize();
    const headLen = Math.min(0.28, length * 0.3);
    const sLen = Math.max(0.1, length - headLen);
    const mid = start.clone().addScaledVector(unit, sLen / 2);
    const end = start.clone().addScaledVector(unit, length);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), unit);
    return {
      midpoint: [mid.x, mid.y, mid.z] as [number, number, number],
      tip: [end.x, end.y, end.z] as [number, number, number],
      quaternion: quat,
      shaftLen: sLen,
    };
  }, [origin, direction]);

  return (
    <group>
      <mesh position={midpoint} quaternion={quaternion}>
        <cylinderGeometry args={[0.04, 0.04, shaftLen, 14]} />
        <meshStandardMaterial color={color} roughness={0.38} metalness={0.25} />
      </mesh>
      <mesh position={tip} quaternion={quaternion}>
        <coneGeometry args={[0.11, 0.28, 16]} />
        <meshStandardMaterial color={color} roughness={0.3} metalness={0.3} />
      </mesh>
      {label ? (
        <Html position={[tip[0], tip[1] + 0.28, tip[2]]} center distanceFactor={10}>
          <span className="pointer-events-none whitespace-nowrap rounded border border-[#E4E7EC] bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#111317] shadow-xs">
            {label}
          </span>
        </Html>
      ) : null}
    </group>
  );
};

interface LinkStrutProps {
  from: [number, number, number];
  to: [number, number, number];
  radius: number;
  color: string;
}

const LinkStrut: React.FC<LinkStrutProps> = ({ from, to, radius, color }) => {
  const { midpoint, length, quaternion } = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const diff = b.clone().sub(a);
    const len = Math.max(0.05, diff.length());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      diff.clone().normalize(),
    );
    return {
      midpoint: [mid.x, mid.y, mid.z] as [number, number, number],
      length: len,
      quaternion: quat,
    };
  }, [from, to]);

  return (
    <mesh position={midpoint} quaternion={quaternion}>
      <cylinderGeometry args={[radius, radius, length, 12]} />
      <meshStandardMaterial color={color} roughness={0.5} metalness={0.2} />
    </mesh>
  );
};

const NodeMesh: React.FC<{
  shape: R3FVisualSpec['nodes'][number]['shape'];
  radius: number;
  color: string;
  selected: boolean;
}> = ({ shape, radius, color, selected }) => {
  const materialProps = {
    color,
    roughness: 0.34,
    metalness: 0.18,
    emissive: selected ? color : '#000000',
    emissiveIntensity: selected ? 0.18 : 0,
  };

  switch (shape) {
    case 'cube':
      return (
        <mesh>
          <boxGeometry args={[radius * 1.7, radius * 1.7, radius * 1.7]} />
          <meshStandardMaterial {...materialProps} />
        </mesh>
      );
    case 'cylinder':
      return (
        <mesh>
          <cylinderGeometry args={[radius * 0.85, radius * 0.85, radius * 1.9, 20]} />
          <meshStandardMaterial {...materialProps} />
        </mesh>
      );
    case 'octahedron':
      return (
        <mesh>
          <octahedronGeometry args={[radius * 1.15, 0]} />
          <meshStandardMaterial {...materialProps} />
        </mesh>
      );
    case 'torus':
      return (
        <mesh>
          <torusGeometry args={[radius, radius * 0.34, 16, 32]} />
          <meshStandardMaterial {...materialProps} />
        </mesh>
      );
    default:
      return (
        <mesh>
          <sphereGeometry args={[radius, 24, 24]} />
          <meshStandardMaterial {...materialProps} />
        </mesh>
      );
  }
};

export const R3FEngine: React.FC<VisualEngineProps<R3FVisualSpec>> = ({ spec }) => {
  const isSoftwareGl = useMemo(() => detectSoftwareWebGL(), []);
  const [playing, setPlaying] = useState(() => !isSoftwareGl && spec.orbits.length > 0);
  const [showGrid, setShowGrid] = useState(spec.showGrid);
  const [showLabels, setShowLabels] = useState(true);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [resetNonce, setResetNonce] = useState(0);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const height = spec.height ?? 410;

  const nodeMap = useMemo(() => {
    const map = new Map<string, R3FVisualSpec['nodes'][number]>();
    for (const n of spec.nodes) {
      map.set(n.id, n);
    }
    return map;
  }, [spec.nodes]);

  const selectedNode = selectedNodeId ? nodeMap.get(selectedNodeId) ?? null : null;

  return (
    <div className="relative flex flex-col bg-[#F4F6F9]">
      <div className="relative w-full" style={{ height }}>
        <Canvas
          dpr={isSoftwareGl ? 1 : [1, 2]}
          frameloop={playing ? 'always' : 'demand'}
          camera={{ position: spec.cameraPosition, fov: 42, near: 0.1, far: 120 }}
          gl={{
            antialias: !isSoftwareGl,
            alpha: false,
            powerPreference: 'high-performance',
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.06,
          }}
        >
          <color attach="background" args={['#F4F6F9']} />
          <StudioEnvironment />

          {/* Studio 3-point neutral archival lighting */}
          <hemisphereLight args={['#FFFFFF', '#CBD5E1', 0.9]} />
          <directionalLight position={[6, 9, 6]} intensity={1.35} color="#FFFBF5" />
          <directionalLight position={[-5, 3, -5]} intensity={0.45} color="#DBEAFE" />

          <CameraResetter position={spec.cameraPosition} resetNonce={resetNonce} />
          <OrbitControls
            makeDefault
            enableDamping={!isSoftwareGl}
            dampingFactor={0.08}
            minDistance={2}
            maxDistance={28}
          />

          {showGrid ? (
            <gridHelper args={[10, 10, '#94A3B8', '#DCE2EC']} position={[0, -0.01, 0]} />
          ) : null}

          {spec.showAxes ? <axesHelper args={[3.2]} /> : null}

          {spec.surfaceExpr ? <ProceduralSurface expr={spec.surfaceExpr} /> : null}

          {spec.links.map((link, idx) => {
            const source = nodeMap.get(link.from);
            const target = nodeMap.get(link.to);
            if (!source || !target) return null;
            return (
              <LinkStrut
                key={`r3f-link-${idx}`}
                from={source.position}
                to={target.position}
                radius={link.radius}
                color={link.color || '#64748B'}
              />
            );
          })}

          {spec.nodes.map((node, idx) => {
            const color = node.color || SWISS_3D_COLORS[idx % SWISS_3D_COLORS.length];
            const isSelected = selectedNodeId === node.id;
            return (
              <group
                key={node.id}
                position={node.position}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedNodeId((prev) => (prev === node.id ? null : node.id));
                }}
              >
                <NodeMesh
                  shape={node.shape}
                  radius={node.radius}
                  color={color}
                  selected={isSelected}
                />
                {showLabels ? (
                  <Html position={[0, node.radius + 0.28, 0]} center distanceFactor={11}>
                    <span className="pointer-events-none whitespace-nowrap rounded border border-[#E4E7EC] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#111317] shadow-xs">
                      {node.label}
                    </span>
                  </Html>
                ) : null}
              </group>
            );
          })}

          {spec.vectors.map((vec, idx) => (
            <VectorArrow3D
              key={`r3f-vec-${idx}`}
              origin={vec.origin}
              direction={vec.direction}
              color={vec.color || SWISS_3D_COLORS[idx % SWISS_3D_COLORS.length]}
              label={showLabels ? vec.label : undefined}
            />
          ))}

          {spec.orbits.map((orbit, idx) => (
            <OrbitBody
              key={`r3f-orbit-${idx}`}
              radius={orbit.radius}
              tiltDeg={orbit.tiltDeg}
              speed={orbit.speed}
              bodyColor={orbit.bodyColor || SWISS_3D_COLORS[idx % SWISS_3D_COLORS.length]}
              bodyLabel={showLabels ? orbit.bodyLabel : undefined}
              playing={playing}
            />
          ))}
        </Canvas>

        {/* Collapsible solid bottom-right control dock (no backdrop-filter over WebGL) */}
        <div className="absolute bottom-3 right-3 z-10 flex items-center gap-1.5 rounded-lg border border-[#DCE2EC] bg-white px-2 py-1.5 shadow-sm">
          {!controlsCollapsed ? (
            <>
              {spec.orbits.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setPlaying((p) => !p)}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-[#3F4654] transition-colors hover:bg-[#F3F4F6] hover:text-[#111317]"
                >
                  {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  {playing ? 'Pause' : 'Play'}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setShowGrid((g) => !g)}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                  showGrid
                    ? 'bg-[#EEF2FF] text-[#1D4ED8]'
                    : 'text-[#667085] hover:bg-[#F3F4F6] hover:text-[#111317]'
                }`}
              >
                <Grid className="h-3 w-3" />
                Grid
              </button>
              <button
                type="button"
                onClick={() => setShowLabels((l) => !l)}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                  showLabels
                    ? 'bg-[#EEF2FF] text-[#1D4ED8]'
                    : 'text-[#667085] hover:bg-[#F3F4F6] hover:text-[#111317]'
                }`}
              >
                {showLabels ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                Labels
              </button>
              <button
                type="button"
                onClick={() => setResetNonce((n) => n + 1)}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-[#3F4654] transition-colors hover:bg-[#F3F4F6] hover:text-[#111317]"
                title="Reset camera view"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
              <span className="h-3.5 w-px bg-[#E4E7EC]" />
            </>
          ) : null}
          <button
            type="button"
            onClick={() => setControlsCollapsed((c) => !c)}
            className="rounded px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#667085] hover:bg-[#F3F4F6] hover:text-[#111317]"
          >
            {controlsCollapsed ? 'Controls' : 'Hide'}
          </button>
        </div>
      </div>

      {/* Selected node dossier strip */}
      {selectedNode ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E7EC] bg-white px-4 py-2.5 text-xs">
          <div>
            <span className="font-semibold text-[#111317]">{selectedNode.label}</span>
            <span className="ml-2 font-mono text-[11px] text-[#667085] tabular-nums">
              ({selectedNode.position.map((v) => v.toFixed(2)).join(', ')})
            </span>
            {selectedNode.detail ? (
              <p className="mt-0.5 text-[11.5px] text-[#475467]">{selectedNode.detail}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setSelectedNodeId(null)}
            className="text-[11px] font-medium text-[#667085] hover:text-[#111317]"
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  );
};
