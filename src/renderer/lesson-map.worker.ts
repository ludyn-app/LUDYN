import { layout, type LayoutInput } from '../shared/lesson-map-layout.ts';

// The lesson map's layout, off the main thread.
self.onmessage = (event: MessageEvent<LayoutInput>) => {
  const started = performance.now();
  const places = layout(event.data);
  self.postMessage({ places, ms: performance.now() - started });
};
