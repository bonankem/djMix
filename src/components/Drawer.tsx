import { useEffect, useRef } from 'react';
import { CloseIcon } from './Icons';

/**
 * Side drawer. `modeless` drawers (All music) don't dim or block the screen behind them, so you can keep
 * operating the decks while you browse; Esc or the close button dismisses them.
 */
export function Drawer({ open, onClose, title, children, wide, modeless }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean; modeless?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  // keyboard users: move focus into the panel when it opens and give it back to the opener when it closes
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const id = window.setTimeout(() => panel.current?.focus({ preventScroll: true }), 30);
    return () => { clearTimeout(id); if (opener && document.contains(opener)) opener.focus({ preventScroll: true }); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  return (
    <div className={`fixed inset-0 z-40 pointer-events-none`} aria-hidden={!open}>
      {!modeless && <div onClick={onClose} className={`absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300 ${open ? 'pointer-events-auto opacity-100' : 'opacity-0'}`} />}
      <div
        ref={panel} tabIndex={-1}
        {...({ inert: open ? undefined : '' } as object)}
        role="dialog" aria-modal={modeless ? undefined : true} aria-label={title}
        className={`absolute right-0 top-0 flex h-full outline-none w-full ${wide ? 'max-w-[600px]' : 'max-w-[440px]'} flex-col border-l border-white/[0.07] bg-ink-900/95 shadow-2xl backdrop-blur-xl transition-transform duration-300 ease-out ${open ? 'pointer-events-auto translate-x-0' : 'translate-x-full'}`}
      >
        <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
          <h2 className="font-display text-lg font-semibold">{title}</h2>
          <button onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full text-white/60 hover:bg-white/10 hover:text-white" aria-label="Close"><CloseIcon size={18} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5">{open && children}</div>
      </div>
    </div>
  );
}
