/* ============================================================
   Watching — client-side renderer for movies & series.

   Fetches the published Google Sheet CSV named in
   [data-watching][data-source-url] and renders:
     • Now watching        (status: watching)
     • Year → Month log    (finished; collapsible, built lazily)
     • Did not finish      (status: abandoned)

   Built for volume: year/month groups are collapsed except the latest
   year, and a group's rows are only created when it is first opened.
   Filters (search, genre, tag, rating; type too if the sheet has a `type` column) re-render the
   groups and are mirrored to the URL query string so views are linkable.

   CSV columns: name, genre, status, watched, rating, note, tags, imdb_link. See _data/watching_config.yml.
   ============================================================ */
(function () {
  'use strict';

  const root = document.querySelector('[data-watching]');
  if (!root) return;

  const SOURCE_URL = root.dataset.sourceUrl;
  const $ = (s) => root.querySelector(s);
  const CONTAINER = $('[data-wl-sections]');
  const STATUS_EL = $('[data-wl-status]');
  const SUMMARY_EL = $('[data-wl-summary]');
  const TOOLBAR = $('[data-wl-toolbar]');
  const CACHE_KEY = 'watching-cache-v1';
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];

  let ITEMS = [];
  const TYPE_LABEL = { movie: 'Movie', series: 'Series', documentary: 'Documentary' };
  let HAS_TYPE = false;   // sheet has a `type` column (movie/series)?
  const state = { type: 'all', q: '', genre: '', tag: '', rating: 0 };

  // ---------------- cache ----------------
  function readCache() {
    try {
      const p = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      return Array.isArray(p) ? p : null;
    } catch (e) { return null; }
  }
  function writeCache(rows) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(rows)); } catch (e) { /* skip */ }
  }

  // ---------------- data ----------------
  // Sheet dates come as MM-YYYY (e.g. 12-2026); also accept DD-MM-YYYY, and
  // pass YYYY / YYYY-MM / YYYY-MM-DD through. Output is always ISO-style.
  function normDate(v) {
    v = (v || '').trim();
    let m;
    const p2 = (n) => String(n).padStart(2, '0');
    if ((m = v.match(/^(\d{1,2})[-\/](\d{4})$/))) return m[2] + '-' + p2(m[1]);
    if ((m = v.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/))) return m[3] + '-' + p2(m[2]) + '-' + p2(m[1]);
    return v;
  }

  // Split a multi-value cell on | , ; / (plus full-width/broken bars), trim,
  // and de-duplicate case-insensitively so `Sci-Fi` and `sci-fi` are one.
  function splitList(v) {
    if (!v) return [];
    const seen = new Set(), out = [];
    for (const part of String(v).split(/[|¦｜∣,;\/]/)) {
      const s = part.replace(/\s+/g, ' ').trim();
      const k = s.toLowerCase();
      if (s && !seen.has(k)) { seen.add(k); out.push(s); }
    }
    return out;
  }

  function normalize(row) {
    const r = Object.assign({}, row);
    // Sheet columns: name, genre, status, watched, rating, note, tags, imdb_link
    // (`title`/`link`/`type` are accepted as optional aliases/extras).
    r.title = r.title || r.name || '';
    r.link = r.link || r.imdb_link || '';
    const t = (r.type || '').toLowerCase();
    r.type = t.startsWith('doc') ? 'documentary' : t === 'series' ? 'series' : t === 'movie' ? 'movie' : '';
    r.status = (r.status || 'finished').toLowerCase();
    const n = Number(r.rating);
    r.rating = Number.isFinite(n) && n > 0 ? n : 0;
    r.genres = splitList(r.genre);
    r.tags = splitList(r.tags);
    r.watched = normDate(r.watched);
    r._hay = [r.title, r.note].concat(r.genres).filter(Boolean).join(' ').toLowerCase();
    return r;
  }

  async function load() {
    if (!SOURCE_URL) return [];
    const res = await fetch(SOURCE_URL, { credentials: 'omit' });
    if (!res.ok) throw new Error('CSV fetch failed: ' + res.status);
    return window.SheetCSV.toObjects(await res.text());
  }

  // Less-precise dates sort below precise ones in the same period.
  function sortKey(d) {
    if (!d) return '';
    if (d.length === 4) return d + '-00-00';
    if (d.length === 7) return d + '-00';
    return d;
  }
  const byWatchedDesc = (a, b) => {
    const ka = sortKey(a.watched), kb = sortKey(b.watched);
    if (!ka && !kb) return 0;
    if (!ka) return 1;
    if (!kb) return -1;
    return kb.localeCompare(ka) || (a.title || '').localeCompare(b.title || '');
  };

  function matches(it) {
    if (state.type !== 'all' && it.type !== state.type) return false;
    if (state.rating && it.rating < state.rating) return false;
    if (state.genre && !it.genres.includes(state.genre)) return false;
    if (state.tag && !it.tags.includes(state.tag)) return false;
    if (state.q && !it._hay.includes(state.q)) return false;
    return true;
  }
  const filtersActive = () =>
    state.type !== 'all' || state.q || state.genre || state.tag || state.rating;

  // ---------------- DOM helpers ----------------
  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    if (attrs) for (const k of Object.keys(attrs)) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    }
    if (children) for (const c of children) if (c) n.appendChild(c);
    return n;
  }
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  function countLabel(items) {
    if (!HAS_TYPE) return plural(items.length, 'title');
    const n = (t) => items.filter(i => i.type === t).length;
    const m = n('movie'), s = n('series'), d = n('documentary');
    const other = items.length - m - s - d;
    const parts = [];
    if (m) parts.push(plural(m, 'movie'));
    if (s) parts.push(s + ' series');
    if (d) parts.push(d + (d === 1 ? ' documentary' : ' documentaries'));
    if (other) parts.push(plural(other, 'other'));
    return parts.join(' · ');
  }

  function stars(n) {
    const wrap = el('span', { class: 'wl-rating', 'aria-label': n + ' out of 5' });
    for (let i = 1; i <= 5; i++) {
      wrap.appendChild(i <= n
        ? document.createTextNode('★')
        : el('span', { class: 'wl-star-empty', text: '★' }));
    }
    return wrap;
  }

  function dayLabel(it) {
    const w = it.watched;
    if (w.length === 10) return String(Number(w.slice(8, 10)));
    return '';
  }

  function renderRow(it, showSince) {
    const titleSpan = el('span', { class: 'wl-title' });
    if (it.link) {
      titleSpan.appendChild(el('a', {
        href: it.link, target: '_blank', rel: 'noopener noreferrer', text: it.title || '',
      }));
    } else titleSpan.textContent = it.title || '';

    const head = [titleSpan];
    if (it.type) head.push(el('span', { class: 'wl-badge wl-badge--' + it.type, text: TYPE_LABEL[it.type] }));
    if (it.rating) head.push(stars(it.rating));

    const meta = it.genres.concat(it.tags);
    const body = [el('div', { class: 'wl-line' }, head)];
    if (meta.length) body.push(el('div', { class: 'wl-meta', text: meta.join(' · ') }));
    if (it.note) body.push(el('p', { class: 'wl-note', text: it.note }));

    const dateText = showSince && it.watched ? 'since ' + it.watched : dayLabel(it);
    return el('li', { class: 'wl-item' }, [
      el('span', { class: 'wl-day', text: dateText }),
      el('div', { class: 'wl-body' }, body),
    ]);
  }

  // A collapsible group whose contents are built on first open.
  function group({ cls, title, count, open, build }) {
    const d = el('details', { class: 'wl-group ' + cls });
    if (open) d.setAttribute('open', '');
    d.appendChild(el('summary', {}, [
      el('span', { class: 'wl-group-title', text: title }),
      el('span', { class: 'wl-group-count', text: count }),
    ]));
    const inner = el('div', { class: 'wl-group-body' });
    d.appendChild(inner);
    let built = false;
    const ensure = () => { if (!built) { built = true; build(inner); } };
    if (open) ensure();
    d.addEventListener('toggle', () => { if (d.open) ensure(); });
    return d;
  }

  function renderMonths(container, items) {
    const months = new Map();
    for (const it of items) {
      const m = it.watched.length >= 7 ? it.watched.slice(5, 7) : '';
      if (!months.has(m)) months.set(m, []);
      months.get(m).push(it);
    }
    // Newest month first; the undated bucket sinks to the bottom.
    const keys = Array.from(months.keys()).sort((a, b) => (a === '' ? 1 : b === '' ? -1 : b.localeCompare(a)));
    for (const k of keys) {
      const rows = months.get(k);
      const sec = el('section', { class: 'wl-month' }, [
        el('h3', {}, [
          document.createTextNode(k ? MONTHS[Number(k) - 1] : 'Month not recorded'),
          el('span', { text: countLabel(rows) }),
        ]),
        el('ol', { class: 'wl-list' }, rows.map(r => renderRow(r))),
      ]);
      container.appendChild(sec);
    }
  }

  // ---------------- render ----------------
  function render() {
    const all = ITEMS.filter(matches);
    const now = all.filter(i => i.status === 'watching').sort(byWatchedDesc);
    const dropped = all.filter(i => i.status === 'abandoned').sort(byWatchedDesc);
    const done = all.filter(i => i.status === 'finished' && i.watched).sort(byWatchedDesc);

    CONTAINER.innerHTML = '';
    const expandAll = filtersActive();

    if (now.length) {
      CONTAINER.appendChild(group({
        cls: 'wl-now', title: 'Now watching', count: countLabel(now), open: true,
        build: (c) => c.appendChild(el('ol', { class: 'wl-list' }, now.map(r => renderRow(r, true)))),
      }));
    }

    const years = [];
    for (const it of done) {
      const y = it.watched.slice(0, 4);
      if (!years.includes(y)) years.push(y);
    }
    years.forEach((y, idx) => {
      const rows = done.filter(i => i.watched.startsWith(y));
      CONTAINER.appendChild(group({
        cls: 'wl-yeargroup', title: y, count: countLabel(rows),
        open: expandAll || idx === 0,
        build: (c) => renderMonths(c, rows),
      }));
    });

    if (dropped.length) {
      CONTAINER.appendChild(group({
        cls: 'wl-dropped', title: 'Did not finish', count: countLabel(dropped), open: expandAll,
        build: (c) => c.appendChild(el('ol', { class: 'wl-list' }, dropped.map(r => renderRow(r)))),
      }));
    }

    // Summary of what's currently shown (finished only).
    if (done.length) {
      const rated = done.filter(i => i.rating);
      const avg = rated.length ? (rated.reduce((s, i) => s + i.rating, 0) / rated.length).toFixed(1) : null;
      SUMMARY_EL.textContent = plural(done.length, 'title') + ' watched · ' + countLabel(done) +
        (avg ? ' · avg ★ ' + avg : '');
      SUMMARY_EL.hidden = false;
    } else SUMMARY_EL.hidden = true;

    if (!now.length && !done.length && !dropped.length) {
      STATUS_EL.textContent = ITEMS.length
        ? 'Nothing matches those filters.'
        : (SOURCE_URL ? 'Nothing logged yet.' : 'The log isn’t connected yet.');
      STATUS_EL.hidden = false;
    } else STATUS_EL.hidden = true;

    $('[data-wl-clear]').hidden = !expandAll;
    applyStateToControls();
    syncUrl();
  }

  // ---------------- toolbar ----------------
  function fillSelect(sel, label, values) {
    sel.innerHTML = '';
    sel.appendChild(el('option', { value: '', text: label }));
    for (const v of values) sel.appendChild(el('option', { value: v, text: v }));
    sel.hidden = values.length === 0;
  }
  // Values sorted by frequency (most-used first), then alphabetically.
  function facet(getter) {
    const m = new Map();
    for (const it of ITEMS) for (const v of [].concat(getter(it) || [])) if (v) m.set(v, (m.get(v) || 0) + 1);
    return Array.from(m.keys()).sort((a, b) => m.get(b) - m.get(a) || a.localeCompare(b));
  }

  function buildToolbar() {
    fillSelect($('[data-wl-genre]'), 'All genres', facet(i => i.genres));
    fillSelect($('[data-wl-tag]'), 'All tags', facet(i => i.tags));
    $('[data-wl-type]').hidden = !HAS_TYPE;
    // Only offer type buttons that exist in the data.
    root.querySelectorAll('[data-wl-type] button').forEach(b => {
      b.hidden = b.dataset.v !== 'all' && !ITEMS.some(i => i.type === b.dataset.v);
    });
    TOOLBAR.hidden = ITEMS.length === 0;
    applyStateToControls();
  }

  function applyStateToControls() {
    const qi = $('[data-wl-q]');
    // Don't clobber what's being typed (state.q is lowercased).
    if (qi.value.trim().toLowerCase() !== state.q) qi.value = state.q;
    $('[data-wl-genre]').value = state.genre;
    $('[data-wl-tag]').value = state.tag;
    $('[data-wl-rating]').value = String(state.rating);
    root.querySelectorAll('[data-wl-type] button').forEach(b =>
      b.setAttribute('aria-pressed', String(b.dataset.v === state.type)));
    // Mark dropdowns that currently filter, so active filters stand out.
    ['genre', 'tag', 'rating'].forEach(k =>
      $('[data-wl-' + k + ']').classList.toggle('is-active', !!state[k]));
  }

  function bindToolbar() {
    root.querySelectorAll('[data-wl-type] button').forEach(b => b.addEventListener('click', () => {
      state.type = b.dataset.v; applyStateToControls(); render();
    }));
    let t;
    $('[data-wl-q]').addEventListener('input', (e) => {
      clearTimeout(t);
      t = setTimeout(() => { state.q = e.target.value.trim().toLowerCase(); render(); }, 150);
    });
    const sel = (selector, key, num) => $(selector).addEventListener('change', (e) => {
      state[key] = num ? Number(e.target.value) : e.target.value; render();
    });
    sel('[data-wl-genre]', 'genre'); sel('[data-wl-tag]', 'tag'); sel('[data-wl-rating]', 'rating', true);
    $('[data-wl-clear]').addEventListener('click', () => {
      Object.assign(state, { type: 'all', q: '', genre: '', tag: '', rating: 0 });
      applyStateToControls(); render();
    });
  }

  // ---------------- URL sync ----------------
  function readUrl() {
    const p = new URLSearchParams(location.search);
    state.type = ['movie', 'series', 'documentary'].includes(p.get('type')) ? p.get('type') : 'all';
    state.q = (p.get('q') || '').toLowerCase();
    state.genre = p.get('genre') || '';
    state.tag = p.get('tag') || '';
    state.rating = Number(p.get('rating')) || 0;
  }
  function syncUrl() {
    const p = new URLSearchParams();
    if (state.type !== 'all') p.set('type', state.type);
    if (state.q) p.set('q', state.q);
    if (state.genre) p.set('genre', state.genre);
    if (state.tag) p.set('tag', state.tag);
    if (state.rating) p.set('rating', state.rating);
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }

  // ---------------- boot ----------------
  function setItems(rows) {
    ITEMS = rows.map(normalize).filter(r => r.title);
    HAS_TYPE = ITEMS.some(r => r.type);
    if (!HAS_TYPE) state.type = 'all';
    buildToolbar();
    render();
  }

  async function boot() {
    readUrl();
    bindToolbar();
    const cached = readCache();
    if (cached && cached.length) {
      try { setItems(cached); } catch (e) { console.error('Watching cache render failed:', e); }
    }
    try {
      const rows = await load();
      writeCache(rows);
      setItems(rows);
    } catch (e) {
      console.error('Failed to load watching log:', e);
      if (!cached) STATUS_EL.textContent = 'Couldn’t load the log right now.';
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
