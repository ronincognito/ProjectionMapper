// Microphone → a single 0..1 "energy" value, weighted toward bass, with an
// automatic gain so it works with both quiet rooms and loud PA systems.
export class AudioInput {
  constructor() {
    this.active = false;
    this.energy = 0;
    this.peak = 0.1;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.5;
    src.connect(this.analyser);
    this.data = new Uint8Array(this.analyser.frequencyBinCount);
    this.active = true;
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.active = false;
    this.energy = 0;
  }

  update() {
    if (!this.active) return 0;
    this.analyser.getByteFrequencyData(this.data);
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const avg = (lo, hi) => {
      let s = 0, n = 0;
      const a = Math.max(1, Math.floor(lo / binHz));
      const b = Math.min(this.data.length - 1, Math.ceil(hi / binHz));
      for (let i = a; i <= b; i++) { s += this.data[i]; n++; }
      return n ? s / n / 255 : 0;
    };
    const raw = avg(30, 150) * 0.7 + avg(30, 6000) * 0.3;
    this.peak = Math.max(raw, this.peak * 0.998, 0.05);
    const target = Math.pow(Math.min(1, raw / this.peak), 2);
    // fast attack, slower release
    this.energy += (target - this.energy) * (target > this.energy ? 0.6 : 0.15);
    return this.energy;
  }
}
