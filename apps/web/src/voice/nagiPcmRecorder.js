const framesPerChunk = 4096;

class NagiPcmRecorder extends AudioWorkletProcessor {
  samples = new Float32Array(framesPerChunk);
  count = 0;
  running = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data !== "seal" || !this.running) return;
      this.running = false;
      if (this.count > 0) this.flush();
      this.port.postMessage("sealed", []);
    };
  }

  flush() {
    const chunk = this.count === framesPerChunk ? this.samples : this.samples.slice(0, this.count);
    this.port.postMessage(chunk, [chunk.buffer]);
    this.samples = new Float32Array(framesPerChunk);
    this.count = 0;
  }

  process(inputs) {
    if (!this.running) return false;
    const mono = inputs[0]?.[0];
    if (!mono) return true;
    let offset = 0;
    while (offset < mono.length) {
      const count = Math.min(mono.length - offset, framesPerChunk - this.count);
      this.samples.set(mono.subarray(offset, offset + count), this.count);
      offset += count;
      this.count += count;
      if (this.count === framesPerChunk) this.flush();
    }
    return true;
  }
}

registerProcessor("nagi-pcm-recorder", NagiPcmRecorder);
