// SpotiFind API: a small Cloudflare Worker in front of Last.fm, Deezer and Apple's song search.
//
// Why it exists:
//   - keeps the Last.fm API key off the public site
//   - rate-limits each visitor (and the whole site) so an Instagram traffic
//     spike can't burn through the upstream quotas
//   - caches upstream answers in D1, so repeat lookups cost nothing
//   - proxies cover art with CORS headers so the browser can export PNGs
//
// Secrets (set with `npx wrangler secret put`): LASTFM_API_KEY
// Vars (wrangler.toml): ALLOWED_ORIGINS

import {
  HttpError,
  PERIODS,
  TOP_TYPES,
  clampInt,
  cleanNames,
  corsHeaders,
  deezerQueryPart,
  imageHostAllowed,
  isAllowedOrigin,
  shapeAppleTrack,
  shapeDeezerArtist,
  shapeDeezerTrack,
  shapeInfo,
  shapeSimilar,
  shapeTop,
  shapeTopTags,
  shapeTopTracks,
  validUser,
} from './lib.js';

const LASTFM = 'https://ws.audioscrobbler.com/2.0/';
const DEEZER = 'https://api.deezer.com';
const ITUNES = 'https://itunes.apple.com/search';
const UA = 'SpotiFind/2.0 (+music discovery web app)';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const TTL = {
  top: HOUR, // listening history changes
  info: 3 * DAY, // listener counts move slowly
  similar: 7 * DAY,
  tags: 7 * DAY, // genre tags rarely change
  toptracks: 3 * DAY,
  dzArtist: 7 * DAY,
  dzTrack: 20 * 60 * 1000, // Deezer preview links are signed and expire
  apple: 30 * DAY, // Apple Music track links don't change
};

// How many upstream calls one batch request makes at once.
const UPSTREAM_CONCURRENCY = 4;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGINS);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405, cors);
    if (url.pathname === '/' || url.pathname === '/health') return json({ ok: true, app: 'spotifind' }, 200, cors);

    // Other websites can't use this API from a browser. (Not a security boundary,
    // since a script can fake the header, but the rate limits below cover that.)
    if (origin && !isAllowedOrigin(origin, env.ALLOWED_ORIGINS)) {
      return json({ error: 'This API only serves the SpotiFind site.' }, 403, {});
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'local';
    const isImage = url.pathname === '/img';
    const limited = await overLimit(env, isImage, ip);
    if (limited) {
      return json({ error: "You're going a bit fast. Wait a minute, then try again." }, 429, { ...cors, 'Retry-After': '60' });
    }

    try {
      const q = url.searchParams;
      switch (url.pathname) {
        case '/top':
          return ok(await top(env, ctx, q), cors, 300);
        case '/info':
          return ok(await batch(env, ctx, 'info', cleanNames(q.getAll('a')), TTL.info, (n) => lastfmInfo(env, n)), cors);
        case '/tags':
          return ok(await batch(env, ctx, 'tags', cleanNames(q.getAll('a')), TTL.tags, (n) => lastfmTopTags(env, n)), cors);
        case '/similar':
          // Prefix names the list length: changing the limit must not reuse old cached lists.
          return ok(await batch(env, ctx, 'sim100', cleanNames(q.getAll('a')), TTL.similar, (n) => lastfmSimilar(env, n)), cors);
        case '/toptracks':
          return ok(await batch(env, ctx, 'toptracks', cleanNames(q.getAll('a')), TTL.toptracks, (n) => lastfmTopTracks(env, n)), cors);
        case '/deezer/artists':
          return ok(await batch(env, ctx, 'dza', cleanNames(q.getAll('a')), TTL.dzArtist, (n) => deezerArtist(n)), cors);
        case '/deezer/tracks':
          return ok(await trackPairs(env, ctx, q, 'dzt', TTL.dzTrack, deezerTrack), cors, 600);
        case '/apple/tracks':
          return ok(await trackPairs(env, ctx, q, 'apl', TTL.apple, appleTrack), cors);
        case '/img':
          return await imageProxy(q.get('url'), cors);
        default:
          return json({ error: 'Not found.' }, 404, cors);
      }
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.publicMessage }, err.status, cors);
      console.error('unhandled', err && err.stack ? err.stack : err);
      return json({ error: 'Something went wrong. Try again in a moment.' }, 500, cors);
    }
  },

  // Daily: drop expired cache rows so D1 stays small.
  async scheduled(_event, env) {
    if (env.DB) await env.DB.prepare('DELETE FROM cache WHERE exp < ?').bind(Date.now()).run();
  },
};

// ---------- rate limiting ----------

async function overLimit(env, isImage, ip) {
  // Bindings are optional so local dev works without them.
  const perVisitor = isImage ? env.IMG_LIMITER : env.API_LIMITER;
  try {
    if (perVisitor && !(await perVisitor.limit({ key: ip })).success) return true;
    if (!isImage && env.GLOBAL_LIMITER && !(await env.GLOBAL_LIMITER.limit({ key: 'all' })).success) return true;
  } catch (e) {
    console.error('rate limiter error', e);
  }
  return false;
}

// ---------- routes ----------

async function top(env, ctx, q) {
  const user = q.get('user') || '';
  const type = q.get('type') || 'artists';
  const period = q.get('period') || '1month';
  const limit = clampInt(q.get('limit'), 1, 50, 20);
  if (!validUser(user)) throw new HttpError(400, "That doesn't look like a Last.fm username.");
  if (!TOP_TYPES.includes(type)) throw new HttpError(400, 'Unknown list type.');
  if (!PERIODS.includes(period)) throw new HttpError(400, 'Unknown time period.');

  const key = `top:${type}:${user.toLowerCase()}:${period}:${limit}`;
  const hit = await cacheGet(env, [key]);
  if (hit.has(key)) return hit.get(key);

  const method = { artists: 'user.gettopartists', albums: 'user.gettopalbums', tracks: 'user.gettoptracks' }[type];
  const body = await lastfm(env, { method, user, period, limit: String(limit) });
  if (!body) throw new HttpError(404, "We couldn't find that Last.fm user. Check the spelling.");
  const value = shapeTop(type, body);
  ctx.waitUntil(cachePut(env, [[key, value]], TTL.top));
  return value;
}

/** Batch of artist + track pairs (at most 10), looked up with loadOne(artist, track). */
async function trackPairs(env, ctx, q, prefix, ttl, loadOne) {
  const artists = q.getAll('artist');
  const tracks = q.getAll('track');
  if (!artists.length || artists.length !== tracks.length) throw new HttpError(400, 'Send matching artist and track lists.');
  if (artists.length > 10) throw new HttpError(400, 'Send at most 10 tracks per request.');
  // Validate both lists with the same rules as names.
  const cleanA = artists.map((a) => cleanNames([a])[0]);
  const cleanT = tracks.map((t) => cleanNames([t])[0]);
  const pairs = cleanA.map((a, i) => `${a}\u001f${cleanT[i]}`);
  return batch(env, ctx, prefix, pairs, ttl, (pair) => {
    const [a, t] = pair.split('\u001f');
    return loadOne(a, t);
  });
}

// ---------- batching + cache ----------

/** Look up each name in the cache, fetch the misses (a few at a time), store them. */
async function batch(env, ctx, prefix, names, ttl, loadOne) {
  const keys = names.map((n) => `${prefix}:${n.toLowerCase()}`);
  const hit = await cacheGet(env, keys);
  const results = {};
  const fresh = [];
  const misses = names.map((n, i) => [n, keys[i]]).filter(([n, k]) => {
    if (hit.has(k)) {
      results[n] = hit.get(k);
      return false;
    }
    return true;
  });

  await pool(misses, UPSTREAM_CONCURRENCY, async ([n, k]) => {
    try {
      const v = await loadOne(n);
      results[n] = v;
      fresh.push([k, v]); // "not found" (null) is cached too
    } catch (e) {
      // Upstream rate limit: stop and tell the visitor. Other errors: skip this name.
      if (e instanceof HttpError && e.status === 503) throw e;
      console.error(prefix, 'lookup failed', e && e.message);
      results[n] = null;
    }
  });

  if (fresh.length) ctx.waitUntil(cachePut(env, fresh, ttl));
  return { results };
}

async function pool(items, size, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

async function cacheGet(env, keys) {
  const map = new Map();
  if (!env.DB || !keys.length) return map;
  try {
    const marks = keys.map(() => '?').join(',');
    const { results } = await env.DB.prepare(`SELECT k, v FROM cache WHERE k IN (${marks}) AND exp > ?`)
      .bind(...keys, Date.now())
      .all();
    for (const row of results || []) map.set(row.k, JSON.parse(row.v));
  } catch (e) {
    console.error('cache read failed', e && e.message);
  }
  return map;
}

async function cachePut(env, entries, ttl) {
  if (!env.DB || !entries.length) return;
  try {
    const exp = Date.now() + ttl;
    const stmt = env.DB.prepare('INSERT OR REPLACE INTO cache (k, v, exp) VALUES (?, ?, ?)');
    await env.DB.batch(entries.map(([k, v]) => stmt.bind(k, JSON.stringify(v), exp)));
  } catch (e) {
    console.error('cache write failed', e && e.message);
  }
}

// ---------- upstreams ----------

async function lastfm(env, params) {
  if (!env.LASTFM_API_KEY) throw new HttpError(503, "SpotiFind isn't fully set up yet. Try again later.");
  const qs = new URLSearchParams({ ...params, api_key: env.LASTFM_API_KEY, format: 'json' });
  let res;
  try {
    res = await fetch(`${LASTFM}?${qs}`, { headers: { 'User-Agent': UA } });
  } catch {
    throw new HttpError(502, "Last.fm isn't responding right now. Try again shortly.");
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* handled below */
  }
  if (body && body.error) {
    if (body.error === 6) return null; // user or artist not found
    if (body.error === 17) throw new HttpError(403, 'That Last.fm profile keeps its listening history private.');
    if (body.error === 29) throw new HttpError(503, 'Last.fm is busy right now. Try again in a minute.');
    console.error('lastfm error', body.error, body.message);
    throw new HttpError(502, "Last.fm isn't responding right now. Try again shortly.");
  }
  if (!res.ok || !body) throw new HttpError(502, "Last.fm isn't responding right now. Try again shortly.");
  return body;
}

async function lastfmInfo(env, artist) {
  const body = await lastfm(env, { method: 'artist.getinfo', artist, autocorrect: '1' });
  return body ? shapeInfo(body) : null;
}

async function lastfmTopTags(env, artist) {
  const body = await lastfm(env, { method: 'artist.gettoptags', artist, autocorrect: '1' });
  return body ? shapeTopTags(body) : [];
}

async function lastfmSimilar(env, artist) {
  const body = await lastfm(env, { method: 'artist.getsimilar', artist, autocorrect: '1', limit: '100' });
  return body ? shapeSimilar(body) : [];
}

async function lastfmTopTracks(env, artist) {
  const body = await lastfm(env, { method: 'artist.gettoptracks', artist, autocorrect: '1', limit: '5' });
  return body ? shapeTopTracks(body) : [];
}

async function deezer(path) {
  const res = await fetch(`${DEEZER}${path}`, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`deezer ${res.status}`);
  const body = await res.json();
  if (body && body.error) {
    // Code 4 is Deezer's quota error.
    if (body.error.code === 4) throw new Error('deezer quota');
    return null;
  }
  return body;
}

async function deezerArtist(name) {
  const body = await deezer(`/search/artist?limit=5&q=${encodeURIComponent(deezerQueryPart(name))}`);
  return shapeDeezerArtist(body, name);
}

async function deezerTrack(artist, track) {
  const strict = `artist:"${deezerQueryPart(artist)}" track:"${deezerQueryPart(track)}"`;
  let hit = shapeDeezerTrack(await deezer(`/search?limit=5&q=${encodeURIComponent(strict)}`), artist, track);
  if (!hit) {
    const plain = `${deezerQueryPart(artist)} ${deezerQueryPart(track)}`;
    hit = shapeDeezerTrack(await deezer(`/search?limit=5&q=${encodeURIComponent(plain)}`), artist, track);
  }
  return hit;
}

async function appleTrack(artist, track) {
  const qs = new URLSearchParams({ term: `${artist} ${track}`, entity: 'song', limit: '10', country: 'us' });
  const res = await fetch(`${ITUNES}?${qs}`, { headers: { 'User-Agent': UA } });
  // Apple rate-limits with 403/429. Throwing (not returning null) keeps that out
  // of the cache, and the site falls back to an Apple Music search link.
  if (!res.ok) throw new Error(`itunes ${res.status}`);
  return shapeAppleTrack(await res.json(), artist, track);
}

// ---------- image proxy ----------

async function imageProxy(raw, cors) {
  let target;
  try {
    target = new URL(raw || '');
  } catch {
    throw new HttpError(400, 'Bad image address.');
  }
  if (target.protocol !== 'https:' || !imageHostAllowed(target.hostname)) throw new HttpError(400, 'Image host not allowed.');

  const res = await fetch(target.toString(), { cf: { cacheTtl: 7 * 86400, cacheEverything: true } });
  const type = res.headers.get('Content-Type') || '';
  const size = Number(res.headers.get('Content-Length') || 0);
  if (!res.ok || !type.startsWith('image/') || size > 5_000_000) throw new HttpError(502, 'Image unavailable.');
  return new Response(res.body, {
    headers: { ...cors, 'Content-Type': type, 'Cache-Control': 'public, max-age=604800, immutable' },
  });
}

// ---------- responses ----------

function ok(data, cors, maxAge = 3600) {
  return json(data, 200, { ...cors, 'Cache-Control': `public, max-age=${maxAge}` });
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}
