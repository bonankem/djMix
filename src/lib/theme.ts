import { create } from 'zustand';

export type Theme = 'dark' | 'light';
const KEY = 'afterbeat.theme';

function initial(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch { /* private mode */ }
  return 'dark';
}

function apply(t: Theme) {
  const el = document.documentElement;
  el.classList.toggle('light', t === 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'light' ? '#f8f7f5' : '#07080a');
}

export const useTheme = create<{ theme: Theme; toggle(): void }>((set, get) => ({
  theme: initial(),
  toggle: () => {
    const theme: Theme = get().theme === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(KEY, theme); } catch { /* private mode */ }
    apply(theme);
    set({ theme });
  },
}));

apply(useTheme.getState().theme);   // before the first paint
