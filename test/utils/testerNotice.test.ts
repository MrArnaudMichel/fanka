import { describe, expect, it } from 'vitest';
import { testerNotice } from '~/utils/testerNotice';

const status = { tester: true, imported: true, decks: 3, cards: 120, bundles: ['mainland' as const] };

describe('testerNotice', () => {
  it('says nothing to a learner who is not a tester', () => {
    expect(testerNotice({ ...status, tester: false }, 'mainland')).toBeNull();
    expect(testerNotice(null, 'mainland')).toBeNull();
  });

  it('counts what was imported', () => {
    expect(testerNotice(status, 'mainland')).toBe(
      "You're a tester, so Arnaud's decks are already in your account: 3 decks, 120 cards, all new. Your reviews start from zero.",
    );
  });

  it('uses the singular for one deck or one card', () => {
    expect(testerNotice({ ...status, decks: 1, cards: 1 }, 'mainland')).toContain('1 deck, 1 card, all new');
  });

  it('keeps it short when the decks came in on an earlier sign-in', () => {
    expect(testerNotice({ ...status, imported: false, decks: 0, cards: 0, bundles: [] }, 'mainland')).toBe(
      "You're a tester, so Arnaud's decks are already in your account.",
    );
  });

  it('points to the other course when the decks are not in the chosen one', () => {
    expect(testerNotice({ ...status, bundles: ['taiwan'] }, 'mainland')).toMatch(
      / They're in the Taiwanese Mandarin course; switch in Settings › Study\.$/,
    );
  });
});
