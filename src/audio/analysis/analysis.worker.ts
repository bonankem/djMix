import { analyseSamples } from './dsp';

self.onmessage = (e: MessageEvent<{ id: string; samples: Float32Array; sampleRate: number }>) => {
  const { id, samples, sampleRate } = e.data;
  try {
    const analysis = analyseSamples(samples, sampleRate);
    (self as unknown as Worker).postMessage({ id, analysis });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
