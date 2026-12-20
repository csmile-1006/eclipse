"use client";

type Point = readonly [number, number];

/** Width of a pen line at a given pressure (0–1), as a factor; ordinary writing is about 1. */
export const widthAt = (p: number) => 0.45 + 1.1 * Math.sqrt(Math.max(0, Math.min(1, p)));

/** Halves of consecutive directions pointing apart more than this start a new piece, so sharp turns stay filled. */
const SHARP = 0.1;

/**
 * Outline of a pen line whose width follows the pressure, as an SVG path to fill.
 * `points` in drawing units, `width` the line's width at ordinary pressure.
 */
export function inkPath(points: Point[], pressure: number[], width: number): string {
  // Repeated points have no direction.
  const at: { x: number; y: number; r: number }[] = [];
  points.forEach(([x, y], i) => {
    const last = at[at.length - 1];
    const around = [pressure[i - 1], pressure[i], pressure[i + 1]].filter((v): v is number => v !== undefined);
    const r = (width / 2) * widthAt(around.reduce((a, b) => a + b, 0) / Math.max(1, around.length));
    if (last && Math.hypot(x - last.x, y - last.y) < 0.05) last.r = Math.max(last.r, r);
    else at.push({ x, y, r });
  });
  const f = (n: number) => n.toFixed(2);
  if (at.length === 0) return "";
  if (at.length === 1) {
    const { x, y, r } = at[0];
    return `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 1 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 1 ${f(-2 * r)} 0Z`;
  }
  const direction = (i: number) => {
    const d = Math.hypot(at[i + 1].x - at[i].x, at[i + 1].y - at[i].y);
    return [(at[i + 1].x - at[i].x) / d, (at[i + 1].y - at[i].y) / d] as const;
  };
  let out = "";
  let from = 0;
  for (let i = 1; i < at.length; i++) {
    const end = i === at.length - 1;
    const [ax, ay] = direction(i - 1);
    const turn = end ? null : direction(i);
    if (!end && ax * turn![0] + ay * turn![1] > SHARP) continue;
    out += piece(at.slice(from, i + 1));
    from = i;
  }
  return out;

  function piece(p: typeof at): string {
    const left: Point[] = [];
    const right: Point[] = [];
    p.forEach((q, i) => {
      const a = p[Math.max(0, i - 1)];
      const b = p[Math.min(p.length - 1, i + 1)];
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nx = -(b.y - a.y) / d;
      const ny = (b.x - a.x) / d;
      left.push([q.x + nx * q.r, q.y + ny * q.r]);
      right.push([q.x - nx * q.r, q.y - ny * q.r]);
    });
    const smooth = (side: Point[]) => {
      let d = "";
      for (let i = 1; i < side.length - 1; i++) d += `Q${f(side[i][0])} ${f(side[i][1])} ${f((side[i][0] + side[i + 1][0]) / 2)} ${f((side[i][1] + side[i + 1][1]) / 2)}`;
      const last = side[side.length - 1];
      return `${d}L${f(last[0])} ${f(last[1])}`;
    };
    right.reverse();
    const first = p[0].r;
    const last = p[p.length - 1].r;
    // Along one side, round the end, back along the other, round the start.
    return `M${f(left[0][0])} ${f(left[0][1])}${smooth(left)}A${f(last)} ${f(last)} 0 0 0 ${f(right[0][0])} ${f(right[0][1])}${smooth(right)}A${f(first)} ${f(first)} 0 0 0 ${f(left[0][0])} ${f(left[0][1])}Z`;
  }
}
