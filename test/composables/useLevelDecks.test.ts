import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import type { ContentIndex, LevelRef, Word } from '~core/curriculum/types';
import type { Settings } from '~core/db/settings';
import { DEFAULT_SETTINGS } from '~core/db/settings';

const settings = ref<Settings>({ ...DEFAULT_SETTINGS, bundle: 'mainland' });
const level: LevelRef = { level: 1, name: 'HSK 1', file: 'level-1.json', units: [], lessons: [], wordCount: 1 };
const content: ContentIndex = { bundle: 'mainland', version: 'v1', levels: [level] };
const words: Word[] = [{ id: 'hsk1-0001', hanzi: '学习', readings: [{ pinyin: 'xue2 xi2', meanings: ['to study'] }], level: 1, lesson: 'l1' }];
const index = ref<ContentIndex | null>(null);
const loadIndex = vi.fn(async () => {
  index.value = content;
});
const levelWords = vi.fn(async (_bundle: string, _level: number) => words);
const { addLevelWords } = vi.hoisted(() => ({ addLevelWords: vi.fn(async (_input: unknown) => 1) }));

vi.mock('../../app/composables/useSettings', () => ({ useSettings: () => ({ settings }) }));
vi.mock('../../app/composables/useContent', () => ({ useContent: () => ({ index, loadIndex, levelWords }) }));
vi.mock('~core/db/curriculum', () => ({ addLevelWords }));
vi.mock('../../app/composables/useDueCounts', () => ({ refreshDueCounts: vi.fn(async () => {}) }));

import { useLevelDecks } from '../../app/composables/useLevelDecks';

describe('useLevelDecks', () => {
  it('lists the levels of the studied course', async () => {
    const decks = useLevelDecks();
    await decks.load();
    expect(loadIndex).toHaveBeenCalledWith('mainland');
    expect(decks.levels.value).toEqual([level]);
  });

  it('adds every word of a level and says how many were new', async () => {
    const decks = useLevelDecks();
    await decks.load();
    let release!: () => void;
    addLevelWords.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve(1))));

    const added = decks.addAll(1);
    await vi.waitFor(() => expect(decks.adding.value).toBe(1));
    release();

    expect(await added).toBe(1);
    expect(levelWords).toHaveBeenCalledWith('mainland', 1);
    expect(addLevelWords).toHaveBeenCalledWith({ bundle: 'mainland', level, words, now: expect.any(Number) });
    expect(decks.adding.value).toBeNull();
  });

  it('clears the busy state when adding fails', async () => {
    const decks = useLevelDecks();
    await decks.load();
    addLevelWords.mockRejectedValueOnce(new Error('quota'));
    await expect(decks.addAll(1)).rejects.toThrow('quota');
    expect(decks.adding.value).toBeNull();
  });
});

describe('useLevelDecks before a course is chosen', () => {
  it('lists no levels', async () => {
    settings.value = { ...settings.value, bundle: null };
    loadIndex.mockClear();
    const decks = useLevelDecks();
    await decks.load();
    expect(decks.levels.value).toEqual([]);
    expect(loadIndex).not.toHaveBeenCalled();
    settings.value = { ...settings.value, bundle: 'mainland' };
  });
});
