import { useEffect, useRef } from 'react';
import { motionOff } from './motion.ts';

// The night sky the two lesson maps are drawn on ("like the knowledge graph"): the same petrol-to-ink ground with an
// amber nebula, stars that lie deeper than the marks, marks that glow, lines that curve and fade from one end's colour
// to the other's, names that keep out of each other's way. Flat, with the canvas 2D API.

export interface Point {
  x: number;
  y: number;
}

/** A token colour (#rrggbb) at an opacity, as #rrggbbaa. */
export const see = (colour: string, alpha: number) => colour.slice(0, 7) + Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, '0');

/** A token's colour as it is now; read once per look (the sky's own tokens are the same in both). */
export function tokenReader(): (token: string) => string {
  const css = getComputedStyle(document.documentElement);
  const read = new Map<string, string>();
  return (token) => {
    let colour = read.get(token);
    if (colour === undefined) {
      colour = css.getPropertyValue(token).trim();
      read.set(token, colour);
    }
    return colour;
  };
}

const STARS = 260;
const STAR_LIST = Array.from({ length: STARS }, (_, index) => {
  const at = (salt: number) => {
    const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  // The deeper, the smaller and the slower when the map is moved.
  const near = at(3);
  return { x: at(1), y: at(2), deep: 0.04 + near * 0.16, size: index % 11 === 0 ? 2.4 : index % 4 === 0 ? 1.6 : 1, phase: at(4) * Math.PI * 2, beat: 0.4 + at(5) * 1.1 };
});

const skies = new Map<string, HTMLCanvasElement>();
function ground(width: number, height: number, top: string, deep: string, star: string): HTMLCanvasElement {
  const key = [width, height, top, deep, star].join();
  const kept = skies.get(key);
  if (kept) return kept;
  const image = document.createElement('canvas');
  image.width = width;
  image.height = height;
  const g = image.getContext('2d')!;
  const fall = g.createLinearGradient(0, 0, 0, height);
  fall.addColorStop(0, top);
  fall.addColorStop(1, deep);
  g.fillStyle = fall;
  g.fillRect(0, 0, width, height);
  for (const [x, y, r, a] of [[0.3, 0.4, 0.45, 0.15], [0.72, 0.62, 0.38, 0.11], [0.55, 0.26, 0.25, 0.07]] as const) {
    const cloud = g.createRadialGradient(width * x, height * y, 0, width * x, height * y, Math.max(width, height) * r);
    cloud.addColorStop(0, see(star, a));
    cloud.addColorStop(0.55, see(star, a / 4));
    cloud.addColorStop(1, see(star, 0));
    g.fillStyle = cloud;
    g.fillRect(0, 0, width, height);
  }
  if (skies.size > 5) skies.clear();
  skies.set(key, image);
  return image;
}

/** The ground and its stars. `pan` is how far the map has been moved, in pixels. */
export function paintSky(g: CanvasRenderingContext2D, width: number, height: number, token: (name: string) => string, pan: Point, time: number): void {
  const star = token('--graph-star');
  g.drawImage(ground(width, height, token('--graph-sky'), token('--graph-sky-deep'), star), 0, 0, width, height);
  g.fillStyle = star;
  for (const one of STAR_LIST) {
    const x = (((one.x * width + pan.x * one.deep) % width) + width) % width;
    const y = (((one.y * height + pan.y * one.deep) % height) + height) % height;
    g.globalAlpha = 0.2 + one.deep * 2 + 0.16 * Math.sin(time * one.beat + one.phase);
    g.fillRect(x, y, one.size, one.size);
  }
  g.globalAlpha = 1;
}

const glows = new Map<string, HTMLCanvasElement>();
/** A soft light of one colour; lights add up where they lie over one another. */
export function glow(g: CanvasRenderingContext2D, colour: string, x: number, y: number, radius: number, alpha: number): void {
  let image = glows.get(colour);
  if (!image) {
    image = document.createElement('canvas');
    image.width = image.height = 128;
    const own = image.getContext('2d')!;
    const light = own.createRadialGradient(64, 64, 0, 64, 64, 64);
    light.addColorStop(0, see(colour, 1));
    light.addColorStop(0.35, see(colour, 0.42));
    light.addColorStop(1, see(colour, 0));
    own.fillStyle = light;
    own.fillRect(0, 0, 128, 128);
    glows.set(colour, image);
  }
  g.globalCompositeOperation = 'lighter';
  g.globalAlpha = alpha;
  g.drawImage(image, x - radius, y - radius, radius * 2, radius * 2);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
}

/** A lesson's mark: a circle, a triangle for a new one, a square for one in dispute. */
export function mark(g: CanvasRenderingContext2D, trust: string, x: number, y: number, size: number): void {
  g.beginPath();
  if (trust === 'new') {
    g.moveTo(x, y - size * 1.2);
    g.lineTo(x + size * 1.12, y + size * 0.85);
    g.lineTo(x - size * 1.12, y + size * 0.85);
    g.closePath();
  } else if (trust === 'disputed') g.rect(x - size * 0.9, y - size * 0.9, size * 1.8, size * 1.8);
  else g.arc(x, y, size, 0, Math.PI * 2);
}

/** A lit mark: its light, itself, and a pale heart. */
export function lamp(g: CanvasRenderingContext2D, trust: string, at: Point, size: number, colour: string, bright: number, heart: string): void {
  glow(g, colour, at.x, at.y, size * 4.4, 0.6 * bright);
  g.fillStyle = see(colour, 0.3 + 0.7 * bright);
  mark(g, trust, at.x, at.y, size);
  g.fill();
  if (size >= 4) {
    g.fillStyle = see(heart, 0.85 * bright);
    g.beginPath();
    g.arc(at.x - size * 0.22, at.y - size * 0.2, size * 0.28, 0, Math.PI * 2);
    g.fill();
  }
}

/** The middle of a curved line between two points. */
const bow = (a: Point, b: Point, bend: number): Point => ({ x: (a.x + b.x) / 2 - (b.y - a.y) * bend, y: (a.y + b.y) / 2 + (b.x - a.x) * bend });

/** A curved line, from one end's colour to the other's. */
export function thread(g: CanvasRenderingContext2D, a: Point, b: Point, from: string, to: string, alpha: number, width: number, bend = 0.16): void {
  const middle = bow(a, b, bend);
  if (from === to) g.strokeStyle = see(from, alpha);
  else {
    const fade = g.createLinearGradient(a.x, a.y, b.x, b.y);
    fade.addColorStop(0, see(from, alpha));
    fade.addColorStop(1, see(to, alpha));
    g.strokeStyle = fade;
  }
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(a.x, a.y);
  g.quadraticCurveTo(middle.x, middle.y, b.x, b.y);
  g.stroke();
}

/** Where a light is that goes along such a line; `part` from 0 to 1. */
export function along(a: Point, b: Point, part: number, bend = 0.16): Point {
  const middle = bow(a, b, bend);
  const rest = 1 - part;
  return { x: rest * rest * a.x + 2 * rest * part * middle.x + part * part * b.x, y: rest * rest * a.y + 2 * rest * part * middle.y + part * part * b.y };
}

/** Words that keep out of each other's way: the first come, first placed. */
export class Names {
  private placed: Array<{ x: number; y: number; w: number; h: number }> = [];
  private g: CanvasRenderingContext2D;
  private ink: string;
  private width: number;
  constructor(g: CanvasRenderingContext2D, ink: string, width: number) {
    this.g = g;
    this.ink = ink;
    this.width = width;
  }
  /** Keep names off this place too. */
  hold(x: number, y: number, w: number, h: number): void {
    this.placed.push({ x, y, w, h });
  }
  /** Puts the words down with their left end (or middle) at x; says whether there was room. */
  put(text: string, x: number, y: number, colour: string, alpha: number, how: { size: number; bold?: boolean; middle?: boolean; must?: boolean }): boolean {
    const { g } = this;
    g.font = `${how.bold ? 800 : 500} ${how.size}px "LUDYN UI", system-ui, sans-serif`;
    const w = g.measureText(text).width;
    let left = how.middle ? x - w / 2 : x;
    // At the right edge the name goes to the other side of its mark.
    if (!how.middle && left + w > this.width - 6) left = x - w - 22;
    const box = { x: left, y: y - how.size, w, h: how.size + 5 };
    if (!how.must && this.placed.some((one) => box.x < one.x + one.w + 5 && one.x < box.x + box.w + 5 && box.y < one.y + one.h && one.y < box.y + box.h)) return false;
    this.placed.push(box);
    g.lineJoin = 'round';
    g.lineWidth = 4;
    g.strokeStyle = see(this.ink, 0.72 * alpha);
    g.strokeText(text, left, y);
    g.fillStyle = see(colour, alpha);
    g.fillText(text, left, y);
    return true;
  }
}

const GAP_MS = 1000 / 30;
/**
 * Draws the sky again and again while the map is on screen, at most thirty times a second; with motion off only when something
 * has changed (every render of the component counts as a change).
 */
export function useSky(canvas: HTMLCanvasElement | null, paint: (g: CanvasRenderingContext2D, width: number, height: number, time: number) => void): void {
  const now = useRef(paint);
  now.current = paint;
  const changed = useRef(true);
  useEffect(() => {
    changed.current = true;
  });
  useEffect(() => {
    if (!canvas) return;
    const g = canvas.getContext('2d');
    if (!g) return;
    let frame = 0;
    let last = 0;
    const draw = (at: number) => {
      frame = requestAnimationFrame(draw);
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) return;
      const ratio = window.devicePixelRatio || 1;
      const sized = canvas.width === Math.round(width * ratio) && canvas.height === Math.round(height * ratio);
      if (sized && !changed.current && (motionOff() || at - last < GAP_MS - 4)) return;
      if (!sized) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      changed.current = false;
      last = at;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      now.current(g, width, height, motionOff() ? 0 : at / 1000);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [canvas]);
}

interface View extends Point {
  zoom: number;
}
/** Moves the view there in a third of a second (at once with motion off). Another call, or `stop`, ends the one before. */
export function useFlight(set: (view: View) => void): { to(from: View, goal: View): void; stop(): void } {
  const frame = useRef(0);
  const stop = () => cancelAnimationFrame(frame.current);
  useEffect(() => stop, []);
  return {
    stop,
    to(from, goal) {
      stop();
      if (motionOff()) return set(goal);
      const began = performance.now();
      const step = (at: number) => {
        const part = Math.min(1, (at - began) / 340);
        const ease = 1 - (1 - part) ** 3;
        set({ x: from.x + (goal.x - from.x) * ease, y: from.y + (goal.y - from.y) * ease, zoom: from.zoom + (goal.zoom - from.zoom) * ease });
        if (part < 1) frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
  };
}
