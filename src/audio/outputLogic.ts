/** Pure helpers for audio-output routing (no DOM / Web Audio, so they are unit-testable). */

export interface OutDevice { id: string; label: string }
export type SinkState = 'default' | 'ok' | 'missing' | 'unsupported' | 'error' | 'none' | 'same';

const VIRTUAL = new Set(['default', 'communications', '']);

/** Drop the browser's virtual "default"/"communications" entries and give unnamed devices a stable label. */
export function cleanDevices(raw: { deviceId: string; label: string }[]): OutDevice[] {
  const out: OutDevice[] = [];
  for (const d of raw) {
    if (VIRTUAL.has(d.deviceId)) continue;
    out.push({ id: d.deviceId, label: d.label || `Audio output ${out.length + 1}` });
  }
  return out;
}

/** True when the output can be used right now ('' and 'default' always can: they mean the system default). */
export function isPresent(id: string, devices: OutDevice[]): boolean {
  return VIRTUAL.has(id) || devices.some((d) => d.id === id);
}

export function sameDevice(mainId: string, hpId: string): boolean {
  return !!hpId && hpId !== 'default' && hpId === mainId;
}

/**
 * Why a private preview cannot play right now, or null if it can.
 * A preview must never be sent to the main output, so anything ambiguous blocks it.
 */
export function previewBlockedReason(s: { split: boolean; hpId: string; hpState: SinkState; hpSinkSupported: boolean }): string | null {
  if (s.split) return null;
  if (!s.hpSinkSupported) return 'This browser cannot send audio to a second device. Use Chrome or Edge, or turn on single-device split mode in Audio devices.';
  if (!s.hpId) return 'Choose a headphone output in Audio devices to preview privately.';
  if (s.hpState === 'same') return 'Headphones are set to the same device as the main output — the audience would hear the preview. Pick a different device.';
  if (s.hpState === 'missing') return 'Your headphones are not connected. Reconnect them in Audio devices.';
  if (s.hpState === 'error') return 'The headphone output could not be opened. Open Audio devices and press Allow device access.';
  if (s.hpState !== 'ok') return 'Headphone output is not ready yet.';
  return null;
}

/** Where a private preview of a library track starts: the first strong section (measured), else 30 % in. */
export function previewStart(a: { duration: number; introEnd?: number; trimStart?: number } | undefined, fallbackDuration: number): number {
  const dur = a?.duration || fallbackDuration || 0;
  if (!dur) return 0;
  const s = a && a.introEnd !== undefined && a.introEnd > 0 && a.introEnd < dur * 0.6 ? a.introEnd : dur * 0.3;
  return Math.max(0, Math.min(s, Math.max(0, dur - 5)));
}
