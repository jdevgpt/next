/* NEXT · Noticias de Extremadura
   Noticias: Google News RSS (en directo vía proxy CORS, con caché del repo de respaldo).
   Fútbol: tablas de Wikipedia (API con CORS, con caché del repo de respaldo). */
'use strict';

const REPO_RAW = 'https://raw.githubusercontent.com/jdevgpt/next/main/';
const TZ = 'Europe/Madrid';
const PROXIES = [
  u => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u),
  u => 'https://corsproxy.io/?url=' + encodeURIComponent(u),
  u => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u),
];
let proxyIdx = 0, proxiesDead = false;

const state = { cfg: null, weather: null, news: {}, wiki: {}, comps: {}, jor: {}, jorLoading: {}, updated: null, live: false, loading: false, ui: {} };
const $main = document.getElementById('main');

/* ---------- utilidades ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const fmtFull = d => new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(d);
const fmtDay = d => new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }).format(d);
function ago(iso) {
  if (!iso) return '';
  const d = new Date(iso), m = Math.round((Date.now() - d) / 60000);
  if (m < 1) return 'ahora';
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  const days = Math.round(h / 24);
  if (days < 7) return `hace ${days} d`;
  return new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: TZ }).format(d);
}
function season() {
  const n = new Date(), y = n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1;
  return `${y}–${String(y + 1).slice(-2)}`;
}
async function fetchT(url, ms = 9000, opts = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r;
  } finally { clearTimeout(t); }
}
async function cached(path) {
  for (const base of [REPO_RAW, '']) {
    try { return await (await fetchT(base + path + '?t=' + Date.now(), 8000, { cache: 'no-store' })).json(); } catch (e) { /* siguiente */ }
  }
  return null;
}
function toast(msg) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------- noticias ---------- */
const gnews = q => 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=es&gl=ES&ceid=ES:es';
async function viaProxy(url) {
  if (proxiesDead) throw new Error('proxies caídos');
  for (let k = 0; k < PROXIES.length; k++) {
    const i = (proxyIdx + k) % PROXIES.length;
    try {
      const txt = await (await fetchT(PROXIES[i](url), 6000)).text();
      if (txt.includes('<rss') || txt.includes('<item')) { proxyIdx = i; return txt; }
    } catch (e) { /* probar el siguiente proxy */ }
  }
  proxiesDead = true;
  throw new Error('Sin acceso a ' + url);
}
function parseRss(xml) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  return [...doc.querySelectorAll('item')].map(it => {
    const g = s => it.querySelector(s)?.textContent?.trim() || '';
    const srcEl = it.querySelector('source');
    const source = srcEl?.textContent?.trim() || '';
    let title = g('title');
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    const d = new Date(g('pubDate'));
    return { title, link: g('link'), source, sourceUrl: srcEl?.getAttribute('url') || '', date: isNaN(d) ? '' : d.toISOString() };
  });
}
const exclude = (k, items) => { const x = state.cfg.news[k]?.exclude; if (!x) return items; const rx = new RegExp(x, 'i'); return items.filter(i => !rx.test(i.title)); };
function mergeItems(...lists) {
  const seen = new Set(), out = [];
  for (const it of lists.flat()) {
    if (!it || !it.title) continue;
    const k = norm(it.title).replace(/[^a-z0-9 ]/g, '').slice(0, 90);
    if (seen.has(k)) continue;
    seen.add(k); out.push(it);
  }
  return out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}
async function liveNews(key, sec) {
  const res = await Promise.allSettled(sec.queries.map(q => viaProxy(gnews(q)).then(parseRss)));
  const ok = res.filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!ok.length) throw new Error('sin datos');
  return ok.flat();
}

/* ---------- Wikipedia: clasificaciones y resultados ---------- */
async function liveWiki(page) {
  const u = 'https://en.wikipedia.org/w/api.php?action=parse&format=json&formatversion=2&origin=*&redirects=1&prop=text%7Crevid&disableeditsection=1&disablelimitreport=1&page=' + encodeURIComponent(page);
  const j = await (await fetchT(u, 12000)).json();
  if (!j.parse) throw new Error(j.error?.info || 'sin página');
  return { title: j.parse.title, revid: j.parse.revid, html: j.parse.text, fetched: new Date().toISOString() };
}
const cleanCell = el => {
  const c = el.cloneNode(true);
  c.querySelectorAll('sup, .reference, style, .sortkey').forEach(x => x.remove());
  return c.textContent.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
};
const cleanTeam = s => s.replace(/\s*\((?:[A-Z]{1,2}(?:,\s*)?)+\)\s*$/g, '').replace(/\s*\((?:[A-Z]{1,2}(?:,\s*)?)+\)\s*$/g, '').trim();
const num = s => { const n = parseInt(String(s).replace('−', '-').replace('+', ''), 10); return isNaN(n) ? 0 : n; };
function headingFor(node) {
  let n = node, nearest = '';
  while (n && n !== n.ownerDocument.body) {
    let p = n.previousElementSibling;
    while (p) {
      let txt = '';
      if (/^H[2-4]$/.test(p.tagName) || p.classList.contains('mw-heading')) txt = p.textContent.trim();
      else { const hs = p.querySelectorAll ? p.querySelectorAll('h2,h3,h4') : []; if (hs.length) txt = hs[hs.length - 1].textContent.trim(); }
      if (txt) {
        if (!nearest) nearest = txt;
        if (/group|grupo/i.test(txt)) return txt;
        if (/^h2$/i.test(p.tagName) || p.classList.contains('mw-heading2')) return nearest;
      }
      p = p.previousElementSibling;
    }
    n = n.parentElement;
  }
  return nearest;
}
const rowCells = tr => [...tr.children].filter(c => c.tagName === 'TD' || c.tagName === 'TH');
function zoneColor(td) {
  const st = td.getAttribute('style') || '';
  const m = st.match(/background(?:-color)?\s*:\s*([^;]+)/i);
  return m ? m[1].trim() : '';
}
function parseWiki(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const standings = [], matrices = [], scorers = [];
  for (const t of doc.querySelectorAll('table.wikitable')) {
    const rows = [...t.querySelectorAll('tr')];
    if (!rows.length) continue;
    const hdr = rowCells(rows[0]).map(cleanCell);
    const H = hdr.map(h => h.toLowerCase());
    const ix = k => H.findIndex(h => h === k);
    if (ix('pos') >= 0 && ix('pts') >= 0 && ix('pld') >= 0 && ix('team') >= 0) {
      const I = { pos: ix('pos'), team: ix('team'), pld: ix('pld'), w: ix('w'), d: ix('d'), l: ix('l'), gf: ix('gf'), ga: ix('ga'), gd: ix('gd'), pts: ix('pts') };
      const data = [];
      for (const tr of rows.slice(1)) {
        const c = rowCells(tr);
        if (c.length < I.pts + 1) continue;
        const team = cleanTeam(cleanCell(c[I.team]));
        if (!team) continue;
        const v = k => (I[k] >= 0 ? num(cleanCell(c[I[k]])) : 0);
        data.push({ pos: v('pos') || data.length + 1, team, pld: v('pld'), w: v('w'), d: v('d'), l: v('l'), gf: v('gf'), ga: v('ga'), gd: v('gd'), pts: v('pts'), zone: zoneColor(c[I.pos]) || zoneColor(tr) });
      }
      if (data.length >= 6) standings.push({ heading: headingFor(t), rows: data });
    } else if (/home/i.test(H[0] || '') && /away/i.test(H[0] || '')) {
      const teams = [], res = [];
      for (const tr of rows.slice(1)) {
        const c = rowCells(tr);
        if (c.length < 3) continue;
        teams.push(cleanTeam(cleanCell(c[0])));
        res.push(c.slice(1).map(td => { const m = cleanCell(td).match(/^(\d+)\s*[–—-]\s*(\d+)/); return m ? [+m[1], +m[2]] : null; }));
      }
      if (teams.length >= 6) matrices.push({ heading: headingFor(t), teams, res });
    } else if (H.includes('player') && H.some(h => h.startsWith('goal'))) {
      const list = [];
      for (const tr of rows.slice(1)) {
        const c = rowCells(tr).map(cleanCell);
        if (c.length < 3) continue;
        const goals = num(c[c.length - 1]);
        if (!goals) continue;
        list.push({ player: c[c.length - 3], club: c[c.length - 2], goals });
      }
      if (list.length) scorers.push({ heading: headingFor(t), list });
    }
  }
  const tr = h => (h || '').replace(/\bGroup\b/gi, 'Grupo').replace(/\s*\[.*?\]\s*/g, '').replace(/\s*–\s*/g, ' · ');
  const overlap = (a, b) => { const s = new Set(a.map(norm)); return b.filter(x => s.has(norm(x))).length; };
  return standings.map((s, i) => {
    const names = s.rows.map(r => r.team);
    let matrix = null, best = 0;
    for (const m of matrices) { const o = overlap(names, m.teams); if (o > best) { best = o; matrix = m; } }
    if (best < names.length * 0.6) matrix = null;
    let sc = null, bs = 0;
    for (const x of scorers) { const o = overlap(names, x.list.map(p => p.club)); if (o > bs) { bs = o; sc = x; } }
    return { name: tr(s.heading) || `Grupo ${i + 1}`, rows: s.rows, matrix, scorers: sc ? sc.list : null };
  });
}

/* ---------- jornadas (La Preferente) ---------- */
const LPF = 'https://www.lapreferente.com/';
async function proxyHtml(url, mustInclude) {
  for (let k = 0; k < PROXIES.length; k++) {
    const i = (proxyIdx + k) % PROXIES.length;
    try {
      const buf = await (await fetchT(PROXIES[i](url), 12000)).arrayBuffer();
      let txt;
      try { txt = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { txt = new TextDecoder('windows-1252').decode(buf); }
      if (txt.includes(mustInclude)) return txt;
    } catch (e) { /* siguiente proxy */ }
  }
  throw new Error('Sin acceso a ' + url);
}
function parseJornada(html, comp) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const t = doc.querySelector(`table[id^="panelResultados${comp}-"]`);
  if (!t) return null;
  const n = +t.id.split('-').pop();
  const date = (t.querySelector('th')?.textContent.match(/JORNADA\s+\d+\s*-\s*([\d/]+)/) || [])[1] || '';
  const abs = src => src ? (/^https?:/.test(src) ? src : LPF + src.replace(/^\//, '')) : '';
  const matches = [...t.querySelectorAll('tr[id="filaPartido"]')].map(tr => {
    const sp = tr.querySelectorAll('span'), im = tr.querySelectorAll('img'), td = tr.querySelectorAll('td');
    const link = (tr.getAttribute('onclick') || '').match(/window\.location='([^']+)'/i);
    return {
      home: sp[0]?.textContent.trim() || '', away: sp[1]?.textContent.trim() || '',
      result: (td[1]?.textContent || '').replace(/\s+/g, ' ').trim(),
      homeCrest: abs(im[0]?.getAttribute('src')), awayCrest: abs(im[1]?.getAttribute('src')),
      link: link ? abs(link[1]) : '',
    };
  }).filter(m => m.home && m.away);
  return matches.length ? { n, date, matches } : null;
}
async function liveJornada(key, n) {
  const comp = state.cfg.jornadas[key].comp;
  const html = await proxyHtml(`${LPF}index.php?comp=${comp}${n ? '&jor=' + n : ''}`, 'panelResultados' + comp);
  const j = parseJornada(html, comp);
  if (!j) throw new Error('sin jornada');
  const st = state.jor[key] || (state.jor[key] = { comp, jornadas: {} });
  st.jornadas[j.n] = j;
  if (!n) { if (st.view == null || st.view === st.current) st.view = j.n; st.current = j.n; }
  return j;
}
async function goJornada(key, n) {
  const st = state.jor[key];
  if (!st) return;
  st.view = n;
  if (!st.jornadas[n]) {
    state.jorLoading[key] = true; render();
    try { await liveJornada(key, n); } catch (e) { toast('No se pudo cargar la jornada ' + n); }
    state.jorLoading[key] = false;
  }
  render();
}

/* ---------- equipos extremeños ---------- */
const EXT = ['extremadura', 'merida', 'cacereno', 'coria', 'badajoz', 'villanovense', 'don benito', 'azuaga', 'llerenense', 'jaraiz', 'moralo', 'montijo', 'diocesano', 'plasencia', 'castuera', 'pueblonuevo', 'santa amalia', 'zafra', 'gevora', 'guadiana', 'puebla de la calzada', 'cabeza del buey', 'navalmoral', 'olivenza', 'calamonte', 'almendralejo', 'valdivia', 'miajadas', 'talayuela', 'trujillo', 'jerez de los caballeros', 'fuente de cantos', 'monesterio', 'villafranca de los barros', 'aceuchal', 'fuente del maestre'];
const TB = ['extremadura', 'almendralejo', 'villafranca', 'aceuchal', 'fuente del maestre', 'ribera', 'hornachos', 'solana', 'santa marta', 'torremejia', 'villalba', 'puebla de la reina'];
const isExt = t => { const n = norm(t); return EXT.some(k => n.includes(k)) && !n.includes('sport extremadura'); };
const isTB = t => { const n = norm(t); return TB.some(k => n.includes(k)); };
const isFocus = t => /^(cd |c\.d\. )?extremadura$/.test(norm(t));

function buildComps() {
  for (const [key, w] of Object.entries(state.cfg.wiki)) {
    const src = state.wiki[key];
    if (!src) { state.comps[key] = null; continue; }
    let groups = [];
    try { groups = parseWiki(src.html); } catch (e) { console.warn(e); }
    const count = g => g.rows.filter(r => isExt(r.team)).length;
    if (w.pick === 'focus') {
      groups.sort((a, b) => (b.rows.some(r => isFocus(r.team)) - a.rows.some(r => isFocus(r.team))));
    } else if (w.pick === 'extremenos') {
      groups = groups.filter(g => count(g) > 0).sort((a, b) => count(b) - count(a));
    } else if (w.pick === 'best') {
      groups = groups.filter(g => count(g) >= 5).sort((a, b) => count(b) - count(a)).slice(0, 1);
      groups.forEach(g => { if (!/14|xiv|extremadura/i.test(g.name)) g.name = 'Grupo 14 · Extremadura'; });
    }
    state.comps[key] = { title: w.title, page: src.title, fetched: src.fetched, groups };
  }
}

/* ---------- carga ---------- */
async function loadCache() {
  const keys = Object.keys(state.cfg.news), wk = Object.keys(state.cfg.wiki);
  const [meta, ...rest] = await Promise.all([cached('data/meta.json'), ...keys.map(k => cached(`data/news/${k}.json`)), ...wk.map(k => cached(`data/wiki/${k}.json`))]);
  keys.forEach((k, i) => { if (rest[i]?.items) state.news[k] = exclude(k, rest[i].items); });
  wk.forEach((k, i) => { if (rest[keys.length + i]?.html) state.wiki[k] = rest[keys.length + i]; });
  if (meta?.updated) state.cacheUpdated = new Date(meta.updated);
  const wx = await cached('data/weather.json');
  if (wx?.data) state.weather = wx;
  const jk = Object.keys(state.cfg.jornadas || {});
  const js = await Promise.all(jk.map(k => cached(`data/jornadas/${k}.json`)));
  jk.forEach((k, i) => { const d = js[i]; if (d?.jornadas) state.jor[k] = { comp: d.comp, jornadas: d.jornadas, current: d.current, view: d.current }; });
}
async function loadRelay() {
  const url = state.cfg.relay;
  if (!url) return false;
  const keys = Object.keys(state.cfg.news);
  const res = await Promise.allSettled(keys.map(k => fetchT(url + (url.includes('?') ? '&' : '?') + 's=' + k, 20000).then(r => r.json())));
  let n = 0, newest = null;
  res.forEach((r, i) => {
    const k = keys[i], d = r.status === 'fulfilled' ? r.value : null;
    if (!d?.items?.length) return;
    state.news[k] = exclude(k, mergeItems(d.items, state.news[k] || [])).slice(0, 80); n++;
    const u = new Date(d.updated); if (!newest || u > newest) newest = u;
  });
  if (newest && (!state.cacheUpdated || newest > state.cacheUpdated)) state.cacheUpdated = newest;
  return n > 0;
}
async function loadLive() {
  await loadRelay();
  // Las noticias vienen de la copia que GitHub genera cada hora (sin proxies).
  // En directo solo se piden el tiempo y Wikipedia, que admiten consultas desde el navegador.
  const wk = Object.keys(state.cfg.wiki);
  const wikiRes = await Promise.allSettled(wk.map(k => liveWiki(state.cfg.wiki[k].page.replace('{season}', season()))));
  wikiRes.forEach((r, i) => { if (r.status === 'fulfilled') state.wiki[wk[i]] = r.value; });
  await Promise.allSettled([liveWeather(), ...Object.keys(state.cfg.jornadas || {}).map(k => liveJornada(k))]);
}
async function refresh(first) {
  if (state.loading) return;
  state.loading = true;
  const btn = document.getElementById('refresh');
  btn.disabled = true;
  setUpdated('Cargando las últimas noticias…');
  const before = state.cacheUpdated?.getTime();
  try {
    await loadCache();
    if (first) { buildComps(); render(); }
    await loadLive();
    buildComps();
    state.updated = state.cacheUpdated || null;
    render();
    if (!first) toast(state.cacheUpdated?.getTime() !== before ? 'Hay noticias nuevas' : 'Ya tienes las últimas noticias');
  } catch (e) {
    console.error(e);
    toast('Error al actualizar');
  } finally {
    state.loading = false; btn.disabled = false; setUpdated();
  }
}
function setUpdated(msg) {
  const el = document.getElementById('updated');
  if (msg) { el.textContent = msg; return; }
  if (!state.updated) { el.textContent = 'Sin datos disponibles por ahora'; return; }
  const fresh = Date.now() - state.updated < 90 * 60000;
  el.innerHTML = `<span class="live ${fresh ? '' : 'off'}"></span>Noticias actualizadas: <b>${esc(fmtFull(state.updated))}</b> · se renuevan cada hora`;
}

/* ---------- render: noticias ---------- */
const favicon = it => { try { return it.sourceUrl ? `<img src="https://www.google.com/s2/favicons?sz=32&domain=${encodeURIComponent(new URL(it.sourceUrl).hostname)}" alt="" loading="lazy">` : ''; } catch (e) { return ''; } };
const art = (it, cls = '') => `<article class="art ${cls}"><h3><a href="${esc(it.link)}" target="_blank" rel="noopener">${esc(it.title)}</a></h3>
  <div class="meta">${favicon(it)}<span class="src">${esc(it.source || 'Fuente')}</span>${it.date ? `<span>· ${esc(ago(it.date))}</span>` : ''}</div></article>`;
const skel = n => Array.from({ length: n }, (_, i) => `<div class="skel" style="width:${70 + (i * 13) % 30}%"></div>`).join('');
const list = (items, n) => items?.length ? items.slice(0, n).map(i => art(i)).join('') : (state.loading ? skel(6) : '<p class="empty">No hay noticias recientes en esta sección.</p>');
const secHead = (title, href, count) => `<div class="sec-h"><h2>${esc(title)}</h2>${count != null ? `<span class="count">${count} titulares</span>` : ''}${href ? `<a class="more" href="#${href}">Ver todo →</a>` : ''}</div>`;

function leadBlock(items) {
  if (!items?.length) return list(items, 1);
  const [a, ...r] = items;
  const more = r.slice(4, 8);
  return `<div class="lead"><div class="main-art">${art(a, 'big')}
    ${more.length ? `<div class="also"><div class="also-h">También hoy</div><div class="cols two">${more.map(i => art(i)).join('')}</div></div>` : ''}</div>
    <div class="side">${r.slice(0, 4).map(i => art(i)).join('')}</div></div>`;
}
function renderPortada() {
  const N = state.news, c = state.comps.primera;
  return `${weatherStrip()}
  <section class="sec">${secHead('Extremadura', 'extremadura')}${leadBlock(N.extremadura)}
    <div class="cols">${(N.extremadura || []).slice(9, 15).map(i => art(i)).join('')}</div></section>
  <div class="grid2">
    <section class="sec colbox green">${secHead('Almendralejo', 'almendralejo')}${list(N.almendralejo, 6)}</section>
    <section class="sec colbox">${secHead('Tierra de Barros', 'tierradebarros')}${list(N.tierradebarros, 6)}</section>
  </div>
  <div class="grid2">
    <section class="sec colbox">${secHead('Agenda', 'agenda')}${list(N.agenda, 4)}</section>
    <section class="sec colbox green">${secHead('Cine', 'agenda')}${list(N.cine, 4)}</section>
  </div>
  ${focusCard(c)}
  <div class="grid3">
    <section class="sec colbox green">${secHead('CD Extremadura', 'deportes')}${list(N.cdextremadura, 5)}</section>
    <section class="sec colbox">${secHead('Fútbol federado', 'futbol')}${list(mergeItems(N.primera || [], N.segunda || [], N.tercera || []), 5)}</section>
    <section class="sec colbox">${secHead('Deportes', 'deportes')}${list(N.deportes, 5)}</section>
  </div>`;
}
function renderNewsPage(key, sub) {
  const items = state.news[key] || [];
  const ui = state.ui[key] || (state.ui[key] = { n: 24 });
  return `<h2 class="page-title">${esc(state.cfg.news[key].title)}</h2><p class="page-sub">${esc(sub)}</p>
    ${leadBlock(items)}
    <section class="sec">${secHead('Más noticias', null, items.length)}<div class="cols">${items.slice(9, ui.n).map(i => art(i)).join('') || (state.loading ? skel(8) : '')}</div>
    ${items.length > ui.n ? `<div class="pager"><button class="btn ghost" data-more="${key}">Ver más titulares</button></div>` : ''}</section>`;
}
const DAYS = { L: 'Lun', M: 'Mar', X: 'Mié', J: 'Jue', V: 'Vie', S: 'Sáb', D: 'Dom' };
function fixtureStatus(r) {
  const sc = r.match(/^(\d+)\s*-\s*(\d+)$/);
  if (sc) return { played: true, h: +sc[1], a: +sc[2], txt: `${sc[1]} - ${sc[2]}` };
  const m = r.match(/^([LMXJVSD])-(\d{1,2}:\d{2})$/);
  return { played: false, txt: m ? `${DAYS[m[1]]} ${m[2]}` : (r || 'Por jugar') };
}
function jornadaCard(key) {
  const conf = state.cfg.jornadas?.[key];
  if (!conf) return '';
  const st = state.jor[key];
  const head = `<div class="k">${esc(conf.title)}</div>`;
  if (!st) return state.loading ? `<section class="jor">${head}${skel(6)}</section>` : '';
  const n = +st.view, j = st.jornadas[n];
  const hl = t => key === 'tercera' ? isTB(t) : isExt(t);
  const team = (name, crest, side) => `<span class="tm ${side} ${isFocus(name) ? 'focus-t' : hl(name) ? 'ext-t' : ''}">${side === 'a' && crest ? `<img src="${esc(crest)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">` : ''}<span>${esc(name)}</span>${side === 'h' && crest ? `<img src="${esc(crest)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">` : ''}</span>`;
  let body;
  if (state.jorLoading[key]) body = skel(6);
  else if (!j) body = '<p class="empty">Jornada no disponible.</p>';
  else {
    const played = j.matches.filter(m => fixtureStatus(m.result).played).length;
    body = `<ul class="fixtures">${j.matches.map(m => {
      const s = fixtureStatus(m.result);
      const star = isFocus(m.home) || isFocus(m.away);
      return `<li class="${star ? 'star' : ''}"><a href="${esc(m.link || '#')}" target="_blank" rel="noopener">${team(m.home, m.homeCrest, 'h')}<span class="score ${s.played ? 'done' : 'pend'}">${esc(s.txt)}</span>${team(m.away, m.awayCrest, 'a')}</a></li>`;
    }).join('')}</ul>
    <p class="note">${played} de ${j.matches.length} partidos jugados${played < j.matches.length ? ' · horarios de los pendientes' : ''}</p>`;
  }
  return `<section class="jor">
    <div class="jor-h"><div>${head}<div class="t">Jornada ${n}${j?.date ? ` <span>· ${esc(j.date)}</span>` : ''}${n === st.current ? ' <em>actual</em>' : ''}</div></div>
      <div class="arrows"><button class="tab" data-jor="${key}:${n - 1}" ${n <= 1 ? 'disabled' : ''} aria-label="Jornada anterior">‹</button><button class="tab" data-jor="${key}:${n + 1}" aria-label="Jornada siguiente">›</button></div></div>
    ${body}</section>`;
}
function renderDeportes() {
  const N = state.news;
  const sub = state.ui.dep || 'cdextremadura';
  const tabs = [['cdextremadura', 'CD Extremadura'], ['primera', 'Primera Federación'], ['segunda', 'Segunda Federación'], ['tercera', 'Tercera · Grupo 14'], ['deportes', 'Otros deportes']];
  return `<h2 class="page-title">Deportes</h2><p class="page-sub">El deporte extremeño, con especial atención al CD Extremadura y al fútbol federado.</p>
    ${focusCard(state.comps.primera)}
    ${Object.keys(state.jor).length || state.loading ? `<section class="sec">${secHead('Resultados de la jornada')}<div class="grid3 jors">${['primera', 'segunda', 'tercera'].map(jornadaCard).join('')}</div>
      <p class="note">Resultados y horarios de <a href="https://www.lapreferente.com" target="_blank" rel="noopener">La Preferente</a> (no oficiales). Usa ‹ › para ver otras jornadas.</p></section>` : ''}
    ${secHead('Noticias')}
    <div class="tabs">${tabs.map(([k, l]) => `<button class="tab green ${k === sub ? 'on' : ''}" data-dep="${k}">${l}</button>`).join('')}</div>
    ${leadBlock(N[sub])}
    <div class="cols">${(N[sub] || []).slice(9, 34).map(i => art(i)).join('')}</div>
    <p class="note">Clasificaciones, resultados y estadísticas en la pestaña <a href="#futbol">Clasificaciones</a>.</p>`;
}

/* ---------- render: fútbol ---------- */
function teamResults(m, team) {
  if (!m) return [];
  const i = m.teams.findIndex(t => norm(t) === norm(team)) >= 0 ? m.teams.findIndex(t => norm(t) === norm(team)) : m.teams.findIndex(t => norm(t).includes(norm(team)) || norm(team).includes(norm(t)));
  if (i < 0) return [];
  const out = [];
  m.teams.forEach((opp, j) => {
    if (j === i) return;
    const h = m.res[i]?.[j]; if (h) out.push({ opp, home: true, gf: h[0], ga: h[1] });
    const a = m.res[j]?.[i]; if (a) out.push({ opp, home: false, gf: a[1], ga: a[0] });
  });
  return out.map(r => ({ ...r, r: r.gf > r.ga ? 'V' : r.gf < r.ga ? 'D' : 'E' }));
}
function focusCard(c) {
  if (!c?.groups?.length) return '';
  const g = c.groups[0], row = g.rows.find(r => isFocus(r.team));
  if (!row) return '';
  const res = teamResults(g.matrix, row.team);
  return `<section class="focus">
    <div class="crest">E</div>
    <div><div class="fsub">${esc(c.title)} · ${esc(g.name)}</div><h3>CD Extremadura</h3>
      <div class="fsub">${row.pld} PJ · ${row.w} G · ${row.e ?? row.d} E · ${row.l} P · ${row.gf}-${row.ga} goles</div>
      ${res.length ? `<div class="form">${['V', 'E', 'D'].map(k => `<span class="res ${k}" title="${{ V: 'Victorias', E: 'Empates', D: 'Derrotas' }[k]}">${res.filter(x => x.r === k).length}</span>`).join('')}<span class="fsub" style="margin-left:6px">victorias · empates · derrotas · DG ${row.gd > 0 ? '+' : ''}${row.gd}</span></div>` : ''}
    </div>
    <div class="big">${row.pos}º<small>${row.pts} puntos</small></div></section>`;
}
function standingsTable(g, key) {
  const zones = [...new Set(g.rows.map(r => r.zone).filter(Boolean))];
  return `<div class="tblwrap"><table class="std"><thead><tr><th>#</th><th class="l">Equipo</th><th>PJ</th><th class="opt">G</th><th class="opt">E</th><th class="opt">P</th><th class="opt">GF</th><th class="opt">GC</th><th>DG</th><th>Pts</th></tr></thead><tbody>
  ${g.rows.map(r => {
    const cls = isFocus(r.team) ? 'focusrow' : (key === 'tercera' ? (isTB(r.team) ? 'ext' : '') : (isExt(r.team) ? 'ext' : ''));
    return `<tr class="${cls}"><td class="pos"><span style="${r.zone ? `background:${esc(r.zone)}` : ''}">${r.pos}</span></td><td class="l">${esc(r.team)}</td><td>${r.pld}</td><td class="opt">${r.w}</td><td class="opt">${r.d}</td><td class="opt">${r.l}</td><td class="opt">${r.gf}</td><td class="opt">${r.ga}</td><td>${r.gd > 0 ? '+' : ''}${r.gd}</td><td class="pts">${r.pts}</td></tr>`;
  }).join('')}</tbody></table></div>
  <div class="legend">${zones.length ? '<span>Colores de zona según Wikipedia (ascenso, promoción, descenso)</span>' : ''}<span><i style="background:var(--verde-claro)"></i>${key === 'tercera' ? 'Equipos de Tierra de Barros' : 'Equipos extremeños'}</span><span><i style="background:var(--verde)"></i>CD Extremadura</span></div>`;
}
function statsBlock(g) {
  const R = g.rows, pj = Math.max(...R.map(r => r.pld));
  const goles = R.reduce((s, r) => s + r.gf, 0), partidos = R.reduce((s, r) => s + r.pld, 0) / 2;
  const top = (f, inv) => [...R].sort((a, b) => inv ? f(a) - f(b) : f(b) - f(a))[0];
  const ataque = top(r => r.gf), defensa = top(r => r.ga, true), lider = R[0];
  const masV = top(r => r.w), masE = top(r => r.d);
  let h = 0, e = 0, a = 0;
  if (g.matrix) g.matrix.res.forEach(row => row.forEach(x => { if (!x) return; if (x[0] > x[1]) h++; else if (x[0] < x[1]) a++; else e++; }));
  const tot = h + e + a;
  const pct = x => tot ? Math.round((x / tot) * 100) : 0;
  const st = (k, v, d) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
  return `<div class="stats">
    ${st('Jornada', pj || '—', 'partidos jugados por equipo')}
    ${st('Líder', esc(lider?.team || '—'), `${lider?.pts ?? 0} puntos`)}
    ${st('Mejor ataque', esc(ataque.team), `${ataque.gf} goles a favor`)}
    ${st('Mejor defensa', esc(defensa.team), `${defensa.ga} goles en contra`)}
    ${st('Goles por partido', partidos ? (goles / partidos).toFixed(2).replace('.', ',') : '—', `${goles} goles en ${Math.round(partidos)} partidos`)}
    ${st('Más victorias', esc(masV.team), `${masV.w} triunfos`)}
    ${st('Más empates', esc(masE.team), `${masE.d} empates`)}
    ${tot ? `<div class="stat"><div class="k">Local · Empate · Visitante</div><div class="v" style="font-size:20px">${pct(h)} · ${pct(e)} · ${pct(a)} %</div>
      <div class="bar"><span style="width:${pct(h)}%;background:var(--verde)"></span><span style="width:${pct(e)}%;background:#fff"></span><span style="width:${pct(a)}%;background:var(--negro)"></span></div></div>` : ''}
  </div>`;
}
function resultsBlock(g, key) {
  if (!g.matrix) return `<p class="note">Wikipedia no publica la tabla de resultados de este grupo. Consulta los partidos jornada a jornada en <a href="${key === 'tercera' ? 'https://www.fexfutbol.com' : 'https://www.rfef.es/es/competiciones'}" target="_blank" rel="noopener">${key === 'tercera' ? 'FEXFútbol' : 'RFEF'}</a>.</p>`;
  const opts = g.rows.map(r => r.team);
  const defaultTeam = opts.find(isFocus) || opts.find(t => key === 'tercera' ? isTB(t) : isExt(t)) || opts[0];
  const uiKey = 'team_' + key + '_' + g.name;
  const team = state.ui[uiKey] && opts.includes(state.ui[uiKey]) ? state.ui[uiKey] : defaultTeam;
  const res = teamResults(g.matrix, team);
  const sum = k => res.filter(x => x.r === k).length;
  const sorted = [...opts].sort((a, b) => ((key === 'tercera' ? isTB(b) : isExt(b)) - (key === 'tercera' ? isTB(a) : isExt(a))) || a.localeCompare(b));
  return `<select class="sel" data-team="${esc(uiKey)}">${sorted.map(t => `<option ${t === team ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
    <p class="note">${res.length} partidos · <b>${sum('V')}</b> victorias, <b>${sum('E')}</b> empates, <b>${sum('D')}</b> derrotas</p>
    <ul class="matchlist">${res.length ? res.map(x => `<li><span class="ha">${x.home ? 'Casa' : 'Fuera'}</span><span>${x.home ? `<b>${esc(team)}</b> – ${esc(x.opp)}` : `${esc(x.opp)} – <b>${esc(team)}</b>`}</span><span class="sc">${x.home ? `${x.gf}-${x.ga}` : `${x.ga}-${x.gf}`}</span><span class="res ${x.r}">${x.r}</span></li>`).join('') : '<li class="empty">Aún sin partidos registrados.</li>'}</ul>`;
}
function scorersBlock(g) {
  if (!g.scorers?.length) return '';
  return `<section class="sec">${secHead('Máximos goleadores')}<table class="std"><tbody>${g.scorers.slice(0, 10).map((p, i) => `<tr class="${isExt(p.club) ? 'ext' : ''}"><td class="pos">${i + 1}</td><td class="l">${esc(p.player)}</td><td class="l">${esc(p.club)}</td><td class="pts">${p.goals}</td></tr>`).join('')}</tbody></table></section>`;
}
function renderFutbol() {
  const comps = [['primera', 'Primera Federación'], ['segunda', 'Segunda Federación'], ['tercera', 'Tercera · Grupo 14']];
  const key = state.ui.comp || 'primera';
  const c = state.comps[key];
  let body;
  if (!c) body = state.loading ? skel(10) : `<p class="empty">No se han podido cargar los datos de esta categoría. Pulsa «Actualizar» para reintentarlo.</p>`;
  else if (!c.groups.length) body = `<p class="empty">Wikipedia todavía no tiene la clasificación de esta temporada (${esc(c.page)}).</p>`;
  else {
    const gi = Math.min(state.ui['g_' + key] || 0, c.groups.length - 1);
    const g = c.groups[gi];
    body = `${c.groups.length > 1 ? `<div class="tabs">${c.groups.map((x, i) => `<button class="tab ${i === gi ? 'on' : ''}" data-group="${key}:${i}">${esc(x.name)}</button>`).join('')}</div>` : `<h3 class="page-sub" style="font-style:normal;font-family:var(--sans);text-transform:uppercase;letter-spacing:.1em;font-size:13px">${esc(g.name)}</h3>`}
      ${state.cfg.jornadas?.[key] ? `<div class="jor-solo">${jornadaCard(key)}</div>` : ''}
      ${statsBlock(g)}
      <div class="grid2 wide">
        <section class="sec">${secHead('Clasificación')}${standingsTable(g, key)}</section>
        <section class="sec">${secHead('Resultados por equipo')}${resultsBlock(g, key)}</section>
      </div>
      ${scorersBlock(g)}
      <p class="note">Fuente: Wikipedia, «<a href="https://en.wikipedia.org/wiki/${encodeURIComponent(c.page.replace(/ /g, '_'))}" target="_blank" rel="noopener">${esc(c.page)}</a>» · datos de ${esc(ago(c.fetched))}. Datos no oficiales: pueden ir con algunas horas de retraso.</p>`;
  }
  return `<h2 class="page-title">Clasificaciones</h2><p class="page-sub">Resultados, clasificación y estadísticas del fútbol federado con equipos extremeños.</p>
    ${key === 'primera' ? focusCard(c) : ''}
    <div class="tabs">${comps.map(([k, l]) => `<button class="tab green ${k === key ? 'on' : ''}" data-comp="${k}">${l}</button>`).join('')}</div>
    ${body}
    <section class="sec">${secHead('Noticias · ' + state.cfg.news[key].title)}<div class="cols">${list(state.news[key], 9)}</div></section>`;
}

/* ---------- el tiempo (Open-Meteo) ---------- */
const WMO = c => c === 0 ? ['☀️', 'Despejado'] : c <= 2 ? ['🌤️', 'Poco nuboso'] : c === 3 ? ['☁️', 'Nublado'] : c <= 48 ? ['🌫️', 'Niebla']
  : c <= 57 ? ['🌦️', 'Llovizna'] : c <= 67 ? ['🌧️', 'Lluvia'] : c <= 77 ? ['🌨️', 'Nieve'] : c <= 82 ? ['🌦️', 'Chubascos'] : c <= 86 ? ['🌨️', 'Chubascos de nieve'] : ['⛈️', 'Tormenta'];
function weatherUrl() {
  const w = state.cfg.weather || [];
  return 'https://api.open-meteo.com/v1/forecast?latitude=' + w.map(c => c[1]).join(',') + '&longitude=' + w.map(c => c[2]).join(',') +
    '&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Europe%2FMadrid&forecast_days=5';
}
async function liveWeather() {
  if (!state.cfg.weather?.length) return;
  const d = await (await fetchT(weatherUrl(), 10000)).json();
  state.weather = { fetched: new Date().toISOString(), data: Array.isArray(d) ? d : [d] };
}
const wxCities = () => (state.cfg.weather || []).map((c, i) => ({ name: c[0], d: state.weather?.data?.[i] })).filter(x => x.d?.current);
const T = v => Math.round(v) + '°';
function weatherStrip() {
  const list = wxCities();
  if (!list.length) return state.loading ? `<section class="sec">${secHead('El tiempo')}${skel(2)}</section>` : '';
  return `<section class="sec">${secHead('El tiempo', 'agenda')}<div class="wx-strip">${list.map(({ name, d }) => {
    const [ic, tx] = WMO(d.current.weather_code);
    return `<div class="wx" title="${esc(tx)}"><div class="wx-c">${esc(name)}</div><div class="wx-i">${ic}</div><div class="wx-t">${T(d.current.temperature_2m)}</div>
      <div class="wx-r"><b>${T(d.daily.temperature_2m_max[0])}</b> / ${T(d.daily.temperature_2m_min[0])}</div></div>`;
  }).join('')}</div></section>`;
}
function weatherFull() {
  const list = wxCities();
  if (!list.length) return `<p class="empty">${state.loading ? 'Cargando previsión…' : 'Previsión no disponible ahora mismo.'}</p>`;
  const days = list[0].d.daily.time.map((t, i) => i === 0 ? 'Hoy' : i === 1 ? 'Mañana' : new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(t + 'T12:00:00Z')));
  return `<div class="tblwrap"><table class="std wx-tbl"><thead><tr><th class="l">Ciudad</th><th>Ahora</th>${days.map(d => `<th>${esc(d)}</th>`).join('')}</tr></thead><tbody>
  ${list.map(({ name, d }) => `<tr><td class="l"><b>${esc(name)}</b><div class="wx-sub">${WMO(d.current.weather_code)[1]} · ${Math.round(d.current.relative_humidity_2m)}% hum. · ${Math.round(d.current.wind_speed_10m)} km/h</div></td>
    <td class="wx-now">${WMO(d.current.weather_code)[0]} ${T(d.current.temperature_2m)}</td>
    ${d.daily.time.map((_, i) => `<td title="${WMO(d.daily.weather_code[i])[1]}"><div class="wx-di">${WMO(d.daily.weather_code[i])[0]}</div><b>${T(d.daily.temperature_2m_max[i])}</b> <span class="mn">${T(d.daily.temperature_2m_min[i])}</span>${d.daily.precipitation_probability_max?.[i] >= 20 ? `<div class="rain">💧${d.daily.precipitation_probability_max[i]}%</div>` : ''}</td>`).join('')}</tr>`).join('')}
  </tbody></table></div><p class="note">Previsión de <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> · ${esc(ago(state.weather.fetched))}</p>`;
}

/* ---------- agenda: fechas sacadas de los titulares ---------- */
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const dkey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function eventDates(title, pubIso) {
  const t = norm(title), pub = pubIso ? new Date(pubIso) : new Date();
  const base = new Date(pub.getFullYear(), pub.getMonth(), pub.getDate());
  const m = t.match(new RegExp(`\\b(\\d{1,2})(?:\\s*(?:y|al|a|-)\\s*(?:el\\s*)?(\\d{1,2}))?\\s+de\\s+(${MESES.join('|')})\\b`));
  if (m) {
    const mo = MESES.indexOf(m[3]);
    let d1 = new Date(base.getFullYear(), mo, +m[1]);
    if (d1 < new Date(base.getTime() - 45 * 864e5)) d1 = new Date(base.getFullYear() + 1, mo, +m[1]);
    const out = [d1];
    if (m[2] && +m[2] > +m[1] && +m[2] - +m[1] <= 15) for (let k = +m[1] + 1; k <= +m[2]; k++) out.push(new Date(d1.getFullYear(), mo, k));
    return out;
  }
  const w = t.match(/\b(este|esta|proximo|el)\s+(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/);
  if (w) { const target = DIAS.indexOf(w[2]); const d = new Date(base); d.setDate(d.getDate() + ((target - d.getDay() + 7) % 7)); return [d]; }
  if (/\bmanana\b/.test(t)) return [new Date(base.getTime() + 864e5)];
  if (/\b(hoy|esta noche|esta tarde)\b/.test(t)) return [base];
  if (/\beste fin de semana\b/.test(t)) { const d = new Date(base); d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7)); return [d, new Date(d.getTime() + 864e5)]; }
  return [];
}
function agendaData() {
  const byDay = {}, undated = [];
  for (const it of state.news.agenda || []) {
    const ds = eventDates(it.title, it.date);
    if (!ds.length) { undated.push(it); continue; }
    for (const d of ds) (byDay[dkey(d)] = byDay[dkey(d)] || []).push(it);
  }
  return { byDay, undated };
}
function calendarBlock() {
  const { byDay, undated } = agendaData();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const off = state.ui.calOff || 0;
  const first = new Date(today.getFullYear(), today.getMonth() + off, 1);
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const lead = (first.getDay() + 6) % 7;
  const sel = state.ui.calDay;
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<div class="cd empty"></div>');
  for (let d = 1; d <= days; d++) {
    const dt = new Date(first.getFullYear(), first.getMonth(), d), k = dkey(dt), n = byDay[k]?.length || 0;
    cells.push(`<button class="cd ${k === dkey(today) ? 'today' : ''} ${k === sel ? 'sel' : ''} ${n ? 'has' : ''} ${dt < today ? 'past' : ''}" data-day="${k}">${d}${n ? `<i>${n}</i>` : ''}</button>`);
  }
  const mname = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric' }).format(first);
  let listTitle, items;
  if (sel) {
    const [y, mo, dd] = sel.split('-').map(Number);
    listTitle = new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(y, mo - 1, dd));
    items = byDay[sel] || [];
  } else {
    listTitle = 'Próximos días';
    items = Object.keys(byDay).filter(k => k >= dkey(today)).sort().flatMap(k => byDay[k].map(it => ({ ...it, _day: k })))
      .filter((it, i, a) => a.findIndex(x => x.title === it.title) === i).slice(0, 14);
  }
  const fmtK = k => { const [y, mo, dd] = k.split('-').map(Number); return new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(y, mo - 1, dd)); };
  return `<div class="cal-wrap">
    <div class="cal"><div class="cal-h"><button class="tab" data-cal="-1" aria-label="Mes anterior">‹</button><b>${esc(mname.charAt(0).toUpperCase() + mname.slice(1))}</b><button class="tab" data-cal="1" aria-label="Mes siguiente">›</button></div>
      <div class="cal-g">${['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(x => `<div class="cw">${x}</div>`).join('')}${cells.join('')}</div>
      ${sel ? '<button class="btn ghost" data-day="" style="margin-top:8px">Ver próximos días</button>' : ''}</div>
    <div class="cal-list"><h3 class="cal-lt">${esc(listTitle)}</h3>
      ${items.length ? items.map(it => `${it._day ? `<div class="evd">${esc(fmtK(it._day))}</div>` : ''}${art(it)}`).join('') : `<p class="empty">${state.loading ? 'Cargando…' : 'No hay eventos con fecha para este día.'}</p>`}</div>
  </div>
  ${undated.length ? `<details class="undated"><summary>Más planes y actividades sin fecha concreta (${undated.length})</summary><div class="cols">${undated.slice(0, 24).map(i => art(i)).join('')}</div></details>` : ''}
  <p class="note">Las fechas se deducen de los titulares de prensa: confírmalas siempre en la noticia.</p>`;
}
function cineBlock() {
  const cines = state.cfg.cines || [];
  return `<div class="grid2 wide">
    <div>${secHead('Estrenos y cine en la región')}<div class="cols two">${list(state.news.cine, 12)}</div></div>
    <div>${secHead('Cartelera por cine')}<ul class="cines">${cines.map(([n, l, u]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener"><b>${esc(n)}</b><span>${esc(l)}</span><em>Ver horarios →</em></a></li>`).join('')}</ul>
      <p class="note">Los horarios se consultan en la web de cada cine o cartelera.</p></div></div>`;
}
function renderAgenda() {
  return `<h2 class="page-title">Agenda</h2><p class="page-sub">El tiempo, planes y eventos, y cine en Extremadura.</p>
    <section class="sec">${secHead('El tiempo · previsión 5 días')}${weatherFull()}</section>
    <section class="sec">${secHead('Calendario de eventos')}${calendarBlock()}</section>
    <section class="sec">${cineBlock()}</section>`;
}

/* ---------- router ---------- */
const VIEWS = {
  portada: renderPortada,
  extremadura: () => renderNewsPage('extremadura', 'Actualidad de toda la comunidad autónoma: política, sociedad, economía y sucesos.'),
  tierradebarros: () => renderNewsPage('tierradebarros', 'Almendralejo, Villafranca, Aceuchal, Santa Marta, Solana, Ribera del Fresno, Hornachos y el resto de la comarca.'),
  almendralejo: () => renderNewsPage('almendralejo', 'Lo que pasa en la capital de Tierra de Barros.'),
  deportes: renderDeportes,
  futbol: renderFutbol,
  agenda: renderAgenda,
};
function view() { const v = location.hash.slice(1); return VIEWS[v] ? v : 'portada'; }
function render() {
  if (!state.cfg) return;
  const v = view();
  $main.innerHTML = VIEWS[v]();
  document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('on', a.dataset.v === v));
}
window.addEventListener('hashchange', () => { render(); window.scrollTo({ top: document.getElementById('nav').offsetTop, behavior: 'smooth' }); });
$main.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.more) { state.ui[b.dataset.more].n += 24; }
  else if (b.dataset.dep) state.ui.dep = b.dataset.dep;
  else if (b.dataset.comp) state.ui.comp = b.dataset.comp;
  else if (b.dataset.cal) { state.ui.calOff = (state.ui.calOff || 0) + +b.dataset.cal; state.ui.calDay = ''; }
  else if (b.dataset.day !== undefined) state.ui.calDay = state.ui.calDay === b.dataset.day ? '' : b.dataset.day;
  else if (b.dataset.jor) { const [k, n] = b.dataset.jor.split(':'); if (+n >= 1) goJornada(k, +n); return; }
  else if (b.dataset.group) { const [k, i] = b.dataset.group.split(':'); state.ui['g_' + k] = +i; }
  else return;
  render();
});
$main.addEventListener('change', e => { const s = e.target.closest('select[data-team]'); if (s) { state.ui[s.dataset.team] = s.value; render(); } });
document.getElementById('refresh').addEventListener('click', () => refresh(false));
async function checkNew() {
  if (state.loading || document.visibilityState !== 'visible') return;
  const meta = await cached('data/meta.json');
  if (meta?.updated && (!state.cacheUpdated || new Date(meta.updated) > state.cacheUpdated)) refresh(false);
}
setInterval(checkNew, 10 * 60000);
document.addEventListener('visibilitychange', checkNew);

(async function init() {
  document.getElementById('today').textContent = fmtDay(new Date());
  try { state.cfg = await (await fetchT('feeds.json?t=' + Date.now(), 8000, { cache: 'no-store' })).json(); }
  catch (e) { $main.innerHTML = '<p class="empty">No se pudo cargar la configuración.</p>'; return; }
  state.loading = true; render(); state.loading = false;
  refresh(true);
})();
