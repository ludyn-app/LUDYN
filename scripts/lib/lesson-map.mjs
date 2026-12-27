// Where a lesson is drawn on the lesson map, on the screen (src/renderer/LessonMapPanel.tsx placeOf): the kept places are
// drawn with the islands farther apart to the sides (data-wide) and what is on them larger (data-spread).
export async function lessonOnScreen(page, map, lessonId) {
  await mapStill(page, 'lesson-map-canvas');
  const lesson = map.lessons.find((one) => one.id === lessonId);
  const house = map.places.houses[lessonId];
  const island = map.places.islands[lesson.topicId ?? ''];
  const view = await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="lesson-map-canvas"]');
    const box = canvas.getBoundingClientRect();
    const of = (name) => Number(canvas.dataset[name]);
    return { x: box.left + box.width / 2 + of('panX'), y: box.top + box.height / 2 + of('panY'), zoom: of('zoom'), spread: of('spread'), wide: of('wide') };
  });
  const at = island ? { x: island.x * view.wide + (house.x - island.x) * view.spread, y: island.y + (house.y - island.y) * view.spread } : house;
  return { x: view.x + at.x * view.zoom, y: view.y + at.y * view.zoom };
}

/** A map flies to what was chosen or fitted (lesson-sky.ts useFlight): waits until its picture stays where it is. */
export async function mapStill(page, testId) {
  const place = () => page.locator(`[data-testid="${testId}"]`).evaluate((canvas) => JSON.stringify([{ ...canvas.dataset }, canvas.clientWidth, canvas.clientHeight]));
  let before = await place();
  for (const until = Date.now() + 5000; ; ) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const now = await place();
    if (now === before) return;
    if (Date.now() > until) throw new Error(`The map ${testId} does not come to rest: ${now}`);
    before = now;
  }
}
