import { useRef, useState } from 'react';
import { sfx, useSfx } from '../audio/dj/sfx';
import { dj } from '../audio/dj/engine';
import { Btn } from './controls';

const COLORS = ['#ffb020', '#ff5a5a', '#2fd6ff', '#c36bff', '#3ddc84', '#ff62b4', '#f2e03a', '#6c8bff'];

/**
 * The DJ's sound-effect row: big buttons, always on screen. Press one and its sound plays at once.
 * A button with no sound yet opens the file chooser. EDIT shows the controls to change a sound, rename a button or remove it,
 * and + adds another button, so the row grows with the sounds you collect.
 */
export function Sfx() {
  const buttons = useSfx((s) => s.buttons);
  const busy = useSfx((s) => s.busy);
  const [edit, setEdit] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const target = useRef<string | null>(null);

  const choose = (id: string) => { target.current = id; picker.current?.click(); };

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-white/10 bg-[#0d1116] px-3 py-1.5" role="group" aria-label="Sound effects">
      <span className="mr-1 text-[11px] font-extrabold tracking-widest text-white/55">SFX</span>
      <input
        ref={picker} type="file" accept="audio/*" className="hidden" aria-hidden="true" tabIndex={-1}
        onChange={async (e) => { const f = e.target.files?.[0], id = target.current; e.target.value = ''; if (f && id) { const ok = await sfx.setFile(id, f); if (ok && !edit) void sfx.play(id); } }}
      />
      {buttons.map((b, i) => {
        const color = COLORS[i % COLORS.length], empty = !b.file, loading = busy.includes(b.id);
        return (
          <div key={b.id} className="flex items-center gap-0.5">
            {edit ? (
              <input
                value={b.label} onChange={(e) => sfx.rename(b.id, e.target.value)} aria-label="Button name" maxLength={18}
                className="h-10 w-[120px] rounded-md border border-white/25 bg-black/30 px-2 text-center text-[12.5px] font-bold text-white"
              />
            ) : (
              <button
                type="button"
                onPointerDown={(e) => { if (e.button !== 0) return; if (empty) return; e.preventDefault(); void dj.resume(); void sfx.play(b.id); }}
                onClick={() => { if (empty) choose(b.id); }}
                onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && !empty) { e.preventDefault(); void sfx.play(b.id); } }}
                className="h-10 min-w-[96px] select-none rounded-md px-4 text-[13px] font-extrabold tracking-wide text-black shadow-md transition active:translate-y-px active:brightness-90"
                style={{ background: empty ? 'transparent' : color, border: empty ? `2px dashed ${color}` : '2px solid transparent', color: empty ? color : '#06080a' }}
                title={empty ? `${b.label}: no sound yet. Click to choose an audio file.` : `${b.label}: ${b.file}`}
              >{loading ? '…' : b.label}{empty && !loading && <span className="ml-1 text-[11px] font-bold opacity-80">+ add sound</span>}</button>
            )}
            {edit && (
              <>
                <Btn className="!h-10 !px-2 !text-[11.5px]" onClick={() => choose(b.id)} title={b.file ? `Sound: ${b.file}. Click to choose a different file.` : 'Choose the sound file for this button'}>{b.file ? 'CHANGE' : 'ADD SOUND'}</Btn>
                <Btn className="!h-10 !min-w-0 !px-2 !text-[12px] hover:!text-red-300" onClick={() => void sfx.remove(b.id)} aria-label={`Remove ${b.label}`} title="Remove this button and its sound">✕</Btn>
              </>
            )}
          </div>
        );
      })}
      <Btn className="!h-10 !px-3 !text-[16px]" onClick={() => { const id = sfx.add(); setEdit(true); void id; }} title="Add another sound button">+</Btn>
      <Btn className="!h-8 !px-2.5 !text-[11.5px]" pressed={edit} onClick={() => setEdit((v) => !v)} title="Rename buttons, change their sound files or remove them">{edit ? 'DONE' : 'EDIT'}</Btn>
    </div>
  );
}
