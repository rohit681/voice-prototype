// Parental gate: a sum a young child cannot answer. It is answered by typing, never by voice,
// so a child repeating what they hear cannot get past it.

const randomFactor = () => 3 + Math.floor(Math.random() * 7); // 3 to 9

export class ParentalGate {
  #dialog;
  #question;
  #answer;

  /** @param {HTMLDialogElement} dialog Contains a form, [data-question], [data-answer] and [data-cancel]. */
  constructor(dialog) {
    this.#dialog = dialog;
    this.#question = dialog.querySelector('[data-question]');
    this.#answer = dialog.querySelector('[data-answer]');
  }

  /** Resolves true when a grown-up answered correctly; false when wrong, cancelled or aborted. */
  ask(signal) {
    if (signal?.aborted) return Promise.resolve(false);
    const a = randomFactor(), b = randomFactor();
    return new Promise(resolve => {
      const listeners = new AbortController();
      const options = { signal: listeners.signal };
      const finish = passed => {
        listeners.abort();
        if (this.#dialog.open) this.#dialog.close();
        resolve(passed);
      };

      this.#dialog.querySelector('form').addEventListener('submit', event => {
        event.preventDefault();
        finish(Number(this.#answer.value.trim()) === a * b);
      }, options);
      this.#dialog.querySelector('[data-cancel]').addEventListener('click', () => finish(false), options);
      this.#dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); }, options); // Esc key
      signal?.addEventListener('abort', () => finish(false), options);

      this.#question.textContent = `What is ${a} × ${b}?`;
      this.#answer.value = '';
      this.#dialog.showModal();
      this.#answer.focus();
    });
  }
}
