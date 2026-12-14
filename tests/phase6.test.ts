import { classifyPath, kindOf, previewOrg, suggestMode } from '../src/lib/folderOrg';
import { folderLevel, folderParts, groupBy, inScope, renameCollectionPatches, setGenrePatches, recentlyPlayed } from '../src/lib/library';
import { genreOf, type TrackRecord } from '../src/types';

let fail = 0;
const check = (n: string, ok: boolean, i = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${i}`); if (!ok) fail++; };

// ── folder → collection / genre ──
const a = classifyPath('Music', ['Party Songs', 'Amapiano'], 'parents');
check('Party Songs/Amapiano → collection + genre', a.collection === 'Party Songs' && a.category === 'Amapiano' && a.folder === 'Amapiano');
const b = classifyPath('Music', ['Party Songs', 'Amapiano', 'Vol 2', 'Live'], 'parents');
check('deeper folders keep the hierarchy', b.collection === 'Party Songs' && b.category === 'Amapiano' && b.folder === 'Amapiano/Vol 2/Live');
check('files directly in the root', classifyPath('Music', [], 'parents').collection === 'Music');
check('files directly in a collection (no genre)', classifyPath('Music', ['Gym'], 'parents').category === '');
const c = classifyPath('Party Songs', ['Amapiano'], 'collection');
check('chosen folder as one collection', c.collection === 'Party Songs' && c.category === 'Amapiano');
check('names and case are preserved, whitespace tidied', classifyPath('x', ['  Naija   Hits ', 'AfroBeats'], 'parents').collection === 'Naija Hits');
check('mode suggestion: parent of collections', suggestMode([2, 3, 1]) === 'parents');
check('mode suggestion: single collection', suggestMode([0, 1, 1]) === 'collection');
const pv = previewOrg('Music', [['A', 'x'], ['A', 'x'], ['A', 'y'], ['B']], 'parents');
check('preview counts', pv[0].collection === 'A' && pv[0].count === 3 && pv[0].genres[0].name === 'x' && pv[0].genres[0].count === 2 && pv[1].count === 1);

// ── file kinds ──
check('supported audio', ['a.mp3', 'b.WAV', 'c.m4a', 'd.ogg', 'e.flac', 'f.opus', 'g.aac'].every((n) => kindOf(n) === 'audio'));
check('unsupported audio reported separately', kindOf('x.wma') === 'unsupported-audio' && kindOf('x.ape') === 'unsupported-audio');
check('non-music and system files', kindOf('cover.jpg') === 'other' && kindOf('notes.txt') === 'other' && kindOf('.DS_Store') === 'ignored' && kindOf('Thumbs.db') === 'ignored' && kindOf('._song.mp3') === 'ignored');

// ── library helpers ──
let n = 0;
const T = (o: Partial<TrackRecord>): TrackRecord => ({ id: 't' + n++, fileName: 'f.mp3', title: 'T', artist: '', album: '', genre: '', duration: 0, mime: '', size: 1, addedAt: n, status: 'ready', persisted: true, ...o } as TrackRecord);
const lib = [
  T({ collection: 'Party', category: 'Amapiano', folder: 'Amapiano', genre: 'Pop', artist: 'Kabza' }),
  T({ collection: 'Party', category: 'Amapiano', folder: 'Amapiano/Vol 2', artist: 'Kabza', album: 'A1' }),
  T({ collection: 'Party', category: 'Afro', folder: 'Afro', artist: 'Burna' }),
  T({ collection: 'Gym', artist: 'DJ', genre: 'EDM' }),
  T({}),
];
check('folder genre wins over the tag', genreOf(lib[0]) === 'Amapiano');
check('user genre wins over everything', genreOf({ ...lib[0], genreUser: 'Gqom' }) === 'Gqom');
check('tag genre used when no folder genre', genreOf(lib[3]) === 'EDM');
const gp = groupBy(lib, 'collections');
check('collections grouped, individual files under "Imported files"', gp.find((g) => g.key === 'Party')?.count === 3 && gp.find((g) => g.key === 'Imported files')?.count === 1);
check('genres grouped by effective genre', groupBy(lib, 'genres').find((g) => g.key === 'Amapiano')?.count === 2);
check('artists grouped, unknown bucket', groupBy(lib, 'artists').find((g) => g.key === 'Kabza')?.count === 2 && !!groupBy(lib, 'artists').find((g) => g.key === 'Unknown artist'));
const root = folderLevel(lib, []);
check('folder root lists collections', root.folders.map((g) => g.key).join() === 'Gym,Imported files,Party' && root.here.length === 0);
const party = folderLevel(lib, ['Party']);
check('collection level lists sub-folders', party.folders.map((g) => `${g.key}:${g.count}`).join() === 'Afro:1,Amapiano:2' && party.total === 3);
const ama = folderLevel(lib, ['Party', 'Amapiano']);
check('subfolder drill-down: songs here vs deeper', ama.here.length === 1 && ama.folders[0].key === 'Vol 2' && ama.total === 2);
check('folderParts', folderParts(lib[1]).join('/') === 'Party/Amapiano/Vol 2');
const pls = [{ id: 'p1', trackIds: [lib[0].id, lib[3].id] }, { id: 'p2', trackIds: [lib[0].id] }];
check('a song can be in several playlists', inScope(lib[0], { kind: 'playlists', key: 'p1' }, pls, { added: 0 }) && inScope(lib[0], { kind: 'playlists', key: 'p2' }, pls, { added: 0 }) && !inScope(lib[1], { kind: 'playlists', key: 'p1' }, pls, { added: 0 }));
check('collection scope', lib.filter((t) => inScope(t, { kind: 'collections', key: 'Party' }, [], { added: 0 })).length === 3);
check('folder scope is recursive', lib.filter((t) => inScope(t, { kind: 'folders', key: '', path: ['Party', 'Amapiano'] }, [], { added: 0 })).length === 2);
const rn = renameCollectionPatches(lib, 'Party', 'Parties');
check('rename collection patches only that collection', Object.keys(rn).length === 3 && Object.values(rn).every((p) => p.collection === 'Parties') && Object.keys(renameCollectionPatches(lib, 'Party', '  ')).length === 0);
const sg = setGenrePatches([lib[0].id], ' Gqom ');
check('set genre / reset genre', sg[lib[0].id].genreUser === 'Gqom' && setGenrePatches(['x'], '').x.genreUser === undefined);
const rp = recentlyPlayed([{ ...lib[0], lastPlayed: 5 }, { ...lib[1], lastPlayed: 9 }, lib[2]]);
check('recently played: newest first, never-played excluded', rp.length === 2 && rp[0].id === lib[1].id);

// ── scale ──
const big: TrackRecord[] = [];
for (let i = 0; i < 20000; i++) big.push(T({ collection: 'C' + (i % 40), category: 'G' + (i % 13), folder: `G${i % 13}/${i % 5}`, artist: 'A' + (i % 900) }));
let t0 = performance.now();
const g1 = groupBy(big, 'artists'); const fl = folderLevel(big, ['C3']); const pvb = previewOrg('r', big.map((t) => (t.folder ?? '').split('/')), 'parents');
const ms = performance.now() - t0;
check('20,000 tracks group / drill / preview quickly', g1.length === 900 && fl.total === 500 && pvb.length > 0 && ms < 400, `${ms.toFixed(0)} ms`);

if (fail) { console.error(`${fail} FAILED`); throw new Error('tests failed'); }
console.log('phase 6 pure tests passed');
