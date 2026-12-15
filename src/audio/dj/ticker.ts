/**
 * A timer that keeps its pace when the tab is in the background. Browsers slow `setInterval` on the page thread to once a
 * second for hidden tabs; a dedicated worker is not throttled, so the deck clock and Auto-DJ keep their timing.
 * Falls back to a plain `setInterval` where workers cannot be created.
 */
export function startTicker(fn: () => void, ms: number): () => void {
  try {
    const src = `let t=setInterval(()=>postMessage(0),${Math.max(5, Math.round(ms))});onmessage=()=>{clearInterval(t);close()}`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    URL.revokeObjectURL(url);
    w.onmessage = () => { try { fn(); } catch (e) { console.warn('[afterbeat] ticker callback failed', e); } };
    w.onerror = () => { /* a blocked worker just stops ticking; the fallback below covers construction failures only */ };
    return () => { try { w.postMessage(0); } catch { /* gone */ } w.terminate(); };
  } catch {
    const h = window.setInterval(() => { try { fn(); } catch (e) { console.warn('[afterbeat] ticker callback failed', e); } }, ms);
    return () => clearInterval(h);
  }
}
