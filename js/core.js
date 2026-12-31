// core.js: pure logic shared by the browser and the tests.
// No DOM, no network, no URL/URLSearchParams (the tests run in a bare JS engine).

export const LASTFM_PERIODS = {
  '7day': 'Last 7 days',
  '1month': 'Last month',
  '3month': 'Last 3 months',
  '6month': 'Last 6 months',
  '12month': 'Last year',
  overall: 'All time',
};

export const SPOTIFY_RANGES = {
  short_term: 'Last month',
  medium_term: 'Last 6 months',
  long_term: 'Last year',
};

// "Up and coming" is measured in Last.fm listeners (unique people who have
// scrobbled the artist). Spotify no longer exposes popularity or followers.
export const TIERS = {
  underground: { label: 'Underground', max: 50000 },
  rising: { label: 'Rising', max: 150000 },
  emerging: { label: 'Emerging', max: 400000 },
};
export const TIER_ORDER = ['underground', 'rising', 'emerging'];

// Below this, the "artist" is usually a mis-tag, a duplicate spelling or a
// side project with no real catalog.
export const MIN_LISTENERS = 1000;

export const MAX_SEEDS = 10;
export const MAX_TYPED_ARTISTS = 10;

// Last.fm returns this placeholder (a grey star) instead of real artist photos.
const LASTFM_PLACEHOLDER = '2a96cbd8b46e442fc41c2b86b821562f';

const COLLAB_NAME = /\b(feat\.?|ft\.?|featuring)\s|\s(x|vs\.?)\s|,/i;
const ALT_VERSION = /\b(remix|live|instrumental|acoustic|sped up|slowed|reverb|edit|demo|karaoke|version|ukulele|piano|stripped|cover|mix|session)\b/i;

export function normName(s) {
  return String(s == null ? '' : s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

export function isValidLastfmUser(name) {
  return /^[A-Za-z][A-Za-z0-9_-]{1,14}$/.test(String(name || ''));
}

// "Frank Ocean, SZA\nSteve Lacy" -> ["Frank Ocean", "SZA", "Steve Lacy"]
export function parseArtistList(text) {
  const out = [];
  const seen = new Set();
  for (const raw of String(text || '').split(/[\n,;]+/)) {
    const name = raw.replace(/\s+/g, ' ').trim().slice(0, 100);
    const key = normName(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length === MAX_TYPED_ARTISTS) break;
  }
  return out;
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function isPlaceholderImage(url) {
  return !url || String(url).includes(LASTFM_PLACEHOLDER);
}

export function fmtCount(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${trim1(v / 1e6)}M`;
  if (v >= 1e3) return `${trim1(v / 1e3)}K`;
  return String(Math.round(v));
}
// One decimal, so near-identical counts don't all read as the same "158K".
function trim1(x) {
  const s = x.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

/** Base song title for spotting versions: "Song (feat. X) - Ukulele Version" -> "song". */
export function baseTitle(t) {
  return normName(String(t || '').replace(/\s*[([].*?[)\]]/g, ' ').replace(/\s+-\s+.*$/, ''));
}

/**
 * Round-robin by the seed each item mainly came from (item.because[0]), keeping
 * score order within each seed. Stops one strongly-connected artist from
 * filling the whole playlist.
 */
export function interleaveBySeed(items) {
  const groups = new Map();
  for (const it of items) {
    const key = (it.because && it.because[0]) || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const queues = [...groups.values()];
  const out = [];
  for (let round = 0; out.length < items.length; round++) {
    for (const q of queues) if (q[round]) out.push(q[round]);
  }
  return out;
}

/**
 * Turn "artists similar to each seed" into one ranked list of candidates.
 * seeds: ["A", "B", ...] in taste order (most-listened first)
 * similarBySeed: { A: [{ name, match, url }], ... } where match is 0..1
 * known: names the user already listens to (excluded from results)
 */
export function scoreCandidates(seeds, similarBySeed, known = []) {
  const exclude = new Set();
  for (const n of known) exclude.add(normName(n));
  for (const n of seeds) exclude.add(normName(n));

  // Every name any seed points to, for spotting "A & B" collaboration entries.
  const allNames = new Set(exclude);
  for (const seed of seeds) for (const sim of (similarBySeed && similarBySeed[seed]) || []) if (sim && sim.name) allNames.add(normName(sim.name));

  const byKey = new Map();
  seeds.forEach((seed, i) => {
    // Earlier seeds (your most played) count more, but never less than half.
    const weight = 1 - i / (seeds.length * 2);
    for (const sim of (similarBySeed && similarBySeed[seed]) || []) {
      if (!sim || !sim.name) continue;
      const key = normName(sim.name);
      if (!key || exclude.has(key) || COLLAB_NAME.test(sim.name) || isCollab(sim.name, allNames)) continue;
      let c = byKey.get(key);
      if (!c) {
        c = { name: sim.name, url: sim.url || '', score: 0, links: [] };
        byKey.set(key, c);
      }
      const contrib = (Number(sim.match) || 0) * weight;
      // Last.fm can list one artist twice under a seed (e.g. straight and curly
      // apostrophes): count that seed once, at its stronger match.
      const prev = c.links.find((l) => l.seed === seed);
      if (prev) {
        if (contrib > prev.contrib) {
          c.score += contrib - prev.contrib;
          prev.contrib = contrib;
        }
        continue;
      }
      c.score += contrib;
      c.links.push({ seed, contrib });
    }
  });

  return [...byKey.values()]
    .map((c) => {
      c.links.sort((a, b) => b.contrib - a.contrib);
      return { name: c.name, url: c.url, score: round3(c.score), because: c.links.slice(0, 2).map((l) => l.seed) };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

// "Doja Cat & The Weeknd" is a collaboration if either side is an artist we've seen.
// "Simon & Garfunkel" survives because neither half appears on its own.
export function isCollab(name, knownNames) {
  const parts = String(name).split(/\s+&\s+/);
  if (parts.length < 2) return false;
  return parts.some((p) => knownNames.has(normName(p)));
}

/**
 * Second hop: artists similar to the small artists we already found. Small
 * artists' neighbours tend to be small too, and they stay on-taste.
 * parents: [{ name, because }] (already-found small artists)
 * similarByParent: { [parent.name]: [{ name, match, url }] }
 * exclude: names already known or already checked
 */
export function scoreSecondHop(parents, similarByParent, exclude = []) {
  const skip = new Set([...exclude].map(normName));
  for (const p of parents) skip.add(normName(p.name));
  const allNames = new Set(skip);
  for (const p of parents) for (const sim of (similarByParent && similarByParent[p.name]) || []) if (sim && sim.name) allNames.add(normName(sim.name));

  const byKey = new Map();
  for (const p of parents) {
    for (const sim of (similarByParent && similarByParent[p.name]) || []) {
      if (!sim || !sim.name) continue;
      const key = normName(sim.name);
      if (!key || skip.has(key) || COLLAB_NAME.test(sim.name) || isCollab(sim.name, allNames)) continue;
      let c = byKey.get(key);
      if (!c) {
        c = { name: sim.name, url: sim.url || '', score: 0, because: p.because || [], via: p.name, hops: 0 };
        byKey.set(key, c);
      }
      c.score += Number(sim.match) || 0;
      c.hops++;
    }
  }
  return [...byKey.values()]
    .map((c) => ({ name: c.name, url: c.url, score: round3(c.score), because: c.because, via: c.via }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

function round3(x) {
  return Math.round(x * 1000) / 1000;
}

/**
 * Keep candidates whose Last.fm listener count is inside the tier.
 * infoByName: { [candidate.name]: { listeners, url, name } | null }
 */
export function filterByListeners(candidates, infoByName, maxListeners, minListeners = MIN_LISTENERS) {
  const picks = [];
  const stats = { checked: 0, tooBig: 0, tooSmall: 0, unknown: 0 };
  const seen = new Set();
  for (const c of candidates) {
    const info = infoByName && infoByName[c.name];
    if (!info) {
      stats.unknown++;
      continue;
    }
    stats.checked++;
    // Last.fm autocorrect can map two spellings to one artist.
    const key = normName(info.name || c.name);
    if (seen.has(key)) continue;
    const listeners = Number(info.listeners) || 0;
    if (listeners > maxListeners) {
      stats.tooBig++;
      continue;
    }
    if (listeners < minListeners) {
      stats.tooSmall++;
      continue;
    }
    seen.add(key);
    picks.push({ ...c, name: info.name || c.name, url: info.url || c.url, listeners });
  }
  return { picks, stats };
}

/**
 * Filter with the chosen tier; if that leaves too few artists, widen one tier
 * at a time so the user still gets a playlist, and report which tier was used.
 */
export function pickArtists(candidates, infoByName, tierKey, wanted) {
  const start = Math.max(0, TIER_ORDER.indexOf(tierKey));
  const enough = Math.min(wanted, 8);
  let result = null;
  let tierUsed = TIER_ORDER[start];
  for (let i = start; i < TIER_ORDER.length; i++) {
    tierUsed = TIER_ORDER[i];
    result = filterByListeners(candidates, infoByName, TIERS[tierUsed].max);
    if (result.picks.length >= enough) break;
  }
  return { picks: interleaveBySeed(result.picks).slice(0, wanted), stats: result.stats, tierUsed, widened: tierUsed !== TIER_ORDER[start] };
}

/**
 * One track per artist, in pick order. If there are fewer artists than the
 * requested length, take a second track from the best-matching artists.
 * topTracksByArtist: { [artist.name]: [{ name, url, listeners }] }
 */
export function buildPlaylist(picks, topTracksByArtist, length) {
  const queues = picks.map((p) => {
    const tracks = ((topTracksByArtist && topTracksByArtist[p.name]) || []).filter((t) => t && t.name);
    // Prefer original versions: push remixes/live cuts to the back.
    const ordered = tracks.filter((t) => !ALT_VERSION.test(t.name)).concat(tracks.filter((t) => ALT_VERSION.test(t.name)));
    return { artist: p, tracks: ordered };
  });

  const out = [];
  const used = new Set();
  const nextTrack = (q) => {
    // Skip versions of a song this artist already has in the playlist.
    while (q.tracks.length) {
      const t = q.tracks.shift();
      const key = `${normName(q.artist.name)}|${baseTitle(t.name)}`;
      if (!used.has(key)) {
        used.add(key);
        return t;
      }
    }
    return null;
  };
  for (let round = 0; round < 2 && out.length < length; round++) {
    for (const q of queues) {
      if (out.length >= length) break;
      const t = nextTrack(q);
      if (!t) continue;
      out.push({
        artist: q.artist.name,
        artistUrl: q.artist.url || '',
        track: t.name,
        trackUrl: t.url || '',
        listeners: q.artist.listeners,
        because: q.artist.because || [],
      });
    }
  }
  return out;
}

// Tags that describe the listener or the scrobble, not the music.
const TAG_BLOCKLIST = new Set([
  'seen live', 'favorites', 'favourites', 'favorite', 'favourite', 'love', 'loved', 'beautiful', 'awesome',
  'albums i own', 'my music', 'spotify', 'check out', 'under 2000 listeners', 'all', 'music', 'good',
  'female vocalists', 'male vocalists', 'female vocalist', 'male vocalist',
  'british', 'american', 'english', 'uk', 'usa', 'us', 'canadian', 'australian', 'swedish', 'german',
  'french', 'irish', 'scottish', 'nigerian', 'african', 'brazilian', 'mexican', 'spanish', 'italian',
  'new york', 'london', 'los angeles', 'atlanta', 'chicago', 'toronto', 'california',
  'philippines', 'filipino', 'opm', 'new zealand', 'canada', 'australia', 'united kingdom', 'england',
  'japan', 'korea', 'south korea', 'nigeria', 'ghana', 'south africa', 'brazil', 'mexico', 'france',
  'germany', 'sweden', 'norway', 'denmark', 'finland', 'netherlands', 'dutch', 'belgium', 'spain',
  'italy', 'ireland', 'scotland', 'wales', 'welsh', 'jamaica', 'jamaican', 'puerto rico', 'colombia',
  'colombian', 'argentina', 'chile', 'india', 'indian', 'indonesia', 'indonesian', 'thai', 'vietnamese',
  'chinese', 'taiwanese', 'norwegian', 'danish', 'finnish', 'polish', 'russian', 'turkish', 'portuguese',
  'icelandic', 'kiwi', 'aussie', 'texas', 'brooklyn', 'detroit', 'houston', 'memphis', 'seattle',
  'philadelphia', 'bay area', 'manchester', 'paris', 'berlin', 'tokyo', 'seoul', 'lagos',
  'east coast', 'west coast', 'dc', 'washington', 'united states',
  // Labels and collectives, not genres.
  'ofwgkta', 'odd future', 'stones throw', 'brainfeeder', 'soulection', 'dreamville', 'tde',
  'top dawg entertainment', 'griselda', 'the flourishing zoo', 'awful records', 'dirty hit',
  // Instruments and voices.
  'piano', 'saxophone', 'soprano sax', 'guitar', 'keyboard', 'vocal', 'beats', 'try',
]);

const TAG_ALIASES = {
  'hip hop': 'hip-hop',
  'hiphop': 'hip-hop',
  'rap': 'hip-hop', // the same umbrella on Last.fm; two slices for it wastes one
  'rnb': 'r&b',
  'r and b': 'r&b',
  'rhythm and blues': 'r&b',
  'contemporary rnb': 'contemporary r&b',
  'alternative rock': 'alt rock',
  'alternative': 'alternative',
  'electronica': 'electronic',
  'indie-pop': 'indie pop',
  'indie-rock': 'indie rock',
  'neo soul': 'neo-soul',
  'neosoul': 'neo-soul',
  'alternative rnb': 'alt r&b',
  'alternative r&b': 'alt r&b',
  'alt rnb': 'alt r&b',
  'alt-r&b': 'alt r&b',
  'fusion': 'jazz fusion',
};

// Umbrella genres. An artist's more specific tags ("alt r&b", "bedroom pop")
// describe them better, so these only count when nothing specific fits.
const BROAD_GENRES = new Set([
  'pop', 'rock', 'hip-hop', 'r&b', 'soul', 'electronic', 'dance', 'indie', 'alternative',
  'jazz', 'folk', 'metal', 'country', 'punk', 'blues', 'funk', 'classical', 'latin', 'reggae',
  'singer-songwriter', 'acoustic', 'chill', 'chillout', 'experimental', 'instrumental', 'urban',
]);

const TITLE_SPECIAL = { 'alt r&b': 'Alt R&B', 'r&b': 'R&B', 'hip-hop': 'Hip-Hop', 'edm': 'EDM', 'uk garage': 'UK Garage', 'k-pop': 'K-Pop', 'j-pop': 'J-Pop', 'lo-fi': 'Lo-Fi', 'neo-soul': 'Neo-Soul' };

export function canonicalTag(tag) {
  const t = String(tag || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t || t.length > 30 || TAG_BLOCKLIST.has(t)) return null;
  if (/^\d{2,4}s?$/.test(t)) return null; // decades and years
  if (t.includes('_')) return null; // tool tags like "funk_add_to_lidarr_batch_8"
  if (TAG_ALIASES[t]) return TAG_ALIASES[t];
  // Spelling variants inside longer tags: "abstract hip hop" = "abstract hip-hop".
  return t
    .replace(/\bhip hop\b/g, 'hip-hop')
    .replace(/\brnb\b/g, 'r&b')
    .replace(/\bneo soul\b/g, 'neo-soul')
    .replace(/\blo fi\b/g, 'lo-fi');
}

export function titleTag(t) {
  if (TITLE_SPECIAL[t]) return TITLE_SPECIAL[t];
  return t.replace(/(^|[\s-])([a-z])/g, (m, sep, ch) => sep + ch.toUpperCase());
}

/**
 * Genre shares across the user's top artists.
 * artists: ["A", "B", ...] in rank order.
 * tagsByArtist: { A: [{ name, count }] } from Last.fm artist.getTopTags (count 0-100,
 *   relative to the artist's top tag), or { A: ["indie", ...] } best first.
 *
 * Last.fm gives umbrella tags ("hip-hop", "jazz") a score near 100 on almost every
 * artist and specific ones ("abstract hip-hop") 5-50, so raw scores always pick the
 * umbrellas. Instead, slices are picked one at a time by what they add:
 *   - coverage: an artist on a specific slice counts 1, on a broad one `broadWeight`,
 *     in "Other" 0 (so "Other" stays small and specific beats broad);
 *   - plus how strongly the chosen tags describe the artists (so widely shared
 *     tags like Neo-Soul still win over one-offs).
 * A specific tag needs 2+ artists to become a slice. Then each artist's weight is
 * split among its slices (specific first), and slices are swapped while that
 * shrinks "Other" (a broad tag only ever replaces a broad slice).
 */
export function aggregateGenres(
  artists,
  tagsByArtist,
  { perArtist = 3, maxSlices = 6, minCount = 3, broadWeight = 0.5 } = {},
) {
  const people = [];
  artists.forEach((artist, i) => {
    const tags = artistTags(artist, tagsByArtist && tagsByArtist[artist], perArtist, minCount);
    if (tags.specific.length || tags.broad.length) people.push({ weight: 1 - i / (artists.length * 2), ...tags });
  });
  if (!people.length) return [];

  const support = new Map();
  for (const p of people) for (const t of [...p.specific, ...p.broad]) support.set(t.tag, (support.get(t.tag) || 0) + 1);
  const eligible = (t) => BROAD_GENRES.has(t) || people.length < 5 || support.get(t) >= 2;
  const candidates = [...support.keys()].filter(eligible).sort();

  const value = (chosen) => {
    let v = 0;
    for (const p of people) {
      const specific = p.specific.filter((t) => chosen.has(t.tag));
      const broad = p.broad.filter((t) => chosen.has(t.tag));
      v += p.weight * (specific.length ? 1 : broad.length ? broadWeight : 0);
      for (const t of specific) v += p.weight * t.w;
      for (const t of broad) v += p.weight * t.w * broadWeight;
    }
    return v;
  };

  const chosen = new Set();
  let current = 0;
  while (chosen.size < maxSlices) {
    let best = null;
    for (const t of candidates) {
      if (chosen.has(t)) continue;
      chosen.add(t);
      const v = value(chosen);
      chosen.delete(t);
      if (!best || v > best.v + 1e-9) best = { t, v };
    }
    if (!best || best.v <= current + 1e-9) break;
    chosen.add(best.t);
    current = best.v;
  }

  // Swaps that shrink "Other": replace any slice with an unused tag. A broad tag
  // may only replace a broad slice, so swaps never trade specific for generic.
  let { totals, other } = assignToSlices(people, chosen);
  for (let round = 0; round < maxSlices && other > 0; round++) {
    let best = null;
    for (const out of chosen) {
      for (const t of candidates) {
        if (chosen.has(t) || (BROAD_GENRES.has(t) && !BROAD_GENRES.has(out))) continue;
        const trial = new Set(chosen);
        trial.delete(out);
        trial.add(t);
        const result = assignToSlices(people, trial);
        if (result.other < (best ? best.result.other : other) - 1e-9) best = { out, t, result };
      }
    }
    if (!best) break;
    chosen.delete(best.out);
    chosen.add(best.t);
    ({ totals, other } = best.result);
  }

  const head = [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t, v]) => ({ label: titleTag(t), value: v }));
  if (other > 0) head.push({ label: 'Other', value: other, other: true });
  return withPercents(head, people.reduce((s, p) => s + p.weight, 0));
}

// Give each artist's weight to the slices it fits, specific tags first.
function assignToSlices(people, chosen) {
  const totals = new Map();
  let other = 0;
  for (const p of people) {
    let fits = p.specific.filter((t) => chosen.has(t.tag));
    if (!fits.length) fits = p.broad.filter((t) => chosen.has(t.tag));
    if (!fits.length) {
      other += p.weight;
      continue;
    }
    const sumW = fits.reduce((s, t) => s + t.w, 0);
    for (const t of fits) totals.set(t.tag, (totals.get(t.tag) || 0) + (p.weight * t.w) / sumW);
  }
  return { totals, other };
}

// One artist's usable tags, split into specific and broad, each with a 0-1 strength.
function artistTags(artist, raw, perArtist, minCount) {
  const own = normName(artist);
  const seen = new Set();
  const specific = [];
  const broad = [];
  for (const entry of raw || []) {
    const hasCount = entry && typeof entry === 'object';
    const name = hasCount ? entry.name : entry;
    // With counts, drop weak tags; without them, trust the order.
    if (hasCount && (Number(entry.count) || 0) < minCount) continue;
    const tag = canonicalTag(name);
    if (!tag || seen.has(tag) || normName(tag) === own) continue;
    const w = hasCount ? Math.min(100, Number(entry.count)) / 100 : Math.max(0.25, 1 - seen.size * 0.25);
    seen.add(tag);
    const list = BROAD_GENRES.has(tag) ? broad : specific;
    if (list.length < perArtist) list.push({ tag, w });
  }
  return { specific, broad };
}

// Percentages that are whole numbers and add up to exactly 100.
function withPercents(slices, sum) {
  const raw = slices.map((s) => (s.value / sum) * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - floors[i], i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    floors[i]++;
    left--;
  }
  return slices.map((s, i) => ({ ...s, pct: floors[i] }));
}

/** Albums ranked by how many of the user's top tracks they hold (Spotify source). */
export function albumsFromTracks(tracks) {
  const byId = new Map();
  tracks.forEach((t, i) => {
    const a = t && t.album;
    if (!a || !a.id) return;
    let e = byId.get(a.id);
    if (!e) {
      e = { name: a.name, artist: (a.artists && a.artists[0] && a.artists[0].name) || '', image: a.image || '', url: a.url || '', score: 0 };
      byId.set(a.id, e);
    }
    e.score += 1 + (tracks.length - i) / tracks.length;
  });
  return [...byId.values()].sort((a, b) => b.score - a.score);
}

export function spotifySearchUrl(artist, track) {
  return 'https://open.spotify.com/search/' + encodeURIComponent(`${track} ${artist}`.trim());
}

/** Fallback when Apple's search API has no exact match: Apple Music's own search page. */
export function appleMusicSearchUrl(artist, track) {
  return 'https://music.apple.com/us/search?term=' + encodeURIComponent(`${track} ${artist}`.trim());
}

export function trackListText(playlist, title) {
  const lines = playlist.map((p, i) => `${i + 1}. ${p.track} by ${p.artist}`);
  return (title ? `${title}\n\n` : '') + lines.join('\n');
}

// ---------- Semaj's picks ----------
// js/picks.js lists small artists I play a lot, each with my most-played song
// and the artists it sits "near" (0 to 1) in my listening and on Last.fm.

/** Up to 5 picks per playlist, fewer in short ones (2 in 10 songs). */
export function picksCap(length) {
  return Math.max(0, Math.min(5, Math.floor(length / 4)));
}

/**
 * My picks that fit this listener, best first. A pick scores by how near it is
 * to their artists (their most played count more), with a lift when Last.fm
 * also suggested it. Picks they already listen to are skipped, and a pick
 * needs a real match (minScore) to count.
 * candidates: scoreCandidates() output, [{ name, score, because }]
 */
export function matchPicks(picks, seeds, known = [], candidates = [], { minScore = 0.5 } = {}) {
  const skip = new Set([...known, ...seeds].map(normName));
  const fromLastfm = new Map((candidates || []).map((c) => [normName(c.name), c]));
  const out = [];
  for (const p of picks || []) {
    const keys = [p && p.name, p && p.aka].map(normName).filter(Boolean);
    if (!keys.length || keys.some((k) => skip.has(k)) || !p.track) continue;
    let score = 0;
    const links = [];
    seeds.forEach((seed, i) => {
      const near = p.near && p.near[normName(seed)];
      if (!near) return;
      const contrib = near * (1 - i / (seeds.length * 2));
      score += contrib;
      links.push({ seed, contrib });
    });
    const lf = keys.map((k) => fromLastfm.get(k)).find(Boolean);
    if (lf) score += Math.min(Number(lf.score) || 0, 1) * 0.5;
    if (score < minScore) continue;
    links.sort((a, b) => b.contrib - a.contrib);
    const because = links.length ? links.slice(0, 2).map((l) => l.seed) : (lf && lf.because) || [];
    out.push({ name: p.name, aka: p.aka || '', track: p.track, listeners: Number(p.listeners) || 0, score: round3(score), because });
  }
  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

/**
 * Mix my picks into the playlist, evenly spaced, keeping it at `length` songs.
 * extra: playlist entries for the picks, best first.
 */
export function mixInPicks(playlist, extra, length) {
  const k = Math.min(extra.length, length);
  const out = playlist.slice(0, Math.max(0, length - k));
  const total = out.length + k;
  for (let i = 0; i < k; i++) out.splice(Math.min(out.length, Math.floor(((i + 0.5) * total) / k)), 0, extra[i]);
  return out;
}
