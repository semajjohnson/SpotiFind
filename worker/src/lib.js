// Pure helpers for the Worker: validation, CORS, response shaping.
// Kept free of Workers-only globals so they can be unit tested anywhere.

export const PERIODS = ['7day', '1month', '3month', '6month', '12month', 'overall'];
export const TOP_TYPES = ['artists', 'albums', 'tracks'];
export const MAX_BATCH = 10;
export const MAX_NAME_LEN = 120;

// Image hosts the /img proxy will fetch from (suffix match on hostname).
export const IMAGE_HOSTS = ['lastfm.freetls.fastly.net', 'dzcdn.net', 'scdn.co', 'spotifycdn.com'];

export class HttpError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

export function validUser(u) {
  return typeof u === 'string' && /^[A-Za-z][A-Za-z0-9_-]{1,14}$/.test(u);
}

export function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Clean a batch of artist names from the query string. Throws HttpError on bad input. */
export function cleanNames(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const name = String(raw).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    if (name.length > MAX_NAME_LEN) throw new HttpError(400, 'One of those names is too long.');
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  if (!out.length) throw new HttpError(400, 'No artist names were sent.');
  if (out.length > MAX_BATCH) throw new HttpError(400, `Send at most ${MAX_BATCH} names per request.`);
  return out;
}

export function isAllowedOrigin(origin, allowedList) {
  if (!origin) return false;
  const allowed = String(allowedList || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed.includes(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

export function corsHeaders(origin, allowedList) {
  const h = { Vary: 'Origin' };
  if (isAllowedOrigin(origin, allowedList)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET, OPTIONS';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}

export function imageHostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase();
  return IMAGE_HOSTS.some((d) => h === d || h.endsWith('.' + d));
}

/** Pick the largest non-empty image from a Last.fm image array. */
export function lastfmImage(images) {
  if (!Array.isArray(images)) return '';
  for (const size of ['mega', 'extralarge', 'large', 'medium', 'small']) {
    const hit = images.find((i) => i && i.size === size && i['#text']);
    if (hit) return hit['#text'];
  }
  return '';
}

function asArray(x) {
  if (!x) return [];
  return Array.isArray(x) ? x : [x];
}

// ---- Last.fm response shaping ----

export function shapeTop(type, body) {
  const key = { artists: 'topartists', albums: 'topalbums', tracks: 'toptracks' }[type];
  const inner = { artists: 'artist', albums: 'album', tracks: 'track' }[type];
  const root = (body && body[key]) || {};
  const items = asArray(root[inner]).map((it) => {
    const base = { name: it.name, playcount: Number(it.playcount) || 0, url: it.url || '' };
    if (type === 'artists') return base;
    const artist = it.artist && (it.artist.name || it.artist['#text']) || '';
    if (type === 'albums') return { ...base, artist, image: lastfmImage(it.image) };
    return { ...base, artist };
  });
  const total = Number(root['@attr'] && root['@attr'].total) || items.length;
  return { items, total };
}

export function shapeInfo(body) {
  const a = body && body.artist;
  if (!a) return null;
  return {
    name: a.name,
    url: a.url || '',
    listeners: Number(a.stats && a.stats.listeners) || 0,
    playcount: Number(a.stats && a.stats.playcount) || 0,
    tags: asArray(a.tags && a.tags.tag).map((t) => t.name).filter(Boolean).slice(0, 5),
  };
}

/** artist.getTopTags -> [{ name, count }], best first. Count is 0-100, relative to the top tag. */
export function shapeTopTags(body, max = 20) {
  const list = asArray(body && body.toptags && body.toptags.tag);
  return list
    .map((t) => ({ name: String((t && t.name) || '').trim(), count: Number(t && t.count) || 0 }))
    .filter((t) => t.name && t.count > 0)
    .slice(0, max);
}

export function shapeSimilar(body) {
  const list = asArray(body && body.similarartists && body.similarartists.artist);
  return list.map((a) => ({ name: a.name, match: Math.round((Number(a.match) || 0) * 1000) / 1000, url: a.url || '' })).filter((a) => a.name);
}

export function shapeTopTracks(body) {
  const list = asArray(body && body.toptracks && body.toptracks.track);
  return list
    .map((t) => ({ name: t.name, url: t.url || '', listeners: Number(t.listeners) || 0 }))
    .filter((t) => t.name)
    .slice(0, 5);
}

// ---- Deezer response shaping ----

function loose(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^the /, '')
    .replace(/[^a-z0-9]+/g, '');
}

export function shapeDeezerArtist(body, wanted) {
  const list = asArray(body && body.data);
  if (!list.length) return null;
  const hit = list.find((a) => loose(a.name) === loose(wanted));
  if (!hit) return null; // a wrong photo is worse than none
  return { id: hit.id, name: hit.name, picture: hit.picture_xl || hit.picture_big || '', link: hit.link || '', fans: Number(hit.nb_fan) || 0 };
}

export function shapeDeezerTrack(body, artist, track) {
  const list = asArray(body && body.data);
  const hit =
    list.find((t) => loose(t.artist && t.artist.name) === loose(artist) && loose(t.title).startsWith(loose(track).slice(0, 12))) ||
    list.find((t) => loose(t.artist && t.artist.name) === loose(artist));
  if (!hit) return null;
  return {
    id: hit.id,
    title: hit.title,
    preview: hit.preview || '',
    link: hit.link || '',
    cover: (hit.album && (hit.album.cover_xl || hit.album.cover_big)) || '',
    duration: Number(hit.duration) || 0,
  };
}

/**
 * iTunes Search API (entity=song) -> { url } of the matching Apple Music track, or null.
 * Same artist (loosely) is required; a matching title is preferred.
 */
export function shapeAppleTrack(body, artist, track) {
  const list = asArray(body && body.results).filter((t) => t && t.kind === 'song' && appleUrlOk(t.trackViewUrl));
  const hit =
    list.find((t) => loose(t.artistName) === loose(artist) && loose(t.trackName).startsWith(loose(track).slice(0, 12))) ||
    list.find((t) => loose(t.artistName) === loose(artist) && loose(track).startsWith(loose(t.trackName).slice(0, 12)));
  if (!hit) return null;
  const url = new URL(hit.trackViewUrl);
  url.searchParams.delete('uo'); // Apple's tracking parameter
  return { url: url.toString() };
}

function appleUrlOk(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && url.hostname === 'music.apple.com';
  } catch {
    return false;
  }
}

/** Strip characters that would break Deezer's advanced search syntax. */
export function deezerQueryPart(s) {
  return String(s || '').replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
}
