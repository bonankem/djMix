/**
 * The sound that hides a skip: a short band-passed noise sweep (rising when you jump forward, falling when you jump back)
 * played on top of the music while the audio itself is cross-faded to the new spot. Shared by the deck engine and the Player.
 */
const noiseFor = new WeakMap<BaseAudioContext, AudioBuffer>();
function noise(ctx: BaseAudioContext): AudioBuffer {
  let b = noiseFor.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 1.2), ctx.sampleRate);
    const d = b.getChannelData(0); let s = 12345;
    for (let i = 0; i < d.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; d[i] = s / 2147483648 - 1; }
    noiseFor.set(ctx, b);
  }
  return b;
}

export function whoosh(ctx: AudioContext, dest: AudioNode, dir: 1 | -1, len = 0.34, level = 0.3): void {
  const t = ctx.currentTime;
  const src = ctx.createBufferSource(); src.buffer = noise(ctx);
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.6;
  const g = ctx.createGain();
  const f0 = dir > 0 ? 450 : 6500, f1 = dir > 0 ? 6500 : 450;
  bp.frequency.setValueAtTime(f0, t); bp.frequency.exponentialRampToValueAtTime(f1, t + len);
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(level, t + len * 0.35); g.gain.linearRampToValueAtTime(0.0001, t + len);
  src.connect(bp); bp.connect(g); g.connect(dest);
  src.start(t, Math.random() * 0.6); src.stop(t + len + 0.05);
  src.onended = () => { try { src.disconnect(); bp.disconnect(); g.disconnect(); } catch { /* gone */ } };
}
