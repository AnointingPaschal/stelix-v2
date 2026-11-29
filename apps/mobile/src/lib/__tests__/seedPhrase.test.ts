/** Seed-phrase parsing for the per-word Import Wallet boxes. */
import {
  applyBoxText,
  boxCountFor,
  cleanWord,
  distributePastedWords,
  filledWordCount,
  joinSeedPhrase,
  normalizeWordBoxes,
  parseSeedPhrase,
  SEED_PHRASE_MAX_WORDS,
  SEED_PHRASE_MIN_WORDS,
} from '../seedPhrase';

const TWELVE = ['abandon', 'ability', 'able', 'about', 'above', 'absent', 'absorb', 'abstract', 'absurd', 'abuse', 'access', 'accident'];
const TWENTY_FOUR = [...TWELVE, 'account', 'accuse', 'achieve', 'acid', 'acoustic', 'acquire', 'across', 'act', 'action', 'actor', 'actress', 'actual'];

describe('parseSeedPhrase', () => {
  it('splits on spaces', () => {
    expect(parseSeedPhrase('abandon ability able')).toEqual(['abandon', 'ability', 'able']);
  });

  it('strips commas and full stops', () => {
    expect(parseSeedPhrase('abandon, ability. able,about')).toEqual(['abandon', 'ability', 'able', 'about']);
  });

  it('splits on newlines, tabs and extra spaces', () => {
    expect(parseSeedPhrase('abandon\nability\t able   about\n\nabove')).toEqual([
      'abandon',
      'ability',
      'able',
      'about',
      'above',
    ]);
  });

  it('lowercases words', () => {
    expect(parseSeedPhrase('Abandon ABILITY Able')).toEqual(['abandon', 'ability', 'able']);
  });

  it('returns an empty array for empty or separator-only input', () => {
    expect(parseSeedPhrase('')).toEqual([]);
    expect(parseSeedPhrase(' , . \n\t ')).toEqual([]);
  });
});

describe('cleanWord', () => {
  it('strips non-letters and lowercases', () => {
    expect(cleanWord('Apple,')).toBe('apple');
    expect(cleanWord('WORD.')).toBe('word');
    expect(cleanWord('ab12andon')).toBe('abandon');
    expect(cleanWord('')).toBe('');
  });
});

describe('joinSeedPhrase', () => {
  it('joins words with single spaces and drops empty boxes', () => {
    expect(joinSeedPhrase(['abandon', '', 'ability', '  ', 'able'])).toBe('abandon ability able');
    expect(joinSeedPhrase(TWELVE)).toBe(TWELVE.join(' '));
    expect(joinSeedPhrase([])).toBe('');
  });
});

describe('filledWordCount and boxCountFor', () => {
  it('counts only non-empty boxes', () => {
    expect(filledWordCount(['abandon', '', 'ability'])).toBe(2);
    expect(filledWordCount(Array(12).fill(''))).toBe(0);
  });

  it('stays at 12 boxes while boxes 13–24 are empty', () => {
    expect(boxCountFor(Array(12).fill(''))).toBe(12);
    expect(boxCountFor([...TWELVE, ...Array(12).fill('')])).toBe(12);
  });

  it('grows to 24 boxes when a word lands past box 12', () => {
    const words = [...Array(12).fill(''), 'account'];
    expect(boxCountFor(words)).toBe(24);
    expect(boxCountFor(TWENTY_FOUR)).toBe(24);
  });
});

describe('normalizeWordBoxes', () => {
  it('pads to 12 empty boxes', () => {
    expect(normalizeWordBoxes([])).toEqual(Array(12).fill(''));
    expect(normalizeWordBoxes(['abandon'])).toEqual(['abandon', ...Array(11).fill('')]);
  });

  it('grows to 24 when a word sits past box 12', () => {
    const out = normalizeWordBoxes([...TWELVE, 'account']);
    expect(out).toHaveLength(24);
    expect(out[12]).toBe('account');
  });

  it('shrinks back to 12 when boxes 13–24 are all cleared', () => {
    expect(normalizeWordBoxes([...TWELVE, ...Array(12).fill('')])).toHaveLength(12);
  });

  it('caps at 24 words', () => {
    expect(normalizeWordBoxes([...TWENTY_FOUR, 'extra', 'words'])).toHaveLength(24);
  });
});

describe('distributePastedWords', () => {
  it('distributes a full 12-word paste into box 1', () => {
    const out = distributePastedWords(Array(12).fill(''), 0, TWELVE.join(' '));
    expect(out.slice(0, 12)).toEqual(TWELVE);
    expect(out).toHaveLength(12);
  });

  it('distributes a 24-word paste and grows to 24 boxes', () => {
    const out = distributePastedWords(Array(12).fill(''), 0, TWENTY_FOUR.join(', '));
    expect(out).toEqual(TWENTY_FOUR);
  });

  it('distributes a paste starting mid-grid and grows past 12 when needed', () => {
    const start = [...TWELVE.slice(0, 10), '', ''];
    const out = distributePastedWords(start, 10, 'access accident account accuse');
    expect(out.slice(10, 14)).toEqual(['access', 'accident', 'account', 'accuse']);
    expect(out).toHaveLength(24);
  });

  it('strips punctuation in a paste', () => {
    const out = distributePastedWords(Array(12).fill(''), 0, 'abandon, ability. able\nabout');
    expect(out.slice(0, 4)).toEqual(['abandon', 'ability', 'able', 'about']);
  });

  it('drops words past box 24', () => {
    const out = distributePastedWords(Array(12).fill(''), 22, 'one two three four five');
    expect(out.slice(22)).toEqual(['one', 'two']);
    expect(out).toHaveLength(24);
  });

  it('leaves the grid unchanged for an empty paste', () => {
    const start = ['abandon', ...Array(11).fill('')];
    expect(distributePastedWords(start, 0, ' , . ')).toEqual(start);
  });
});

describe('applyBoxText', () => {
  it('keeps a partial word in its box without moving focus', () => {
    const { words, advanceTo } = applyBoxText(Array(12).fill(''), 0, 'aban');
    expect(words[0]).toBe('aban');
    expect(advanceTo).toBeNull();
  });

  it('advances focus when a word is finished with a space', () => {
    const { words, advanceTo } = applyBoxText(Array(12).fill(''), 0, 'abandon ');
    expect(words[0]).toBe('abandon');
    expect(advanceTo).toBe(1);
  });

  it('advances focus when a word is finished with a comma', () => {
    const { advanceTo } = applyBoxText(Array(12).fill(''), 3, 'about,');
    expect(advanceTo).toBe(4);
  });

  it('distributes a paste and advances past the last pasted word', () => {
    const { words, advanceTo } = applyBoxText(Array(12).fill(''), 0, 'abandon ability able');
    expect(words.slice(0, 3)).toEqual(['abandon', 'ability', 'able']);
    expect(advanceTo).toBe(3);
  });

  it('grows 12 → 24 and advances when the 12th word is finished with a space', () => {
    const start = [...TWELVE.slice(0, 11), ''];
    const { words, advanceTo } = applyBoxText(start, 11, 'accident ');
    expect(words).toHaveLength(24);
    expect(words[11]).toBe('accident');
    expect(advanceTo).toBe(12);
  });

  it('does not grow when the 12th word is still being typed', () => {
    const start = [...TWELVE.slice(0, 11), ''];
    const { words, advanceTo } = applyBoxText(start, 11, 'accident');
    expect(words).toHaveLength(12);
    expect(advanceTo).toBeNull();
  });

  it('shrinks back to 12 when the last word past box 12 is cleared', () => {
    const start = [...TWELVE, 'account', ...Array(11).fill('')];
    const { words } = applyBoxText(start, 12, '');
    expect(words).toHaveLength(12);
    expect(words.slice(0, 12)).toEqual(TWELVE);
  });

  it('stays on the last box when a paste fills every box', () => {
    const { words, advanceTo } = applyBoxText(Array(12).fill(''), 0, TWENTY_FOUR.join(' '));
    expect(words).toEqual(TWENTY_FOUR);
    expect(advanceTo).toBeNull();
  });
});

describe('constants', () => {
  it('uses 12 and 24 word lengths', () => {
    expect(SEED_PHRASE_MIN_WORDS).toBe(12);
    expect(SEED_PHRASE_MAX_WORDS).toBe(24);
  });
});
