// Builds js/picks.js ("Semaj's picks") from my own Spotify data export.
//
//   node scripts/build-picks.mjs /path/to/my_spotify_data
//
// The export holds private things (email, address, birthdate, searches). This
// script reads only the music streaming history and YourLibrary.json, and the
// file it writes holds only artist names, one song per artist and how close
// other artists are to it. Keep the export itself outside the repo.
//
// A pick is a small artist I clearly like (8+ real plays, 2+ liked songs, or a
// like or follow plus a couple of plays this year) inside the site's listener range. For each pick it stores who it
// is "near", from two sources:
//   - my listening sessions: artists I play within a few songs of it;
//   - Last.fm's similar artists, for visitors whose artists I don't play.
// Picks Last.fm seems to have confused with a same-named act are left out and
// listed in the review file. Fix by hand with scripts/picks-exclude.txt (never
// use) and scripts/picks-keep.txt (use even if flagged).

import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normName, baseTitle, MIN_LISTENERS, TIERS } from '../js/core.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = process.env.SPOTIFIND_API || 'https://spotifind-api.semajjohnson.workers.dev';
const MIN_MS = 30000; // shorter plays are skips
const SESSION_GAP_MIN = 30; // a longer gap starts a new listening session
const WINDOW = 3; // songs either side that count as "played together"
const MIN_PLAYS = 8;
const MAX_LISTENERS = Math.max(...Object.values(TIERS).map((t) => t.max));
const NEAR_EACH = 20; // neighbours kept from each source
const NEAR_MAX = 30; // neighbours kept per pick
const TRUST_AT = 4; // played-together weight at which a link counts in full

const dir = process.argv[2];
if (!dir || !existsSync(dir)) {
  console.error('usage: node scripts/build-picks.mjs /path/to/my_spotify_data');
  process.exit(1);
}

// ---------- read the export ----------

const files = readdirSync(dir);
const historyFiles = files.filter((f) => /StreamingHistory_music_\d+\.json$/.test(f)).sort();
const libraryFile = files.find((f) => /YourLibrary\.json$/.test(f));
if (!historyFiles.length) throw new Error('No StreamingHistory_music_*.json in that folder.');

const plays = historyFiles
  .flatMap((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  .filter((p) => p.artistName && p.trackName && p.msPlayed >= MIN_MS)
  .sort((a, b) => a.endTime.localeCompare(b.endTime));
const library = libraryFile ? JSON.parse(readFileSync(join(dir, libraryFile), 'utf8')) : {};

const readList = (name) => {
  const path = join(ROOT, 'scripts', name);
  if (!existsSync(path)) return new Set();
  return new Set(readFileSync(path, 'utf8').split('\n').map((l) => l.replace(/#.*/, '')).map(normName).filter(Boolean));
};
const excluded = readList('picks-exclude.txt');
const forceKeep = readList('picks-keep.txt');
const banned = new Set((library.bannedArtists || []).map((a) => normName(a.name)));

// ---------- per-artist stats ----------

const stats = new Map(); // key -> { name, plays, ms, liked, followed, tracks: Map }
const stat = (name) => {
  const key = normName(name);
  if (!stats.has(key)) stats.set(key, { name, plays: 0, ms: 0, liked: 0, followed: false, tracks: new Map() });
  return stats.get(key);
};
for (const p of plays) {
  const s = stat(p.artistName);
  s.plays++;
  s.ms += p.msPlayed;
  const t = s.tracks.get(p.trackName) || { n: 0, ms: 0 };
  t.n++;
  t.ms += p.msPlayed;
  s.tracks.set(p.trackName, t);
}
for (const t of library.tracks || []) if (t.artist) stat(t.artist).liked++;
for (const a of library.artists || []) if (a.name) stat(a.name).followed = true;

const favouriteTrack = (s) => {
  let best = null;
  for (const [name, t] of s.tracks) if (!best || t.n > best.n || (t.n === best.n && t.ms > best.ms)) best = { name, ...t };
  if (best) return best.name;
  const liked = (library.tracks || []).find((t) => normName(t.artist) === normName(s.name));
  return liked ? liked.track : null;
};

// ---------- played-together weights from my sessions ----------

const together = new Map(); // key -> Map(otherKey -> weight)
const addPair = (a, b, w) => {
  if (!together.has(a)) together.set(a, new Map());
  together.get(a).set(b, (together.get(a).get(b) || 0) + w);
};
let session = [];
let last = null;
const flush = () => {
  for (let i = 0; i < session.length; i++) {
    for (let j = i + 1; j <= i + WINDOW && j < session.length; j++) {
      if (session[i] === session[j]) continue;
      addPair(session[i], session[j], 1 / (j - i));
      addPair(session[j], session[i], 1 / (j - i));
    }
  }
  session = [];
};
for (const p of plays) {
  const t = Date.parse(p.endTime.replace(' ', 'T') + ':00Z');
  if (last != null && t - last > SESSION_GAP_MIN * 60000) flush();
  session.push(normName(p.artistName));
  last = t;
}
flush();

// ---------- Worker lookups (the same cached calls the site makes) ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function batched(path, names) {
  const out = {};
  for (let i = 0; i < names.length; i += 10) {
    const qs = new URLSearchParams(names.slice(i, i + 10).map((n) => ['a', n]));
    const res = await fetch(`${API}${path}?${qs}`);
    if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
    Object.assign(out, (await res.json()).results);
    await sleep(700); // stay well under the Worker's 120 calls a minute
  }
  return out;
}

const liked = [...stats.values()].filter((s) => {
  const key = normName(s.name);
  return !banned.has(key) && !excluded.has(key) && (s.plays >= MIN_PLAYS || s.liked >= 2 || ((s.liked > 0 || s.followed) && s.plays >= 2));
});
console.log(`${plays.length} plays, ${stats.size} artists, ${liked.length} I clearly like. Checking listener counts…`);
const info = await batched('/info', liked.map((s) => s.name));
const inRange = liked.filter((s) => {
  const i = info[s.name];
  return i && i.listeners >= MIN_LISTENERS && i.listeners <= MAX_LISTENERS;
});
console.log(`${inRange.length} are inside the site's listener range. Getting similar artists…`);
const similar = await batched('/similar', inRange.map((s) => s.name));
const topTracks = await batched('/toptracks', inRange.map((s) => s.name));

// ---------- build ----------

const picks = [];
const flagged = [];
for (const s of inRange) {
  const key = normName(s.name);
  const i = info[s.name];
  const track = favouriteTrack(s);
  if (!track) continue;
  const sims = (similar[s.name] || []).filter((x) => x && x.name);

  // Same-name check: Last.fm's version of this artist should sound like what I
  // play. Its similar artists should show up in my history, or its top songs
  // should be ones I played.
  const overlap = sims.filter((x) => stats.has(normName(x.name))).length;
  const mine = new Set([...s.tracks.keys()].map(baseTitle));
  const songMatch = (topTracks[s.name] || []).some((t) => mine.has(baseTitle(t.name)));
  const suspect = overlap < 2 && !songMatch;

  const near = new Map();
  const mixed = [...(together.get(key) || new Map())].filter(([k, w]) => k !== key && w >= 1 && !banned.has(k)).sort((a, b) => b[1] - a[1]);
  const top = mixed.length ? mixed[0][1] : 1;
  // Relative to this pick's strongest neighbour, and damped until a pair has
  // been played together a few times, so one shuffle doesn't make a link.
  for (const [k, w] of mixed.slice(0, NEAR_EACH)) near.set(k, (w / top) * Math.min(1, w / TRUST_AT));
  for (const x of sims.slice(0, NEAR_EACH)) {
    const k = normName(x.name);
    if (k === key || banned.has(k)) continue;
    const m = Number(x.match) || 0;
    // Both sources agreeing is the strongest sign.
    near.set(k, near.has(k) ? Math.min(1, Math.max(near.get(k), m) + 0.2) : m);
  }
  const nearObj = Object.fromEntries(
    [...near]
      .filter(([, v]) => v >= 0.15)
      .sort((a, b) => b[1] - a[1])
      .slice(0, NEAR_MAX)
      .map(([k, v]) => [k, Math.round(v * 100) / 100])
  );

  // Show the name as Spotify has it (Last.fm may use another script, e.g. 高中正義
  // for Masayoshi Takanaka); keep Last.fm's as `aka` so matching still works.
  const row = { name: s.name, ...(i.name && normName(i.name) !== key ? { aka: i.name } : {}), track, listeners: i.listeners, near: nearObj };
  const note = { ...row, plays: s.plays, minutes: Math.round(s.ms / 60000), liked: s.liked, followed: s.followed, overlap, songMatch };
  if (suspect && !forceKeep.has(key)) flagged.push(note);
  else {
    picks.push(row);
    note.kept = true;
  }
  s.note = note;
}
picks.sort((a, b) => a.name.localeCompare(b.name));

const built = new Date().toISOString().slice(0, 10);
const body = [
  '// Generated by scripts/build-picks.mjs from my own Spotify listening. Do not edit by hand.',
  '// Each pick: a small artist I play a lot, my most-played song by them, and the',
  '// artists it sits "near" (0 to 1), from my listening sessions and Last.fm.',
  `export const PICKS_BUILT = '${built}';`,
  'export const SEMAJ_PICKS = [',
  ...picks.map((p) => `  ${JSON.stringify(p)},`),
  '];',
  '',
].join('\n');
writeFileSync(join(ROOT, 'js', 'picks.js'), body);

const kept = inRange.filter((s) => s.note && s.note.kept).map((s) => s.note).sort((a, b) => b.minutes - a.minutes);
const line = (n) => `${n.name.padEnd(32)} ${String(n.listeners).padStart(7)} listeners  ${String(n.minutes).padStart(4)} min  liked ${n.liked}${n.followed ? '  followed' : ''}  ·  "${n.track}"`;
const review = [
  `Semaj's picks, built ${built}. ${picks.length} kept, ${flagged.length} flagged.`,
  'To drop a pick, add its name to scripts/picks-exclude.txt. To keep a flagged one, add it to scripts/picks-keep.txt. Then run the script again.',
  '',
  'FLAGGED (Last.fm may mean a different artist with this name; left out):',
  ...flagged.sort((a, b) => b.minutes - a.minutes).map((n) => `  ${line(n)}  [similar in my history: ${n.overlap}]`),
  '',
  'KEPT:',
  ...kept.map((n) => `  ${line(n)}`),
  '',
].join('\n');
writeFileSync(join(ROOT, 'scripts', 'picks-review.txt'), review);
console.log(`Wrote js/picks.js (${picks.length} picks, ${Math.round(body.length / 1024)} KB) and scripts/picks-review.txt (${flagged.length} flagged).`);
