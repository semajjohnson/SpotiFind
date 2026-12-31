// api.js: talks to the SpotiFind Worker (Last.fm + Deezer behind a rate limit).
import { chunk } from './core.js';

const LOCAL = ['127.0.0.1', 'localhost'].includes(location.hostname);
const PROD_API = 'https://spotifind-api.semajjohnson.workers.dev';

// ?api= override only works on a local copy, so a crafted link can't point the
// public site at someone else's server.
export const API_BASE = (LOCAL && new URLSearchParams(location.search).get('api')) || (LOCAL ? 'http://127.0.0.1:8787' : PROD_API);

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// Mirror the Worker's name cleaning so result keys line up with what we sent.
export function tidy(s) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
}

async function get(path, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of params) qs.append(k, v);
  let res;
  try {
    res = await fetch(`${API_BASE}${path}?${qs}`);
  } catch {
    throw new ApiError("Couldn't reach SpotiFind's server. Check your connection and try again.", 0);
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) throw new ApiError((body && body.error) || `Something went wrong (${res.status}).`, res.status);
  return body;
}

/** Send names 10 at a time; merge the { results } maps. */
async function batched(path, names) {
  const merged = {};
  const clean = [...new Set(names.map(tidy).filter(Boolean))];
  for (const group of chunk(clean, 10)) {
    const { results } = await get(path, group.map((n) => ['a', n]));
    Object.assign(merged, results);
  }
  return merged;
}

/** Send artist + track pairs 10 at a time; merge the { results } maps. */
async function pairBatched(path, pairs) {
  const merged = {};
  const clean = pairs.map((p) => ({ artist: tidy(p.artist), track: tidy(p.track) })).filter((p) => p.artist && p.track);
  for (const group of chunk(clean, 10)) {
    const params = [];
    for (const p of group) params.push(['artist', p.artist], ['track', p.track]);
    const { results } = await get(path, params);
    Object.assign(merged, results);
  }
  return merged;
}

export const api = {
  top: (user, type, period, limit = 20) =>
    get('/top', [
      ['user', user],
      ['type', type],
      ['period', period],
      ['limit', String(limit)],
    ]),
  info: (names) => batched('/info', names),
  tags: (names) => batched('/tags', names),
  similar: (names) => batched('/similar', names),
  topTracks: (names) => batched('/toptracks', names),
  deezerArtists: (names) => batched('/deezer/artists', names),

  /** pairs: [{ artist, track }] -> { "artist\u001ftrack": {...} | null } */
  deezerTracks: (pairs) => pairBatched('/deezer/tracks', pairs),
  /** Same keys -> { url } of the Apple Music track, or null. */
  appleTracks: (pairs) => pairBatched('/apple/tracks', pairs),
};

export function trackKey(artist, track) {
  return `${tidy(artist)}\u001f${tidy(track)}`;
}

export function proxiedImage(url) {
  return `${API_BASE}/img?url=${encodeURIComponent(url)}`;
}
