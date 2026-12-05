class ClipRecorder extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.samples = new Float32Array(processorOptions.frames);
    this.length = 0;
    this.done = false;
    this.port.onmessage = () => this.finish();
  }

  finish() {
    if (this.done) return;
    this.done = true;
    const result = this.samples.slice(0, this.length);
    this.port.postMessage(result, [result.buffer]);
  }

  process(inputs) {
    if (this.done) return false;
    const channels = inputs[0];
    if (!channels.length) return true;
    const count = Math.min(channels[0].length, this.samples.length - this.length);
    for (let i = 0; i < count; i++) {
      let sum = 0;
      for (const channel of channels) sum += channel[i];
      this.samples[this.length++] = sum / channels.length;
    }
    if (this.length === this.samples.length) this.finish();
    return !this.done;
  }
}

registerProcessor('clip-recorder', ClipRecorder);
