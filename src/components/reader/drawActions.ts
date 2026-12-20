"use client";

import type { Highlight } from "@/lib/reader/types";
import type { PageRects } from "./highlights";
import { markColor, type MarkStyle, penMarkColor, type Stroke } from "./Drawing";
import type { SharedList } from "./useSharedList";

interface Change {
  add?: Stroke[];
  remove?: Stroke[];
  addMarks?: Highlight[]; // highlights and underlines
  removeMarks?: Highlight[];
}

const marksOn = (text: PageRects[], look: Pick<Highlight, "color" | "style" | "ink">): Highlight[] =>
  text.map((pr) => ({ id: crypto.randomUUID(), page: pr.page, ...look, text: pr.text, rects: pr.rects, note: "", createdAt: new Date().toISOString() }));

/** What the drawing tools do to a paper, with undo. */
export class DrawActions {
  private undoable: Change[] = [];
  private redoable: Change[] = [];
  private listeners = new Set<() => void>();

  constructor(
    private strokes: SharedList<Stroke>,
    private marks: SharedList<Highlight>,
  ) {}

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  /** Bit 1: something to undo, bit 2: something to redo. */
  possible = () => (this.undoable.length ? 1 : 0) + (this.redoable.length ? 2 : 0);

  private apply({ add = [], remove = [], addMarks = [], removeMarks = [] }: Change): Change {
    if (add.length || remove.length) this.strokes.edit(add, remove);
    if (addMarks.length || removeMarks.length) this.marks.edit(addMarks, removeMarks);
    return { add: remove, remove: add, addMarks: removeMarks, removeMarks: addMarks };
  }
  private tell() {
    for (const f of this.listeners) f();
  }
  private do(change: Change) {
    this.undoable.push(this.apply(change));
    this.redoable = [];
    this.tell();
  }
  undo = () => {
    const c = this.undoable.pop();
    if (c) this.redoable.push(this.apply(c));
    this.tell();
  };
  redo = () => {
    const c = this.redoable.pop();
    if (c) this.undoable.push(this.apply(c));
    this.tell();
  };

  strokesOn = (page: number) => this.strokes.page(page);
  /** Highlights and underlines the eraser can remove: one with a note is only deleted from its own menu. */
  erasable = (page: number) => this.marks.page(page).filter((h) => !h.note);

  /** A pen line; one drawn under words becomes their underline (one undo gives the line back as it was drawn). */
  addStroke = (line: Stroke, under: PageRects[] | null) => {
    if (!under) return this.do({ add: [line] });
    const addMarks = marksOn(under, { color: penMarkColor(line.color), style: "underline", ink: line.color });
    this.undoable.push({ remove: [line] });
    this.marks.edit(addMarks);
    this.undoable.push({ add: [line], removeMarks: addMarks });
    this.redoable = [];
    this.tell();
  };
  /** Text gone over with the marker or the underline tool. */
  markText = (style: MarkStyle, dot: string, text: PageRects[]) => this.do({ addMarks: marksOn(text, { color: markColor(dot), ...(style === "underline" ? { style } : {}) }) });
  erase = (strokeIds: string[], markIds: string[]) =>
    this.do({ remove: this.strokes.get().filter((x) => strokeIds.includes(x.id)), removeMarks: this.marks.get().filter((x) => markIds.includes(x.id)) });
  clearPage = (page: number) => {
    const mine = this.strokes.page(page);
    if (mine.length && confirm(`${page}쪽의 필기 ${mine.length}개를 지울까요? (실행 취소 가능)`)) this.do({ remove: mine });
  };
}
