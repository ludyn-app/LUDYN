import { motionOff } from './motion.ts';

// The small burst when a box is ticked (feel.css). Only a press starts it, so a page that opens with boxes already ticked
// stays still. One listener for every check box of the window.

const BURST_MS = 620;

export function watchTicks(): void {
  document.addEventListener('change', (event) => {
    const box = event.target;
    if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox' || motionOff()) return;
    delete box.dataset['tick'];
    void box.offsetWidth; // so that a quick second press starts it again
    box.dataset['tick'] = box.checked ? 'on' : 'off';
    window.setTimeout(() => delete box.dataset['tick'], BURST_MS);
  });
}
