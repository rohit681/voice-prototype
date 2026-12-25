// The one Web Audio context for playback (replies and sound effects). Created on first use, because
// browsers only start audio after a user gesture.

let context = null;

/** @returns {Promise<AudioContext|null>} null when audio cannot start (no Web Audio, or not allowed yet). */
export async function audioOutput() {
  if (typeof AudioContext !== 'function') return null;
  context ??= new AudioContext();
  if (context.state === 'suspended') await context.resume().catch(() => {});
  return context.state === 'running' ? context : null;
}
