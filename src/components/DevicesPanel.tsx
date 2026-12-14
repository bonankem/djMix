import { useEffect, useState } from 'react';
import { engine } from '../store/useStore';
import { caps, output, useOutput } from '../audio/output';
import type { SinkState } from '../audio/outputLogic';
import { HeadphonesIcon, VolumeIcon } from './Icons';

const STATE_TEXT: Record<SinkState, { t: string; tone: 'good' | 'warn' | 'bad' | 'idle' }> = {
  default: { t: 'System default', tone: 'idle' },
  ok: { t: 'Connected', tone: 'good' },
  none: { t: 'Not set', tone: 'idle' },
  missing: { t: 'Disconnected', tone: 'bad' },
  unsupported: { t: 'Not supported by this browser', tone: 'bad' },
  error: { t: 'Cannot open', tone: 'bad' },
  same: { t: 'Same as main output', tone: 'warn' },
};
const TONE = { good: 'bg-lime/15 text-lime ring-lime/30', warn: 'bg-amber-400/15 text-amber-300 ring-amber-300/30', bad: 'bg-red-500/15 text-red-300 ring-red-400/30', idle: 'bg-white/[0.06] text-white/55 ring-white/10' };

function Pill({ s }: { s: SinkState }) {
  const m = STATE_TEXT[s];
  return <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ${TONE[m.tone]}`}>{m.t}</span>;
}

function Btn({ children, onClick, disabled, accent }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; accent?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} className={`h-9 rounded-full px-4 text-[13px] font-medium transition active:scale-95 disabled:opacity-35 ${accent ? 'bg-lime text-ink-950' : 'ring-1 ring-white/15 text-white/80 hover:bg-white/10'}`}>
      {children}
    </button>
  );
}

function Support({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <span className={`mt-[3px] inline-block h-2 w-2 shrink-0 rounded-full ${ok ? 'bg-lime' : 'bg-red-400'}`} />
      <span className="text-white/60">{children}</span>
    </li>
  );
}

export function DevicesPanel() {
  const s = useOutput();
  const [latency, setLatency] = useState<number | null>(null);
  useEffect(() => {
    void output.refreshDevices();
    const h = setInterval(() => setLatency(output.latencyMs()), 1000);
    return () => clearInterval(h);
  }, []);

  const test = async (t: 'main' | 'hp') => { await engine.ensureReady(); output.testTone(t); };
  const needsAccess = s.labelsHidden || s.mainState === 'error' || s.hpState === 'error';
  const sel = 'h-10 w-full rounded-xl bg-black/40 px-3 text-sm ring-1 ring-white/10 focus:outline-none focus:ring-lime/60';

  const options = (current: string, missingLabel: string) => (
    <>
      {s.devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
      {current && current !== 'default' && !s.devices.some((d) => d.id === current) && <option value={current}>{missingLabel}</option>}
    </>
  );

  return (
    <div className="space-y-6 text-sm">
      {s.message && <div role="status" className="rounded-xl bg-white/[0.05] px-3 py-2.5 text-[13px] leading-snug text-white/80 ring-1 ring-white/10">{s.message}</div>}

      <section className="space-y-2.5">
        <div className="flex items-center justify-between"><h3 className="flex items-center gap-2 font-medium"><VolumeIcon size={18} /> Main output <span className="text-xs font-normal text-white/60">speaker · audience</span></h3><Pill s={s.mainState} /></div>
        <select className={sel} value={s.mainId} disabled={s.split || !caps.mainSink} onChange={(e) => void output.setDevice('main', e.target.value)} aria-label="Main output device">
          <option value="default">System default</option>
          {options(s.mainId, 'Previously selected speaker (not connected)')}
        </select>
        {!caps.mainSink && <p className="text-xs text-white/60">This browser can’t choose the main output — it plays on the system default. Change it in your operating system’s sound settings.</p>}
        <Btn onClick={() => void test('main')}>Play test tone (440 Hz)</Btn>
      </section>

      <section className="space-y-2.5">
        <div className="flex items-center justify-between"><h3 className="flex items-center gap-2 font-medium"><HeadphonesIcon size={18} /> Headphones <span className="text-xs font-normal text-white/60">private preview</span></h3>{s.split ? <Pill s="ok" /> : <Pill s={s.hpState} />}</div>
        <select className={sel} value={s.hpId} disabled={s.split || !caps.hpSink} onChange={(e) => void output.setDevice('hp', e.target.value)} aria-label="Headphone device">
          <option value="">None</option>
          {options(s.hpId, 'Previously selected headphones (not connected)')}
        </select>
        <div className="flex items-center gap-3">
          <VolumeIcon size={16} level={0.5} />
          <input type="range" min={0} max={1} step={0.01} value={s.hpVolume} aria-label="Headphone volume" className="ab-range" style={{ ['--fill' as string]: `${s.hpVolume * 100}%` }} onChange={(e) => output.setHpVolume(Number(e.target.value))} />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-white/70">
          <input type="checkbox" checked={s.monitorMain} onChange={(e) => output.setMonitorMain(e.target.checked)} className="h-4 w-4 accent-[#b6ff3b]" />
          Also hear the main mix in the headphones
        </label>
        <Btn onClick={() => void test('hp')}>Play test tone (660 Hz)</Btn>
      </section>

      <div className="flex flex-wrap gap-2">
        {needsAccess && <Btn accent onClick={() => void output.grantAccess(s.hpId || !s.devices.length ? 'hp' : 'main')}>Allow device access</Btn>}
        <Btn onClick={() => { void output.refreshDevices().then(() => output.applySinks()); }}>Reconnect / refresh</Btn>
      </div>

      <section className="rounded-2xl bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
        <label className="flex cursor-pointer items-start justify-between gap-3">
          <span>
            <span className="block font-medium">Single-device split mode</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-white/60">For browsers that can’t use two devices. One stereo output: main mix on the LEFT, preview on the RIGHT (use a headphone splitter). Both become mono.</span>
          </span>
          <input type="checkbox" checked={s.split} onChange={(e) => void output.setSplit(e.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-[#b6ff3b]" />
        </label>
      </section>

      <section>
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-white/60">What this browser supports</h3>
        <ul className="space-y-1.5 text-[13px]">
          <Support ok={caps.mainSink}>Choose the main output (<code>AudioContext.setSinkId</code>)</Support>
          <Support ok={caps.hpSink}>Send previews to a second device (<code>HTMLMediaElement.setSinkId</code>)</Support>
          <Support ok={caps.picker}>Output-device picker without microphone permission (<code>selectAudioOutput</code>)</Support>
          <Support ok={caps.secure}>Secure context (https or localhost) — required for device access</Support>
        </ul>
        <p className="mt-2 text-xs text-white/60">Main output delay reported by the browser: {latency ? `≈ ${latency} ms` : 'not reported'}.</p>
      </section>

      <section className="space-y-2 text-xs leading-relaxed text-white/60">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-white/60">Good to know</h3>
        <p><b className="text-white/70">Latency.</b> Bluetooth adds roughly 100–300 ms on each device, and the headphone path has an extra hop. A preview is for auditioning a song — it is not sample-locked to the main output, so don’t beat-match by ear with it.</p>
        <p><b className="text-white/70">Two Bluetooth devices at once</b> depends on your operating system (Windows and Android can; macOS and iOS usually can’t without an aggregate device). Chrome or Edge on desktop is recommended.</p>
        <p><b className="text-white/70">Device names</b> stay hidden until you grant access. Choosing “Allow device access” may ask for microphone permission only to list outputs; nothing is recorded.</p>
        <p><b className="text-white/70">Is a desktop app needed?</b> Not for this. A desktop shell (e.g. Electron) would bring lower, steadier latency and no permission prompts, but it can’t beat the Bluetooth hardware delay — we’ll revisit it only if measured latency proves a problem.</p>
      </section>
    </div>
  );
}
