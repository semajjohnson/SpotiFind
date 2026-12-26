// canvas.js: draws the shareable images (collage + genre chart) at Instagram sizes.
import { proxiedImage } from './api.js';

// Validated dark categorical slots (fixed order) + a neutral for "Other".
export const GENRE_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23'];
export const OTHER_COLOR = '#6b6b6b';

const SURFACE = '#191919';
const INK = '#efefef';
const INK_2 = '#9c9c9c';
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const DISPLAY = 'Ultra, Georgia, serif';
const SITE = 'semajjohnson.github.io/SpotiFind';

/** Load an image the canvas can export: try the CDN directly, then via the Worker proxy. */
export function loadImage(url) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const attempt = (src, next) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => (next ? attempt(next, null) : resolve(null));
      img.src = src;
    };
    attempt(url, /^https:/.test(url) ? proxiedImage(url) : null);
  });
}

async function loadAll(urls, concurrency = 6) {
  const out = new Array(urls.length).fill(null);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
      while (i < urls.length) {
        const k = i++;
        out[k] = await loadImage(urls[k]);
      }
    })
  );
  return out;
}

async function fontsReady() {
  try {
    await Promise.all([document.fonts.load(`80px ${DISPLAY}`), document.fonts.ready]);
  } catch {
    /* fall back to Georgia */
  }
}

function ellipsize(ctx, text, maxWidth) {
  const s = String(text || '');
  if (ctx.measureText(s).width <= maxWidth) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(s.slice(0, mid) + '…').width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo).trimEnd() + '…';
}

/** Largest font size from `max` down to `min` at which `text` fits; returns the size. */
function fitFont(ctx, text, maxWidth, weight, max, min) {
  for (let size = max; size > min; size -= 2) {
    ctx.font = `${weight} ${size}px ${SANS}`;
    if (ctx.measureText(text).width <= maxWidth) return size;
  }
  ctx.font = `${weight} ${min}px ${SANS}`;
  return min;
}

/** Split a multi-word label into two lines of similar length. */
function splitInTwo(text) {
  const words = String(text).split(' ');
  if (words.length < 2) return null;
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const diff = Math.abs(a.length - b.length);
    if (!best || diff < best.diff) best = { lines: [a, b], diff };
  }
  return best.lines;
}

// Center-crop an image into a square cell.
function drawCover(ctx, img, x, y, size) {
  const s = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - s) / 2;
  const sy = (img.naturalHeight - s) / 2;
  ctx.drawImage(img, sx, sy, s, s, x, y, size, size);
}

/**
 * items: [{ image, title, subtitle }] in rank order.
 * Returns how many tiles had artwork.
 */
export async function drawCollage(canvas, items, { grid = 3, labels = true } = {}) {
  const SIZE = 1080;
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = SURFACE;
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Load a few extra so missing artwork can be skipped.
  const pool = items.slice(0, grid * grid + 8);
  const images = await loadAll(pool.map((it) => it.image));
  const tiles = [];
  pool.forEach((it, i) => {
    if (images[i] && tiles.length < grid * grid) tiles.push({ ...it, img: images[i] });
  });
  // Pad with text-only tiles if we ran out of artwork.
  for (const it of pool) {
    if (tiles.length >= grid * grid) break;
    if (!tiles.includes(it) && !tiles.some((t) => t.title === it.title && t.subtitle === it.subtitle)) tiles.push({ ...it, img: null });
  }

  const cell = SIZE / grid;
  tiles.forEach((t, i) => {
    const x = (i % grid) * cell;
    const y = Math.floor(i / grid) * cell;
    if (t.img) {
      drawCover(ctx, t.img, x, y, cell);
    } else {
      ctx.fillStyle = '#2a2633';
      ctx.fillRect(x, y, cell, cell);
    }
    if (labels || !t.img) drawTileLabel(ctx, t, x, y, cell);
  });
  return tiles.filter((t) => t.img).length;
}

function drawTileLabel(ctx, t, x, y, cell) {
  const pad = Math.round(cell * 0.06);
  const titleSize = Math.max(16, Math.round(cell * 0.085));
  const subSize = Math.round(titleSize * 0.8);
  const band = titleSize + (t.subtitle ? subSize + 6 : 0) + pad * 2.2;

  const g = ctx.createLinearGradient(0, y + cell - band * 1.25, 0, y + cell);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.45, 'rgba(0,0,0,0.55)');
  g.addColorStop(1, 'rgba(0,0,0,0.85)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y + cell - band * 1.25, cell, band * 1.25);

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${titleSize}px ${SANS}`;
  const subY = y + cell - pad;
  const titleY = t.subtitle ? subY - subSize - 6 : subY;
  ctx.fillText(ellipsize(ctx, t.title, cell - pad * 2), x + pad, titleY);
  if (t.subtitle) {
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.font = `500 ${subSize}px ${SANS}`;
    ctx.fillText(ellipsize(ctx, t.subtitle, cell - pad * 2), x + pad, subY);
  }
}

/** slices: [{ label, pct, other? }] from aggregateGenres(). */
export async function drawGenreChart(canvas, slices, { subtitle = '' } = {}) {
  await fontsReady();
  const W = 1080;
  const H = 1350; // 4:5, Instagram's portrait post size
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = SURFACE;
  ctx.fillRect(0, 0, W, H);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK;
  ctx.font = `84px ${DISPLAY}`;
  ctx.fillText('Top Genres', W / 2, 150);
  if (subtitle) {
    ctx.fillStyle = INK_2;
    ctx.font = `500 34px ${SANS}`;
    ctx.fillText(ellipsize(ctx, subtitle, W - 160), W / 2, 210);
  }

  const cx = W / 2;
  const cy = 590;
  const rOut = 320;
  const rIn = 186;
  const colorOf = (s, i) => (s.other ? OTHER_COLOR : GENRE_COLORS[i] || OTHER_COLOR);

  let a = -Math.PI / 2;
  slices.forEach((s, i) => {
    const sweep = (s.pct / 100) * Math.PI * 2;
    if (sweep <= 0) return;
    ctx.beginPath();
    ctx.arc(cx, cy, rOut, a, a + sweep);
    ctx.arc(cx, cy, rIn, a + sweep, a, true);
    ctx.closePath();
    ctx.fillStyle = colorOf(s, i);
    ctx.fill();
    // Surface-coloured gap between slices.
    ctx.lineWidth = 6;
    ctx.strokeStyle = SURFACE;
    ctx.stroke();

    if (s.pct >= 6) {
      const mid = a + sweep / 2;
      const r = (rOut + rIn) / 2;
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 34px ${SANS}`;
      ctx.textBaseline = 'middle';
      ctx.fillText(`${s.pct}%`, cx + Math.cos(mid) * r, cy + Math.sin(mid) * r);
      ctx.textBaseline = 'alphabetic';
    }
    a += sweep;
  });

  // Centre: the top genre.
  const lead = slices.find((s) => !s.other);
  if (lead) {
    ctx.fillStyle = INK_2;
    ctx.font = `600 28px ${SANS}`;
    ctx.fillText('TOP GENRE', cx, cy - 34);
    ctx.fillStyle = INK;
    // Long specific genres ("Underground Hip-Hop") wrap onto two lines rather than
    // being cut off.
    const maxW = rIn * 1.7;
    ctx.font = `800 46px ${SANS}`;
    const lines = ctx.measureText(lead.label).width > maxW ? splitInTwo(lead.label) : null;
    if (lines) {
      const size = Math.min(...lines.map((l) => fitFont(ctx, l, maxW, 800, 42, 28)));
      ctx.font = `800 ${size}px ${SANS}`;
      ctx.fillText(ellipsize(ctx, lines[0], maxW), cx, cy + 14);
      ctx.fillText(ellipsize(ctx, lines[1], maxW), cx, cy + 14 + size * 1.1);
    } else {
      fitFont(ctx, lead.label, maxW, 800, 46, 30);
      ctx.fillText(ellipsize(ctx, lead.label, maxW), cx, cy + 26);
    }
  }

  // Legend: two columns across the full width. Specific genre names run long, so
  // the names shrink (32px down to 24px) before any is cut off.
  ctx.textAlign = 'left';
  const top = cy + rOut + 90;
  const margin = 56;
  const gutter = 56; // space between the two columns
  const colW = (W - margin * 2 - gutter) / 2;
  const rowH = 64;
  const pctW = 78; // room for "100%"
  const labelW = colW - 46 - pctW - 36;
  // One size for every name, so the legend doesn't mix type sizes.
  const labelSize = Math.min(...slices.map((s) => fitFont(ctx, s.label, labelW, 600, 32, 24)));
  const perCol = Math.ceil(slices.length / 2);
  slices.forEach((s, i) => {
    const col = Math.floor(i / perCol);
    const row = i % perCol;
    const x = margin + col * (colW + gutter);
    const y = top + row * rowH;
    ctx.fillStyle = colorOf(s, i);
    roundRect(ctx, x, y - 26, 30, 30, 6);
    ctx.fill();
    ctx.fillStyle = INK;
    ctx.font = `600 ${labelSize}px ${SANS}`;
    ctx.fillText(ellipsize(ctx, s.label, labelW), x + 46, y);
    ctx.fillStyle = INK_2;
    ctx.font = `500 32px ${SANS}`;
    ctx.textAlign = 'right';
    ctx.fillText(`${s.pct}%`, x + colW, y);
    ctx.textAlign = 'left';
  });

  ctx.textAlign = 'center';
  ctx.fillStyle = INK_2;
  ctx.font = `500 26px ${SANS}`;
  ctx.fillText(`made with SpotiFind · ${SITE}`, W / 2, H - 48);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function canvasBlob(canvas) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}

/** Share sheet on phones (works in Instagram's browser), download elsewhere. */
export async function shareOrDownload(canvas, filename) {
  const blob = await canvasBlob(canvas);
  if (!blob) return 'failed';
  const file = new File([blob], filename, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'SpotiFind' });
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return 'downloaded';
}
