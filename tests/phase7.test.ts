import { mediaProblem } from '../src/audio/mediaCheck';
import { nextChunkSize } from '../src/lib/pacing';

let fail = 0;
const check = (n: string, ok: boolean, i = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${i}`); if (!ok) fail++; };

// ── an incoming file must be verified before it can become audible ──
check('a healthy song passes', mediaProblem(240, 240) === null);
check('unknown expected length passes', mediaProblem(200, 0) === null && mediaProblem(200, NaN) === null);
check('VBR estimate a few percent off still passes', mediaProblem(228, 240) === null && mediaProblem(252, 240) === null);
check('short jingles are fine', mediaProblem(1.0, 1.0) === null);
check('NaN / Infinity / zero duration is rejected', !!mediaProblem(NaN, 200) && !!mediaProblem(Infinity, 200) && !!mediaProblem(0, 200));
check('a file with only milliseconds of audio is rejected', !!mediaProblem(0.003, 40));
check('a file cut to less than half its measured length is rejected', !!mediaProblem(30, 240) && !!mediaProblem(100, 240));
check('a file just over half is kept (browser estimates vary)', mediaProblem(130, 240) === null);

// ── import pacing: slices stay short whatever the browser's per-file cost ──
check('quick slices grow the batch', nextChunkSize(40, 5) === 60);
check('slow slices shrink it', nextChunkSize(100, 120) === 60);
check('in-budget slices keep it', nextChunkSize(80, 25) === 80);
check('never below 20 or above 200', nextChunkSize(20, 900) === 20 && nextChunkSize(200, 1) === 200);
let c = 40; for (let i = 0; i < 30; i++) c = nextChunkSize(c, c * 2); // 2 ms per file
const settled = c;
c = 40; for (let i = 0; i < 30; i++) c = nextChunkSize(c, c * 0.5);   // 0.5 ms per file
check('converges to a 15-40 ms slice for slow (2 ms/file) and fast (0.5 ms/file) disks', settled * 2 >= 15 && settled * 2 <= 40 && c * 0.5 >= 15 && c * 0.5 <= 40, `slow ${settled} files = ${settled * 2} ms, fast ${c} files = ${c * 0.5} ms`);

if (fail) { console.error(`${fail} FAILED`); throw new Error('tests failed'); }
console.log('phase 7 pure tests passed');
