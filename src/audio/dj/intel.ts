import type { Analysis, TrackRecord } from '../../types';
import { genreOf } from '../../types';
import { CURVE_STEP } from '../../types';

/**
 * Music intelligence from what a track says about itself: genre tags, title/artist/album/file-name keywords, version words
 * ("extended", "radio edit", "instrumental", "acapella", "loop", "live"…), well-known artists, eras and moods, combined with
 * the audio analysis. Pure functions; every conclusion carries the keywords that produced it so the UI can show real reasons.
 */
export type Family =
  | 'afrobeats' | 'amapiano' | 'afrohouse' | 'dancehall' | 'reggae' | 'reggaeton' | 'hiphop' | 'trap' | 'rnb' | 'soul' | 'pop'
  | 'house' | 'dance' | 'techno' | 'disco' | 'funk' | 'highlife' | 'gospel' | 'rock' | 'latin' | 'jazz' | 'kwaito' | 'gqom';
export type Mood = 'party' | 'chill' | 'romantic' | 'hype' | 'sad' | 'neutral';
export type Era = '70s' | '80s' | '90s' | '00s' | '10s' | '20s';

const KW: Record<Family, string[]> = {
  afrobeats: ['afrobeats', 'afrobeat', 'afropop', 'afro pop', 'afro-pop', 'naija', 'nigeria', 'lagos', 'alte', 'afro fusion', 'afrofusion', 'street pop', 'fuji'],
  amapiano: ['amapiano', 'piano', 'log drum', 'logdrum', 'private school', 'bacardi', 'south africa', 'jozi', 'soweto', 'mzansi'],
  afrohouse: ['afro house', 'afrohouse', 'afro-house', 'afro tech', 'afrotech', 'tribal house', 'deep tribal'],
  dancehall: ['dancehall', 'dance hall', 'ragga', 'riddim', 'jamaica', 'bashment'],
  reggae: ['reggae', 'roots', 'dub', 'ska', 'rocksteady'],
  reggaeton: ['reggaeton', 'reggaetón', 'perreo', 'latin trap', 'dembow'],
  hiphop: ['hip hop', 'hip-hop', 'hiphop', 'rap', 'boom bap', 'drill', 'grime', 'cypher'],
  trap: ['trap', 'drill', 'plug', 'rage'],
  rnb: ['r&b', 'rnb', 'r and b', 'rhythm and blues', 'neo soul', 'slow jam', 'contemporary r'],
  soul: ['soul', 'motown', 'gospel soul', 'northern soul'],
  pop: ['pop', 'top 40', 'chart', 'hits'],
  house: ['house', 'deep house', 'tech house', 'progressive house', 'electro house', 'garage', 'uk garage', 'ukg', 'bassline', 'club mix'],
  dance: ['dance', 'edm', 'electronic', 'electro', 'eurodance', 'trance', 'dubstep', 'dnb', 'drum and bass', 'festival'],
  techno: ['techno', 'minimal', 'hard techno', 'acid'],
  disco: ['disco', 'nu disco', 'nu-disco', 'boogie', 'italo'],
  funk: ['funk', 'funky', 'p-funk'],
  highlife: ['highlife', 'high life', 'juju', 'afro soul', 'afrosoul', 'palmwine', 'palm wine'],
  gospel: ['gospel', 'worship', 'praise', 'christian', 'hymn'],
  rock: ['rock', 'metal', 'punk', 'indie', 'grunge', 'alternative'],
  latin: ['latin', 'salsa', 'bachata', 'merengue', 'cumbia', 'kizomba', 'zouk'],
  jazz: ['jazz', 'bossa', 'swing', 'blues'],
  kwaito: ['kwaito'],
  gqom: ['gqom'],
};

/** artist (lower case, as it appears in tags) → family. Not exhaustive: a hint when the genre tag is empty or vague. */
const ARTISTS: Partial<Record<Family, string[]>> = {
  afrobeats: ['wizkid', 'burna boy', 'davido', 'rema', 'asake', 'ayra starr', 'tems', 'tiwa savage', 'fireboy', 'omah lay', 'ckay', 'joeboy', 'kizz daniel', 'olamide', 'yemi alade', 'mr eazi', 'tekno', 'patoranking', '2baba', 'p-square', 'psquare', 'flavour', 'd\'banj', 'dbanj', 'ruger', 'oxlade', 'victony', 'pheelz', 'bnxn', 'buju', 'young jonn', 'lojay', 'fave', 'zinoleesky', 'naira marley', 'seyi vibez', 'shallipopi', 'odumodublvck', 'libianca', 'mavins', 'timaya', 'phyno', 'runtown', 'kcee', 'skales', 'wande coal', 'iyanya', 'chike', 'johnny drille', 'adekunle gold', 'simi', 'bella shmurda', 'qing madi', 'tiwa', 'burna', 'black sherif', 'stonebwoy', 'king promise', 'kuami eugene', 'kidi', 'gyakie', 'sarkodie', 'medikal', 'camidoh'],
  amapiano: ['kabza de small', 'dj maphorisa', 'maphorisa', 'focalistic', 'uncle waffles', 'daliwonga', 'mas musiq', 'major league', 'young stunna', 'tyler icu', 'de mthuda', 'sir trill', 'tyla', 'musa keys', 'nkosazana daughter', 'mellow & sleazy', 'mellow and sleazy', 'vigro deep', 'scorpion kings', 'njelic', 'kelvin momo', 'felo le tee', 'dj stokie', 'amaroto', 'sha sha', 'shaun', 'lady du', 'tshwala bam', 'titom', 'yuppe', 'soa mattrix', 'kamo mphela', 'ceeka rsa', 'dbn gogo', 'kabza', 'dj jaivane', 'nia pearl', 'a-reece', 'eemoh', 'mellow'],
  dancehall: ['shatta wale', 'popcaan', 'vybz kartel', 'sean paul', 'shenseea', 'spice', 'skillibeng', 'beenie man', 'bounty killer', 'mavado', 'masicka', 'alkaline', 'koffee', 'jada kingdom', 'chronixx'],
  hiphop: ['drake', 'kendrick lamar', 'jay-z', 'jay z', 'kanye', 'ye', 'travis scott', '21 savage', 'future', 'j. cole', 'j cole', 'nas', 'eminem', '50 cent', 'lil wayne', 'nicki minaj', 'cardi b', 'megan thee stallion', 'tyler, the creator', 'snoop dogg', 'dr. dre', 'ice cube', 'notorious b.i.g', 'biggie', 'tupac', '2pac', 'ludacris', 'young thug', 'gunna', 'lil baby', 'a$ap rocky', 'migos', 'offset', 'nipsey hussle', 'meek mill', 'rick ross', 'dababy', 'roddy ricch', 'doja cat', 'burna boy ft', 'stormzy', 'dave', 'skepta', 'central cee', 'headie one'],
  rnb: ['sza', 'usher', 'beyoncé', 'beyonce', 'chris brown', 'the weeknd', 'brent faiyaz', 'summer walker', 'h.e.r.', 'alicia keys', 'rihanna', 'ne-yo', 'trey songz', 'jhene aiko', 'giveon', 'daniel caesar', 'kehlani', 'mary j. blige', 'aaliyah', 'tank', 'jacquees', 'bryson tiller', 'partynextdoor', 'khalid', 'miguel', 'ari lennox', 'victoria monét', 'muni long', 'lucky daye', 'coco jones', 'normani'],
  pop: ['taylor swift', 'dua lipa', 'ariana grande', 'ed sheeran', 'justin bieber', 'harry styles', 'olivia rodrigo', 'billie eilish', 'bruno mars', 'adele', 'lady gaga', 'katy perry', 'miley cyrus', 'selena gomez', 'shawn mendes', 'charlie puth', 'sam smith', 'lizzo', 'post malone', 'imagine dragons', 'coldplay'],
  house: ['calvin harris', 'david guetta', 'swedish house mafia', 'fisher', 'disclosure', 'kygo', 'avicii', 'tiësto', 'tiesto', 'martin garrix', 'black coffee', 'keinemusik', 'dom dolla', 'chris lake', 'meduza', 'purple disco machine', 'jax jones', 'sammy virji', 'mau p', 'honey dijon', 'fred again', 'peggy gou', 'john summit', 'gorgon city', 'duke dumont', 'cassius', 'daft punk', 'robin schulz', 'don diablo', 'afrojack', 'steve aoki', 'diplo', 'major lazer', 'marshmello', 'zedd', 'the chainsmokers', 'alok', 'vintage culture'],
  afrohouse: ['black coffee', 'dsk', 'caiiro', 'culoe de song', 'da capo', 'enoo napa', 'themba', 'shimza', 'sun-el musician', 'sun el musician', 'dj kent', 'hugel', 'bun xapa', 'rampa', 'adam port', '&me', 'keinemusik', 'ahmed spins'],
  disco: ['donna summer', 'bee gees', 'chic', 'earth, wind & fire', 'earth wind & fire', 'abba', 'gloria gaynor', 'kool & the gang', 'sister sledge', 'boney m', 'village people', 'chaka khan', 'diana ross', 'jamiroquai'],
  funk: ['james brown', 'parliament', 'funkadelic', 'prince', 'sly & the family stone', 'rick james', 'bootsy collins', 'zapp', 'cameo', 'earth wind'],
  soul: ['aretha franklin', 'marvin gaye', 'stevie wonder', 'al green', 'otis redding', 'sam cooke', 'etta james', 'bill withers', 'luther vandross', 'anita baker', 'whitney houston', 'sade', 'erykah badu', 'jill scott', 'lauryn hill', 'maxwell', 'd\'angelo', 'frank ocean'],
  reggae: ['bob marley', 'peter tosh', 'jimmy cliff', 'burning spear', 'damian marley', 'ub40', 'steel pulse', 'gregory isaacs', 'dennis brown', 'lucky dube', 'alpha blondy', 'tiken jah fakoly'],
  highlife: ['osadebe', 'victor olaiya', 'fela', 'sunny ade', 'ebenezer obey', 'king sunny', 'oliver de coque', 'flavour n\'abania', 'osita osadebe', 'rex lawson', 'ebo taylor', 'daddy lumba', 'kojo antwi', 'nana acheampong', 'amakye dede'],
  gospel: ['kirk franklin', 'tasha cobbs', 'sinach', 'nathaniel bassey', 'tope alabi', 'mercy chinwo', 'moses bliss', 'travis greene', 'maverick city', 'hillsong', 'bethel', 'cece winans', 'yolanda adams', 'ps ng'],
  latin: ['bad bunny', 'j balvin', 'daddy yankee', 'karol g', 'shakira', 'maluma', 'ozuna', 'rauw alejandro', 'anitta', 'peso pluma', 'luis fonsi', 'enrique iglesias', 'romeo santos', 'marc anthony'],
  rock: ['queen', 'led zeppelin', 'nirvana', 'metallica', 'ac/dc', 'foo fighters', 'u2', 'the rolling stones', 'beatles', 'pink floyd', 'guns n\' roses', 'linkin park', 'green day', 'oasis', 'red hot chili peppers', 'bon jovi'],
};
const ERA_ARTISTS: Record<Era, string[]> = {
  '70s': ['bee gees', 'abba', 'donna summer', 'stevie wonder', 'bob marley', 'earth, wind & fire', 'chic', 'fela'],
  '80s': ['michael jackson', 'prince', 'madonna', 'whitney houston', 'duran duran', 'a-ha', 'cyndi lauper', 'tina turner', 'phil collins', 'george michael', 'bon jovi', 'eurythmics', 'lionel richie', 'kool & the gang'],
  '90s': ['backstreet boys', 'nsync', '*nsync', 'spice girls', 'tlc', 'destiny\'s child', 'boyz ii men', 'notorious b.i.g', 'biggie', 'tupac', '2pac', 'aaliyah', 'mariah carey', 'celine dion', 'r. kelly', 'ginuwine', 'blackstreet', 'color me badd', 'p-square', '2baba', '2face', 'tuface', 'plantashun boiz', 'daddy showkey', 'lucky dube', 'oliver de coque', 'osadebe', 'mercy', 'yvonne', 'coolio', 'salt-n-pepa', 'montell jordan', 'brandy', 'monica'],
  '00s': ['beyoncé', 'beyonce', 'britney spears', 'rihanna', 'usher', 'chris brown', 'ne-yo', 'akon', 'sean paul', 'eminem', '50 cent', 'ludacris', 'lil wayne', 'kanye', 'justin timberlake', 'pussycat dolls', 'black eyed peas', 'timbaland', 'p-square', 'd\'banj', 'dbanj', 'wande coal', 'tuface', '2face', 'mo\'hits', 'timaya', 'sound sultan', 'bracket', 'kcee', 'banky w', 'asa'],
  '10s': ['wizkid', 'davido', 'burna boy', 'drake', 'adele', 'ed sheeran', 'bruno mars', 'the weeknd', 'cardi b', 'migos', 'future', 'travis scott', 'ckay', 'mr eazi', 'tekno', 'maleek berry'],
  '20s': ['rema', 'asake', 'ayra starr', 'tems', 'tyla', 'olivia rodrigo', 'doja cat', 'sza', 'fireboy', 'ruger', 'victony', 'shallipopi', 'seyi vibez', 'central cee', 'fred again'],
};
const ERA_KW: [Era, RegExp][] = [
  ['70s', /\b(70s|1970s|seventies)\b/], ['80s', /\b(80s|1980s|eighties)\b/], ['90s', /\b(90s|1990s|nineties)\b/],
  ['00s', /\b(00s|2000s|y2k|naughties|noughties)\b/], ['10s', /\b(10s|2010s)\b/], ['20s', /\b(20s|2020s)\b/],
];
const MOOD_KW: [Mood, string[]][] = [
  ['party', ['party', 'club', 'banger', 'turn up', 'turnt', 'bounce', 'dance', 'festival', 'anthem', 'celebrat', 'jollof', 'owambe', 'amapiano party', 'hype man', 'lit']],
  ['hype', ['hype', 'workout', 'gym', 'rage', 'drill', 'hard', 'savage', 'mosh', 'war', 'fire', 'energy']],
  ['chill', ['chill', 'lofi', 'lo-fi', 'acoustic', 'ambient', 'sleep', 'calm', 'relax', 'smooth', 'slow jam', 'sunset', 'beach', 'lounge', 'unplugged', 'slowed', 'reverb']],
  ['romantic', ['love', 'romance', 'romantic', 'baby', 'darling', 'kiss', 'wedding', 'heart', 'forever', 'be mine', 'my girl', 'lover', 'valentine']],
  ['sad', ['sad', 'cry', 'tears', 'heartbreak', 'broken', 'lonely', 'goodbye', 'miss you', 'alone', 'pain']],
];

export interface Flags {
  instrumental: boolean; acapella: boolean; remix: boolean; live: boolean; extended: boolean; radioEdit: boolean; intro: boolean;
  clean: boolean; explicit: boolean; slowed: boolean; spedUp: boolean; mashup: boolean; cover: boolean; skit: boolean;
  /** a DJ loop / tool / sample, not a song: never chosen as the next track */
  tool: boolean;
}
export interface Profile {
  families: Family[];
  primary: Family | null;
  mood: Mood;
  era: Era | null;
  flags: Flags;
  /** the words that led to each conclusion, for the reasons shown to the DJ */
  evidence: string[];
}

const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w: string) => new RegExp(`(^|[^a-z0-9])${esc(w)}($|[^a-z0-9])`, 'i');
const has = (h: string, w: string) => (w.length <= 3 ? wordRe(w).test(h) : h.includes(w));

const cache = new Map<string, Profile>();

export function profileOf(t: Pick<TrackRecord, 'id' | 'title' | 'artist' | 'album' | 'genre' | 'category' | 'genreUser' | 'fileName'> & { analysis?: Analysis }): Profile {
  const genre = genreOf(t).toLowerCase();
  const key = `${t.id}|${genre}|${t.title}|${t.artist}|${t.album}`;
  const hit = cache.get(key); if (hit) return hit;
  const title = `${t.title} ${t.fileName}`.toLowerCase(), artist = t.artist.toLowerCase(), album = (t.album || '').toLowerCase();
  const all = `${genre} ${title} ${artist} ${album}`;
  const score = new Map<Family, number>(); const ev: string[] = [];
  const bump = (f: Family, w: number, why: string) => { score.set(f, (score.get(f) ?? 0) + w); if (w >= 1 && !ev.includes(why)) ev.push(why); };
  for (const [fam, words] of Object.entries(KW) as [Family, string[]][]) {
    for (const w of words) {
      if (has(genre, w)) bump(fam, w.length <= 4 ? 2 : 3, `genre "${w}"`);       // the genre tag is the strongest signal
      else if (has(`${title} ${album}`, w) && w.length > 4) bump(fam, 1, `"${w}" in title`);
    }
  }
  for (const [fam, names] of Object.entries(ARTISTS) as [Family, string[]][]) for (const n of names) if (artist.includes(n)) { bump(fam, 1.6, `artist ${n}`); break; }
  // "piano" and "house" are weak on their own; "afro" + house together means afro house
  if (/\bafro\b/.test(`${genre} ${title}`) && (score.get('house') ?? 0) > 0) bump('afrohouse', 3, 'afro + house');
  else if (/\bafro\b/.test(genre) && !score.size) bump('afrobeats', 2, 'genre "afro"');
  const fams = [...score.entries()].filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1]).map(([f]) => f);
  const primary = fams[0] ?? null;

  const flags: Flags = {
    instrumental: /\b(instrumental|inst\.?|karaoke|no vocals)\b/.test(all),
    acapella: /\b(a ?cappella|acapella|acap|vocals only)\b/.test(all),
    remix: /\b(remix|rmx|refix|flip|bootleg|rework|re-edit|vip)\b/.test(all),
    live: /\b(live|unplugged|concert|session|performance)\b/.test(all),
    extended: /\b(extended|club mix|original mix|dj edit|long version|12"|12 inch|full version)\b/.test(all),
    radioEdit: /\b(radio edit|radio mix|radio version|short version|single version|clean edit)\b/.test(all),
    intro: /\b(intro|dj intro|dj friendly|dj version|mix[- ]?in)\b/.test(all) && !/\b(introduc|interlude)/.test(all),
    clean: /\b(clean)\b/.test(all), explicit: /\b(explicit|dirty|uncensored)\b/.test(all),
    slowed: /\b(slowed|slow ?down|reverb)\b/.test(all), spedUp: /\b(sped up|speed up|nightcore)\b/.test(all),
    mashup: /\b(mashup|mash-up|blend|medley)\b/.test(all), cover: /\b(cover|tribute)\b/.test(all),
    skit: /\b(skit|interlude|commentary|speech|sermon|ad lib|outro only)\b/.test(all),
    tool: /\b(loop|loops|tool|drum ?loop|bass ?loop|sample pack|stem|stems|one ?shot|fx|sfx|sweep|riser|drop pack|acapella tool|dj tool)\b/.test(`${title} ${genre}`) || (t.analysis ? t.analysis.duration > 0 && t.analysis.duration < 25 : false),
  };
  let era: Era | null = null;
  for (const [e, re] of ERA_KW) if (re.test(all)) { era = e; ev.push(`era ${e}`); break; }
  if (!era) for (const [e, names] of Object.entries(ERA_ARTISTS) as [Era, string[]][]) if (names.some((n) => artist.includes(n))) { era = e; break; }
  if (!era && /\b(throwback|old school|oldschool|classic|retro|vintage|nostalgi)/.test(all)) { era = '90s'; ev.push('throwback tag'); }

  let mood: Mood = 'neutral'; let best = 0;
  for (const [m, words] of MOOD_KW) { const n = words.filter((w) => all.includes(w)).length; if (n > best) { best = n; mood = m; if (n) ev.push(`${m} wording`); } }
  const out: Profile = { families: fams.slice(0, 3), primary, mood, era, flags, evidence: ev.slice(0, 4) };
  if (cache.size > 6000) cache.clear();
  cache.set(key, out);
  return out;
}

// ───────────── relationships between families ─────────────
const REL: [Family, Family, number][] = [
  ['afrobeats', 'amapiano', 0.72], ['afrobeats', 'dancehall', 0.78], ['afrobeats', 'afrohouse', 0.66], ['afrobeats', 'rnb', 0.6], ['afrobeats', 'hiphop', 0.5],
  ['afrobeats', 'highlife', 0.75], ['afrobeats', 'pop', 0.5], ['afrobeats', 'reggaeton', 0.45], ['afrobeats', 'reggae', 0.5],
  ['amapiano', 'house', 0.62], ['amapiano', 'afrohouse', 0.82], ['amapiano', 'gqom', 0.7], ['amapiano', 'kwaito', 0.75], ['amapiano', 'rnb', 0.45],
  ['house', 'dance', 0.85], ['house', 'afrohouse', 0.8], ['house', 'disco', 0.6], ['house', 'techno', 0.6], ['house', 'pop', 0.45], ['dance', 'pop', 0.65], ['dance', 'techno', 0.6],
  ['hiphop', 'rnb', 0.72], ['hiphop', 'trap', 0.92], ['trap', 'rnb', 0.55], ['hiphop', 'pop', 0.5], ['hiphop', 'dancehall', 0.5],
  ['dancehall', 'reggae', 0.82], ['dancehall', 'reggaeton', 0.62], ['reggaeton', 'latin', 0.8], ['reggaeton', 'trap', 0.5],
  ['soul', 'rnb', 0.86], ['soul', 'funk', 0.75], ['soul', 'disco', 0.55], ['disco', 'funk', 0.82], ['funk', 'hiphop', 0.45], ['pop', 'rnb', 0.58],
  ['gospel', 'soul', 0.55], ['gospel', 'highlife', 0.4], ['jazz', 'soul', 0.6], ['rock', 'pop', 0.45],
];
export function relation(a: Family, b: Family): number {
  if (a === b) return 1;
  for (const [x, y, w] of REL) if ((x === a && y === b) || (x === b && y === a)) return w;
  return 0.18;
}

export interface Affinity { score: number; note: string }
/** How naturally the crowd would follow `a` with `b`, 0-100, and a short reason. */
export function affinity(a: Profile, b: Profile): Affinity {
  if (!a.families.length || !b.families.length) return { score: 55, note: '' };
  let best = 0, pair: [Family, Family] = [a.families[0], b.families[0]];
  for (const x of a.families) for (const y of b.families) { const r = relation(x, y) * (x === a.primary && y === b.primary ? 1 : 0.94); if (r > best) { best = r; pair = [x, y]; } }
  const note = pair[0] === pair[1] ? `both ${pair[0]}` : best >= 0.6 ? `${pair[0]} → ${pair[1]} flows` : `${pair[0]} → ${pair[1]} is a leap`;
  let s = best * 100;
  if (a.era && b.era) s += a.era === b.era ? 4 : -3;
  if (a.mood !== 'neutral' && b.mood !== 'neutral' && a.mood !== b.mood) s -= (a.mood === 'chill' && b.mood === 'hype') || (a.mood === 'hype' && b.mood === 'chill') ? 8 : 2;
  return { score: Math.max(0, Math.min(100, s)), note };
}

// ───────────── vocals, structure ─────────────
const meanCurve = (c: number[] | undefined, t0: number, t1: number, fallback: number): number => {
  if (!c?.length) return fallback;
  const i0 = Math.max(0, Math.floor(t0 / CURVE_STEP)), i1 = Math.min(c.length, Math.ceil(t1 / CURVE_STEP));
  if (i1 - i0 < 2) return fallback;
  let s = 0; for (let i = i0; i < i1; i++) s += c[i];
  return s / (i1 - i0);
};
/** 0..1: how much a vocal on `out`'s ending would fight a vocal on `inc`'s entry (vocals over vocals sound wrong). */
export function vocalClash(out: Analysis | undefined, inc: Analysis | undefined, incEntry = 0, span = 16): number {
  if (!out || !inc) return 0;
  const a = meanCurve(out.vocalCurve, out.outroStart, out.trimEnd, out.vocalness), b = meanCurve(inc.vocalCurve, incEntry, incEntry + span, inc.vocalness);
  const hot = (v: number) => Math.max(0, Math.min(1, (v - 0.3) / 0.35));
  return hot(a) * hot(b);
}

/** Multipliers for how long a song plays, from its version words. */
export function lengthBias(p: Profile): number {
  let k = 1;
  if (p.flags.extended) k *= 1.4;
  if (p.flags.radioEdit) k *= 0.8;
  if (p.flags.instrumental) k *= 1.15;
  if (p.flags.live) k *= 1.2;
  if (p.flags.skit) k *= 0.5;
  if (p.flags.mashup) k *= 0.9;
  return k;
}
/** Is this a track a DJ should play as a song at all? Loops, tools, skits and bare acapellas are not. */
export function playableAsSong(p: Profile): boolean { return !p.flags.tool && !p.flags.skit && !p.flags.acapella; }
