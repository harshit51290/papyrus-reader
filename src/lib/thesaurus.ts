/**
 * Thesaurus mode (feature 446).
 *
 * ## What the audit found
 *
 * The sense rows already carry a newline-separated `synonyms` column
 * (`DictionarySense.synonyms`, feature 373's `parseRelationList`), so a
 * thesaurus surface can be honest with zero new data: every chip is a
 * synonym the pack actually printed for the looked-up word. There is no
 * graph beyond one hop - a transitive "synonyms of synonyms" would need an
 * index this IPC surface does not expose - so this is a one-level chip list,
 * not a graph, and the UI labels it as such.
 *
 * Pure module: no React, no Tauri.
 */

import { parseRelationList } from '@/lib/dictionary';
import type { Definition } from '@/lib/dictionary';

/**
 * The distinct synonym terms across a lookup's senses (feature 446).
 *
 * Order is first-seen, matching the pack's own order per sense; the queried
 * word itself and any duplicate (case-insensitive) are dropped, because a
 * chip that looks up the word already on the screen is a dead button.
 */
export function synonymTerms(definitions: readonly Definition[], query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  const queryKey = query.trim().toLowerCase();
  for (const definition of definitions) {
    for (const sense of definition.senses) {
      for (const term of parseRelationList(sense.synonyms)) {
        const key = term.toLowerCase();
        if (key === '' || key === queryKey || seen.has(key)) continue;
        seen.add(key);
        terms.push(term);
      }
    }
  }
  return terms;
}
