import { useEffect, useState } from 'react';

// A map or graph over the whole window (handover priorities 5-1, 5-2): the rail, the crew column and the page's own head step
// aside; the top bar stays (everything can still be held). fill-window.css does the rest.

export function useFillWindow(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    document.documentElement.dataset['fill'] = 'true';
    return () => {
      delete document.documentElement.dataset['fill'];
    };
  }, [on]);
  return [on, setOn];
}
