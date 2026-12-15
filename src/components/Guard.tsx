import { Component, type ReactNode } from 'react';

/**
 * Keeps a rendering problem inside one panel. Without it React unmounts the whole app on an uncaught render error,
 * and the app's cleanup would stop the music. Playback never depends on any panel being drawable.
 */
export class Guard extends Component<{ name: string; children: ReactNode; inline?: boolean }, { error: string | null; n: number }> {
  state = { error: null as string | null, n: 0 };
  static getDerivedStateFromError(e: unknown) { return { error: String((e as Error)?.message ?? e) }; }
  componentDidCatch(e: unknown) { console.warn(`[afterbeat] ${this.props.name} failed to draw; playback is unaffected`, e); }
  render() {
    if (this.state.error === null) return <div key={this.state.n} className={this.props.inline ? 'contents' : undefined}>{this.props.children}</div>;
    return (
      <div role="alert" className="m-3 rounded-2xl bg-amber-400/10 p-4 text-sm ring-1 ring-amber-300/30">
        <p className="font-medium">The {this.props.name} hit a problem and was paused.</p>
        <p className="mt-1 text-white/70">Your music is still playing. Some data may be damaged; re-importing the song usually fixes it.</p>
        <button onClick={() => this.setState((s) => ({ error: null, n: s.n + 1 }))} className="mt-3 h-9 rounded-full bg-lime px-4 text-[13px] font-semibold text-ink-950">Try again</button>
      </div>
    );
  }
}
