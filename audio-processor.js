// AudioWorkletProcessor: downsamples input audio to 16kHz mono 16-bit PCM and computes RMS energy.
class Pcm16DownsampleProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.chunkSamples = 1600; // 100ms at 16kHz
    this.outBuf = new Int16Array(this.chunkSamples);
    this.outPos = 0;
    this.srcFrac = 0;
    this.energySum = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    const n = ch0.length;
    if (!n) return true;

    const ratio = sampleRate / this.targetRate;

    while (this.srcFrac < n) {
      const i0 = Math.floor(this.srcFrac);
      const i1 = Math.min(i0 + 1, n - 1);
      const frac = this.srcFrac - i0;

      const s0 = ch1 ? 0.5 * (ch0[i0] + ch1[i0]) : ch0[i0];
      const s1 = ch1 ? 0.5 * (ch0[i1] + ch1[i1]) : ch0[i1];
      const sample = s0 + (s1 - s0) * frac;

      const clamped = Math.max(-1, Math.min(1, sample));
      this.energySum += clamped * clamped;
      this.outBuf[this.outPos++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;

      if (this.outPos >= this.chunkSamples) {
        const rms = Math.sqrt(this.energySum / this.chunkSamples);
        const copy = new Int16Array(this.outBuf);
        this.port.postMessage({ pcmBuffer: copy.buffer, rms }, [copy.buffer]);
        this.outPos = 0;
        this.energySum = 0;
      }
      this.srcFrac += ratio;
    }

    this.srcFrac -= n;
    return true;
  }
}

registerProcessor('pcm16-processor', Pcm16DownsampleProcessor);
