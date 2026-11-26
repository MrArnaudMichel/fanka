import type { DeepReadonly } from 'vue';
import type { Bundle } from '~core/chinese/script';
import type { TesterStatus } from '~/composables/useAuth';
import { plural } from '~/utils/format';

const COURSE: Record<Bundle, string> = { mainland: 'Mainland Chinese', taiwan: 'Taiwanese Mandarin' };

/**
 * What the onboarding tells a closed-test tester once they are signed in:
 * their decks were copied in for them, without anyone's history. Null for
 * everyone else.
 */
export function testerNotice(status: DeepReadonly<TesterStatus> | null, chosen: Bundle | null): string | null {
  if (!status?.tester) return null;
  let line = "You're a tester, so Arnaud's decks are already in your account";
  line += status.imported
    ? `: ${plural(status.decks, 'deck')}, ${plural(status.cards, 'card')}, all new. Your reviews start from zero.`
    : '.';
  const elsewhere = status.bundles.find((b) => b !== chosen);
  if (chosen && status.bundles.length > 0 && !status.bundles.includes(chosen) && elsewhere) {
    line += ` They're in the ${COURSE[elsewhere]} course; switch in Settings › Study.`;
  }
  return line;
}
