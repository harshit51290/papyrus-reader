import { useEffect, useState } from 'react';

/**
 * Returns a copy of `value` that only updates after `delay` ms of quiet.
 *
 * Used for the search box so every keystroke does not hit SQLite; without it a
 * fast typist triggers one FTS query per character.
 */
export function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}
