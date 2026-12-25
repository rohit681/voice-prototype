// Remembers small per-device choices (voice, sounds). Storage can be missing or blocked
// (private mode, cleared data), so every read falls back and every write may silently fail.

const PREFIX = 'learning-buddy:';

export const preferences = {
  get(key, fallback) {
    try {
      const value = localStorage.getItem(PREFIX + key);
      return value === null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  },

  set(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch {
      // Not saved; the choice still applies until the page closes.
    }
  },
};
