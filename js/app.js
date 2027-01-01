// app.js: page wiring. All text from APIs goes in through textContent, never innerHTML.
import {
  LASTFM_PERIODS,
  SPOTIFY_RANGES,
  TIERS,
  MAX_SEEDS,
  albumsFromTracks,
  aggregateGenres,
  buildPlaylist,
  fmtCount,
  interleaveBySeed,
  filterByListeners,
  scoreSecondHop,
  TIER_ORDER,
  isPlaceholderImage,
  isValidLastfmUser,
  parseArtistList,
  pickArtists,
  scoreCandidates,
  spotifySearchUrl,
  appleMusicSearchUrl,
  trackListText,
  matchPicks,
  mixInPicks,
  picksCap,
  normName,
  MIN_LISTENERS,
} from './core.js';
import { api, trackKey } from './api.js';
import { drawCollage, drawGenreChart, shareOrDownload } from './canvas.js';
import * as spotify from './spotify.js';

const $ = (id) => document.getElementById(id);

/** Tiny element builder: el('a', { href, className }, 'text', child) */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// Only follow http(s) links that came back from an API.
const safeUrl = (u) => (/^https:\/\//.test(String(u || '')) ? u : null);
const appleUrl = (a) => (a && /^https:\/\/music\.apple\.com\//.test(String(a.url || '')) ? a.url : null);

const state = {
  source: 'artists',
  run: 0,
  profile: null,
  playlist: [],
  playlistTitle: '',
  deezerArtists: {},
};

// ---------- setup ----------

function fillSelect(select, options, value) {
  select.replaceChildren(...Object.entries(options).map(([v, label]) => el('option', { value: v, selected: v === value }, label)));
}

function setSource(source, focus = false) {
  if (source === 'spotify' && !spotify.spotifyEnabled()) source = 'artists';
  state.source = source;
  for (const tab of document.querySelectorAll('[role="tab"]')) {
    const on = tab.dataset.source === source;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !on;
    if (on && focus) tab.focus();
  }
  hideFormError();
}

function initTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  for (const tab of tabs) {
    tab.addEventListener('click', () => setSource(tab.dataset.source));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const visible = tabs.filter((t) => !t.hidden);
      const i = visible.indexOf(tab);
      const next = visible[(i + (e.key === 'ArrowRight' ? 1 : visible.length - 1)) % visible.length];
      setSource(next.dataset.source, true);
    });
  }
}

async function initSpotify() {
  if (!spotify.spotifyEnabled()) return;
  $('tab-spotify').hidden = false;
  $('spotify-connect').addEventListener('click', () => spotify.beginLogin('spotify'));

  const result = await spotify.completeLogin();
  if (result && result.error) {
    setSource('spotify');
    showFormError(result.error);
  } else if (result && result.ok) {
    setSource('spotify');
  }
  await renderSpotifyAccount();
}

async function renderSpotifyAccount() {
  const box = $('spotify-account');
  if (!spotify.isConnected()) {
    box.replaceChildren(el('button', { type: 'button', className: 'btn btn-spotify', onclick: () => spotify.beginLogin('spotify') }, 'Connect Spotify'));
    $('save-spotify').hidden = true;
    return;
  }
  try {
    const me = await spotify.getMe();
    box.replaceChildren(
      el('p', { className: 'connected' }, 'Connected as ', el('b', {}, me.name)),
      el('button', { type: 'button', className: 'linkish', onclick: () => { spotify.disconnect(); renderSpotifyAccount(); } }, 'Disconnect')
    );
    $('save-spotify').hidden = state.playlist.length === 0;
  } catch (e) {
    spotify.disconnect();
    box.replaceChildren(el('button', { type: 'button', className: 'btn btn-spotify', onclick: () => spotify.beginLogin('spotify') }, 'Connect Spotify'));
    if (state.source === 'spotify') showFormError(e.message);
  }
}

function readUrlParams() {
  const p = new URLSearchParams(location.search);
  const tier = p.get('tier');
  if (tier && TIERS[tier]) $(`tier-${tier}`).checked = true;
  const len = p.get('len');
  if (['10', '20', '30'].includes(len)) $('length').value = len;
  const period = p.get('period');
  if (period && LASTFM_PERIODS[period]) $('period').value = period;

  if (p.get('user')) {
    $('user').value = p.get('user').slice(0, 15);
    setSource('lastfm');
    return true;
  }
  if (p.get('artists')) {
    $('artists').value = parseArtistList(p.get('artists')).join('\n');
    setSource('artists');
    return true;
  }
  return false;
}

function writeUrlParams(opts) {
  const p = new URLSearchParams();
  if (opts.source === 'lastfm') {
    p.set('user', opts.user);
    p.set('period', opts.period);
  } else if (opts.source === 'artists') {
    p.set('artists', opts.artists.join(','));
  }
  p.set('tier', opts.tier);
  p.set('len', String(opts.length));
  const qs = opts.source === 'spotify' ? '' : `?${p}`;
  history.replaceState(null, '', location.pathname + qs);
}

// ---------- form ----------

function showFormError(msg) {
  const box = $('form-error');
  box.textContent = msg;
  box.hidden = false;
}
function hideFormError() {
  $('form-error').hidden = true;
}

function readForm() {
  const tier = document.querySelector('input[name="tier"]:checked').value;
  const length = Number($('length').value) || 20;
  const opts = { source: state.source, tier, length };
  if (state.source === 'lastfm') {
    opts.user = $('user').value.trim();
    opts.period = $('period').value;
    if (!opts.user) throw new Error('Type your Last.fm username.');
    if (!isValidLastfmUser(opts.user)) throw new Error('Last.fm usernames are 2 to 15 letters, numbers, - or _, starting with a letter.');
  } else if (state.source === 'artists') {
    opts.artists = parseArtistList($('artists').value);
    if (opts.artists.length < 2) throw new Error('Type at least 2 artists (3 or more works best).');
  } else {
    opts.range = $('range').value;
    if (!spotify.isConnected()) throw new Error('Connect Spotify first.');
  }
  return opts;
}

async function onSubmit(e) {
  e.preventDefault();
  hideFormError();
  let opts;
  try {
    opts = readForm();
  } catch (err) {
    showFormError(err.message);
    return;
  }
  writeUrlParams(opts);
  await run(opts);
}

// ---------- main run ----------

async function run(opts) {
  const id = ++state.run;
  const current = () => id === state.run;
  const go = $('go');
  go.disabled = true;
  go.textContent = 'Working…';
  resetResults();

  try {
    const profile = await loadProfile(opts);
    if (!current()) return;
    state.profile = profile;

    $('results').hidden = false;
    const title = $('results-title');
    title.textContent = profile.heading;
    title.focus({ preventScroll: true });
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    title.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });

    renderAlbums(profile.albums);
    await fillArtistImages(profile, current);
    if (!current()) return;
    renderArtists(profile.artists);

    // These don't depend on each other; failures stay inside their own section.
    renderCollage().catch((err) => sectionError('collage-status', err));
    await renderGenres(profile, current).catch((err) => sectionError('genres-status', err));
    await discover(profile, opts, current).catch((err) => sectionError('discover-status', err));
  } catch (err) {
    if (current()) {
      $('results').hidden = true;
      showFormError(err.message || 'Something went wrong. Try again.');
    }
  } finally {
    if (current()) {
      go.disabled = false;
      go.textContent = 'Find my artists';
    }
  }
}

function resetResults() {
  stopPreview();
  state.playlist = [];
  for (const id of ['playlist', 'artist-grid', 'album-list']) $(id).replaceChildren();
  for (const id of ['discover-status', 'collage-status', 'genres-status', 'discover-sub']) $(id).textContent = '';
  $('discover-actions').hidden = true;
  for (const id of ['collage-img', 'genres-img']) $(id).hidden = true;
  for (const id of ['collage-save', 'genres-save']) $(id).disabled = true;
}

function sectionError(statusId, err) {
  console.error(err);
  const box = $(statusId);
  box.textContent = err && err.message ? err.message : 'This part failed to load.';
  box.classList.remove('loading');
  box.classList.add('error');
}

/** Status line text; a trailing "…" means work is in progress and shows a spinner. */
function setStatus(id, text) {
  const box = $(id);
  box.textContent = text;
  box.classList.remove('error');
  box.classList.toggle('loading', /…$/.test(text));
}

async function loadProfile(opts) {
  if (opts.source === 'lastfm') {
    const [artists, albums] = await Promise.all([
      api.top(opts.user, 'artists', opts.period, 50),
      api.top(opts.user, 'albums', opts.period, 30),
    ]);
    if (!artists.items.length) {
      throw new Error(
        `Last.fm doesn't have any plays for ${opts.user} in "${LASTFM_PERIODS[opts.period].toLowerCase()}". Try a longer time range, or use Type artists.`
      );
    }
    return {
      heading: `${opts.user} · ${LASTFM_PERIODS[opts.period]}`,
      label: opts.user,
      artists: artists.items.map((a) => ({ name: a.name, plays: a.playcount, url: a.url, image: '' })),
      albums: albums.items.map((a) => ({ name: a.name, artist: a.artist, plays: a.playcount, url: a.url, image: isPlaceholderImage(a.image) ? '' : a.image })),
    };
  }
  if (opts.source === 'artists') {
    return {
      heading: `Based on ${opts.artists.length} artists you picked`,
      label: 'your picks',
      artists: opts.artists.map((name) => ({ name, plays: 0, url: '', image: '' })),
      albums: [],
    };
  }
  const [artists, tracks] = await Promise.all([spotify.getTopArtists(opts.range), spotify.getTopTracks(opts.range)]);
  if (!artists.length) throw new Error("Spotify doesn't have enough listening history for that time range yet.");
  return {
    heading: `Your Spotify · ${SPOTIFY_RANGES[opts.range]}`,
    label: 'you',
    artists: artists.map((a) => ({ ...a, plays: 0 })),
    albums: albumsFromTracks(tracks).map((a) => ({ ...a, plays: 0 })),
  };
}

async function fillArtistImages(profile, current, count = 12) {
  const need = profile.artists.slice(0, count).filter((a) => !a.image && !(a.name in state.deezerArtists));
  if (need.length) {
    try {
      Object.assign(state.deezerArtists, await api.deezerArtists(need.map((a) => a.name)));
    } catch (e) {
      console.warn('artist photos unavailable', e);
    }
  }
  if (!current()) return;
  for (const a of profile.artists.slice(0, count)) {
    const dz = state.deezerArtists[a.name];
    if (!a.image && dz && dz.picture) a.image = dz.picture;
  }
}

// ---------- top lists ----------

function initials(name) {
  return String(name).split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
}

function thumb(src, alt, className) {
  const url = safeUrl(src);
  return url
    ? el('img', { src: url, alt, loading: 'lazy', className, width: 300, height: 300 })
    : el('span', { className: `${className} ph`, 'aria-hidden': 'true' }, alt ? initials(alt) : '♪');
}

function renderArtists(artists) {
  const list = artists.slice(0, 12).map((a, i) =>
    el(
      'li',
      {},
      thumb(a.image, a.name, 'artist-img'),
      el('span', { className: 'rank' }, String(i + 1)),
      el('span', { className: 'artist-name' }, safeUrl(a.url) ? el('a', { href: a.url, target: '_blank', rel: 'noopener' }, a.name) : a.name),
      a.plays ? el('span', { className: 'muted small' }, `${fmtCount(a.plays)} plays`) : null
    )
  );
  $('artist-grid').replaceChildren(...list);
}

function renderAlbums(albums) {
  const section = $('top-albums');
  section.hidden = !albums.length;
  $('cl-albums').disabled = !albums.length;
  if (!albums.length) $('cl-artists').checked = true;
  else $('cl-albums').checked = true;
  $('album-list').replaceChildren(
    ...albums.slice(0, 10).map((a, i) =>
      el(
        'li',
        {},
        el('span', { className: 'rank' }, String(i + 1)),
        thumb(a.image, '', 'album-img'),
        el(
          'span',
          { className: 'album-text' },
          el('span', { className: 'album-name' }, safeUrl(a.url) ? el('a', { href: a.url, target: '_blank', rel: 'noopener' }, a.name) : a.name),
          el('span', { className: 'muted small' }, a.artist)
        ),
        a.plays ? el('span', { className: 'muted small plays' }, `${fmtCount(a.plays)} plays`) : null
      )
    )
  );
}

// ---------- collage ----------

let collageJob = 0;
async function renderCollage() {
  const profile = state.profile;
  if (!profile) return;
  const job = ++collageJob;
  const src = document.querySelector('input[name="cl-src"]:checked').value;
  let grid = Number(document.querySelector('input[name="cl-grid"]:checked').value);
  const labels = $('cl-labels').checked;
  setStatus('collage-status', 'Drawing your collage…');
  $('collage-save').disabled = true;

  let items;
  if (src === 'albums') {
    items = profile.albums.filter((a) => a.image).map((a) => ({ image: a.image, title: a.name, subtitle: a.artist }));
  } else {
    await fillArtistImages(profile, () => job === collageJob, grid * grid + 4);
    items = profile.artists.map((a) => ({ image: a.image, title: a.name, subtitle: '' }));
  }
  if (job !== collageJob) return;
  // Use the biggest grid the artwork can fill, and grey out sizes it can't.
  const available = items.filter((i) => i.image).length;
  for (const n of [2, 3, 4, 5]) $(`cl-${n}`).disabled = n * n > available;
  if (available < 4) {
    setStatus('collage-status', state.source === 'artists'
      ? 'Collages need at least 4 artists with photos. Add more artists, or use Last.fm for a collage of your real top albums.'
      : 'Not enough artwork for a collage yet. Try a longer time range.');
    $('collage-img').hidden = true;
    return;
  }
  if (grid * grid > available) {
    grid = Math.floor(Math.sqrt(available));
    $(`cl-${grid}`).checked = true;
  }

  const canvas = $('collage-canvas');
  const drawn = await drawCollage(canvas, items, { grid, labels });
  if (job !== collageJob) return;
  const img = $('collage-img');
  img.src = canvas.toDataURL('image/png');
  img.alt = `${grid} by ${grid} collage of ${src === 'albums' ? 'top albums' : 'top artists'}: ${items.slice(0, grid * grid).map((i) => i.title).join(', ')}`;
  img.hidden = false;
  setStatus('collage-status', drawn < grid * grid ? 'Some artwork didn\'t load, so a few tiles show names only.' : '');
  $('collage-save').disabled = false;
}

// ---------- genres ----------

async function renderGenres(profile, current) {
  setStatus('genres-status', 'Reading genres…');
  const names = profile.artists.slice(0, Math.max(MAX_SEEDS, 15)).map((a) => a.name);
  // Full tag lists (with strengths) give more specific genres. If that lookup
  // fails, fall back to the 5 tags that come with each artist's info.
  const [info, topTags] = await Promise.all([api.info(names), api.tags(names).catch(() => ({}))]);
  if (!current()) return;
  profile.info = info;
  const tags = {};
  for (const n of names) {
    const full = topTags[n];
    tags[n] = full && full.length ? full : (info[n] && info[n].tags) || [];
  }
  const slices = aggregateGenres(names, tags);
  if (!slices.length) {
    setStatus('genres-status', "Last.fm doesn't have genre tags for these artists yet.");
    return;
  }

  const canvas = $('genres-canvas');
  await drawGenreChart(canvas, slices, { subtitle: profile.heading });
  if (!current()) return;
  const img = $('genres-img');
  img.src = canvas.toDataURL('image/png');
  img.alt = `Donut chart of top genres: ${slices.map((s) => `${s.label} ${s.pct}%`).join(', ')}.`;
  img.hidden = false;
  setStatus('genres-status', '');
  $('genres-save').disabled = false;
}

// ---------- discovery ----------

async function discover(profile, opts, current) {
  const status = $('discover-status');
  const say = (t) => {
    if (current()) setStatus('discover-status', t);
  };
  const seeds = profile.artists.slice(0, MAX_SEEDS).map((a) => a.name);
  const known = profile.artists.map((a) => a.name);

  say(`Finding artists similar to ${seeds.slice(0, 3).join(', ')}${seeds.length > 3 ? '…' : ''}`);
  const similar = await api.similar(seeds);
  if (!current()) return;
  const candidates = scoreCandidates(seeds, similar, known);
  if (!candidates.length) throw new Error("Last.fm doesn't know enough about these artists to suggest similar ones. Try adding more artists.");

  // Check listener counts in seed-interleaved order, so every one of your
  // artists gets its share of the lookups, in stages until there are enough.
  const toCheck = interleaveBySeed(candidates);
  const info = { ...(profile.info || {}) };
  const stages = [0, 60, 120];
  let pick = null;
  for (let i = 0; i < stages.length - 1 && stages[i] < toCheck.length; i++) {
    say(i === 0 ? `Checking how many listeners ${Math.min(toCheck.length, 60)} artists have…` : 'Digging deeper for smaller artists…');
    Object.assign(info, await api.info(toCheck.slice(stages[i], stages[i + 1]).map((c) => c.name)));
    if (!current()) return;
    pick = pickArtists(candidates, info, opts.tier, opts.length);
    if (!pick.widened && pick.picks.length >= opts.length) break;
  }

  // Not enough small artists? Hop once more from the smallest ones we found.
  let pool = candidates;
  if (pick.widened || pick.picks.length < opts.length) {
    const nextTier = TIER_ORDER[Math.min(TIER_ORDER.indexOf(opts.tier) + 1, TIER_ORDER.length - 1)];
    const small = filterByListeners(candidates, info, TIERS[nextTier].max).picks;
    const parents = interleaveBySeed(small).slice(0, MAX_SEEDS);
    if (parents.length) {
      say(`Following ${parents.length} small artists to find even smaller ones…`);
      const hop = await api.similar(parents.map((p) => p.name));
      if (!current()) return;
      const checked = Object.keys(info);
      const second = interleaveBySeed(scoreSecondHop(parents, hop, [...known, ...seeds, ...checked]));
      // First-hop matches stay ahead of second-hop ones.
      pool = candidates.concat(second);
      for (const [from, to] of [[0, 60], [60, 120]]) {
        if (from >= second.length) break;
        if (from > 0) say('Almost there, checking a few more small artists…');
        Object.assign(info, await api.info(second.slice(from, to).map((c) => c.name)));
        if (!current()) return;
        pick = pickArtists(pool, info, opts.tier, opts.length);
        if (!pick.widened && pick.picks.length >= opts.length) break;
      }
    }
  }
  if (!current()) return;
  const mine = await myPicks(seeds, [...known, ...seeds], candidates, info, pick.tierUsed, picksCap(opts.length));
  if (!current()) return;
  if (!pick.picks.length && !mine.length) throw new Error('No small artists matched your taste this time. Try Rising or Emerging.');

  say('Picking a song from each artist…');
  const mineKeys = new Set(mine.flatMap((m) => [m.artist, m.aka]).filter(Boolean).map(normName));
  const others = pick.picks.filter((p) => !mineKeys.has(normName(p.name)));
  const tracks = others.length ? await api.topTracks(others.map((p) => p.name)) : {};
  if (!current()) return;
  const playlist = mixInPicks(buildPlaylist(others, tracks, opts.length - mine.length), mine, opts.length);
  if (!playlist.length) throw new Error("Couldn't find songs for these artists. Try again in a minute.");

  state.playlist = playlist;
  state.playlistTitle = `SpotiFind: up-and-coming for ${profile.label}`;
  const tier = TIERS[pick.tierUsed];
  $('discover-sub').textContent =
    `${playlist.length} songs from artists with ${tier.label.toLowerCase()} audiences (under ${fmtCount(tier.max)} Last.fm listeners).` +
    (pick.widened ? ` Not many smaller artists matched, so this includes some ${tier.label} ones.` : '') +
    (mine.length ? ` ${mine.length === 1 ? 'One is a song' : `${mine.length} are songs`} I play a lot myself.` : '');
  renderPlaylist(playlist);
  $('discover-actions').hidden = false;
  $('save-spotify').hidden = !spotify.isConnected();

  say('Adding previews…');
  const pairs = playlist.map((p) => ({ artist: p.artist, track: p.track }));
  // Apple links are a bonus: if that lookup fails, the buttons keep their search links.
  const [dz, apple] = await Promise.allSettled([api.deezerTracks(pairs), api.appleTracks(pairs)]);
  if (!current()) return;
  for (const p of playlist) {
    const key = trackKey(p.artist, p.track);
    if (dz.status === 'fulfilled') p.deezer = dz.value[key] || null;
    if (apple.status === 'fulfilled') p.apple = apple.value[key] || null;
  }
  renderPlaylist(playlist);
  say(dz.status === 'fulfilled' ? '' : 'Previews are unavailable right now, but the playlist is ready.');
}

/**
 * My own picks that fit this listener, as playlist entries: up to `cap`, inside
 * the playlist's tier, spread across their artists. Never fails the playlist.
 */
async function myPicks(seeds, known, candidates, info, tierKey, cap) {
  if (!cap) return [];
  try {
    const { SEMAJ_PICKS } = await import('./picks.js');
    const matched = matchPicks(SEMAJ_PICKS, seeds, known, candidates).slice(0, cap * 3);
    if (!matched.length) return [];
    // Fresh listener counts (usually cached); the snapshot in picks.js is the fallback.
    const fresh = await api.info(matched.map((m) => m.name)).catch(() => ({}));
    const max = TIERS[tierKey].max;
    const inTier = matched
      .map((m) => {
        const i = fresh[m.name];
        return { ...m, url: (i && i.url) || '', listeners: (i && Number(i.listeners)) || m.listeners };
      })
      .filter((m) => m.listeners >= MIN_LISTENERS && m.listeners <= max);
    return interleaveBySeed(inTier)
      .slice(0, cap)
      .map((m) => ({ artist: m.name, aka: m.aka, artistUrl: m.url, track: m.track, trackUrl: '', listeners: m.listeners, because: m.because, semaj: true }));
  } catch (e) {
    console.warn('picks unavailable', e);
    return [];
  }
}

function renderPlaylist(list) {
  $('playlist').replaceChildren(
    ...list.map((p, i) => {
      const dz = p.deezer;
      const preview = dz && safeUrl(dz.preview);
      const because = p.because.length ? `Because you like ${p.because.join(' & ')}` : '';
      return el(
        'li',
        { className: 'track' },
        el('span', { className: 'rank' }, String(i + 1)),
        el(
          'span',
          { className: 'cover' },
          thumb(dz && dz.cover, '', 'cover-img'),
          preview
            ? el(
                'button',
                { type: 'button', className: 'play', 'aria-label': `Play preview of ${p.track} by ${p.artist}`, 'aria-pressed': 'false', dataset: { src: preview }, onclick: togglePreview },
                el('span', { 'aria-hidden': 'true', className: 'play-icon' })
              )
            : null
        ),
        el(
          'span',
          { className: 'track-text' },
          el('span', { className: 'track-name' }, p.track),
          el('span', { className: 'track-artist' }, p.artist, el('span', { className: 'muted' }, ` · ${fmtCount(p.listeners)} listeners`)),
          p.semaj || because
            ? el('span', { className: 'muted small' }, p.semaj ? el('span', { className: 'badge-semaj' }, 'Mahj’s pick') : null, because)
            : null
        ),
        el(
          'span',
          { className: 'track-links' },
          el('a', { href: spotifySearchUrl(p.artist, p.track), target: '_blank', rel: 'noopener', className: 'pill pill-spotify', 'aria-label': `Open ${p.track} in Spotify` }, 'Spotify'),
          // Exact track when Apple's search found it, otherwise an Apple Music search.
          el('a', { href: appleUrl(p.apple) || appleMusicSearchUrl(p.artist, p.track), target: '_blank', rel: 'noopener', className: 'pill pill-apple', 'aria-label': `Open ${p.track} in Apple Music` }, 'Apple Music'),
          safeUrl(p.artistUrl) ? el('a', { href: p.artistUrl, target: '_blank', rel: 'noopener', className: 'pill', 'aria-label': `${p.artist} on Last.fm` }, 'Last.fm') : null
        )
      );
    })
  );
}

// ---------- previews ----------

function stopPreview() {
  const audio = $('player');
  audio.pause();
  for (const b of document.querySelectorAll('.play[aria-pressed="true"]')) b.setAttribute('aria-pressed', 'false');
}

function togglePreview(e) {
  const btn = e.currentTarget;
  const audio = $('player');
  const playing = btn.getAttribute('aria-pressed') === 'true';
  stopPreview();
  if (playing) return;
  audio.src = btn.dataset.src;
  audio.volume = 0.8;
  audio.play().then(
    () => btn.setAttribute('aria-pressed', 'true'),
    () => btn.setAttribute('aria-pressed', 'false')
  );
}

// ---------- actions ----------

async function copyList() {
  const text = trackListText(state.playlist, state.playlistTitle);
  const btn = $('copy-list');
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = el('textarea', { className: 'visually-hidden' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  btn.textContent = 'Copied!';
  setTimeout(() => (btn.textContent = 'Copy track list'), 1800);
}

async function saveToSpotify() {
  const btn = $('save-spotify');
  const status = $('discover-status');
  btn.disabled = true;
  try {
    const res = await spotify.savePlaylist(
      state.playlistTitle,
      'Up-and-coming artists picked from my taste by SpotiFind.',
      state.playlist,
      (i, n) => setStatus('discover-status', `Matching songs on Spotify (${i}/${n})…`)
    );
    status.classList.remove('loading');
    status.replaceChildren(
      `Saved ${res.added} songs to a private playlist${res.missing ? ` (${res.missing} weren't on Spotify)` : ''}. `,
      safeUrl(res.url) ? el('a', { href: res.url, target: '_blank', rel: 'noopener' }, 'Open it in Spotify') : ''
    );
  } catch (e) {
    sectionError('discover-status', e);
  } finally {
    btn.disabled = false;
  }
}

async function saveImage(canvasId, name) {
  const who = (state.profile && state.profile.label.replace(/[^a-z0-9]+/gi, '-')) || 'spotifind';
  await shareOrDownload($(canvasId), `spotifind-${name}-${who}.png`);
}

// ---------- boot ----------

function init() {
  fillSelect($('period'), LASTFM_PERIODS, '1month');
  fillSelect($('range'), SPOTIFY_RANGES, 'short_term');
  initTabs();
  $('form').addEventListener('submit', onSubmit);
  $('copy-list').addEventListener('click', copyList);
  $('save-spotify').addEventListener('click', saveToSpotify);
  $('collage-save').addEventListener('click', () => saveImage('collage-canvas', 'collage'));
  $('genres-save').addEventListener('click', () => saveImage('genres-canvas', 'genres'));
  for (const input of document.querySelectorAll('input[name="cl-src"], input[name="cl-grid"], #cl-labels')) {
    input.addEventListener('change', () => renderCollage().catch((err) => sectionError('collage-status', err)));
  }
  $('player').addEventListener('ended', stopPreview);

  const autorun = readUrlParams();
  initSpotify()
    .catch((e) => console.warn('spotify init', e))
    .finally(() => {
      if (autorun) $('form').requestSubmit();
    });
}

init();
