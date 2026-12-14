import { cleanDevices, isPresent, previewBlockedReason, previewStart, sameDevice } from '../src/audio/outputLogic';

let fail = 0;
const check = (n: string, ok: boolean, i = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${i}`); if (!ok) fail++; };

const raw = [
  { deviceId: 'default', label: 'Default - Speakers' }, { deviceId: 'communications', label: 'Communications' },
  { deviceId: 'aaa', label: 'JBL Flip 6' }, { deviceId: 'bbb', label: '' },
];
const devs = cleanDevices(raw);
check('virtual devices dropped', devs.length === 2 && devs[0].id === 'aaa', JSON.stringify(devs));
check('unnamed device gets a label', devs[1].label.length > 0, devs[1].label);
check('default is always present', isPresent('default', []) && isPresent('', []));
check('removed device is missing', !isPresent('zzz', devs) && isPresent('aaa', devs));
check('same device detected', sameDevice('aaa', 'aaa') && !sameDevice('default', 'default') && !sameDevice('aaa', ''));

const ok = { split: false, hpId: 'bbb', hpState: 'ok' as const, hpSinkSupported: true };
check('preview allowed with a connected second device', previewBlockedReason(ok) === null);
check('preview blocked without a headphone device', !!previewBlockedReason({ ...ok, hpId: '', hpState: 'none' }));
check('preview blocked when headphones are the main device', !!previewBlockedReason({ ...ok, hpState: 'same' }));
check('preview blocked when headphones disconnected', !!previewBlockedReason({ ...ok, hpState: 'missing' }));
check('preview blocked when browser cannot route', !!previewBlockedReason({ ...ok, hpSinkSupported: false }));
check('split mode allows preview without a second device', previewBlockedReason({ split: true, hpId: '', hpState: 'none', hpSinkSupported: false }) === null);

check('preview starts at measured intro end', previewStart({ duration: 240, introEnd: 32 }, 240) === 32);
check('preview falls back to 30 %', Math.abs(previewStart({ duration: 200, introEnd: 0 }, 200) - 60) < 1e-9);
check('preview start stays inside short tracks', previewStart(undefined, 8) <= 3);
check('preview ignores a late "intro end"', previewStart({ duration: 100, introEnd: 90 }, 100) === 30);

if (fail) { console.error(`${fail} FAILED`); throw new Error('tests failed'); }
