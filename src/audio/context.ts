/**
 * One AudioContext for the whole app. The Auto-DJ engine and the two-deck workstation both play through it, so they
 * share a clock and the same main/headphone output routing (see output.ts) instead of fighting over it.
 */
let ctx: AudioContext | null = null;

export function sharedContext(): AudioContext {
  if (ctx && ctx.state !== 'closed') return ctx;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  ctx = new Ctx({ latencyHint: 'interactive' });
  return ctx;
}

export const hasSharedContext = (): boolean => !!ctx && ctx.state !== 'closed';
