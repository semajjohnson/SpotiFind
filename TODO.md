# SpotiFind: to do & known bugs

_Last updated: 2026-12-18_

## To do

- [ ] **Redesign to fit my style.** The current look is a placeholder dark theme. Decide on a direction (references, moodboard) before restyling.
- [ ] **Cooler pie chart.** Current: a donut with 6 genres + "Other" ([js/canvas.js](js/canvas.js) `drawGenreChart`).
- [ ] **Better coloring.** Current accent colors are `--accent: #b9a3ff` and `--accent-strong: #7c3aed` in [styles.css](styles.css). The chart colors are a separate set in `GENRE_COLORS` ([js/canvas.js](js/canvas.js)).
- [ ] **New website icon.** Current: purple magnifying glass, [favicon.svg](favicon.svg). The link-preview image [og-image.png](og-image.png) should match whatever replaces it.
- [ ] **Rewrite the website wording.** Hero headline, subtitle, form labels, help text and footer are all in [index.html](index.html). Status and error messages are in [js/app.js](js/app.js).

## Bugs

### 1. Recommendations are sometimes off
**Example:** Banes World led to a Michael Bublé recommendation.

**What we know:** Bublé is not in Banes World's 100 similar artists on Last.fm. He most likely came in through the **second hop**: when there aren't enough small artists, the site looks up artists similar to the small artists it already found. That extra step can drift away from your taste, but the "Because you like …" line still credits the original artist.

**Ideas to fix:**
- Only keep a second-hop artist if it shares a genre tag with your top artists, or if two or more of the found artists point to it.
- Require a minimum match score on the second hop.
- Show the real path in the reason line ("via Jolianne").

### 2. Artist spelling isn't forgiving enough
**Examples:** "Steve Lacey" quietly matches a *different*, tiny Last.fm artist (389 listeners, no tags), so the results are built on the wrong artist. "Banes Wrld" matches nothing.

**What we know:** Last.fm's built-in autocorrect only fixes some misspellings, and an exact match to a tiny real page beats it.

**Ideas to fix:**
- Look up each typed name with Last.fm's artist search and use the best match with the most listeners.
- Show "Using Steve Lacy for 'Steve Lacey'" so people can see and fix it.

### 3. New Last.fm accounts take a while to show up
**What we know:** two delays stack up.
1. Last.fm itself takes time to build a new account's top-artist charts after it starts recording plays.
2. SpotiFind's server caches each user's top lists for **1 hour, including empty ones**. Someone who tries too early keeps seeing "no plays" for up to an hour, even after Last.fm catches up.

**Ideas to fix:**
- Don't cache empty results, or cache them for only a couple of minutes ([worker/src/index.js](worker/src/index.js), `top()`).
- If the top charts are empty, fall back to the person's recently played tracks.
- Explain on the page that new Last.fm accounts can take a little while, and suggest "Type artists" meanwhile.
