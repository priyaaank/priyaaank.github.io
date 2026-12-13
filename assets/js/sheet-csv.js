/* Shared, quote-aware CSV helpers for sheet-backed pages.
   Exposes window.SheetCSV.{parse, toObjects}. Handles commas/newlines inside
   quoted fields and "" escapes (Google Sheets' export dialect). */
(function () {
  'use strict';

  function parse(text) {
    const rows = [];
    let row = [], cur = '', inQuotes = false;
    const t = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (inQuotes) {
        if (c === '"' && t[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') inQuotes = false;
        else cur += c;
      } else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (c === '"' && cur === '') inQuotes = true;
      else cur += c;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }

  // Header row → objects. Blank cells are skipped so duplicate-header columns
  // where only one is populated don't clobber the filled cell.
  function toObjects(text) {
    const rows = parse(text);
    if (rows.length < 2) return [];
    // Header names are normalised (trimmed, lowercased, spaces → _) so
    // `Genre` / ` imdb link ` still map to `genre` / `imdb_link`.
    const headers = rows[0].map(s => s.replace(/^﻿/, '').trim().toLowerCase().replace(/\s+/g, '_'));
    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i];
      if (cells.every(c => c.trim() === '')) continue;
      const obj = {};
      for (let j = 0; j < headers.length; j++) {
        const v = (cells[j] || '').trim();
        if (v !== '') obj[headers[j]] = v;
      }
      out.push(obj);
    }
    return out;
  }

  window.SheetCSV = { parse, toObjects };
})();
