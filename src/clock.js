// Shared beat clock. Both windows derive the beat phase from the same
// wall-clock origin + BPM, so editor and output stay in sync without
// streaming every frame.

export const now = () => performance.timeOrigin + performance.now();

/** Continuous beat count since the tempo origin (1.0 = one beat). */
export function beatsAt(tempo, t = now()) {
  return ((t - tempo.origin) / 60000) * tempo.bpm;
}

/** Change BPM while keeping the current beat phase continuous. */
export function retime(tempo, bpm, t = now()) {
  const b = beatsAt(tempo, t);
  return { bpm, origin: t - (b * 60000) / bpm };
}
