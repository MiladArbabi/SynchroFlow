/**
 * MAP-05 Package 5: how work is shown on the floor and on a surface, and how access space is drawn, on both maps.
 * A vivid edge fades inward to an almost clear middle. Only the edge pulses, and only for what waits for somebody or is a problem.
 */
import { memo } from 'react';
import type { AccessLoop, AccessRegion } from '../contracts/access-space.js';

type Point = readonly [number, number];
/** Share of the depth of the edge, and the strength of the colour there. Rings beside each other, never on top of each other. */
const FADE = [[0, 1 / 3, 0.42], [1 / 3, 2 / 3, 0.24], [2 / 3, 1, 0.12]] as const;
const EDGE_DEPTH = 0.28;
export const EDGE_PULSE = 'map-edge-pulse 2.8s ease-in-out infinite';
/** Without the keyframes (reduced motion) nothing moves. */
export const EdgeMotion = () => <style>{'@media (prefers-reduced-motion: no-preference){@keyframes map-edge-pulse{50%{stroke-opacity:.35}}@keyframes map-new-work{50%{stroke-opacity:.2}}}'}</style>;

const path = (loops: ReadonlyArray<readonly Point[]>) => loops.map(loop => `M${loop.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`).join('');

/** A four-cornered surface on the screen, made smaller by the same distance on every side. */
function insetQuad(q: readonly Point[], by: number): Point[] {
  const length = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const u = Math.min(0.5, by / length(q[0], q[1])), v = Math.min(0.5, by / length(q[1], q[2]));
  const at = (s: number, t: number): Point => [0, 1].map(i => (1 - t) * ((1 - s) * q[0][i] + s * q[1][i]) + t * ((1 - s) * q[3][i] + s * q[2][i])) as unknown as Point;
  return [at(u, v), at(1 - u, v), at(1 - u, 1 - v), at(u, 1 - v)];
}
/** The fading edge of a surface with four corners, given as an SVG `points` value. */
export const SurfaceFade = memo(function SurfaceFade({ points, color, strength = 1 }: { points: string; color: string; strength?: number }) {
  const q = points.trim().split(/\s+/).map(p => p.split(',').map(Number) as unknown as Point);
  if (q.length !== 4) return null;
  const reach = Math.min(Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]), Math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1])) * EDGE_DEPTH;
  return <>{FADE.map(([from, to, opacity]) => <path key={from} d={path([insetQuad(q, reach * from), insetQuad(q, reach * to)])} fill={color} fillOpacity={opacity * strength} fillRule="evenodd" style={{ pointerEvents: 'none' }} />)}</>;
});

/** The outline moved inward. Its corners are right angles, so every corner moves along both of its sides. */
function insetLoop(loop: AccessLoop, by: number): AccessLoop {
  return loop.map(([x, y], i) => {
    const [px, py] = loop[(i + loop.length - 1) % loop.length], [qx, qy] = loop[(i + 1) % loop.length];
    const inward = (ax: number, ay: number, bx: number, by_: number): [number, number] => [-Math.sign(by_ - ay), Math.sign(bx - ax)];
    const a = inward(px, py, x, y), b = inward(x, y, qx, qy);
    return [x + (a[0] + b[0]) * by, y + (a[1] + b[1]) * by];
  });
}
const shortestSide = (loops: readonly AccessLoop[]) => Math.min(...loops.flatMap(loop => loop.map(([x, y], i) => { const [p, q] = loop[(i + 1) % loop.length]; return Math.abs(p - x) + Math.abs(q - y); })));

export type AccessLook = { color: string; edge: number; middle: number };
const NEUTRAL: AccessLook = { color: 'var(--ink-3)', edge: 1, middle: 0.05 };

/** One group of access areas in one state. `project` turns metres on the floor into a place on the map. */
export const AccessRegionShape = memo(function AccessRegionShape({ region, look, project, pulses, isNew, line }: {
  /** Pairs of points: the only parts of a neutral outline that are drawn, where no rack or aisle has its own line (P5-13). */
  line?: AccessLoop;
  region: AccessRegion; look?: AccessLook; project: (x: number, y: number) => Point; pulses?: boolean; isNew?: boolean;
}) {
  const { color, edge, middle } = look ?? NEUTRAL;
  const reach = Math.min(0.3, shortestSide(region.loops) * EDGE_DEPTH);
  const at = (inset: number) => region.loops.map(loop => insetLoop(loop, inset).map(([x, y]) => project(x, y)));
  const rings = [0, 1 / 3, 2 / 3, 1].map(share => at(reach * share));
  const outline = path(rings[0]);
  return (
    <g data-access={region.codes.join(' ')} data-work-state={region.state} style={{ pointerEvents: 'none' }}>
      <path data-access-surface="" d={outline} fill={color} fillOpacity={middle} fillRule="evenodd" />
      {look && FADE.map(([from, , opacity], i) => <path key={from} d={path([...rings[i], ...rings[i + 1]])} fill={color} fillOpacity={opacity} fillRule="evenodd" />)}
      {!look && line ? line.length > 0 && <path data-access-line="" fill="none" stroke={color} strokeWidth={edge} strokeOpacity={0.55} strokeDasharray="5 4"
        d={line.map((point, i) => { const [x, y] = project(...point); return `${i % 2 ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; }).join('')} />
        : <path d={outline} data-edge-pulse={pulses && !isNew ? region.codes.join(' ') : undefined} data-work-new={isNew ? '' : undefined} fill="none" stroke={color} strokeWidth={edge}
        strokeOpacity={look ? 1 : 0.55} strokeDasharray={look ? undefined : '5 4'} strokeLinejoin="round"
        style={{ animation: isNew ? 'map-new-work 1.4s ease-in-out 2' : pulses ? EDGE_PULSE : undefined }} />}
    </g>
  );
});
