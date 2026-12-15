import { useEffect, useState } from 'react';
import { useStore } from '../store/useStore';
import { PersonalityPicker, VolumeControl } from './Player';
import { PREP_LABEL, type PrepMode } from '../audio/countdown';

function Toggle({ label, desc, checked, onChange }: { label: string; desc: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button onClick={() => onChange(!checked)} role="switch" aria-checked={checked} className="flex w-full items-start justify-between gap-4 rounded-xl px-3 py-3 text-left transition hover:bg-white/[0.04]">
      <span>
        <span className="block text-sm font-medium">{label}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-white/60">{desc}</span>
      </span>
      <span className={`relative mt-0.5 h-6 w-10 shrink-0 rounded-full transition-colors ${checked ? 'bg-lime' : 'bg-white/15'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${checked ? 'left-[18px] !bg-ink-950' : 'left-0.5'}`} />
      </span>
    </button>
  );
}

function H({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 mt-7 px-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-white/60 first:mt-0">{children}</h3>;
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'], ['→  or  N', 'Next track'], ['←  or  P', 'Previous / restart'], ['↑  ↓', 'Volume'], ['M', 'Mute'],
  ['S', 'Shuffle upcoming'], ['A', 'Auto-arrange'], ['H', 'Mix history'], [',', 'Settings'],
];

export function SettingsPanel() {
  const s = useStore((x) => x.settings);
  const update = useStore((x) => x.updateSettings);
  const clear = useStore((x) => x.clearLibrary);
  const count = useStore((x) => x.queue.length);
  const [usage, setUsage] = useState<string>('');
  useEffect(() => {
    navigator.storage?.estimate?.().then((e) => {
      if (e.usage !== undefined) setUsage(`${(e.usage / 1048576).toFixed(0)} MB used by DUMMY BEAT in this browser`);
    });
  }, [count]);
  return (
    <div>
      <H>Mixing style</H>
      <PersonalityPicker />
      <H>Volume</H>
      <VolumeControl className="px-1" />

      <H>Auto DJ</H>
      <Toggle label="Match tempo" desc="Gently speeds the incoming track up or down (max ±8%, pitch preserved) so beats line up. Skipped when tempos are too far apart." checked={s.tempoMatch} onChange={(v) => update({ tempoMatch: v })} />
      <Toggle label="Smart EQ mixing" desc="Swaps the bass between tracks in the middle of a transition and softens the outgoing highs, so two basslines never fight." checked={s.eqMix} onChange={(v) => update({ eqMix: v })} />
      <Toggle label="Prefer harmonic keys" desc="When choosing what plays next, favour tracks in a compatible musical key." checked={s.keyAware} onChange={(v) => update({ keyAware: v })} />
      <Toggle label="Pick the next song live" desc="Auto DJ looks at your whole library and slots the best-matching track next (never touching one you locked). Use “Another” on Up next to skip a suggestion." checked={s.smartNext} onChange={(v) => update({ smartNext: v })} />
      <Toggle label="Show countdowns" desc="Live timers such as “Best transition window opens in 8s”, based on the real playback position and the song’s structure." checked={s.countdowns} onChange={(v) => update({ countdowns: v })} />
      <div className="px-3 pb-2 pt-1">
        <div className="mb-1.5 text-sm font-medium">Preparation</div>
        <div className="grid grid-cols-4 gap-1 rounded-full bg-black/40 p-1 ring-1 ring-white/[0.06]" role="radiogroup" aria-label="Preparation timing">
          {(Object.keys(PREP_LABEL) as PrepMode[]).map((k) => (
            <button key={k} role="radio" aria-checked={s.prep === k} onClick={() => update({ prep: k })} className={`rounded-full px-2 py-1.5 text-[12px] font-medium transition ${s.prep === k ? 'bg-lime text-ink-950' : 'text-white/60 hover:text-white'}`}>{PREP_LABEL[k]}</button>
          ))}
        </div>
        <p className="mt-1.5 text-[11.5px] text-white/60">How far ahead previews and “prepare next track” are suggested. The next track is always loaded as soon as it is known; Automatic prepares earlier when it is not ready yet.</p>
      </div>
      <Toggle label="Smart sequencing" desc="After importing, Auto DJ orders your tracks by tempo, key, energy and genre. Turn off to keep your own order." checked={s.autoDj} onChange={(v) => update({ autoDj: v })} />
      <Toggle label="Keep the set going" desc="When the queue ends, Auto DJ builds another round from the same tracks." checked={s.loop} onChange={(v) => update({ loop: v })} />

      <H>Privacy &amp; storage</H>
      <Toggle label="Remember my music in this browser" desc="Stores your files in this browser's local database so your set is back after a reload. Nothing is ever uploaded." checked={s.persistFiles} onChange={(v) => update({ persistFiles: v })} />
      <p className="px-3 text-xs text-white/60">{usage}</p>
      <button
        onClick={() => { if (confirm('Remove all music, analysis and history from this browser?')) void clear(); }}
        disabled={count === 0}
        className="mx-3 mt-3 rounded-full px-4 py-2 text-[13px] font-medium text-red-300 ring-1 ring-red-400/25 transition hover:bg-red-500/10 disabled:opacity-30"
      >
        Remove all music from this browser
      </button>

      <H>Keyboard shortcuts</H>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-3 text-sm">
        {SHORTCUTS.map(([k, v]) => (
          <div key={k} className="contents"><dt className="font-mono text-xs text-lime/90">{k}</dt><dd className="text-white/60">{v}</dd></div>
        ))}
      </dl>

      <H>What DUMMY BEAT really does</H>
      <div className="space-y-3 px-3 text-xs leading-relaxed text-white/50">
        <p><b className="text-white/75">Measured from your audio:</b> tempo and beat grid (bass-weighted onset analysis), musical key (chroma + Krumhansl–Schmuckler profiles), loudness, energy, silence, intro/outro (from the energy curve) and phrase boundaries (every 16 beats from the estimated downbeat).</p>
        <p><b className="text-white/75">Done in the mix:</b> equal-power crossfades scheduled on the audio clock, tempo matching by pitch-preserving time-stretch, beat phase-locking, bass swap EQ, loudness normalisation and a master limiter.</p>
        <p><b className="text-white/75">Estimates, not guarantees:</b> beat alignment is held to within a few milliseconds by nudging — it is not sample-accurate. Tempo can be read at half or double time, and the downbeat is a best guess. “Vocal” avoidance uses mid-range density as a proxy; it cannot truly detect singing. Tracks with no steady beat get plain crossfades.</p>
        <p>Everything runs locally in your browser. No account, no server, no upload.</p>
      </div>
    </div>
  );
}
