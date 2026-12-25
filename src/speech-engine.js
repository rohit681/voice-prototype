// Page-side client for speech-worker.js. Events: "progress", "speech", "heard", "fatal" (CustomEvent detail).

export class SpeechEngine extends EventTarget {
  #worker;
  #loading = null;
  #loadWaiter = null;
  #pendingFiles = new Map();
  #nextFileId = 0;
  #epoch = 0;       // results from before the latest reset() are dropped
  #failure = null;

  constructor(workerUrl) {
    super();
    this.#worker = new Worker(workerUrl);
    this.#worker.addEventListener('message', this.#onMessage);
    this.#worker.addEventListener('error', this.#onWorkerError);
    this.#worker.addEventListener('messageerror', this.#onWorkerError);
  }

  /** Downloads and starts the models once. Resolves { ms }. */
  load() {
    this.#loading ??= new Promise((resolve, reject) => {
      if (this.#failure) return reject(this.#failure);
      this.#loadWaiter = { resolve, reject };
      this.#post({ type: 'load' });
    });
    return this.#loading;
  }

  /** Transfers the samples to the worker: the caller must not use them afterwards. */
  push(samples) {
    this.#post({ type: 'audio', samples }, [samples.buffer]);
  }

  /** Forgets audio heard so far and ignores results already on their way. */
  reset() {
    this.#epoch += 1;
    this.#post({ type: 'reset', epoch: this.#epoch });
  }

  /** @returns {Promise<{text: string, ms: number, seconds: number}>} */
  transcribe(samples) {
    if (this.#failure) return Promise.reject(this.#failure);
    const id = this.#nextFileId++;
    return new Promise((resolve, reject) => {
      this.#pendingFiles.set(id, { resolve, reject });
      this.#post({ type: 'file', id, samples }, [samples.buffer]);
    });
  }

  dispose() {
    this.#post({ type: 'dispose' });
    this.#fail(new DOMException('The speech engine was closed', 'AbortError'), { notify: false });
    this.#worker.removeEventListener('message', this.#onMessage);
    this.#worker.removeEventListener('error', this.#onWorkerError);
    this.#worker.removeEventListener('messageerror', this.#onWorkerError);
    this.#worker.terminate();
  }

  #post(message, transfer = []) {
    if (!this.#failure) this.#worker.postMessage(message, transfer);
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  #onMessage = ({ data }) => {
    switch (data?.type) {
      case 'progress':
        return this.#emit('progress', { loaded: data.loaded, total: data.total });
      case 'ready':
        this.#loadWaiter?.resolve({ ms: data.ms, memoryBytes: data.memoryBytes });
        this.#loadWaiter = null;
        return;
      case 'speech':
        if (data.epoch === this.#epoch) this.#emit('speech', { active: data.active });
        return;
      case 'heard':
        if (data.epoch === this.#epoch) this.#emit('heard', { text: data.text, ms: data.ms, seconds: data.seconds, memoryBytes: data.memoryBytes });
        return;
      case 'fileDone':
      case 'fileFailed': {
        const waiter = this.#pendingFiles.get(data.id);
        this.#pendingFiles.delete(data.id);
        if (data.type === 'fileDone') waiter?.resolve({ text: data.text, ms: data.ms, seconds: data.seconds });
        else waiter?.reject(new Error(data.message));
        return;
      }
      case 'fatal':
        return this.#fail(new Error(data.message));
    }
  };

  #onWorkerError = event => {
    event.preventDefault?.();
    this.#fail(new Error(event.message || 'The speech engine did not start'));
  };

  #fail(error, { notify = true } = {}) {
    if (this.#failure) return;
    this.#failure = error;
    this.#loadWaiter?.reject(error);
    this.#loadWaiter = null;
    for (const waiter of this.#pendingFiles.values()) waiter.reject(error);
    this.#pendingFiles.clear();
    if (notify) this.#emit('fatal', { message: error.message });
  }
}
