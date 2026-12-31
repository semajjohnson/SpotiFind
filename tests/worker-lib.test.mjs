import { test, assert } from './harness.mjs';
import {
  validUser,
  clampInt,
  cleanNames,
  isAllowedOrigin,
  corsHeaders,
  imageHostAllowed,
  lastfmImage,
  shapeTop,
  shapeInfo,
  shapeTopTags,
  shapeAppleTrack,
  shapeSimilar,
  shapeTopTracks,
  shapeDeezerArtist,
  shapeDeezerTrack,
  deezerQueryPart,
} from '../worker/src/lib.js';

const ORIGINS = 'https://semajjohnson.github.io';

test('worker: user + int validation', () => {
  assert.ok(validUser('semaj'));
  assert.ok(!validUser('x'));
  assert.ok(!validUser(null));
  assert.equal(clampInt('500', 1, 50, 20), 50);
  assert.equal(clampInt('abc', 1, 50, 20), 20);
  assert.equal(clampInt('-3', 1, 50, 20), 1);
});

test('worker: cleanNames trims, strips control chars, dedupes, enforces limits', () => {
  assert.deepEqual(cleanNames(['  A  B ', 'a b', 'C\u0000D']), ['A B', 'CD']);
  assert.throws(() => cleanNames([]), /No artist/);
  assert.throws(() => cleanNames(['x'.repeat(121)]), /too long/);
  assert.throws(() => cleanNames(Array.from({ length: 11 }, (_, i) => `n${i}`)), /at most 10/);
});

test('worker: CORS allows only the site and local dev', () => {
  assert.ok(isAllowedOrigin('https://semajjohnson.github.io', ORIGINS));
  assert.ok(isAllowedOrigin('http://127.0.0.1:5500', ORIGINS));
  assert.ok(isAllowedOrigin('http://localhost:8080', ORIGINS));
  assert.ok(!isAllowedOrigin('https://evil.example', ORIGINS));
  assert.ok(!isAllowedOrigin('https://semajjohnson.github.io.evil.example', ORIGINS));
  assert.ok(!isAllowedOrigin('http://127.0.0.1.evil.example', ORIGINS));
  assert.ok(!isAllowedOrigin('', ORIGINS));
  assert.equal(corsHeaders('https://evil.example', ORIGINS)['Access-Control-Allow-Origin'], undefined);
  assert.equal(corsHeaders('https://semajjohnson.github.io', ORIGINS)['Access-Control-Allow-Origin'], 'https://semajjohnson.github.io');
});

test('worker: image proxy host allowlist', () => {
  assert.ok(imageHostAllowed('lastfm.freetls.fastly.net'));
  assert.ok(imageHostAllowed('cdn-images.dzcdn.net'));
  assert.ok(imageHostAllowed('i.scdn.co'));
  assert.ok(!imageHostAllowed('evil-dzcdn.net'));
  assert.ok(!imageHostAllowed('dzcdn.net.evil.com'));
  assert.ok(!imageHostAllowed('169.254.169.254'));
});

test('worker: lastfmImage picks the largest non-empty size', () => {
  assert.equal(lastfmImage([{ size: 'small', '#text': 's' }, { size: 'extralarge', '#text': 'xl' }, { size: 'mega', '#text': '' }]), 'xl');
  assert.equal(lastfmImage(undefined), '');
});

test('worker: shapeTop handles artists, albums and the single-item object quirk', () => {
  const artists = shapeTop('artists', { topartists: { artist: [{ name: 'A', playcount: '12', url: 'u' }], '@attr': { total: '40' } } });
  assert.deepEqual(artists, { items: [{ name: 'A', playcount: 12, url: 'u' }], total: 40 });
  // Last.fm returns an object, not an array, when there is exactly one item.
  const albums = shapeTop('albums', { topalbums: { album: { name: 'Al', playcount: '3', url: '', artist: { name: 'A' }, image: [{ size: 'large', '#text': 'img' }] } } });
  assert.deepEqual(albums.items, [{ name: 'Al', playcount: 3, url: '', artist: 'A', image: 'img' }]);
  assert.deepEqual(shapeTop('tracks', {}), { items: [], total: 0 });
});

test('worker: shapeInfo / shapeSimilar / shapeTopTracks', () => {
  const info = shapeInfo({ artist: { name: 'A', url: 'u', stats: { listeners: '1234', playcount: '9' }, tags: { tag: [{ name: 'indie' }, { name: 'pop' }] } } });
  assert.deepEqual(info, { name: 'A', url: 'u', listeners: 1234, playcount: 9, tags: ['indie', 'pop'] });
  assert.equal(shapeInfo({}), null);
  assert.deepEqual(shapeSimilar({ similarartists: { artist: [{ name: 'B', match: '0.87654', url: '' }, { match: '1' }] } }), [{ name: 'B', match: 0.877, url: '' }]);
  const tt = shapeTopTracks({ toptracks: { track: Array.from({ length: 8 }, (_, i) => ({ name: `t${i}`, listeners: '5' })) } });
  assert.equal(tt.length, 5);
});

test('worker: shapeTopTags keeps names + counts, drops empty ones', () => {
  const body = { toptags: { tag: [{ name: 'alt r&b', count: 100 }, { name: 'neo-soul', count: '42' }, { name: 'x', count: 0 }, { count: 5 }] } };
  assert.deepEqual(shapeTopTags(body), [{ name: 'alt r&b', count: 100 }, { name: 'neo-soul', count: 42 }]);
  assert.deepEqual(shapeTopTags({ toptags: { tag: { name: 'solo', count: 100 } } }), [{ name: 'solo', count: 100 }]);
  assert.deepEqual(shapeTopTags({}), []);
  assert.equal(shapeTopTags({ toptags: { tag: Array.from({ length: 40 }, (_, i) => ({ name: `t${i}`, count: 50 })) } }).length, 20);
});

test('worker: Apple Music match needs the same artist, prefers the title, drops tracking', () => {
  const song = (artistName, trackName, id) => ({ kind: 'song', artistName, trackName, trackViewUrl: `https://music.apple.com/us/album/x/1?i=${id}&uo=4` });
  const body = { results: [song('Someone Else', 'Glow', 1), song('Dijon', 'Big Mike’s', 2), song('Dijon', 'Rodeo Clown', 3)] };
  assert.equal(shapeAppleTrack(body, 'Dijon', 'Rodeo Clown').url, 'https://music.apple.com/us/album/x/1?i=3');
  assert.equal(shapeAppleTrack(body, 'dijon', 'Rodeo Clown (Live)').url, 'https://music.apple.com/us/album/x/1?i=3', 'title prefix match');
  assert.equal(shapeAppleTrack(body, 'Dijon', 'Unknown Song'), null, 'no title match -> null, the site shows a search link');
  assert.equal(shapeAppleTrack(body, 'Nobody', 'Glow'), null, 'wrong artist is never used');
  const evil = { results: [{ kind: 'song', artistName: 'Dijon', trackName: 'Rodeo Clown', trackViewUrl: 'https://evil.example/x' }] };
  assert.equal(shapeAppleTrack(evil, 'Dijon', 'Rodeo Clown'), null, 'only music.apple.com links');
  assert.equal(shapeAppleTrack({}, 'A', 'B'), null);
});

test('worker: Deezer artist match must be exact (no wrong photos)', () => {
  const body = { data: [{ id: 1, name: 'The Marías', picture_xl: 'p', link: 'l', nb_fan: '10' }] };
  assert.equal(shapeDeezerArtist(body, 'the marias').picture, 'p');
  assert.equal(shapeDeezerArtist(body, 'Marias').id, 1);
  assert.equal(shapeDeezerArtist(body, 'Someone Else'), null);
  assert.equal(shapeDeezerArtist({ data: [] }, 'x'), null);
});

test('worker: Deezer track match prefers same artist + title', () => {
  const body = {
    data: [
      { id: 1, title: 'Song', artist: { name: 'Cover Band' }, preview: 'p1', album: {} },
      { id: 2, title: 'Song (Live)', artist: { name: 'Real' }, preview: 'p2', album: { cover_xl: 'c' } },
      { id: 3, title: 'Song', artist: { name: 'Real' }, preview: 'p3', album: { cover_big: 'cb' } },
    ],
  };
  const hit = shapeDeezerTrack(body, 'Real', 'Song');
  assert.equal(hit.id, 2, 'title prefix match on the right artist');
  assert.equal(hit.cover, 'c');
  assert.equal(shapeDeezerTrack(body, 'Nobody', 'Song'), null);
  assert.equal(deezerQueryPart('a "quoted" \\ name'), 'a quoted name');
});
