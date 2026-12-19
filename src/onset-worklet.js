// Audio worklet: turns the input signal into an "onset strength" value every
// HOP samples: how much the bass (kick) and the highs (snare, hi-hat) suddenly
// got louder. The beat tracker (beat.js) finds the tempo in these values.
const HOP = 256;

class OnsetProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.aLow = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate);  // one-pole low-pass, ~150 Hz
    this.aMid = 1 - Math.exp((-2 * Math.PI * 2000) / sampleRate); // ~2 kHz, the highs are above it
    this.low = 0; this.mid = 0;
    this.eLow = 0; this.eHigh = 0; this.n = 0;
    this.prevLow = 0; this.prevHigh = 0; this.prevELow = 0;
  }

  process(inputs) {
    const chans = inputs[0];
    if (!chans || !chans.length) return true;
    const len = chans[0].length;
    for (let i = 0; i < len; i++) {
      let x = 0;
      for (let c = 0; c < chans.length; c++) x += chans[c][i];
      x /= chans.length;
      this.low += this.aLow * (x - this.low);
      this.mid += this.aMid * (x - this.mid);
      const high = x - this.mid;
      this.eLow += this.low * this.low;
      this.eHigh += high * high;
      if (++this.n === HOP) {
        const L = Math.log1p((1e4 * this.eLow) / HOP);
        const H = Math.log1p((1e4 * this.eHigh) / HOP);
        // The highs weigh double: in dense music (house, trance) the bass rolls on and between the
        // beats, while the clicks of kick, snare and hats mark the beat much more clearly.
        const onset = Math.max(0, L - this.prevLow) + 2 * Math.max(0, H - this.prevHigh);
        // The bass jump on a linear scale: there a kick twice as loud as the off-beat bass counts
        // four times as much (on the log scale above they'd be nearly equal).
        const eL = this.eLow / HOP, lo = Math.max(0, eL - this.prevELow);
        this.prevELow = eL;
        this.prevLow = L; this.prevHigh = H;
        // Time (in context seconds) at the end of this hop
        // lo: the bass part alone, used to tell the beat (kick) from the off-beat (hats, rolling bass).
        this.port.postMessage({ o: onset, lo, t: currentTime + (i + 1) / sampleRate, level: L });
        this.eLow = 0; this.eHigh = 0; this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('onset', OnsetProcessor);
