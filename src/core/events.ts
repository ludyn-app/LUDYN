import type { EventMessage } from '../shared/api-types.ts';

export type EventListener = (event: EventMessage) => void;

/** In-process fan-out. The WebSocket channel subscribes here; resources publish here. */
export class EventHub {
  #listeners = new Set<EventListener>();

  subscribe(listener: EventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** `id` is the ID of the resource the event is about. */
  publish(topic: string, id: string, data: unknown): void {
    const event: EventMessage = { topic, id, data, at: new Date().toISOString() };
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error('[core] event listener failed', error);
      }
    }
  }
}
