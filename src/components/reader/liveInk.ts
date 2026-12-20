"use client";

/**
 * The line being drawn, on a canvas of its own above the pages. Only the newest bit is added on each pen movement,
 * and nothing of the page itself is touched, so the line keeps up with the pen however much is written already.
 */
export class LiveInk {
  private g: CanvasRenderingContext2D;
  private left = 0;
  private top = 0;
  private wiping: number | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    this.g = canvas.getContext("2d")!;
  }

  /** Before each line: the canvas covers the area its parent does. Positions below are on the screen. */
  begin() {
    if (this.wiping !== null) {
      cancelAnimationFrame(this.wiping);
      this.wiping = null;
    }
    const r = this.canvas.parentElement!.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const [w, h] = [Math.round(r.width * dpr), Math.round(r.height * dpr)];
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    } else this.wipe();
    this.left = r.left;
    this.top = r.top;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.g.lineCap = "round";
    this.g.lineJoin = "round";
  }

  wipe() {
    this.g.save();
    this.g.setTransform(1, 0, 0, 1, 0, 0);
    this.g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.g.restore();
  }
  /** Once the finished line is on the page itself, which is when the next frame is drawn. */
  wipeSoon() {
    this.wiping ??= requestAnimationFrame(() => {
      this.wiping = null;
      this.wipe();
    });
  }

  /** Continues a pen line with its newest point; `points` ends with it. */
  extend(points: { x: number; y: number }[], color: string, width: number) {
    const { g, left, top } = this;
    const n = points.length;
    const c = points[n - 1];
    const b = points[n - 2] ?? c;
    const a = points[n - 3] ?? b;
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    // Smooth through the middles of the last two pieces, then straight on to where the pen is now.
    g.moveTo((a.x + b.x) / 2 - left, (a.y + b.y) / 2 - top);
    g.quadraticCurveTo(b.x - left, b.y - top, (b.x + c.x) / 2 - left, (b.y + c.y) / 2 - top);
    g.lineTo(c.x - left, c.y - top);
    g.stroke();
  }

  /** A whole see-through or straight line, drawn anew (parts laid over each other would get darker). */
  line(points: { x: number; y: number }[], color: string, width: number, opacity: number) {
    const { g, left, top } = this;
    this.wipe();
    g.globalAlpha = opacity;
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    points.forEach((p, i) => (i ? g.lineTo(p.x - left, p.y - top) : g.moveTo(p.x - left, p.y - top)));
    g.stroke();
    g.globalAlpha = 1;
  }

  /** Marked words. */
  boxes(boxes: { x: number; y: number; w: number; h: number }[], color: string, opacity: number) {
    const { g, left, top } = this;
    this.wipe();
    g.globalAlpha = opacity;
    g.fillStyle = color;
    g.beginPath(); // one shape, so that overlapping boxes don't get darker
    for (const r of boxes) g.rect(r.x - left, r.y - top, r.w, r.h);
    g.fill();
    g.globalAlpha = 1;
  }
}
