// spotify.js: optional "Connect Spotify" (Authorization Code + PKCE, no secret).
//
// Spotify's Personal tier only lets the app owner plus 5 accounts added in the
// developer dashboard (User Management) sign in. Everyone else gets a 403, so
// this is an extra for invited friends, not the main path.

import { normName } from './core.js';

// Your app's Client ID from developer.spotify.com/dashboard. It is public by
// design (PKCE has no secret). Leave empty to hide the Spotify option.
export const SPOTIFY_CLIENT_ID = '';

const SCOPES = 'user-top-read playlist-modify-private playlist-modify-public';
const AUTH = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const PKCE_KEY = 'sf_pkce';
const TOKEN_KEY = 'sf_token';

export class SpotifyError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export const spotifyEnabled = () => Boolean(SPOTIFY_CLIENT_ID);
// Must match a Redirect URI registered in the dashboard exactly.
const redirectUri = () => location.origin + location.pathname;

function randomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

function base64url(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function beginLogin(returnTo) {
  const verifier = randomString(64);
  const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = randomString(16);
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, returnTo: returnTo || '' }));
  const params = new URLSearchParams({
    client_id: SPOTIFY_CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
    state,
  });
  location.assign(`${AUTH}/authorize?${params}`);
}

/** Call on page load. Returns null (not a login return), { ok, returnTo } or { error }. */
export async function completeLogin() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const error = params.get('error');
  if (!code && !error) return null;

  const saved = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null');
  sessionStorage.removeItem(PKCE_KEY);
  history.replaceState(null, '', redirectUri()); // drop ?code= from the address bar

  if (error) return { error: error === 'access_denied' ? 'Spotify sign-in was cancelled.' : 'Spotify sign-in failed. Try again.' };
  if (!saved || saved.state !== params.get('state')) return { error: 'That Spotify sign-in expired. Try again.' };

  const res = await fetch(`${AUTH}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(),
      code_verifier: saved.verifier,
    }),
  });
  if (!res.ok) return { error: "Spotify didn't accept the sign-in. Try again." };
  saveToken(await res.json());
  return { ok: true, returnTo: saved.returnTo };
}

function saveToken(t) {
  const prev = readToken();
  sessionStorage.setItem(
    TOKEN_KEY,
    JSON.stringify({
      access: t.access_token,
      refresh: t.refresh_token || (prev && prev.refresh) || '',
      exp: Date.now() + (Number(t.expires_in) || 3600) * 1000 - 60000,
    })
  );
}

function readToken() {
  try {
    return JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
  } catch {
    return null;
  }
}

export const isConnected = () => Boolean(readToken());
export const disconnect = () => sessionStorage.removeItem(TOKEN_KEY);

async function refresh() {
  const t = readToken();
  if (!t || !t.refresh) return false;
  const res = await fetch(`${AUTH}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: SPOTIFY_CLIENT_ID, grant_type: 'refresh_token', refresh_token: t.refresh }),
  });
  if (!res.ok) return false;
  saveToken(await res.json());
  return true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, options = {}, attempt = 0) {
  let t = readToken();
  if (!t) throw new SpotifyError('Connect Spotify first.', 401);
  if (Date.now() > t.exp && (await refresh())) t = readToken();

  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${t.access}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
  });

  if (res.status === 401 && attempt === 0 && (await refresh())) return call(path, options, 1);
  if (res.status === 401) {
    disconnect();
    throw new SpotifyError('Your Spotify session ended. Connect again.', 401);
  }
  if (res.status === 403) {
    throw new SpotifyError(
      "Spotify blocked this account. SpotiFind's Spotify connection is invite-only (Spotify caps it at 5 people), so use the Last.fm or artist options instead.",
      403
    );
  }
  if (res.status === 429) {
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* ignore */
    }
    // Quota errors must not be retried; plain rate limits can be, a few times.
    if (body && body.reason === 'QUOTA_EXCEEDED') throw new SpotifyError("SpotiFind hit Spotify's daily limit. Try again tomorrow.", 429);
    if (attempt >= 3) throw new SpotifyError('Spotify is busy. Try again in a minute.', 429);
    const wait = Math.min(10, Number(res.headers.get('Retry-After')) || 2);
    await sleep(wait * 1000);
    return call(path, options, attempt + 1);
  }
  if (!res.ok) throw new SpotifyError(`Spotify returned an error (${res.status}).`, res.status);
  return res.status === 204 ? null : res.json();
}

const pickImage = (images) => (Array.isArray(images) && images[0] && images[0].url) || '';

export async function getMe() {
  const me = await call('/me');
  return { id: me.id, name: me.display_name || me.id };
}

export async function getTopArtists(range) {
  const data = await call(`/me/top/artists?limit=50&time_range=${encodeURIComponent(range)}`);
  return (data.items || []).map((a) => ({
    name: a.name,
    image: pickImage(a.images),
    url: (a.external_urls && a.external_urls.spotify) || '',
  }));
}

export async function getTopTracks(range) {
  const data = await call(`/me/top/tracks?limit=50&time_range=${encodeURIComponent(range)}`);
  return (data.items || []).map((t) => ({
    name: t.name,
    artist: (t.artists && t.artists[0] && t.artists[0].name) || '',
    album: t.album
      ? {
          id: t.album.id,
          name: t.album.name,
          artists: t.album.artists,
          image: pickImage(t.album.images),
          url: (t.album.external_urls && t.album.external_urls.spotify) || '',
        }
      : null,
  }));
}

/** Best-effort match of an artist + track name to a Spotify track URI. */
export async function findTrackUri(artist, track) {
  const strip = (s) => String(s).replace(/["\\]/g, ' ');
  const queries = [`track:${strip(track)} artist:${strip(artist)}`, `${strip(artist)} ${strip(track)}`];
  for (const q of queries) {
    const data = await call(`/search?type=track&limit=5&q=${encodeURIComponent(q)}`);
    const items = (data && data.tracks && data.tracks.items) || [];
    const hit = items.find((t) => (t.artists || []).some((a) => normName(a.name) === normName(artist)));
    if (hit) return hit.uri;
  }
  return null;
}

/** Create a private playlist in the connected account and add the tracks. */
export async function savePlaylist(name, description, items, onProgress) {
  const uris = [];
  for (let i = 0; i < items.length; i++) {
    const uri = await findTrackUri(items[i].artist, items[i].track);
    if (uri) uris.push(uri);
    if (onProgress) onProgress(i + 1, items.length);
  }
  if (!uris.length) throw new SpotifyError("Couldn't find these tracks on Spotify.", 404);
  const pl = await call('/me/playlists', { method: 'POST', body: JSON.stringify({ name, description, public: false }) });
  await call(`/playlists/${pl.id}/items`, { method: 'POST', body: JSON.stringify({ uris }) });
  return { url: (pl.external_urls && pl.external_urls.spotify) || '', added: uris.length, missing: items.length - uris.length };
}
