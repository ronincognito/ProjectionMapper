// Audio input (microphone, or e.g. BlackHole) → 0..1 levels for bass, mid and highs, each with
// automatic range, so it works with both quiet rooms and loud PA systems.
/** Frequency bands a group can react to: [name, low Hz, high Hz]. */
const BANDS = [['bass', 30, 150], ['mid', 300, 2000], ['high', 4000, 12000]];
export const AUDIO_BANDS = [
  { id: 'bass', name: 'Bass', desc: 'kick drum and bass line: pulses on the beat' },
  { id: 'mid', name: 'Mid', desc: 'vocals, snare, synths and guitars' },
  { id: 'high', name: 'Highs', desc: 'hi-hats and cymbals: fast flicker' },
];

export class AudioInput {
  constructor() {
    this.active = false;
    this.levels = null;
    this.resetBands();
  }

  resetBands() {
    this.bands = Object.fromEntries(BANDS.map(([name]) => [name, { floor: null, peak: 0, env: 0 }]));
    this.lastT = null;
  }

  /**
   * Start listening. deviceId: an audio input (e.g. BlackHole for the Mac's own sound), or '' for the default.
   * onOnset(o, wallTimeMs, hopMs, level) receives onset strengths for the beat tracker.
   */
  async start(deviceId = '', onOnset = null) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: false, noiseSuppression: false, autoGainControl: false, // music, not speech
      },
    });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0; // the band envelopes do their own smoothing
    src.connect(this.analyser);
    this.data = new Float32Array(this.analyser.frequencyBinCount);
    this.resetBands();
    // Onset detection for automatic tempo (see onset-worklet.js / beat.js)
    try {
      await this.ctx.audioWorklet.addModule(new URL('./onset-worklet.js', import.meta.url));
      const node = new AudioWorkletNode(this.ctx, 'onset');
      const hopMs = (256 / this.ctx.sampleRate) * 1000;
      node.port.onmessage = (e) => {
        // Context time → wall-clock time (same clock as the beat clock)
        const wall = performance.timeOrigin + performance.now() - (this.ctx.currentTime - e.data.t) * 1000;
        onOnset?.(e.data.o, wall, hopMs, e.data.level, e.data.lo ?? 0);
      };
      src.connect(node);
      const mute = this.ctx.createGain(); // keeps the worklet running without making sound
      mute.gain.value = 0;
      node.connect(mute).connect(this.ctx.destination);
    } catch (err) { console.warn('Onset detection unavailable', err); }
    this.deviceLabel = this.stream.getAudioTracks()[0]?.label || '';
    this.active = true;
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.active = false;
    this.levels = null;
  }

  /**
   * Levels per band, each 0..1: { bass, mid, high }, or null when the input is off.
   * Linear amplitude (not dB, which hardly moves with compressed music), normalized between a
   * slowly rising floor and a slowly falling peak, so every song uses the full 0..1 range:
   * the quiet moments go towards 0 and the hits towards 1. Fast attack, short decay.
   */
  update() {
    if (!this.active) return null;
    const t = performance.now();
    const dt = Math.min(0.1, (t - (this.lastT ?? t)) / 1000);
    this.lastT = t;
    this.analyser.getFloatFrequencyData(this.data);
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const out = {};
    for (const [name, lo, hi] of BANDS) {
      let p = 0, n = 0;
      const a = Math.max(1, Math.floor(lo / binHz));
      const b = Math.min(this.data.length - 1, Math.ceil(hi / binHz));
      for (let k = a; k <= b; k++) { p += 10 ** (this.data[k] / 10); n++; }
      const amp = Math.sqrt(p / (n || 1)); // RMS amplitude in the band
      const st = this.bands[name];
      if (st.floor == null) { st.floor = amp; st.peak = amp; } // start from the first measurement
      // floor: drops quickly to the quietest moments, rises over ~10 s
      st.floor = amp < st.floor ? st.floor + (amp - st.floor) * Math.min(1, dt * 10) : st.floor + (amp - st.floor) * dt * 0.1;
      // peak: jumps to the loudest hits, falls over ~3 s (but stays clearly above the floor)
      st.peak = Math.max(amp, st.peak * Math.exp(-dt / 3), st.floor * 1.5, 1e-5);
      const v = amp < 1e-4 ? 0 : Math.min(1, Math.max(0, (amp - st.floor) / (st.peak - st.floor)));
      st.env = v > st.env ? v : st.env * Math.exp(-dt / 0.12); // fast attack, ~0.1 s decay
      out[name] = st.env;
    }
    this.levels = out;
    return out;
  }
}
