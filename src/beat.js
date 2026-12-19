// Beat tracker: finds tempo and beat phase in the onset strengths from the
// onset worklet (last WINDOW seconds). For every candidate tempo it tries every
// phase and sums the onsets on that beat grid (a "comb"); the best grid wins.
// A preference for tempos around 120 BPM settles half/double-tempo ambiguity.

const WINDOW = 8;           // seconds of history used
const MIN_BPM = 70, MAX_BPM = 180;
const KICK_MARGIN = 1.5;    // the bass must hit this much harder on the off-beat to move the beat there

/**
 * How far x stands out from the values, in robust standard deviations (median and median absolute
 * deviation). Robust, so a second peak, like the off-beat bass in house and trance, doesn't count
 * against the beat.
 */
function robustZ(x, values) {
  const med = (a) => { const s = [...a].sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const m = med(values);
  const mad = 1.4826 * med(values.map((v) => Math.abs(v - m)));
  return mad ? (x - m) / mad : 0;
}

export class BeatTracker {
  constructor() { this.reset(); }

  reset() {
    this.o = [];      // onset strengths
    this.lo = [];     // their bass part (kick)
    this.tLast = 0;   // wall-clock ms of the last value
    this.hopMs = 0;
    this.level = 0;   // recent bass level (~2.5 s average)
    this.loud = 0;    // level of the music when it was playing normally (slow peak follower)
  }

  /** One onset value, at wall-clock time t (ms), `hopMs` apart. */
  push(o, t, hopMs, level = 0, lo = 0) {
    this.o.push(o);
    this.lo.push(lo);
    this.tLast = t;
    this.hopMs = hopMs;
    this.level += (level - this.level) * 0.002;
    // Follows rises within seconds and halves in ~15 s, so a fade-out shows up as level ≪ loud,
    // while a song that is simply quieter is accepted after a few seconds.
    this.loud = this.level > this.loud ? this.loud + (this.level - this.loud) * 0.005 : this.loud * 0.99975;
    const max = Math.round((WINDOW * 1000) / hopMs);
    if (this.o.length > max) { this.o.splice(0, this.o.length - max); this.lo.splice(0, this.lo.length - max); }
  }

  /**
   * Best tempo and the time of the most recent beat, or null when there's too
   * little signal.
   * confidence: onsets on the beat grid vs the average.
   * contrast: how much the best beat position stands out from the other positions, in robust
   *   standard deviations.
   * halvesAgree: the newer and older half of the history put the beat in the same place.
   * quiet: the music is much softer than before (fading out, a break): don't trust the estimate.
   */
  estimate() {
    const n = this.o.length;
    if (!this.hopMs || n * this.hopMs < 4000 || this.level < 0.02) return null;
    // Remove the local average so only the peaks count.
    // Slight smoothing (1-2-3-2-1 over ~25 ms): onsets are spikes of a single value, which would
    // otherwise favour tempos whose period happens to be a whole number of values.
    // Also removes the average, so only the peaks count.
    const prep = (src) => {
      const out = new Float32Array(n);
      let mean = 0;
      for (let i = 0; i < n; i++) mean += src[i];
      mean /= n;
      const w = [1, 2, 3, 2, 1];
      for (let i = 0; i < n; i++) {
        let v = 0, sw = 0;
        for (let k = -2; k <= 2; k++) if (i + k >= 0 && i + k < n) { v += src[i + k] * w[k + 2]; sw += w[k + 2]; }
        out[i] = Math.max(0, v / sw - mean);
      }
      return out;
    };
    const o = prep(this.o);
    const interp = (arr) => (x) => { // linear interpolation, x counted back from the newest value
      const i = n - 1 - x;
      if (i < 0) return 0;
      const i0 = Math.floor(i), f = i - i0;
      return arr[i0] * (1 - f) + (i0 + 1 < n ? arr[i0 + 1] : 0) * f;
    };
    const at = interp(o);
    // Sum of the values on a beat grid with period p starting at phase ph (from/to: the part of the history).
    const grid = (get, p, ph, from = 0, to = n - 1) => {
      let s = 0, k = 0;
      for (let x = ph + Math.ceil((from - ph) / p) * p; x < to; x += p) { s += get(x); k++; }
      return s / (k || 1);
    };
    // Phase: sum the onsets on a beat grid of the given tempo, for every offset; the best offset wins.
    // from/to: the part of the history to use, counted back from the newest value.
    const comb = (bpm, phaseStep, from = 0, to = n - 1) => {
      const p = 60000 / bpm / this.hopMs; // beat period in values
      let best = -1, bestPhase = 0;
      const scores = [];
      for (let ph = 0; ph < p; ph += phaseStep) {
        const s = grid(at, p, ph, from, to);
        scores.push(s);
        if (s > best) { best = s; bestPhase = ph; }
      }
      return { score: best, phase: bestPhase, scores };
    };
    // Tempo: autocorrelation at the beat period, its multiples (2 and 4 beats) and the half beat.
    // The real tempo lines up at all of them; 2/3 of it doesn't (nothing happens on its half beats). A mild preference for ~120 BPM settles
    // half/double tempo, which line up almost equally well.
    const ac = (lag) => {
      let s = 0, c = 0;
      for (let x = 0; x + lag < n - 1; x++) { s += at(x) * at(x + lag); c++; }
      return c ? s / c : 0;
    };
    const prior = (bpm) => Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.7) ** 2);

    let best = null;
    for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.5) {
      const p = 60000 / bpm / this.hopMs;
      const s = (ac(p) + 0.5 * ac(2 * p) + 0.25 * ac(4 * p) + ac(p / 2)) * prior(bpm);
      if (!best || s > best.s) best = { s, bpm };
    }
    // Refine around the best tempo
    let fine = null;
    for (let bpm = best.bpm - 0.6; bpm <= best.bpm + 0.6; bpm += 0.05) {
      const c = comb(bpm, 0.25);
      if (!fine || c.score > fine.score) fine = { ...c, bpm };
    }
    // Beat or off-beat? Hats and a rolling bass can make the off-beat score highest; the kick is on
    // the beat and is the strongest bass hit. If the bass part hits clearly harder half a beat
    // away, the beat is there: move to the best position near it.
    let phase = fine.phase;
    {
      const p = 60000 / fine.bpm / this.hopMs;
      const k = prep(this.lo);
      let kAvg = 0;
      for (let i = 0; i < n; i++) kAvg += k[i];
      kAvg /= n;
      const kick = interp(k);
      const here = grid(kick, p, phase), there = grid(kick, p, (phase + p / 2) % p);
      // Only with real bass hits there (well above the average), not noise in music without bass.
      if (there > here * KICK_MARGIN && there > kAvg * 4) {
        const c = (phase + p / 2) % p;
        let bestS = -1;
        for (let d = -0.12 * p; d <= 0.12 * p; d += 0.25) {
          const ph = (c + d + p) % p, s = grid(at, p, ph);
          if (s > bestS) { bestS = s; phase = ph; }
        }
      }
    }
    let avg = 0;
    for (let i = 0; i < n; i++) avg += o[i];
    avg /= n;
    // Beat position found separately in the newer and the older half: independent pieces of
    // audio, which agree for real music and not for random sound.
    const per = 60000 / fine.bpm / this.hopMs;
    const newer = comb(fine.bpm, 0.5, 0, n / 2), older = comb(fine.bpm, 0.5, n / 2, n - 1);
    const d = (newer.phase - older.phase) / per;
    const halvesAgree = Math.abs(((d % 1) + 1.5) % 1 - 0.5) < 0.08;
    return {
      bpm: fine.bpm,
      beatTime: this.tLast - phase * this.hopMs, // most recent beat (wall-clock ms)
      confidence: avg > 0 ? fine.score / avg : 0,
      contrast: robustZ(fine.score, fine.scores),
      quiet: this.level < this.loud * 0.5,
      halvesAgree,
    };
  }
}
