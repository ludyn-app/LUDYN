import { useEffect, useRef } from 'react';

/**
 * The wheel over a map turns the map and not the page under it. React listens for the wheel passively, which cannot
 * hold the page, so this listens itself.
 */
export function useWheel(element: HTMLElement | null, turn: (event: WheelEvent) => void): void {
  const now = useRef(turn);
  now.current = turn;
  useEffect(() => {
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      now.current(event);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [element]);
}

/** A flat map zoomed by one step, keeping what is under the pointer where it is. At its limit nothing moves. */
export function zoomed(view: { x: number; y: number; zoom: number }, event: WheelEvent, element: HTMLElement, least: number, most: number): { x: number; y: number; zoom: number } {
  const zoom = Math.min(most, Math.max(least, view.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
  const factor = zoom / view.zoom;
  const box = element.getBoundingClientRect();
  const px = event.clientX - box.left - box.width / 2;
  const py = event.clientY - box.top - box.height / 2;
  return { zoom, x: px + (view.x - px) * factor, y: py + (view.y - py) * factor };
}
