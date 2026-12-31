import { test, assert } from './harness.mjs';
import {
  normName,
  isValidLastfmUser,
  parseArtistList,
  fmtCount,
  scoreCandidates,
  filterByListeners,
  pickArtists,
  buildPlaylist,
  aggregateGenres,
  canonicalTag,
  albumsFromTracks,
  spotifySearchUrl,
  appleMusicSearchUrl,
  trackListText,
  isPlaceholderImage,
  interleaveBySeed,
  baseTitle,
  isCollab,
  scoreSecondHop,
  matchPicks,
  mixInPicks,
  picksCap,
  TIERS,
} from '../js/core.js';
import { SEMAJ_PICKS } from '../js/picks.js';

test('normName folds case, accents, "The" and spacing', () => {
  assert.equal(normName('  The  Strokes '), 'strokes');
  assert.equal(normName('Beyoncé'), 'beyonce');
  assert.equal(normName('Rosalía'), normName('ROSALIA'));
});

test('Last.fm username validation', () => {
  assert.ok(isValidLastfmUser('semaj'));
  assert.ok(isValidLastfmUser('a_b-9'));
  assert.ok(!isValidLastfmUser('9abc'), 'must start with a letter');
  assert.ok(!isValidLastfmUser('a'), 'too short');
  assert.ok(!isValidLastfmUser('abcdefghijklmnop'), 'too long');
  assert.ok(!isValidLastfmUser('bad name'));
  assert.ok(!isValidLastfmUser('<script>'));
});

test('parseArtistList splits, trims, dedupes and caps at 10', () => {
  assert.deepEqual(parseArtistList('Frank Ocean, SZA\n  steve lacy ;sza'), ['Frank Ocean', 'SZA', 'steve lacy']);
  const many = Array.from({ length: 14 }, (_, i) => `Artist ${i}`).join(',');
  assert.equal(parseArtistList(many).length, 10);
  assert.deepEqual(parseArtistList(''), []);
});

test('fmtCount', () => {
  assert.equal(fmtCount(999), '999');
  assert.equal(fmtCount(1000), '1K');
  assert.equal(fmtCount(12345), '12.3K');
  assert.equal(fmtCount(250000), '250K');
  assert.equal(fmtCount(1250000), '1.3M');
  assert.equal(fmtCount(157631), '157.6K', 'one decimal so near-equal counts look different');
  assert.equal(fmtCount(158491), '158.5K');
});

test('baseTitle strips features, brackets and version suffixes', () => {
  assert.equal(baseTitle('close with desires (feat. thuy)'), 'close with desires');
  assert.equal(baseTitle('close with desires (right person wrong timing)'), 'close with desires');
  assert.equal(baseTitle('Lemonade - Ukulele Version'), 'lemonade');
  assert.equal(baseTitle('Song [Remastered]'), 'song');
});

test('interleaveBySeed takes turns across seeds, keeping order within each', () => {
  const items = [
    { name: 'd1', because: ['Daniel'] },
    { name: 'd2', because: ['Daniel'] },
    { name: 'd3', because: ['Daniel'] },
    { name: 's1', because: ['SZA'] },
    { name: 'l1', because: ['Lacy'] },
    { name: 's2', because: ['SZA'] },
  ];
  assert.deepEqual(interleaveBySeed(items).map((i) => i.name), ['d1', 's1', 'l1', 'd2', 's2', 'd3']);
  assert.deepEqual(interleaveBySeed([]), []);
});

test('pickArtists spreads picks across seeds', () => {
  const cands = [];
  for (let i = 0; i < 10; i++) cands.push({ name: `D${i}`, because: ['Daniel'] });
  cands.push({ name: 'S0', because: ['SZA'] }, { name: 'S1', because: ['SZA'] });
  const info = Object.fromEntries(cands.map((c) => [c.name, { name: c.name, listeners: 5000 }]));
  const r = pickArtists(cands, info, 'underground', 4);
  assert.deepEqual(r.picks.map((p) => p.name), ['D0', 'S0', 'D1', 'S1']);
});

test('placeholder images are detected', () => {
  assert.ok(isPlaceholderImage('https://lastfm.freetls.fastly.net/i/u/300x300/2a96cbd8b46e442fc41c2b86b821562f.png'));
  assert.ok(isPlaceholderImage(''));
  assert.ok(!isPlaceholderImage('https://lastfm.freetls.fastly.net/i/u/300x300/abc.png'));
});

const seeds = ['Frank Ocean', 'SZA', 'Steve Lacy'];
const similar = {
  'Frank Ocean': [
    { name: 'Small Fry', match: 0.9 },
    { name: 'SZA', match: 0.8 }, // a seed: excluded
    { name: 'Daniel Caesar', match: 0.7 }, // already known: excluded
    { name: 'A feat. B', match: 0.95 }, // collab name: excluded
    { name: 'Overlap', match: 0.3 },
  ],
  SZA: [
    { name: 'Overlap', match: 0.6 },
    { name: 'Big Star', match: 0.5 },
  ],
  'Steve Lacy': [{ name: 'Tiny', match: 0.4 }],
};

test('scoreCandidates merges seeds, excludes known/seeds/collabs, ranks by weighted match', () => {
  const c = scoreCandidates(seeds, similar, ['Daniel Caesar']);
  assert.deepEqual(
    c.map((x) => x.name),
    ['Small Fry', 'Overlap', 'Big Star', 'Tiny']
  );
  const overlap = c.find((x) => x.name === 'Overlap');
  assert.deepEqual(overlap.because, ['SZA', 'Frank Ocean'], 'strongest link first');
  // Frank Ocean weight 1, SZA weight 1 - 1/6
  assert.equal(overlap.score, Math.round((0.3 + 0.6 * (1 - 1 / 6)) * 1000) / 1000);
});

test('scoreCandidates tolerates missing data', () => {
  assert.deepEqual(scoreCandidates(['X'], {}, []), []);
  assert.deepEqual(scoreCandidates(['X'], { X: [null, { match: 1 }] }, []), []);
});

const info = {
  'Small Fry': { name: 'Small Fry', listeners: 12000, url: 'https://last.fm/a' },
  Overlap: { name: 'Overlap', listeners: 80000 },
  'Big Star': { name: 'Big Star', listeners: 5000000 },
  Tiny: { name: 'Tiny', listeners: 200 },
};

test('filterByListeners applies the tier ceiling and the noise floor', () => {
  const c = scoreCandidates(seeds, similar, ['Daniel Caesar']);
  const { picks, stats } = filterByListeners(c, info, 25000);
  assert.deepEqual(picks.map((p) => p.name), ['Small Fry']);
  assert.equal(stats.tooBig, 2);
  assert.equal(stats.tooSmall, 1);
  assert.equal(picks[0].listeners, 12000);
});

test('filterByListeners dedupes autocorrected names', () => {
  const c = [{ name: 'tyler', because: [] }, { name: 'Tyler', because: [] }];
  const i = { tyler: { name: 'Tyler', listeners: 5000 }, Tyler: { name: 'Tyler', listeners: 5000 } };
  assert.equal(filterByListeners(c, i, 25000).picks.length, 1);
});

test('pickArtists widens the tier when too few artists match', () => {
  const c = scoreCandidates(seeds, similar, ['Daniel Caesar']);
  const r = pickArtists(c, info, 'underground', 20);
  assert.equal(r.tierUsed, 'emerging', 'nothing reaches 8, so it widens to the last tier');
  assert.ok(r.widened);
  assert.deepEqual(r.picks.map((p) => p.name), ['Small Fry', 'Overlap']);

  const many = Array.from({ length: 12 }, (_, i) => ({ name: `A${i}`, because: [] }));
  const manyInfo = Object.fromEntries(many.map((m) => [m.name, { name: m.name, listeners: 3000 }]));
  const r2 = pickArtists(many, manyInfo, 'underground', 5);
  assert.equal(r2.tierUsed, 'underground');
  assert.ok(!r2.widened);
  assert.equal(r2.picks.length, 5);
});

test('buildPlaylist: one song per artist, originals before remixes, second round if short', () => {
  const picks = [
    { name: 'A', listeners: 1, because: ['X'] },
    { name: 'B', listeners: 2, because: [] },
  ];
  const tracks = {
    A: [{ name: 'Song (Remix)' }, { name: 'Song' }, { name: 'Other' }],
    B: [{ name: 'Bee' }],
  };
  const p = buildPlaylist(picks, tracks, 3);
  assert.deepEqual(p.map((x) => `${x.artist}:${x.track}`), ['A:Song', 'B:Bee', 'A:Other'], 'the remix of Song is skipped as a duplicate');
  assert.deepEqual(p[0].because, ['X']);
  assert.equal(buildPlaylist(picks, tracks, 1).length, 1);
  assert.deepEqual(buildPlaylist(picks, {}, 5), []);
});

test('buildPlaylist never uses two versions of one song', () => {
  const picks = [{ name: 'Jeremy', listeners: 1, because: [] }];
  const tracks = { Jeremy: [{ name: 'Lemonade - Ukulele Version' }, { name: 'Lemonade' }, { name: 'Lemonade (feat. X)' }] };
  assert.deepEqual(buildPlaylist(picks, tracks, 5).map((x) => x.track), ['Lemonade']);
});

test('canonicalTag drops junk and merges aliases', () => {
  assert.equal(canonicalTag('seen live'), null);
  assert.equal(canonicalTag('00s'), null);
  assert.equal(canonicalTag('1999'), null);
  assert.equal(canonicalTag('American'), null);
  assert.equal(canonicalTag('Hip Hop'), 'hip-hop');
  assert.equal(canonicalTag('RnB'), 'r&b');
  assert.equal(canonicalTag('indie'), 'indie');
  assert.equal(canonicalTag('philippines'), null);
  assert.equal(canonicalTag('New Zealand'), null);
  assert.equal(canonicalTag('Alternative RnB'), 'alt r&b');
  assert.equal(canonicalTag('contemporary r&b'), 'contemporary r&b', 'specific tags are not flattened');
});

test('aggregateGenres: plain tag lists still work, percents sum to 100', () => {
  const artists = ['A', 'B', 'C', 'D'];
  const tags = {
    A: ['rnb', 'soul', 'seen live', 'A'],
    B: ['R&B', 'hip hop', 'pop'],
    C: ['indie', 'pop', 'rock'],
    D: ['jazz', 'soul', 'funk'],
  };
  const g = aggregateGenres(artists, tags, { maxSlices: 3 });
  assert.equal(g[0].label, 'R&B');
  assert.equal(g.reduce((s, x) => s + x.pct, 0), 100);
  assert.ok(!g.some((x) => /seen live/i.test(x.label)));
  assert.ok(!g.some((x) => x.other), 'every artist fits one of the 3 slices');
  assert.deepEqual(aggregateGenres(['A'], {}), []);
});

const tt = (...pairs) => pairs.map(([name, count]) => ({ name, count }));

test('aggregateGenres prefers specific tags over umbrella genres', () => {
  const tags = {
    A: tt(['rnb', 100], ['alternative rnb', 70], ['neo soul', 45], ['soul', 40]),
    B: tt(['rnb', 100], ['neo-soul', 60], ['soul', 50]),
    C: tt(['hip-hop', 100], ['rap', 80], ['cloud rap', 55]),
  };
  const labels = aggregateGenres(['A', 'B', 'C'], tags).map((x) => x.label);
  assert.ok(labels.includes('Alt R&B'));
  assert.ok(labels.includes('Neo-Soul'));
  assert.ok(labels.includes('Cloud Rap'));
  assert.ok(!labels.includes('R&B'), 'broad R&B loses to the specific tags');
  assert.ok(!labels.includes('Other'));
});

test('aggregateGenres drops weak tags (count under 3) but keeps low specific ones', () => {
  const g = aggregateGenres(['A'], { A: tt(['shoegaze', 100], ['dream pop', 5], ['vaporwave', 2]) });
  assert.deepEqual(g.map((x) => x.label), ['Shoegaze', 'Dream Pop']);
});

test('aggregateGenres: an artist only lands in Other if none of its tags made the chart', () => {
  const tags = {
    A: tt(['bedroom pop', 100], ['indie', 90]),
    B: tt(['bedroom pop', 100], ['indie', 80], ['lo-fi', 40]),
    C: tt(['indie', 100], ['math rock', 30]), // math rock misses the chart -> falls back to Indie
    E: tt(['lo-fi', 100]),
    D: tt(['polka', 50]), // fits nothing, and swapping it in would push E out
  };
  const g = aggregateGenres(['A', 'B', 'C', 'E', 'D'], tags, { maxSlices: 3 });
  const byLabel = Object.fromEntries(g.map((x) => [x.label, x]));
  assert.deepEqual(Object.keys(byLabel).sort(), ['Bedroom Pop', 'Indie', 'Lo-Fi', 'Other']);
  // Only D (the lowest-ranked artist, weight 0.6 of 4.0 total) is in Other.
  assert.equal(byLabel.Other.pct, 15);
  assert.equal(g[g.length - 1].label, 'Other');
  assert.equal(g.reduce((s, x) => s + x.pct, 0), 100);
});

test('aggregateGenres swaps a nearly empty slice for a tag that empties Other', () => {
  const tags = {
    A: tt(['bedroom pop', 100], ['indie', 90]),
    B: tt(['bedroom pop', 100], ['lo-fi', 70]), // Lo-Fi only ever gets B, who also fits Bedroom Pop
    C: tt(['indie', 100], ['math rock', 30]),
    D: tt(['polka', 50]),
  };
  const labels = aggregateGenres(['A', 'B', 'C', 'D'], tags, { maxSlices: 3 }).map((x) => x.label);
  assert.deepEqual(labels.sort(), ['Bedroom Pop', 'Indie', 'Polka']);
});

test('aggregateGenres picks specific slices even when umbrella tags score ~100 everywhere', () => {
  // Shaped like real Last.fm data: every artist is "hip-hop"/"jazz" at ~100,
  // specific tags are weaker but shared.
  const tags = {
    A: tt(['rap', 100], ['Hip-Hop', 94], ['abstract hip hop', 50], ['jazz rap', 21]),
    B: tt(['Hip-Hop', 100], ['instrumental hip-hop', 77], ['underground hip-hop', 35]),
    C: tt(['hip hop', 100], ['rap', 100], ['abstract hip-hop', 15]),
    D: tt(['Hip-Hop', 100], ['rap', 57], ['underground hip-hop', 35]),
    E: tt(['jazz', 100], ['jazz fusion', 36], ['funk', 18]),
    F: tt(['jazz', 100], ['Fusion', 4]),
  };
  const labels = aggregateGenres(['A', 'B', 'C', 'D', 'E', 'F'], tags).map((x) => x.label);
  assert.ok(labels.includes('Abstract Hip-Hop'), 'variants "abstract hip hop" + "abstract hip-hop" merge');
  assert.ok(labels.includes('Underground Hip-Hop'));
  assert.ok(labels.includes('Jazz Fusion'), '"Fusion" counts as jazz fusion');
  assert.ok(!labels.includes('Rap'), 'rap folds into Hip-Hop');
  assert.ok(!labels.includes('Other'));
});

test('aggregateGenres: a specific tag on just one artist is not a slice (5+ artists)', () => {
  const tags = {
    A: tt(['indie', 100], ['dream pop', 60]),
    B: tt(['indie', 100], ['dream pop', 40]),
    C: tt(['indie', 100], ['dream pop', 30]),
    D: tt(['indie', 100], ['shoegaze', 50]),
    E: tt(['indie', 100], ['free jazz', 100]), // one artist only
  };
  const labels = aggregateGenres(['A', 'B', 'C', 'D', 'E'], tags).map((x) => x.label);
  assert.ok(!labels.includes('Free Jazz'));
  assert.ok(!labels.includes('Shoegaze'));
  assert.ok(labels.includes('Dream Pop'));
});

test('canonicalTag drops labels, instruments and tool tags; merges spelling inside tags', () => {
  assert.equal(canonicalTag('OFWGKTA'), null);
  assert.equal(canonicalTag('Stones throw'), null);
  assert.equal(canonicalTag('piano'), null);
  assert.equal(canonicalTag('funk_add_to_lidarr_batch_8'), null);
  assert.equal(canonicalTag('abstract hip hop'), 'abstract hip-hop');
  assert.equal(canonicalTag('Conscious Hip Hop'), 'conscious hip-hop');
  assert.equal(canonicalTag('contemporary rnb'), 'contemporary r&b');
  assert.equal(canonicalTag('rap'), 'hip-hop');
});

test('aggregateGenres splits an artist between its tags on the chart, not into Other', () => {
  // Old behaviour: A's third tag missed the 2-slice chart and leaked into Other.
  const tags = {
    A: tt(['alt r&b', 100], ['neo-soul', 80], ['jazz rap', 60]),
    B: tt(['alt r&b', 100], ['neo-soul', 50]),
  };
  const g = aggregateGenres(['A', 'B'], tags, { maxSlices: 2 });
  assert.deepEqual(g.map((x) => x.label), ['Alt R&B', 'Neo-Soul']);
});

test('aggregateGenres ignores a tag equal to the artist name', () => {
  const g = aggregateGenres(['Pop'], { Pop: ['pop', 'rock'] });
  assert.deepEqual(g.map((x) => x.label), ['Rock']);
});

test('albumsFromTracks ranks albums by how many top tracks they hold', () => {
  const al = (id) => ({ id, name: `Al ${id}`, artists: [{ name: 'X' }], image: `img${id}`, url: '' });
  const tracks = [{ album: al(1) }, { album: al(2) }, { album: al(2) }, { album: null }];
  const r = albumsFromTracks(tracks);
  assert.deepEqual(r.map((a) => a.name), ['Al 2', 'Al 1']);
  assert.equal(r[0].artist, 'X');
});

test('spotify search links and copied track list', () => {
  assert.equal(spotifySearchUrl('A & B', 'Song #1'), 'https://open.spotify.com/search/Song%20%231%20A%20%26%20B');
  assert.equal(appleMusicSearchUrl('A & B', 'Song #1'), 'https://music.apple.com/us/search?term=Song%20%231%20A%20%26%20B');
  assert.equal(trackListText([{ artist: 'A', track: 'S' }], 'T'), 'T\n\n1. S by A');
});

test('isCollab only drops "A & B" when a half is a known artist', () => {
  const known = new Set(['doja cat', 'sza']);
  assert.ok(isCollab('Doja Cat & The Weeknd', known));
  assert.ok(!isCollab('Simon & Garfunkel', known));
  assert.ok(!isCollab('Doja Cat', known));
});

test('scoreCandidates drops collaborations of artists already in the lists', () => {
  const c = scoreCandidates(['SZA'], { SZA: [{ name: 'Doja Cat', match: 0.6 }, { name: 'Doja Cat & The Weeknd', match: 0.5 }, { name: 'Simon & Garfunkel', match: 0.1 }] }, []);
  assert.deepEqual(c.map((x) => x.name), ['Doja Cat', 'Simon & Garfunkel']);
});

test('scoreSecondHop keeps the original seed, skips checked names, merges overlaps', () => {
  const parents = [
    { name: 'Jolianne', because: ['Daniel Caesar'] },
    { name: 'Charities', because: ['Steve Lacy'] },
  ];
  const hop = {
    Jolianne: [{ name: 'Tiny One', match: 0.95 }, { name: 'Already Checked', match: 0.8 }, { name: 'Shared', match: 0.4 }],
    Charities: [{ name: 'Shared', match: 0.5 }, { name: 'Jolianne', match: 0.3 }],
  };
  const r = scoreSecondHop(parents, hop, ['already checked']);
  assert.deepEqual(r.map((x) => x.name), ['Tiny One', 'Shared']);
  assert.deepEqual(r[0].because, ['Daniel Caesar']);
  assert.equal(r[0].via, 'Jolianne');
  assert.equal(r[1].score, 0.9);
  assert.deepEqual(scoreSecondHop([], {}, []), []);
});

test('tier ceilings match the labels on the page (50K / 150K / 400K)', () => {
  assert.deepEqual([TIERS.underground.max, TIERS.rising.max, TIERS.emerging.max], [50000, 150000, 400000]);
});

// ---------- Semaj's picks ----------

const PICKS = [
  { name: 'Sebastian Roca', track: "I Think It's Rain", listeners: 70000, near: { 'puma blue': 1, 'frank ocean': 0.3 } },
  { name: 'Lud Foe', track: 'In and Out', listeners: 110000, near: { 'g herbo': 1, 'chief keef': 0.8 } },
  { name: 'Masayoshi Takanaka', aka: '高中正義', track: "BREEZIN'", listeners: 28000, near: { 'tatsuro yamashita': 0.9 } },
];

test('picksCap: at most 5, fewer in short playlists', () => {
  assert.deepEqual([10, 20, 30].map(picksCap), [2, 5, 5]);
});

test('matchPicks needs a real match and says why', () => {
  const m = matchPicks(PICKS, ['Puma Blue', 'King Krule'], []);
  assert.deepEqual(m.map((x) => x.name), ['Sebastian Roca']);
  assert.deepEqual(m[0].because, ['Puma Blue']);
  assert.equal(m[0].track, "I Think It's Rain");
  // One weak link (0.3) is not enough.
  assert.equal(matchPicks(PICKS, ['Frank Ocean'], []).length, 0);
  // Nothing near metal.
  assert.equal(matchPicks(PICKS, ['Metallica', 'Slayer'], []).length, 0);
});

test('matchPicks: weaker seeds count less; Last.fm agreeing lifts a pick', () => {
  const first = matchPicks(PICKS, ['G Herbo', 'X', 'Y', 'Z'], [])[0].score;
  const last = matchPicks(PICKS, ['X', 'Y', 'Z', 'G Herbo'], [])[0].score;
  assert.ok(first > last, `${first} > ${last}`);
  const lifted = matchPicks(PICKS, ['Frank Ocean'], [], [{ name: 'Sebastian Roca', score: 0.8, because: ['Frank Ocean'] }]);
  assert.deepEqual(lifted.map((x) => x.name), ['Sebastian Roca']);
});

test('matchPicks skips artists the listener already plays, by either name', () => {
  assert.equal(matchPicks(PICKS, ['Puma Blue'], ['sebastian roca']).length, 0);
  assert.equal(matchPicks(PICKS, ['Tatsuro Yamashita'], ['高中正義']).length, 0);
  assert.equal(matchPicks(PICKS, ['Tatsuro Yamashita'], [])[0].aka, '高中正義');
});

test('mixInPicks spreads picks evenly and keeps the length', () => {
  const base = Array.from({ length: 20 }, (_, i) => ({ artist: `a${i}` }));
  const mine = Array.from({ length: 5 }, (_, i) => ({ artist: `m${i}`, semaj: true }));
  const out = mixInPicks(base, mine, 20);
  assert.equal(out.length, 20);
  assert.deepEqual(out.map((p, i) => (p.semaj ? i : -1)).filter((i) => i >= 0), [2, 6, 10, 14, 18]);
  assert.deepEqual(mixInPicks(base.slice(0, 3), [], 20).length, 3);
  // Short Last.fm list: picks still land inside it.
  assert.equal(mixInPicks(base.slice(0, 2), mine.slice(0, 2), 10).length, 4);
});

test('picks.js is well formed and holds no private fields', () => {
  assert.ok(SEMAJ_PICKS.length > 50, 'has picks');
  const allowed = new Set(['name', 'aka', 'track', 'listeners', 'near']);
  for (const p of SEMAJ_PICKS) {
    for (const k of Object.keys(p)) assert.ok(allowed.has(k), `unexpected field ${k} on ${p.name}`);
    assert.ok(p.name && p.track && p.listeners > 0, `complete: ${p.name}`);
    for (const v of Object.values(p.near)) assert.ok(v > 0 && v <= 1, `near in range for ${p.name}`);
  }
});

test('scoreCandidates counts a seed once when Last.fm lists an artist twice', () => {
  const out = scoreCandidates(["D'Angelo"], {
    "D'Angelo": [
      { name: "D'Angelo and The Vanguard", match: 0.9 },
      { name: 'D\u2019Angelo and The Vanguard', match: 0.4 },
    ],
  });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].because, ["D'Angelo"]);
  assert.equal(out[0].score, 0.9);
});
