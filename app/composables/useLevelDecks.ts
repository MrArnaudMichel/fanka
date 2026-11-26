import type { LevelRef } from '~core/curriculum/types';
import { addLevelWords } from '~core/db/curriculum';
import { useContent } from '~/composables/useContent';
import { refreshDueCounts } from '~/composables/useDueCounts';
import { useSettings } from '~/composables/useSettings';

/**
 * The studied course's levels, each of which can be added to its curriculum
 * deck whole, for a learner who wants a level in Review now rather than
 * lesson by lesson.
 */
export function useLevelDecks() {
  const { settings } = useSettings();
  const content = useContent();
  const levels = ref<LevelRef[]>([]);
  /** The level being added, if any. */
  const adding = ref<number | null>(null);

  /** No course chosen yet (before the onboarding) means no levels. */
  async function load(): Promise<void> {
    const bundle = settings.value.bundle;
    if (!bundle) {
      levels.value = [];
      return;
    }
    await content.loadIndex(bundle);
    levels.value = content.index.value?.levels ?? [];
  }

  /** Adds every word of `level` to its deck; resolves to how many cards were written. Throws on failure. */
  async function addAll(level: number): Promise<number> {
    const bundle = settings.value.bundle;
    const levelRef = levels.value.find((l) => l.level === level);
    if (!bundle || !levelRef) throw new Error(`${bundle} has no level ${level}`);
    adding.value = level;
    try {
      const words = await content.levelWords(bundle, level);
      const added = await addLevelWords({ bundle, level: levelRef, words, now: Date.now() });
      if (added > 0) void refreshDueCounts();
      return added;
    } finally {
      adding.value = null;
    }
  }

  return { levels, adding, load, addAll };
}
