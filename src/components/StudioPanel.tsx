import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { PAD_KEYS, patternActions, setStudio, studio, useStudio, type Quant, type Tab } from '../audio/studio/studio';
import { SEND_LABEL, type SendFx } from '../audio/studio/fx';
import { PRESET_INFO, VOICES, VOICE_LABEL, type Voice } from '../audio/studio/drumLogic';
import { PAD_SOUNDS, type PadSound } from '../audio/studio/synth';
import { RECIPES, STYLES, recipeOf, styleOf, type RecipeId, type StyleId } from '../audio/studio/personality';
import { TAG_MODE_LABEL, type TagMode } from '../audio/studio/tagLogic';
import { TrashIcon } from './Icons';

const TABS: { id: Tab; label: string }[] = [
  { id: 'style', label: 'Style' }, { id: 'fx', label: 'Effects' }, { id: 'drums', label: 'Drums' }, { id: 'pads', label: 'Pads' }, { id: 'tags', label: 'DJ tags' },
];

function Slider({ label, value, min = 0, max = 1, step = 0.01, onChange, fmt, id }: { label: string; value: number; min?: number; max?: number; step?: number; onChange: (v: number) => void; fmt?: (v: number) => string; id?: string }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className="block" data-testid={id}>
      <span className="mb-1 flex justify-between text-[12px] text-white/60"><span>{label}</span><span className="font-mono tabular-nums text-white/60">{fmt ? fmt(value) : `${Math.round(value * 100)}%`}</span></span>
      <input type="range" className="ab-range" min={min} max={max} step={step} value={value} aria-label={label} style={{ ['--fill' as string]: `${pct}%` }} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}
function Btn({ children, on, onClick, title, tone = 'dark', disabled, id }: { children: React.ReactNode; on?: boolean; onClick: () => void; title?: string; tone?: 'dark' | 'lime'; disabled?: boolean; id?: string }) {
  return (
    <button id={id} disabled={disabled} title={title} aria-pressed={on} onClick={onClick}
      className={`rounded-full px-3.5 py-2 text-[12.5px] font-medium transition active:scale-95 disabled:opacity-40 ${on || tone === 'lime' ? 'bg-lime text-ink-950' : 'bg-white/[0.07] text-white/80 ring-1 ring-white/[0.08] hover:bg-white/[0.13]'}`}>{children}</button>
  );
}
function Card({ title, children, hint }: { title: string; children: React.ReactNode; hint?: string }) {
  return (
    <section className="rounded-2xl bg-white/[0.035] p-4 ring-1 ring-white/[0.06]">
      <h3 className="mb-3 font-display text-[13px] font-semibold uppercase tracking-wider text-white/50">{title}</h3>
      <div className="space-y-3">{children}</div>
      {hint && <p className="mt-3 text-[11.5px] leading-relaxed text-white/60">{hint}</p>}
    </section>
  );
}
function Quantise() {
  const q = useStudio((s) => s.quant);
  return (
    <div className="flex items-center gap-2 text-[12px] text-white/50" role="radiogroup" aria-label="Quantise">
      <span>Snap to</span>
      {(['off', 'beat', 'bar'] as Quant[]).map((x) => <Btn key={x} on={q === x} onClick={() => setStudio({ quant: x })} title={x === 'off' ? 'Play instantly' : `Wait for the next ${x} of the playing track`}>{x === 'off' ? 'Off' : x === 'beat' ? 'Beat' : 'Bar'}</Btn>)}
    </div>
  );
}

// ───────────────────────── Style ─────────────────────────
function StyleTab() {
  const s = useStudio();
  const st = styleOf(s.style);
  const pick = (id: StyleId) => { setStudio({ style: id }); studio.applyStyle(); };
  const pickRecipe = (r: RecipeId | 'auto') => { setStudio({ recipe: r }); studio.applyStyle(); };
  return (
    <div className="space-y-4">
      <Card title="Mix personality" hint="A personality sets how long mixes are, which one-tap effect is used, whether a light drum groove plays over the overlap, and how often DJ tags appear. Effects act on the whole mix. Turn it on below and it runs on every automatic transition.">
        <div className="grid gap-2" role="radiogroup" aria-label="Mix personality">
          {STYLES.map((x) => (
            <button key={x.id} role="radio" aria-checked={s.style === x.id} onClick={() => pick(x.id)}
              className={`rounded-xl px-4 py-3 text-left ring-1 transition ${s.style === x.id ? 'bg-lime/12 ring-lime/50' : 'bg-white/[0.03] ring-white/[0.07] hover:bg-white/[0.07]'}`}>
              <div className="flex items-center justify-between"><span className="font-medium">{x.label}</span><span className="font-mono text-[11px] text-white/60">{recipeOf(x.recipe).label}{x.drums.onTransition ? ' · drums' : ''}{x.tags.enabled ? ' · tags' : ''}</span></div>
              <p className="mt-0.5 text-[12px] text-white/50">{x.blurb}</p>
            </button>
          ))}
        </div>
        <label className="flex items-center justify-between rounded-xl bg-black/30 px-4 py-3">
          <span><span className="block text-[14px] font-medium">Apply to automatic transitions</span><span className="text-[12px] text-white/60">Effects, drums and tags follow “{st.label}”.</span></span>
          <input type="checkbox" role="switch" className="h-5 w-5 accent-lime" checked={s.styleOn} onChange={(e) => {
            setStudio({ styleOn: e.target.checked });
            if (e.target.checked) {
              studio.applyStyle();
              const t = styleOf(s.style).tags;
              setStudio({ auto: t.enabled, modes: t.modes, every: t.every });
            }
          }} id="style-on" />
        </label>
      </Card>
      <Card title="One-tap transition effect" hint="“Auto” uses the personality’s own. “Play now” fires the effect on the current mix, locked to the beat. Smooth fade and Quick cut change the mix length instead of adding an effect.">
        <div className="flex flex-wrap gap-2">
          <Btn on={s.recipe === 'auto'} onClick={() => pickRecipe('auto')}>Auto</Btn>
          {RECIPES.map((r) => <Btn key={r.id} on={s.recipe === r.id} onClick={() => pickRecipe(r.id)} title={r.blurb}>{r.label}</Btn>)}
        </div>
        <p className="text-[12px] text-white/50">{s.recipe === 'auto' ? `Auto → ${recipeOf(st.recipe).label}: ${recipeOf(st.recipe).blurb}.` : recipeOf(s.recipe).blurb + '.'}</p>
        <div className="flex flex-wrap items-center gap-2">
          {RECIPES.filter((r) => r.live).map((r) => <Btn key={r.id} tone="lime" onClick={() => void studio.oneShot(r.id)} title={`Play “${r.label}” now`}>▶ {r.label}</Btn>)}
        </div>
        <Slider label="Intensity" value={s.intensity} onChange={(v) => setStudio({ intensity: v })} id="intensity" />
      </Card>
    </div>
  );
}

// ───────────────────────── Effects ─────────────────────────
function FxTab() {
  const s = useStudio();
  const [stut, setStut] = useState(false), [rep, setRep] = useState(false);
  return (
    <div className="space-y-4">
      <Card title="Filter" hint="Sweep the whole mix: left closes it into a muffled low-pass, right thins it into a high-pass.">
        <Slider label="Low-pass ← → High-pass" value={s.filter} min={-1} max={1} onChange={(v) => studio.setFilter(Math.abs(v) < 0.04 ? 0 : v)} fmt={(v) => (Math.abs(v) < 0.04 ? 'off' : v < 0 ? 'low-pass' : 'high-pass')} id="fx-filter" />
      </Card>
      <Card title="Space & movement" hint="Echo and delay follow the playing track’s tempo. Reverb is generated, no sample files.">
        {(Object.keys(SEND_LABEL) as SendFx[]).map((k) => <Slider key={k} label={SEND_LABEL[k]} value={s.fx[k]} onChange={(v) => studio.setSend(k, v)} id={`fx-${k}`} />)}
      </Card>
      <Card title="Rhythm" hint="Both lock to the beat. Stutter chops the mix on 16ths. Beat repeat loops the last beat until you release it.">
        <div className="flex flex-wrap gap-2">
          <Btn on={stut} onClick={() => { const n = !stut; setStut(n); void studio.momentary('stutter', n); }} id="fx-stutter">Stutter</Btn>
          <Btn on={rep} onClick={() => { const n = !rep; setRep(n); void studio.momentary('repeat', n); }} id="fx-repeat">Beat repeat</Btn>
        </div>
        <Quantise />
      </Card>
      <Card title="Brakes" hint="Vinyl stop, tape stop and brake slow the real deck, so pitch falls with speed. Browsers can’t play audio backwards, so Backspin is an approximation: speed drops, the track jumps back two bars and a scratch sound plays. Not available during a transition.">
        <div className="flex flex-wrap gap-2">
          <Btn onClick={() => void studio.oneShot('vinyl')} id="fx-vinyl" title="Quick stop. Press play to resume">Vinyl stop</Btn>
          <Btn onClick={() => void studio.oneShot('tape')} id="fx-tape" title="Slow tape-style stop. Press play to resume">Tape stop</Btn>
          <Btn onClick={() => void studio.oneShot('brake')} id="fx-brake" title="Slow down and speed back up">Brake</Btn>
          <Btn onClick={() => void studio.oneShot('spinback')} id="fx-spin" title="Approximate backspin">Backspin (approx.)</Btn>
        </div>
      </Card>
      <Card title="Builds" hint="Quantised to the beat if Snap is on.">
        <div className="flex flex-wrap gap-2">
          <Btn onClick={() => void studio.oneShot('sweep')} id="fx-sweep">Noise sweep</Btn>
          <Btn onClick={() => void studio.oneShot('build')} id="fx-build">Build-up</Btn>
          <Btn onClick={() => void studio.oneShot('drop')} id="fx-drop">Bass drop</Btn>
        </div>
        <Slider label="Intensity" value={s.intensity} onChange={(v) => setStudio({ intensity: v })} />
      </Card>
      <Btn onClick={() => { studio.resetFx(); setStut(false); setRep(false); }} id="fx-reset">Reset all effects</Btn>
    </div>
  );
}

// ───────────────────────── Drums ─────────────────────────
function DrumsTab() {
  const s = useStudio();
  const cur = useStore((st) => (st.currentId ? st.tracks[st.currentId] : undefined));
  const an = cur?.analysis;
  const grid = s.sync && !!an && an.bpm > 0 && an.beatConfidence >= 0.3;
  const [name, setName] = useState('');
  const files = useRef<HTMLInputElement>(null);
  const target = useRef<Voice>('kick');
  const len = s.pattern.len;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button id="drums-toggle" onClick={() => (s.drumsOn ? studio.stopDrums() : void studio.startDrums())}
          className={`h-12 min-w-[130px] rounded-full px-6 text-[15px] font-semibold transition active:scale-95 ${s.drumsOn ? 'bg-lime text-ink-950' : 'bg-white/10 text-white ring-1 ring-white/15 hover:bg-white/15'}`}>{s.drumsOn ? '■ Stop drums' : '▶ Start drums'}</button>
        <p className="min-w-0 flex-1 text-[12px] text-white/50" data-testid="drums-status">
          {grid ? `Locked to “${cur!.title}” at ${an!.bpm.toFixed(1)} BPM. Follows tempo changes.` : s.sync && cur ? 'This track has no steady beat to follow, so the drums free-run at the BPM below.' : `Free-running at ${s.bpm} BPM.`}
        </p>
      </div>

      <Card title="Pattern">
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Preset" className="h-9 rounded-full bg-white/[0.07] px-3 text-[13px] text-white ring-1 ring-white/10" value={s.pattern.builtin ? s.pattern.id.replace(/\d+$/, '') : ''} onChange={(e) => e.target.value && patternActions.setPreset(e.target.value)}>
            <option value="">{s.pattern.builtin ? '' : s.pattern.name}</option>
            {PRESET_INFO.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Btn on={len === 16} onClick={() => patternActions.setLen(16)}>4 × 4</Btn>
          <Btn on={len === 32} onClick={() => patternActions.setLen(32)}>4 × 8</Btn>
          <Btn onClick={patternActions.clear}>Clear</Btn>
        </div>
        <div className="overflow-x-auto pb-1">
          <div className="min-w-max space-y-1" role="group" aria-label="Step sequencer">
            {VOICES.map((v) => {
              const muted = s.mute.includes(v), solo = s.solo.includes(v);
              return (
                <div key={v} className="flex items-center gap-1.5">
                  <button onClick={() => studio.hitLive(v)} className="w-[78px] shrink-0 whitespace-nowrap text-left text-[11px] text-white/70 hover:text-white" title={`Play ${VOICE_LABEL[v]} now`}>{VOICE_LABEL[v]}</button>
                  <button aria-pressed={muted} onClick={() => patternActions.toggleMute(v)} className={`h-7 w-7 rounded text-[11px] font-bold ${muted ? 'bg-red-500/80 text-white' : 'bg-white/10 text-white/50'}`} title="Mute">M</button>
                  <button aria-pressed={solo} onClick={() => patternActions.toggleSolo(v)} className={`h-7 w-7 rounded text-[11px] font-bold ${solo ? 'bg-lime text-ink-950' : 'bg-white/10 text-white/50'}`} title="Solo">S</button>
                  <div className="flex gap-[3px]">
                    {s.pattern.steps[v].map((x, i) => (
                      <button key={i} aria-label={`${VOICE_LABEL[v]} step ${i + 1}`} aria-pressed={x > 0} onClick={() => patternActions.toggle(v, i)}
                        className={`h-6 w-[17px] rounded-[4px] transition ${x > 0 ? (muted ? 'bg-white/30' : 'bg-lime') : i % 4 === 0 ? 'bg-white/[0.13]' : 'bg-white/[0.06]'} ${s.drumsOn && s.liveStep === i ? 'ring-2 ring-white' : ''} ${i % 4 === 3 ? 'mr-1' : ''}`} />
                    ))}
                  </div>
                  <input type="range" className="ab-range w-14" min={0} max={1} step={0.01} value={s.voiceVol[v]} aria-label={`${VOICE_LABEL[v]} volume`} style={{ ['--fill' as string]: `${s.voiceVol[v] * 100}%` }} onChange={(e) => setStudio({ voiceVol: { ...s.voiceVol, [v]: Number(e.target.value) } })} />
                  {s.voiceSample[v]
                    ? <button className="text-[10px] text-lime" onClick={() => studio.clearVoiceSample(v)} title="Back to the built-in sound">own ×</button>
                    : <button className="text-[10px] text-white/60 hover:text-white" onClick={() => { target.current = v; files.current?.click(); }} title="Use your own sample for this voice">sample</button>}
                </div>
              );
            })}
          </div>
        </div>
        <input ref={files} type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void studio.assignSample({ voice: target.current }, f); e.target.value = ''; }} />
      </Card>

      <Card title="Feel">
        <Slider label="Volume" value={s.drumVol} onChange={(v) => studio.setDrumVolume(v)} id="drum-vol" />
        <Slider label="Swing" value={s.swing} max={1} onChange={(v) => setStudio({ swing: v })} />
        <Slider label={grid ? 'Tempo (following the track)' : 'Tempo'} value={s.bpm} min={60} max={200} step={1} fmt={(v) => `${v} BPM`} onChange={(v) => setStudio({ bpm: v })} />
        <label className="flex items-center justify-between text-[13px] text-white/70"><span>Follow the track’s beat grid</span><input type="checkbox" role="switch" className="h-5 w-5 accent-lime" checked={s.sync} onChange={(e) => setStudio({ sync: e.target.checked })} /></label>
      </Card>

      <Card title="My patterns">
        <div className="flex gap-2"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this pattern" className="h-9 min-w-0 flex-1 rounded-full bg-black/40 px-4 text-[13px] ring-1 ring-white/10" maxLength={30} /><Btn onClick={() => { patternActions.save(name); setName(''); }}>Save</Btn></div>
        {s.saved.length === 0 ? <p className="text-[12px] text-white/60">Nothing saved yet.</p> : s.saved.map((p) => (
          <div key={p.id} className="flex items-center justify-between rounded-xl bg-black/25 px-3 py-2 text-[13px]"><button className="truncate text-left hover:text-lime" onClick={() => patternActions.load(p.id)}>{p.name} <span className="text-white/60">· {p.len === 16 ? '4×4' : '4×8'}</span></button><button aria-label={`Delete ${p.name}`} onClick={() => patternActions.remove(p.id)} className="text-white/60 hover:text-red-400"><TrashIcon size={15} /></button></div>
        ))}
      </Card>
    </div>
  );
}

// ───────────────────────── Pads ─────────────────────────
function PadsTab() {
  const s = useStudio();
  const [edit, setEdit] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const forPad = useRef(0);
  const [now, setNow] = useState(0);
  useEffect(() => { const h = setInterval(() => setNow(performance.now()), 90); return () => clearInterval(h); }, []);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement;
      if (el.closest('input[type="text"], input[type="search"], textarea, select, [contenteditable]')) return;
      const i = PAD_KEYS.indexOf(e.key.toLowerCase());
      if (i >= 0) { e.preventDefault(); void studio.firePad(i); }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);
  const label = (i: number) => { const a = s.pads[i]; return a.sampleId ? a.name || 'Sample' : a.sound ? PAD_SOUNDS.find((p) => p.id === a.sound)!.label : 'Empty'; };
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-4 gap-2.5" role="group" aria-label="Performance pads">
        {s.pads.map((a, i) => {
          const hot = s.padFlash[i] > 0 && now - s.padFlash[i] < 220;
          const empty = !a.sound && !a.sampleId;
          return (
            <div key={i} className="relative">
              <button id={`pad-${i}`} onPointerDown={(e) => { e.preventDefault(); void studio.firePad(i); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void studio.firePad(i); } }}
                aria-keyshortcuts={PAD_KEYS[i].toUpperCase()}
                className={`aspect-square w-full select-none rounded-2xl text-[12.5px] font-semibold leading-tight transition active:scale-95 ${hot ? 'bg-lime text-ink-950 shadow-[0_0_30px_rgba(182,255,59,0.5)]' : empty ? 'border border-dashed border-white/15 text-white/60 hover:bg-white/5' : 'bg-white/[0.09] text-white ring-1 ring-white/10 hover:bg-white/[0.16]'}`}>
                <span className="block px-1">{label(i)}</span>
                <span aria-hidden="true" className="mt-1 block font-mono text-[10px] opacity-60">{PAD_KEYS[i].toUpperCase()}</span>
              </button>
              {edit && (
                <div className="absolute inset-x-0 -bottom-1 z-10 translate-y-full space-y-1 rounded-xl bg-ink-800 p-1.5 shadow-xl ring-1 ring-white/10">
                  <select aria-label={`Sound for pad ${i + 1}`} className="w-full rounded-lg bg-black/40 px-1.5 py-1 text-[11px]" value={a.sound ?? ''} onChange={(e) => studio.setPadSound(i, e.target.value as PadSound | '')}>
                    <option value="">{a.sampleId ? 'My sample' : 'Empty'}</option>
                    {PAD_SOUNDS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                  <button className="w-full rounded-lg bg-white/10 py-1 text-[11px] hover:bg-white/20" onClick={() => { forPad.current = i; file.current?.click(); }}>Load sample…</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <input ref={file} type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void studio.assignSample({ pad: forPad.current }, f); e.target.value = ''; }} />
      <div className={`flex flex-wrap items-center justify-between gap-3 ${edit ? 'pt-28' : ''}`}>
        <Quantise />
        <Btn on={edit} onClick={() => setEdit(!edit)} id="pads-edit">{edit ? 'Done' : 'Assign sounds'}</Btn>
      </div>
      <Card title="MIDI controller (optional)" hint="Uses the browser’s Web MIDI. Pad notes 36–47 map to the twelve pads. Not supported in every browser.">
        <Btn onClick={() => void studio.connectMidi()}>Connect controller</Btn>
        {s.midi && <p className="text-[12px] text-white/55">{s.midi}</p>}
      </Card>
      <p className="text-[11.5px] leading-relaxed text-white/60">Built-in sounds are synthesised live (the crowd and siren are imitations, not recordings). Load your own samples on any pad (up to 30 s). Keys: 6 7 8 9 / Q W E R / Z X C V. (1–5 play drums everywhere.)</p>
    </div>
  );
}

// ───────────────────────── Tags ─────────────────────────
function TagsTab() {
  const s = useStudio();
  const [open, setOpen] = useState<string | null>(null);
  const [coll, setColl] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const [secs, setSecs] = useState(0);
  const [target, setTarget] = useState(s.collections[0]?.id ?? 'mine');
  useEffect(() => {
    if (!s.recording) { setSecs(0); return; }
    const t0 = performance.now(); const h = setInterval(() => setSecs((performance.now() - t0) / 1000), 200);
    return () => clearInterval(h);
  }, [s.recording]);
  const modes = Object.keys(TAG_MODE_LABEL) as TagMode[];
  const toggleMode = (m: TagMode) => setStudio({ modes: s.modes.includes(m) ? s.modes.filter((x) => x !== m) : [...s.modes, m] });
  return (
    <div className="space-y-4">
      <Card title="Collections" hint="Tick the collections that may be used for automatic tags. (The app has one live queue rather than named playlists, so collections are the way to choose which tags a set uses.)">
        <div className="flex flex-wrap gap-2">
          {s.collections.map((c) => (
            <span key={c.id} className="inline-flex items-center gap-1">
              <Btn on={s.activeCollections.includes(c.id)} onClick={() => setStudio({ activeCollections: s.activeCollections.includes(c.id) ? s.activeCollections.filter((x) => x !== c.id) : [...s.activeCollections, c.id] })}>{c.name} · {s.tags.filter((t) => t.collection === c.id).length}</Btn>
              {c.id !== 'mine' && <button aria-label={`Delete collection ${c.name}`} onClick={() => void studio.deleteCollection(c.id)} className="text-white/60 hover:text-red-400"><TrashIcon size={14} /></button>}
            </span>
          ))}
        </div>
        <div className="flex gap-2"><input value={coll} onChange={(e) => setColl(e.target.value)} placeholder="New collection" className="h-9 min-w-0 flex-1 rounded-full bg-black/40 px-4 text-[13px] ring-1 ring-white/10" maxLength={24} /><Btn onClick={() => { studio.addCollection(coll); setColl(''); }}>Add</Btn></div>
      </Card>

      <Card title="Add a tag" hint="Import any short audio file (up to 20 s) or record your own voice. Recording asks for microphone permission and stays on this device.">
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Collection to add to" className="h-9 rounded-full bg-white/[0.07] px-3 text-[13px] ring-1 ring-white/10" value={target} onChange={(e) => setTarget(e.target.value)}>{s.collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <Btn onClick={() => file.current?.click()} id="tag-import">Import audio…</Btn>
          <Btn on={s.recording} onClick={() => (s.recording ? void studio.stopRecording(target) : void studio.startRecording())} id="tag-record">{s.recording ? `■ Stop (${secs.toFixed(1)}s)` : '● Record'}</Btn>
        </div>
        <input ref={file} id="tag-file" type="file" accept="audio/*" multiple hidden onChange={async (e) => { for (const f of Array.from(e.target.files ?? [])) await studio.importTag(f, target); e.target.value = ''; }} />
      </Card>

      <Card title={`Tags (${s.tags.length})`}>
        {s.tags.length === 0 && <p className="text-[12.5px] text-white/60">No tags yet. Import or record one above.</p>}
        {s.tags.map((t) => (
          <div key={t.id} className="rounded-xl bg-black/25 p-3" data-testid="tag-row">
            <div className="flex items-center gap-2">
              <button className="min-w-0 flex-1 truncate text-left text-[14px] font-medium" onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>{t.name} <span className="font-mono text-[11px] text-white/60">{t.duration.toFixed(1)}s · {s.collections.find((c) => c.id === t.collection)?.name}</span></button>
              <Btn onClick={() => void studio.previewTag(t.id)} title="Hear it privately in your headphones">Preview</Btn>
              <Btn tone="lime" onClick={() => void studio.playTag(t.id)} title="Play over the mix now">Play</Btn>
              <button aria-label={`Delete ${t.name}`} onClick={() => void studio.deleteTag(t.id)} className="text-white/60 hover:text-red-400"><TrashIcon size={16} /></button>
            </div>
            {open === t.id && (
              <div className="mt-3 space-y-2.5 border-t border-white/[0.06] pt-3">
                <Slider label="Volume" value={t.volume} max={1.5} onChange={(v) => studio.updateTag(t.id, { volume: v })} />
                <div className="grid grid-cols-2 gap-3">
                  <Slider label="Fade in" value={t.fadeIn} max={1.5} fmt={(v) => `${v.toFixed(2)}s`} onChange={(v) => studio.updateTag(t.id, { fadeIn: v })} />
                  <Slider label="Fade out" value={t.fadeOut} max={1.5} fmt={(v) => `${v.toFixed(2)}s`} onChange={(v) => studio.updateTag(t.id, { fadeOut: v })} />
                  <Slider label="Reverb" value={t.reverb} onChange={(v) => studio.updateTag(t.id, { reverb: v })} />
                  <Slider label="Echo" value={t.echo} onChange={(v) => studio.updateTag(t.id, { echo: v })} />
                </div>
                <Slider label="Pitch (also changes speed)" value={t.pitch} min={-12} max={12} step={1} fmt={(v) => `${v > 0 ? '+' : ''}${v} st`} onChange={(v) => studio.updateTag(t.id, { pitch: v })} />
                <div className="flex flex-wrap gap-2 pt-1">
                  <Btn onClick={() => studio.queueTag(t.id, 'before')} title="Ends just as the next track comes in">Before next track</Btn>
                  <Btn onClick={() => studio.queueTag(t.id, 'instrumental')} title="Over the next instrumental part of this track">Next instrumental</Btn>
                  <Btn onClick={() => studio.queueTag(t.id, 'between')} title="In the middle of the next mix">During the mix</Btn>
                </div>
              </div>
            )}
          </div>
        ))}
        {s.tagPlaying && <p className="text-[12px] text-lime">▶ Playing “{s.tagPlaying}”</p>}
      </Card>

      <Card title="Automatic placement" hint="Tags are only placed where no vocal is expected, aligned to a bar of the playing track, and the music dips slightly underneath. Vocal detection is an estimate, not perfect.">
        <label className="flex items-center justify-between"><span className="text-[14px] font-medium">Place tags automatically</span><input type="checkbox" role="switch" className="h-5 w-5 accent-lime" checked={s.auto} onChange={(e) => setStudio({ auto: e.target.checked })} id="tags-auto" /></label>
        <div className="grid gap-1.5">
          {modes.map((m) => <label key={m} className="flex items-center gap-2 text-[13px] text-white/75"><input type="checkbox" className="h-4 w-4 accent-lime" checked={s.modes.includes(m)} onChange={() => toggleMode(m)} />{TAG_MODE_LABEL[m]}</label>)}
        </div>
        <Slider label="One tag every" value={s.every} min={1} max={10} step={1} fmt={(v) => `${v} track${v > 1 ? 's' : ''}`} onChange={(v) => setStudio({ every: v })} />
        <label className="flex items-center justify-between text-[13px] text-white/70"><span>Randomise which tag and where</span><input type="checkbox" role="switch" className="h-5 w-5 accent-lime" checked={s.random} onChange={(e) => setStudio({ random: e.target.checked })} /></label>
        <label className="flex items-center justify-between text-[13px] text-white/70"><span>Dip the music under tags</span><input type="checkbox" role="switch" className="h-5 w-5 accent-lime" checked={s.duck} onChange={(e) => setStudio({ duck: e.target.checked })} /></label>
        <Slider label="Tag level" value={s.tagVol} onChange={(v) => { setStudio({ tagVol: v }); if (studio.ctx) studio.tagBus.gain.setTargetAtTime(v, studio.ctx.currentTime, 0.03); }} />
      </Card>
    </div>
  );
}

// ───────────────────────── Panel ─────────────────────────
export function StudioPanel() {
  const tab = useStudio((s) => s.tab);
  const message = useStudio((s) => s.message);
  const status = useStore((s) => s.snapshot.status);
  useEffect(() => { if (!message) return; const t = setTimeout(() => setStudio({ message: '' }), 6000); return () => clearTimeout(t); }, [message]);
  return (
    <div className="space-y-4" data-testid="studio">
      <div className="grid grid-cols-5 gap-1 rounded-full bg-black/40 p-1 ring-1 ring-white/[0.06]" role="tablist" aria-label="Studio tools">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setStudio({ tab: t.id })} id={`studio-tab-${t.id}`}
            className={`rounded-full px-2 py-2 text-[12.5px] font-medium transition ${tab === t.id ? 'bg-lime text-ink-950' : 'text-white/60 hover:text-white'}`}>{t.label}</button>
        ))}
      </div>
      {status === 'idle' && <p className="rounded-xl bg-white/[0.05] px-3 py-2 text-[12px] text-white/55">Studio sounds play through the Auto DJ engine. Press play on a track and everything here becomes live.</p>}
      {message && <p role="status" className="rounded-xl bg-lime/10 px-3 py-2 text-[12.5px] text-lime ring-1 ring-lime/25" data-testid="studio-msg">{message}</p>}
      {tab === 'style' && <StyleTab />}
      {tab === 'fx' && <FxTab />}
      {tab === 'drums' && <DrumsTab />}
      {tab === 'pads' && <PadsTab />}
      {tab === 'tags' && <TagsTab />}
    </div>
  );
}
