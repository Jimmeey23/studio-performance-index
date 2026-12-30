/** Layout helpers that keep dashboard rows full: no half-width element is ever left alone in a row. */

/** Orders elements for a two-column grid. A half-width element is paired with the next half-width one
 *  (moved up past full-width elements if needed); one with no partner left is widened to the full row. */
export function packRows<T>(items: T[], isFull: (x: T) => boolean): { item: T; full: boolean }[] {
  const rest = [...items]; const out: { item: T; full: boolean }[] = [];
  while (rest.length) {
    const item = rest.shift()!;
    if (isFull(item)) { out.push({ item, full: true }); continue; }
    const j = rest.findIndex((x) => !isFull(x));
    if (j < 0) { out.push({ item, full: true }); continue; }
    out.push({ item, full: false }, { item: rest.splice(j, 1)[0], full: false });
  }
  return out;
}

/** No tab shows more metric cards than this; anything beyond it is listed underneath instead. */
export const MAX_CARDS = 8;

/** Column spans on a 60-track grid for n metric cards: rows of at most `max` (up to 6), as even as possible, always full. */
export function cardSpans(n: number, max = 4): number[] {
  const rows = Math.ceil(n / max); const out: number[] = [];
  for (let r = 0; r < rows; r++) {
    const size = Math.floor(n / rows) + (r < n % rows ? 1 : 0);
    for (let i = 0; i < size; i++) out.push(60 / size);
  }
  return out;
}
