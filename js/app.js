/* Binge Planner
 * Search TVmaze, pick a show, then plan how long it takes to watch.
 *
 * Flow:
 *   1. User searches        -> GET /search/shows?q=<title>
 *   2. User selects a show  -> GET /shows/<id>/episodes   (second request)
 *   3. Episodes are grouped by season; the user picks seasons and a daily pace;
 *      the plan, the Canvas chart, the season table and the episode list are all
 *      re-rendered from that one piece of state.
 */
'use strict';

const API_BASE = 'https://api.tvmaze.com';
const STORAGE_KEY = 'bingePlanner.minutesPerDay';
const MIN_PER_DAY = 10;
const MAX_PER_DAY = 1440;

/* ---------- DOM references ---------- */
const $ = (id) => document.getElementById(id);
const els = {
  searchForm: $('search-form'),
  searchInput: $('search-input'),
  searchStatus: $('search-status'),
  results: $('results'),
  planner: $('planner'),
  poster: $('show-poster'),
  title: $('show-title'),
  meta: $('show-meta'),
  summary: $('show-summary'),
  episodesStatus: $('episodes-status'),
  body: $('planner-body'),
  minutes: $('minutes-per-day'),
  minutesHelp: $('minutes-help'),
  startDate: $('start-date'),
  statSeasons: $('stat-seasons'),
  statEpisodes: $('stat-episodes'),
  statRuntime: $('stat-runtime'),
  statDays: $('stat-days'),
  statFinish: $('stat-finish'),
  sentence: $('plan-sentence'),
  note: $('plan-note'),
  chart: $('season-chart'),
  seasonRows: $('season-rows'),
  selectAll: $('select-all'),
  selectNone: $('select-none'),
  episodesEmpty: $('episodes-empty'),
  episodeRows: $('episode-rows'),
};

/* ---------- Application state ---------- */
const state = {
  results: [],
  show: null,            // the show the user selected
  seasons: [],           // [{ number, episodes: [...], minutes, estimated, missing }]
  selected: new Set(),   // season numbers included in the plan
  minutesPerDay: 120,
  startDate: '',         // YYYY-MM-DD
  searchCtrl: null,      // AbortController of the newest search
  episodesCtrl: null,    // AbortController of the newest episodes request
};

/* ---------- Small helpers ---------- */

/** Fetch JSON and turn every failure into an Error with a `kind` we can explain to the user. */
async function fetchJSON(url, signal) {
  let res;
  try {
    res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    const e = new Error('Network error');
    e.kind = 'network';
    throw e;
  }
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status}`);
    e.kind = res.status === 429 ? 'rate' : 'http';
    e.status = res.status;
    throw e;
  }
  try {
    return await res.json();
  } catch (err) {
    const e = new Error('Bad JSON');
    e.kind = 'parse';
    throw e;
  }
}

function errorMessage(err) {
  switch (err.kind) {
    case 'network': return 'Could not reach TVmaze. Check your internet connection and try again.';
    case 'rate': return 'TVmaze says we are sending requests too quickly. Wait a few seconds and try again.';
    case 'parse': return 'TVmaze sent a response we could not read. Please try again.';
    default: return `TVmaze returned an error${err.status ? ` (${err.status})` : ''}. Please try again.`;
  }
}

/** Replace the contents of a status region with a loading, error, empty or info message. */
function setStatus(region, type, message, onRetry) {
  region.replaceChildren();
  if (!type) return;
  const box = document.createElement('div');
  box.className = `status-box status-${type}`;

  if (type === 'loading') {
    const spinner = document.createElement('span');
    spinner.className = 'spinner-border spinner-border-sm';
    spinner.setAttribute('aria-hidden', 'true');
    box.append(spinner);
  }
  const text = document.createElement('span');
  text.textContent = message;
  box.append(text);

  if (onRetry) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm btn-outline-danger';
    btn.textContent = 'Try again';
    btn.addEventListener('click', onRetry);
    box.append(btn);
  }
  region.append(box);
}

/** TVmaze summaries contain HTML. Convert to plain text so nothing is ever injected as markup. */
function htmlToText(html) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body.textContent || '').trim();
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function secureUrl(url) {
  return typeof url === 'string' ? url.replace(/^http:\/\//i, 'https://') : '';
}

function formatMinutes(total) {
  const m = Math.round(total);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} min`;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}

function pad2(n) { return String(n).padStart(2, '0'); }

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseISODate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatLongDate(date) {
  return date.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

function formatShortDate(date) {
  return date.toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
}

function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }

/** Poster or thumbnail with a text fallback when the image is missing or fails to load. */
function makeImage(url, altText, imgClass, fallbackClass, fallbackText) {
  const fallback = () => {
    const div = document.createElement('div');
    div.className = fallbackClass;
    div.textContent = fallbackText;
    return div;
  };
  const src = secureUrl(url);
  if (!src) return fallback();
  const img = document.createElement('img');
  img.className = imgClass;
  img.alt = altText;
  img.loading = 'lazy';
  img.src = src;
  img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
  return img;
}

/* ---------- 1. Search ---------- */

async function runSearch(query) {
  if (state.searchCtrl) state.searchCtrl.abort();
  const ctrl = new AbortController();
  state.searchCtrl = ctrl;

  els.results.replaceChildren();
  setStatus(els.searchStatus, 'loading', `Searching for “${query}”…`);

  try {
    const data = await fetchJSON(`${API_BASE}/search/shows?q=${encodeURIComponent(query)}`, ctrl.signal);
    if (ctrl !== state.searchCtrl) return; // a newer search replaced this one

    state.results = Array.isArray(data)
      ? data.map((entry) => entry && entry.show).filter((show) => show && show.id != null && show.name)
      : [];

    if (state.results.length === 0) {
      setStatus(els.searchStatus, 'empty', `No shows found for “${query}”. Check the spelling or try a shorter title.`);
      return;
    }
    setStatus(els.searchStatus, 'info', `${plural(state.results.length, 'show')} found for “${query}”. Choose one to plan your watch.`);
    renderResults();
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (ctrl !== state.searchCtrl) return;
    setStatus(els.searchStatus, 'error', errorMessage(err), () => runSearch(query));
  }
}

function describeShow(show) {
  const year = show.premiered ? show.premiered.slice(0, 4) : 'Year unknown';
  const language = show.language || 'Language unknown';
  const genres = Array.isArray(show.genres) && show.genres.length ? show.genres.slice(0, 3).join(', ') : 'No genres listed';
  const channel = (show.network && show.network.name) || (show.webChannel && show.webChannel.name) || '';
  return { year, language, genres, channel, status: show.status || '' };
}

function renderResults() {
  const frag = document.createDocumentFragment();
  state.results.forEach((show) => {
    const info = describeShow(show);
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'result-card';
    btn.dataset.id = String(show.id);
    if (state.show && state.show.id === show.id) btn.setAttribute('aria-current', 'true');

    const thumb = makeImage(show.image && show.image.medium, '', 'result-thumb', 'result-thumb-fallback', 'No image');
    if (thumb.tagName === 'IMG') thumb.alt = ''; // decorative; the title is the accessible name

    const text = document.createElement('span');
    const title = document.createElement('span');
    title.className = 'result-title';
    title.textContent = show.name;
    const line1 = document.createElement('span');
    line1.className = 'result-meta';
    line1.textContent = `${info.year} · ${info.language} · ${info.genres}`;
    const line2 = document.createElement('span');
    line2.className = 'result-meta';
    line2.textContent = [info.status, info.channel].filter(Boolean).join(' · ') || 'Details unavailable';
    text.append(title, line1, line2);

    btn.append(thumb, text);
    li.append(btn);
    frag.append(li);
  });
  els.results.replaceChildren(frag);
}

/* ---------- 2. Select a show -> second request ---------- */

function selectShow(show) {
  state.show = show;
  state.seasons = [];
  state.selected = new Set();

  // Mark the chosen result.
  els.results.querySelectorAll('.result-card').forEach((btn) => {
    if (btn.dataset.id === String(show.id)) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });

  renderShowCard(show);
  els.planner.hidden = false;
  els.body.hidden = true;
  els.title.focus();
  els.planner.scrollIntoView({ behavior: 'smooth', block: 'start' });
  loadEpisodes(show);
}

function renderShowCard(show) {
  const info = describeShow(show);
  els.title.textContent = show.name;
  els.meta.textContent = [info.year, info.language, info.genres, info.status].filter(Boolean).join(' · ');
  const summary = truncate(htmlToText(show.summary), 600);
  els.summary.textContent = summary || 'No description is available for this show.';
  els.poster.replaceChildren(
    makeImage(show.image && show.image.medium, `Poster for ${show.name}`, '', 'poster-fallback', 'No poster available')
  );
}

async function loadEpisodes(show) {
  if (state.episodesCtrl) state.episodesCtrl.abort();
  const ctrl = new AbortController();
  state.episodesCtrl = ctrl;

  els.body.hidden = true;
  setStatus(els.episodesStatus, 'loading', `Loading episodes for ${show.name}…`);

  try {
    const data = await fetchJSON(`${API_BASE}/shows/${encodeURIComponent(show.id)}/episodes`, ctrl.signal);
    // Ignore the answer if the user has since picked a different show.
    if (ctrl !== state.episodesCtrl || !state.show || state.show.id !== show.id) return;

    state.seasons = buildSeasons(Array.isArray(data) ? data : [], show);
    if (state.seasons.length === 0) {
      setStatus(els.episodesStatus, 'empty', `TVmaze has no episode list for ${show.name} yet, so there is nothing to plan.`);
      return;
    }

    state.selected = new Set(state.seasons.map((s) => s.number));
    setStatus(els.episodesStatus, null);
    els.body.hidden = false;
    renderSeasonRows();
    renderPlanner();
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (ctrl !== state.episodesCtrl) return;
    setStatus(els.episodesStatus, 'error', errorMessage(err), () => loadEpisodes(show));
  }
}

/** Group raw episodes by season and work out each episode's minutes (with fallbacks for missing runtimes). */
function buildSeasons(rawEpisodes, show) {
  const fallback = [show.runtime, show.averageRuntime].find((n) => Number.isFinite(n) && n > 0) || 0;
  const bySeason = new Map();

  rawEpisodes.forEach((ep) => {
    if (!ep || !Number.isFinite(ep.season)) return;
    const hasRuntime = Number.isFinite(ep.runtime) && ep.runtime > 0;
    const entry = {
      season: ep.season,
      number: Number.isFinite(ep.number) ? ep.number : null,
      name: ep.name || 'Untitled episode',
      airdate: ep.airdate || '',
      minutes: hasRuntime ? ep.runtime : fallback,
      estimated: !hasRuntime && fallback > 0,
      missing: !hasRuntime && fallback === 0,
    };
    if (!bySeason.has(ep.season)) bySeason.set(ep.season, []);
    bySeason.get(ep.season).push(entry);
  });

  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([number, episodes]) => ({
      number,
      episodes,
      minutes: episodes.reduce((sum, e) => sum + e.minutes, 0),
      estimated: episodes.filter((e) => e.estimated).length,
      missing: episodes.filter((e) => e.missing).length,
    }));
}

/* ---------- 3. The feature: watch-time planner ---------- */

function computePlan() {
  const chosen = state.seasons.filter((s) => state.selected.has(s.number));
  const episodes = chosen.reduce((n, s) => n + s.episodes.length, 0);
  const minutes = chosen.reduce((n, s) => n + s.minutes, 0);
  const estimated = chosen.reduce((n, s) => n + s.estimated, 0);
  const missing = chosen.reduce((n, s) => n + s.missing, 0);
  const days = minutes > 0 ? Math.ceil(minutes / state.minutesPerDay) : 0;

  let finish = null;
  if (days > 0) {
    finish = parseISODate(state.startDate || todayISO());
    finish.setDate(finish.getDate() + days - 1); // you watch on the start day too
  }
  return { chosen, episodes, minutes, estimated, missing, days, finish };
}

function renderPlanner() {
  const plan = computePlan();

  els.statSeasons.textContent = `${plan.chosen.length} of ${state.seasons.length}`;
  els.statEpisodes.textContent = String(plan.episodes);
  els.statRuntime.textContent = formatMinutes(plan.minutes);
  els.statDays.textContent = String(plan.days);
  els.statFinish.textContent = plan.finish ? formatShortDate(plan.finish) : '—';

  if (plan.days > 0) {
    els.sentence.textContent =
      `Watching ${formatMinutes(plan.minutes)} at ${state.minutesPerDay} minutes a day takes ${plural(plan.days, 'day')}. ` +
      `You would finish on ${formatLongDate(plan.finish)}.`;
  } else {
    els.sentence.textContent = 'Choose at least one season to see your plan.';
  }

  const notes = [];
  if (plan.estimated) notes.push(`${plural(plan.estimated, 'episode')} had no runtime listed, so the show’s usual length was used (shown in italics).`);
  if (plan.missing) notes.push(`${plural(plan.missing, 'episode')} have no runtime at all and count as 0 minutes.`);
  els.note.textContent = notes.join(' ');

  // Sync table rows with the selection.
  els.seasonRows.querySelectorAll('tr').forEach((row) => {
    const on = state.selected.has(Number(row.dataset.season));
    row.classList.toggle('is-off', !on);
    row.querySelector('input').checked = on;
  });

  renderEpisodes(plan);
  drawChart();

  els.chart.setAttribute(
    'aria-label',
    `Bar chart of watch time per season for ${state.show.name}. ${plan.chosen.length} of ${plural(state.seasons.length, 'season')} chosen, ` +
    `${formatMinutes(plan.minutes)} in total.`
  );
}

/** Build the season table once per show (it doubles as the text equivalent of the chart). */
function renderSeasonRows() {
  const frag = document.createDocumentFragment();
  state.seasons.forEach((season) => {
    const row = document.createElement('tr');
    row.dataset.season = String(season.number);

    const tdCheck = document.createElement('td');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'form-check-input';
    box.id = `season-check-${season.number}`;
    const label = document.createElement('label');
    label.className = 'visually-hidden';
    label.htmlFor = box.id;
    label.textContent = `Include season ${season.number}`;
    tdCheck.append(box, label);

    const th = document.createElement('th');
    th.scope = 'row';
    th.textContent = `Season ${season.number}`;

    const tdCount = document.createElement('td');
    tdCount.className = 'text-end';
    tdCount.textContent = String(season.episodes.length);

    const tdTime = document.createElement('td');
    tdTime.className = 'text-end';
    tdTime.textContent = formatMinutes(season.minutes);
    if (season.estimated || season.missing) {
      const flag = document.createElement('span');
      flag.className = 'estimated';
      flag.textContent = season.missing ? ' (some runtimes unknown)' : ' (some estimated)';
      tdTime.append(flag);
    }

    row.append(tdCheck, th, tdCount, tdTime);
    frag.append(row);
  });
  els.seasonRows.replaceChildren(frag);
}

function renderEpisodes(plan) {
  els.episodesEmpty.hidden = plan.chosen.length > 0;
  const frag = document.createDocumentFragment();
  plan.chosen.forEach((season) => {
    season.episodes.forEach((ep) => {
      const row = document.createElement('tr');
      const code = document.createElement('td');
      code.textContent = `S${pad2(ep.season)}E${ep.number == null ? '?' : pad2(ep.number)}`;
      const name = document.createElement('td');
      name.textContent = ep.name;
      const mins = document.createElement('td');
      mins.className = 'text-end';
      if (ep.missing) mins.textContent = '—';
      else {
        mins.textContent = String(ep.minutes);
        if (ep.estimated) mins.className += ' estimated';
      }
      const aired = document.createElement('td');
      aired.textContent = ep.airdate || 'TBA';
      row.append(code, name, mins, aired);
      frag.append(row);
    });
  });
  els.episodeRows.replaceChildren(frag);
}

/* ---------- Canvas chart: hours of viewing per season ---------- */

function niceStep(max) {
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500];
  return steps.find((s) => max / s <= 5) || 1000;
}

function drawChart() {
  const canvas = els.chart;
  if (!state.seasons.length || canvas.clientWidth === 0) return;

  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const css = getComputedStyle(document.documentElement);
  const colorOn = css.getPropertyValue('--bp-bar-on').trim() || '#0e7c7b';
  const colorOff = css.getPropertyValue('--bp-bar-off').trim() || '#c3d4d3';
  const colorGrid = css.getPropertyValue('--bp-grid').trim() || '#dde7e6';
  const ink = css.getPropertyValue('--bp-ink').trim() || '#14262b';

  const pad = { left: 48, right: 10, top: 14, bottom: 30 };
  const plotW = cssW - pad.left - pad.right;
  const plotH = cssH - pad.top - pad.bottom;
  const hours = state.seasons.map((s) => s.minutes / 60);
  const maxHours = Math.max(...hours, 1);
  const step = niceStep(maxHours);
  const top = Math.ceil(maxHours / step) * step;
  const yFor = (h) => pad.top + plotH - (h / top) * plotH;

  ctx.font = '12px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';

  // Gridlines and y-axis labels
  ctx.strokeStyle = colorGrid;
  ctx.fillStyle = ink;
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  for (let v = 0; v <= top; v += step) {
    const y = Math.round(yFor(v)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(cssW - pad.right, y);
    ctx.stroke();
    ctx.fillText(`${v} h`, pad.left - 6, y);
  }

  // Bars
  const n = state.seasons.length;
  const slot = plotW / n;
  const barW = Math.min(slot * 0.72, 56);
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / 34))));

  state.seasons.forEach((season, i) => {
    const h = hours[i];
    const x = pad.left + slot * i + (slot - barW) / 2;
    const y = yFor(h);
    ctx.fillStyle = state.selected.has(season.number) ? colorOn : colorOff;
    ctx.fillRect(x, y, barW, pad.top + plotH - y);

    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    if (barW >= 26) {
      ctx.textBaseline = 'bottom';
      ctx.fillText(h.toFixed(1), x + barW / 2, y - 2);
    }
    if (i % labelEvery === 0) {
      ctx.textBaseline = 'top';
      ctx.fillText(`S${season.number}`, x + barW / 2, pad.top + plotH + 8);
    }
  });
}

/* ---------- Event wiring ---------- */

els.searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = els.searchInput.value.trim();
  if (!query) {
    els.searchInput.setAttribute('aria-invalid', 'true');
    setStatus(els.searchStatus, 'error', 'Please type a show title to search.');
    els.searchInput.focus();
    return;
  }
  els.searchInput.removeAttribute('aria-invalid');
  runSearch(query);
});

els.results.addEventListener('click', (event) => {
  const btn = event.target.closest('.result-card');
  if (!btn) return;
  const show = state.results.find((s) => String(s.id) === btn.dataset.id);
  if (show) selectShow(show);
});

els.seasonRows.addEventListener('change', (event) => {
  const row = event.target.closest('tr');
  if (!row || event.target.type !== 'checkbox') return;
  const number = Number(row.dataset.season);
  if (event.target.checked) state.selected.add(number);
  else state.selected.delete(number);
  renderPlanner();
});

els.selectAll.addEventListener('click', () => {
  state.selected = new Set(state.seasons.map((s) => s.number));
  renderPlanner();
});

els.selectNone.addEventListener('click', () => {
  state.selected = new Set();
  renderPlanner();
});

els.minutes.addEventListener('input', () => {
  const value = Number(els.minutes.value);
  const valid = Number.isInteger(value) && value >= MIN_PER_DAY && value <= MAX_PER_DAY;
  els.minutes.classList.toggle('is-invalid', !valid);
  els.minutes.setAttribute('aria-invalid', String(!valid));
  els.minutesHelp.textContent = valid
    ? `Between ${MIN_PER_DAY} and ${MAX_PER_DAY} minutes.`
    : `Enter a whole number from ${MIN_PER_DAY} to ${MAX_PER_DAY}.`;
  if (!valid) return; // keep the last valid plan on screen
  state.minutesPerDay = value;
  try { localStorage.setItem(STORAGE_KEY, String(value)); } catch (e) { /* storage unavailable: ignore */ }
  if (state.seasons.length) renderPlanner();
});

els.startDate.addEventListener('input', () => {
  state.startDate = els.startDate.value || todayISO();
  if (state.seasons.length) renderPlanner();
});

// Redraw the canvas whenever its container changes width (rotate phone, resize window).
let resizeFrame = 0;
function scheduleRedraw() {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(drawChart);
}
if ('ResizeObserver' in window) new ResizeObserver(scheduleRedraw).observe(els.chart.parentElement);
else window.addEventListener('resize', scheduleRedraw);

/* ---------- Start-up ---------- */
(function init() {
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isInteger(saved) && saved >= MIN_PER_DAY && saved <= MAX_PER_DAY) state.minutesPerDay = saved;
  } catch (e) { /* storage unavailable: use the default */ }
  state.startDate = todayISO();
  els.minutes.value = String(state.minutesPerDay);
  els.startDate.value = state.startDate;
})();
