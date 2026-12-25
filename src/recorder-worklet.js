// Audio worklet: sends microphone audio to the page as 16 kHz mono chunks of 2048 samples (128 ms).
// When the browser will not run the context at 16 kHz (Firefox), it resamples by linear interpolation.
// That is fine for speech, which carries little energy above 8 kHz.

const CHUNK = 2048;

registerProcessor('recorder', class extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.step = sampleRate / processorOptions.targetRate; // input samples per output sample
    this.position = 0;   // read position in the current block; -1 is the last sample of the previous block
    this.previous = 0;
    this.chunk = new Float32Array(CHUNK);
    this.filled = 0;
    this.active = true;
    this.port.onmessage = ({ data }) => { if (data === 'stop') this.active = false; };
  }

  process([input]) {
    const block = input[0];
    if (block?.length) this.step === 1 ? this.copy(block) : this.resample(block);
    return this.active; // false lets the browser release this processor
  }

  copy(block) {
    for (let i = 0; i < block.length; i++) this.emit(block[i]);
  }

  resample(block) {
    while (this.position < block.length - 1) {
      const i = Math.floor(this.position), fraction = this.position - i;
      const a = i < 0 ? this.previous : block[i], b = block[i + 1];
      this.emit(a + (b - a) * fraction);
      this.position += this.step;
    }
    this.position -= block.length;
    this.previous = block[block.length - 1];
  }

  emit(sample) {
    this.chunk[this.filled++] = sample;
    if (this.filled < CHUNK) return;
    const full = this.chunk;
    this.chunk = new Float32Array(CHUNK);
    this.filled = 0;
    this.port.postMessage(full, [full.buffer]);
  }
});
