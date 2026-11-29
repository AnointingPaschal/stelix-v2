/** Pure seed-phrase parsing / normalisation for the Import Wallet screen.
 *
 *  No React Native imports — unit-tested with jest. The screen keeps one
 *  input box per word and calls these helpers for every keystroke and
 *  paste; on submit it joins the boxes with single spaces and hands the
 *  resulting phrase string to the existing import flow unchanged.
 *
 *  Never log words: none of these functions log anything, and callers
 *  must not log their inputs or outputs either. */

export const SEED_PHRASE_MIN_WORDS = 12;
export const SEED_PHRASE_MAX_WORDS = 24;

/** Strip everything that is not a letter and lowercase the result, so
 *  "Apple," "word." and "WORD" all become clean BIP39 words. */
export function cleanWord(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z]/g, '');
}

/** Split pasted or typed text into clean words. Commas, full stops,
 *  extra spaces, newlines and tabs are all treated as separators, so
 *  "word, word. word" and "word\nword\tword" both parse cleanly. */
export function parseSeedPhrase(raw: string): string[] {
  return raw.toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

/** Join the per-word boxes into the single phrase string the import
 *  flow expects. Empty boxes are dropped, so a gap in the middle never
 *  produces a double space. */
export function joinSeedPhrase(words: readonly string[]): string {
  return words.map(cleanWord).filter(Boolean).join(' ');
}

/** How many of the boxes currently hold a word. */
export function filledWordCount(words: readonly string[]): number {
  return words.filter((w) => cleanWord(w).length > 0).length;
}

/** How many word boxes the screen shows: 12 until a word lands past
 *  box 12, then 24. Shrinks back to 12 when boxes 13–24 are all empty. */
export function boxCountFor(words: readonly string[]): 12 | 24 {
  return words.slice(SEED_PHRASE_MIN_WORDS).some((w) => cleanWord(w).length > 0) ? 24 : 12;
}

/** Resize the words array to the box count implied by its contents
 *  (12 or 24), cleaning every word on the way. */
export function normalizeWordBoxes(words: readonly string[]): string[] {
  const count = boxCountFor(words);
  const out = words.slice(0, SEED_PHRASE_MAX_WORDS).map(cleanWord);
  while (out.length < count) out.push('');
  return out.slice(0, count);
}

/** Distribute pasted words across the boxes starting at `startIndex`,
 *  growing 12 → 24 boxes when the paste runs past box 12. Words past
 *  box 24 are dropped — a phrase is never longer than 24 words. */
export function distributePastedWords(
  words: readonly string[],
  startIndex: number,
  rawText: string,
): string[] {
  const pasted = parseSeedPhrase(rawText);
  if (pasted.length === 0) return normalizeWordBoxes(words);
  const out = [...words];
  while (out.length < SEED_PHRASE_MAX_WORDS) out.push('');
  pasted.forEach((word, i) => {
    const at = startIndex + i;
    if (at < SEED_PHRASE_MAX_WORDS) out[at] = word;
  });
  return normalizeWordBoxes(out);
}

export interface BoxTextResult {
  /** The new words array (12 or 24 boxes). */
  words: string[];
  /** Box to move focus to, or null to keep focus where it is. */
  advanceTo: number | null;
}

/** Apply what the user typed or pasted into one box.
 *  - A partial word being typed stays in its box; focus does not move.
 *  - A word finished with a separator (space, comma, …) moves focus to
 *    the next box. Finishing the 12th word that way grows the grid to
 *    24 boxes — a 13th word is clearly coming.
 *  - Several words at once (a paste) are distributed across the boxes
 *    from this box on, and focus moves to the box after the last one. */
export function applyBoxText(words: readonly string[], index: number, rawText: string): BoxTextResult {
  const parsed = parseSeedPhrase(rawText);
  const hasSeparator = /[^a-zA-Z]/.test(rawText);
  if (parsed.length > 1) {
    const next = distributePastedWords(words, index, rawText);
    const last = Math.min(index + parsed.length - 1, SEED_PHRASE_MAX_WORDS - 1);
    return { words: next, advanceTo: last + 1 < next.length ? last + 1 : null };
  }
  const base = [...words];
  while (base.length <= index) base.push('');
  base[index] = parsed[0] ?? '';
  let next = normalizeWordBoxes(base);
  if (parsed.length === 1 && hasSeparator) {
    if (index + 1 < next.length) return { words: next, advanceTo: index + 1 };
    if (next.length === SEED_PHRASE_MIN_WORDS) {
      // 12th word finished with a separator: a 13th word is coming.
      next = [...next, ...Array<string>(SEED_PHRASE_MAX_WORDS - SEED_PHRASE_MIN_WORDS).fill('')];
      return { words: next, advanceTo: index + 1 };
    }
  }
  return { words: next, advanceTo: null };
}
