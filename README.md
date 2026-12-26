# SpotiFind

See your top artists, albums and genres, make a shareable collage, and get a playlist of
**up-and-coming artists** (small listener counts) picked from your taste.

Live site: https://semajjohnson.github.io/SpotiFind/

## How it works

| What you see | Where the data comes from |
|---|---|
| Top artists, top albums | Last.fm (`user.getTopArtists`, `user.getTopAlbums`), or Spotify for invited accounts |
| Genre chart | Last.fm artist tags (`artist.getTopTags`), specific genres first |
| Up-and-coming playlist | Last.fm similar artists, filtered by Last.fm **listener counts**, then each artist's top track |
| Artist photos, song previews, covers | Deezer's public API |
| Collage and chart images | Drawn in the browser on a canvas (1080×1080 and 1080×1350, Instagram sizes) |

Playlist picks: take your top 10 artists → collect up to 100 similar artists each → drop anyone you
already listen to and "A & B" collaborations → score by how strongly (and how many of) your artists
point to them → keep artists under the chosen listener ceiling (Underground < 50K, Rising < 150K,
Emerging < 400K; at least 1K so it isn't noise) → one top song per artist. If too few qualify, it
looks up artists similar to the small ones it found (a second hop), and if that still isn't enough
it widens one tier and says so.

Genre chart: Last.fm scores umbrella tags like "hip-hop" near 100 on almost every artist and
specific ones like "abstract hip-hop" much lower, so ranking by score would always show the
umbrellas. Instead the chart picks six slices by how many of your top 15 artists they cover,
counting a specific slice fully and a broad one half. A specific tag needs at least two of your
artists to become a slice. Each artist then counts toward its specific slices first, so "Other"
only holds artists that fit none of the six. Junk tags (places, "seen live", label names,
instruments) are dropped, and spelling variants are merged.

### Why Last.fm instead of "Log in with Spotify"

Spotify's 2026 rules put hobby apps on the **Personal tier**: the owner plus **5** accounts added by
hand in the dashboard, owner needs Premium, and artist `popularity`/`followers` are no longer
returned. The Business tier needs a registered business. So:

- **Everyone** uses a Last.fm username (Last.fm can record Spotify plays) or types a few artists.
- **Up to 5 invited friends** can also connect Spotify to use their Spotify top artists and save the
  playlist straight to their account. This is hidden until `SPOTIFY_CLIENT_ID` is set in `js/spotify.js`.

## Layout

```
index.html, styles.css, favicon.svg   static site (GitHub Pages)
js/core.js       pure logic: scoring, filtering, playlist, genres (unit tested)
js/api.js        calls to the Worker
js/spotify.js    optional Spotify PKCE sign-in + playlist saving
js/canvas.js     collage + genre chart drawing, share/download
js/app.js        page wiring
worker/          Cloudflare Worker API: Last.fm key, rate limits, D1 cache, image proxy
tests/           unit tests (no dependencies)
legacy/          the original 2025 Python scripts (spotipy + matplotlib)
.github/workflows/pages.yml   deploys the static site on push to main
```

## Abuse and rate-limit controls

- The Last.fm key lives only in the Worker (`wrangler secret`), never in the site.
- Per-visitor limit: 120 API calls/min (one full run is about 20 to 40). Images: 150/min.
- Site-wide ceiling: 1,500 API calls/min per Cloudflare location, so a spike can't exhaust Last.fm.
- D1 cache: profiles 1 hour, listener counts and top tracks 3 days, similar artists, genre tags
  and photos 7 days, song preview links 20 minutes (Deezer's links expire).
  Repeat visitors and shared artists cost nothing upstream. A daily cron deletes expired rows.
- CORS only allows `https://semajjohnson.github.io` (plus localhost for development).
- Inputs are validated (username format, at most 10 names per call, 120 characters per name), and
  the image proxy only fetches from Last.fm/Deezer/Spotify image CDNs.
- All API text is rendered with `textContent` (no `innerHTML`). Links from APIs must be `https://`.
- Spotify calls retry 429s at most 3 times and stop on `QUOTA_EXCEEDED`.

## Setup

You need Node 18+ (`brew install node`), a free Cloudflare account, and a free
[Last.fm API key](https://www.last.fm/api/account/create).

### 1. Deploy the Worker

Run these one at a time from the repo root:

```bash
cd worker
npm install
npx wrangler login
npm run db:create
```

`db:create` prints a `database_id`. Paste it over the existing `database_id` in
`worker/wrangler.toml` (that one belongs to the live site's database), then:

```bash
npm run db:init
npx wrangler secret put LASTFM_API_KEY
npm run deploy
curl https://spotifind-api.semajjohnson.workers.dev/health
```

The last command should print `{"ok":true,"app":"spotifind"}`.

If the Worker URL differs, update `PROD_API` in `js/api.js`.

### 2. Turn on GitHub Pages

Repo **Settings → Pages → Source: GitHub Actions**. Every push to `main` deploys only the
site files (`index.html`, `styles.css`, `favicon.svg`, `og-image.png`, `js/`). The Worker is not
deployed by this; after changing `worker/`, run `npm run deploy` in `worker/`.

### 3. (Optional) Spotify for invited friends

1. developer.spotify.com/dashboard → your app → **Redirect URIs**: add
   `https://semajjohnson.github.io/SpotiFind/` and `http://127.0.0.1:5500/`.
2. **User Management**: add each friend's Spotify email (5 max).
3. Paste the app's **Client ID** into `SPOTIFY_CLIENT_ID` in `js/spotify.js`. It's public by design.
   PKCE uses no client secret, so none belongs anywhere in this repo.

### Local development

In `worker/`, create a file named `.dev.vars` containing `LASTFM_API_KEY=your_key` (it's gitignored), then:

```bash
npm run db:init:local
npm run dev
```

In a second terminal, from the repo root:

```bash
python3 -m http.server 5500 --bind 127.0.0.1
```

Then open `http://127.0.0.1:5500/?user=YOUR_LASTFM_NAME`.

Links like `?user=name&period=1month&tier=rising&len=20` or `?artists=SZA,Steve%20Lacy` run automatically.

### Tests

```bash
node tests/run.mjs
# or, with no Node install on macOS:
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc -m tests/run.mjs
```

## Credits

Listening data from [Last.fm](https://www.last.fm). Photos and previews from [Deezer](https://www.deezer.com).
Not affiliated with Spotify, Last.fm or Deezer.
