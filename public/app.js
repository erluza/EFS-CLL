/* EFS-CLL — SPA vanilla.
 * Flujo principal: LOCALIDAD → CALLE → INTERSECCIÓN → DIRECCIÓN → ARRIBOS.
 * Secundario: empresa → línea → parada. Sin credenciales en el navegador.
 */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app');
const enc = encodeURIComponent;
const dec = decodeURIComponent;

const state = {
  catalog: null,
  geoLocalities: null,
  geoBuilding: null,
  screen: 'home',
  flow: { locality: null, calle: null, inter: null },
  arrivals: null,
  favContext: null,
  action: null,
  pos: null,
  near: null,
  map: null,
  tracker: null,
  timers: [],
  spider: null,
  demo: localStorage.getItem('efs-cll.demo') === '1',
  company: null,
  line: null,
  stop: null,
  filter: null,
  bandera: '',
  locFilter: null,
  homeQ: '',
  homeHits: null,
  calleQ: '',
  interQ: '',
  lineQ: '',
  lineSearch: '',
  listLimits: {},
  arrivalTick: null,
  trackTimer: null,
  countdown: 25,
  renderSeq: 0,
  mapData: null, mapBandera: '', mapQ: '', mapListLimit: 150, mapMarkers: null,
  mapRoutes: null, mapStopsLayer: null, mapUserLayer: null,
};

const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let favs = load('efs-cll.favs', []);
let buses = load('efs-cll.buses', []);
let corners = load('efs-cll.corners', []);

const OBELISCO = { lat: -34.6037, lon: -58.3816 };
const PALETTE = ['#2563eb', '#087a55', '#b45309', '#7c3aed', '#b93815', '#0e7490', '#a21caf', '#4d7c0f', '#c2410c', '#1d4ed8', '#0f766e', '#9333ea'];

/* ── utilidades ─────────────────────────────────────────────────────── */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const FA_ICONS = {
  'i-back': 'chevron-left', 'i-star': 'star', 'i-star-fill': 'star',
  'i-home': 'house', 'i-bus': 'bus', 'i-spider': 'spider', 'i-settings': 'gear',
  'i-search': 'magnifying-glass', 'i-x': 'xmark', 'i-loc': 'location-dot',
  'i-refresh': 'rotate-right', 'i-road': 'road', 'i-cross': 'right-left',
};
const fa = (name, style = 'solid', cls = '') => `<i class="fa-${style} fa-${name}${cls ? ' ' + cls : ''}" aria-hidden="true"></i>`;
const svg = (id, cls = '') => fa(FA_ICONS[id] || 'circle', 'solid', cls);
const isNum = (n) => Number.isFinite(n);

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 2800);
}
function modal(title, body, onOk) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = body;
  $('#modal').classList.remove('hidden');
  $('#modal-ok').onclick = () => { $('#modal').classList.add('hidden'); onOk && onOk(); };
  $('#modal-close').onclick = () => $('#modal').classList.add('hidden');
}
function loading(txt = 'Cargando…') {
  app.innerHTML = `<div class="loading"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>${esc(txt)}</div>`;
}
function errorBox(msg) {
  app.innerHTML = `<div class="flow-page"><div class="error-box"><b>No se pudo cargar</b><p class="small" style="margin:6px 0 12px">${esc(msg)}</p><button class="btn" onclick="location.reload()">Reintentar</button></div></div>`;
}
async function api(path) {
  const r = await fetch(path);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.detail || j.error || `HTTP ${r.status}`);
    e.status = r.status;
    e.data = j;
    throw e;
  }
  return j;
}
function addTimer(id) { state.timers.push(id); return id; }
function clearTimers() {
  state.timers.forEach((id) => { clearInterval(id); clearTimeout(id); });
  state.timers = [];
  if (state.arrivalTick) { clearInterval(state.arrivalTick); state.arrivalTick = null; }
  if (state.trackTimer) { clearInterval(state.trackTimer); state.trackTimer = null; }
  if (state.spider?.es) { try { state.spider.es.close(); } catch {} state.spider.es = null; }
  if (state.spider?.autoTimer) { clearInterval(state.spider.autoTimer); state.spider.autoTimer = null; }
  if (state.spider?.listTimer) { clearTimeout(state.spider.listTimer); state.spider.listTimer = null; }
  if (state.map) { try { state.map.remove(); } catch {} state.map = null; }
  state.mapData = null; state.mapMarkers = null; state.mapRoutes = null;
  state.mapStopsLayer = null; state.mapUserLayer = null; state.mapBandera = ''; state.mapQ = '';
}
function go(hash) { location.hash = hash; }

function companyName(id) {
  return (state.catalog?.companies.find((c) => c.id === id) || {}).name || id || '—';
}
function companyLogos(id) {
  const c = state.catalog?.companies.find((x) => x.id === id);
  if (Array.isArray(c?.logos) && c.logos.length) return c.logos;
  return c?.logo ? [c.logo] : [];
}
function companyLogo(id) { return companyLogos(id)[0] || ''; }
function companyLogoHtml(id, cls = 'company-logo-chip') {
  const logos = companyLogos(id);
  if (!logos.length) return '';
  const many = logos.length > 1 ? ' many' : '';
  return `<span class="company-logos ${cls}${many}">${logos.map((src, i) =>
    `${i ? '<span class="company-logo-sep"></span>' : ''}<span class="company-logo-item"><img src="${esc(src)}" alt="" loading="lazy" decoding="async"></span>`
  ).join('')}</span>`;
}
function lineOf(code) { return state.catalog?.lines[String(code)] || null; }
function activeLines(c) { return c.lines.map((code) => state.catalog.lines[code]).filter((l) => l && !l.disabled); }
function activeCompanies() { return state.catalog.companies.filter((c) => activeLines(c).length); }
function companyColor(id) {
  const i = state.catalog?.companies.findIndex((c) => c.id === id) ?? -1;
  if (i >= 0) return PALETTE[i % PALETTE.length];
  let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 68% 48%)`;
}
function banderaColor(b) {
  const s = String(b || '').toUpperCase();
  if (s.includes('CAPITAL') || s.includes('CABA')) return '#2563eb';
  if (s.includes('PROVINCIA') || s.includes('PCIA')) return '#b93815';
  let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 58% 46%)`;
}
function lineLabel(code) {
  const l = lineOf(code);
  return l?.desc ? l.desc : String(code ?? '');
}
function linePill(code, small) {
  const l = lineOf(code);
  const color = l ? companyColor(l.company) : '#334155';
  return `<span class="line-pill${small ? ' sm' : ''}" style="--c:${color}">${esc(lineLabel(code))}</span>`;
}
function ramalBadge(b) {
  return `<span class="bandera-badge" style="background:${banderaColor(b)}">${esc(b || '—')}</span>`;
}
function parseGps(s) {
  const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
  return m ? new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +m[6]).getTime() : 0;
}
function gpsAge(s) {
  const ts = parseGps(s); if (!ts) return { text: 'sin GPS', cls: 'bad' };
  const min = Math.max(0, Math.round((Date.now() - ts) / 60000));
  return { text: min <= 0 ? 'ahora' : `hace ${min} min`, cls: min <= 2 ? 'ok' : min <= 5 ? 'warn' : 'bad' };
}
function haversine(a, b, c, d) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (c - a) * rad, dLon = (d - b) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
function fmtDist(m) { return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`; }
function distOf(lat, lon) {
  if (!state.pos || !isNum(lat) || !isNum(lon)) return '';
  return fmtDist(haversine(state.pos.lat, state.pos.lon, lat, lon));
}
function fillDistances() {
  if (!state.pos) return;
  $$('[data-lat][data-lon]').forEach((el) => {
    const lat = Number(el.dataset.lat), lon = Number(el.dataset.lon);
    if (isNum(lat) && isNum(lon)) el.textContent = fmtDist(haversine(state.pos.lat, state.pos.lon, lat, lon));
  });
}
function etaMinutes(s) {
  const t = String(s || '').toLowerCase();
  if (!t) return 999;
  if (t.includes('arrib') || t.includes('ahora') || t.includes('inmin')) return 0;
  const m = t.match(/(\d+)/);
  return m ? Number(m[1]) : 999;
}
function etaParts(s) {
  if (/arrib|ahora|inmin/i.test(String(s || ''))) return { big: 'Ahora', unit: '', raw: s || '' };
  const m = String(s || '').match(/(\d+)/);
  return m ? { big: m[1], unit: 'min', raw: s } : { big: '—', unit: '', raw: s || '' };
}
function agoText(ts) {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return `hace ${sec} s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  return `hace ${Math.round(h / 24)} d`;
}
function shortDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
}
function rememberLocality(key) {
  const rec = load('efs-cll.recents', []).filter((x) => x !== key);
  rec.unshift(key);
  save('efs-cll.recents', rec.slice(0, 8));
}

/* ── tema ───────────────────────────────────────────────────────────── */
function themePref() { return localStorage.getItem('efs-cll.theme') || 'auto'; }
function applyTheme() {
  const pref = themePref();
  const dark = pref === 'dark' || (pref === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0a0f16' : '#f3f6f8');
}
function setTheme(pref) {
  if (pref === 'auto') localStorage.removeItem('efs-cll.theme');
  else localStorage.setItem('efs-cll.theme', pref);
  applyTheme();
  toast(pref === 'auto' ? 'Tema automático' : pref === 'light' ? 'Tema claro' : 'Tema oscuro');
  render();
}

/* ── header / navegación ────────────────────────────────────────────── */
function setHeader(title, sub, back, action) {
  $('#title').textContent = title || '';
  $('#subtitle').textContent = sub || '';
  $('#back').style.display = back ? 'grid' : 'none';
  const btn = $('#action');
  btn.style.display = action ? 'grid' : 'none';
  btn.classList.toggle('on', action === 'star-on');
  const icon = btn.querySelector('i');
  if (icon) icon.className = action === 'star-on' ? 'fa-solid fa-star' : 'fa-regular fa-star';
  btn.setAttribute('aria-label', action === 'star-on' ? 'Quitar de favoritos' : 'Guardar en favoritos');
  state.action = action || null;
}
function setNav(h) {
  const active =
    h === '/' || h === '' ? '#/' :
    h === '/g' || h.startsWith('/g/') || h === '/s' || h.startsWith('/s/') ? '#/' :
    h.startsWith('/lineas') || h.startsWith('/c/') || h.startsWith('/l/') ? '#/lineas' :
    h.startsWith('/spider') ? '#/spider' :
    h.startsWith('/favs') ? '#/favs' :
    h.startsWith('/settings') ? '#/settings' : '';
  $$('#bottomnav button').forEach((b) => {
    const on = b.dataset.nav === active;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}
function crumb(items) {
  return `<nav class="breadcrumb" aria-label="Ruta de navegación">${items.map((it, i) => {
    const sep = i ? `<span class="crumb-sep">${fa('chevron-right')}</span>` : '';
    if (it.href) return `${sep}<a href="${esc(it.href)}">${esc(it.label)}</a>`;
    return `${sep}<b>${esc(it.label)}</b>`;
  }).join('')}</nav>`;
}
function menuItem({ href, name, meta, icon, badges, extra = '' }) {
  return `<a class="menu-item" href="${esc(href)}" ${extra}>
    ${icon ? `<span class="menu-icon">${icon}</span>` : ''}
    <span class="menu-main"><span class="menu-name">${esc(name)}</span>${meta ? `<span class="menu-meta">${esc(meta)}</span>` : ''}${badges || ''}</span>
    <span class="menu-chevron">${fa('chevron-right')}</span>
  </a>`;
}
function listMore(id, shown, total, key) {
  if (shown >= total) return '';
  return `<button class="more-btn" data-act="more" data-key="${esc(key)}" data-total="${total}">Mostrar todas (${total - shown} más)</button>`;
}
function emptyState(icon, title, msg) {
  return `<div class="empty"><div class="empty-icon">${icon}</div><h3>${esc(title)}</h3><p>${esc(msg)}</p></div>`;
}
function attachClear(input) {
  if (!input) return;
  const wrap = input.closest('.search'); if (!wrap) return;
  let btn = wrap.querySelector('.search-clear');
  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-clear';
    btn.setAttribute('aria-label', 'Limpiar búsqueda');
    btn.innerHTML = svg('i-x');
    btn.addEventListener('click', () => {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });
    wrap.appendChild(btn);
  }
  const sync = () => { btn.style.display = input.value ? 'grid' : 'none'; };
  input.addEventListener('input', sync);
  sync();
}
function lineRow(l, meta) {
  const title = lineLabel(l.code);
  return `<div class="line-row">
    <a class="menu-item line-row-main" href="#/l/${enc(l.code)}">
      <span class="menu-main"><span class="menu-name">${esc(title)}</span><span class="menu-meta">${esc(meta || '')}</span></span>
      <span class="menu-chevron">${fa('chevron-right')}</span>
    </a>
    <a class="btn ghost line-map-btn" href="#/map/${enc(l.code)}" title="Mapa de paradas de ${esc(title)}" aria-label="Mapa de paradas de ${esc(title)}">${fa('map-location-dot')}<span>Mapa</span></a>
  </div>`;
}

/* ── catálogo / geo ─────────────────────────────────────────────────── */
async function ensureCatalog() {
  if (state.catalog) return state.catalog;
  loading('Cargando catálogo…');
  state.catalog = await api('/api/catalog');
  return state.catalog;
}
async function loadGeoLocalities() {
  if (state.geoLocalities) return state.geoLocalities;
  const d = await api('/api/geo/localities');
  state.geoLocalities = d.localities;
  return d.localities;
}
function geoLocality(key) { return (state.geoLocalities || []).find((l) => l.key === key) || null; }
async function getGeoCalles(locKey) {
  if (state.geoCalles?.locality?.key === locKey) return state.geoCalles;
  const d = await api(`/api/geo/calles?locality=${enc(locKey)}`);
  state.geoCalles = d;
  return d;
}
async function getGeoInters(locKey, calleKey) {
  const k = `${locKey}|${calleKey}`;
  if (state.geoInters?.key === k) return state.geoInters;
  const d = await api(`/api/geo/inters?locality=${enc(locKey)}&calle=${enc(calleKey)}`);
  state.geoInters = { ...d, key: k };
  return state.geoInters;
}
async function getGeoStops(locKey, calleKey, interKey) {
  const k = `${locKey}|${calleKey}|${interKey}`;
  if (state.geoStops?.key === k) return state.geoStops;
  const d = await api(`/api/geo/stops?locality=${enc(locKey)}&calle=${enc(calleKey)}&inter=${enc(interKey)}`);
  state.geoStops = { ...d, key: k };
  return state.geoStops;
}

/* ── router ─────────────────────────────────────────────────────────── */
async function render() {
  clearTimers();
  state.renderSeq += 1;
  const h = location.hash.replace(/^#/, '') || '/';
  setNav(h);
  try {
    await ensureCatalog();
    const parts = h.split('/').filter(Boolean).map(dec);
    if (!parts.length) return renderHome();
    if ((parts[0] === 'g' || parts[0] === 'favs') && !state.geoLocalities) await loadGeoLocalities();
    switch (parts[0]) {
      case 'g':
        if (parts[4] === 'all') return renderGeoAllArrivals(parts[1], parts[2], parts[3]);
        if (parts[4] && parts[5]) return renderGeoLineArrival(parts[1], parts[2], parts[3], parts[4], parts.slice(5).join('/'));
        if (parts[3]) return renderGeoDirections(parts[1], parts[2], parts[3]);
        if (parts[2]) return renderGeoInters(parts[1], parts[2]);
        return renderGeoCalles(parts[1]);
      case 'lineas': return renderLineas();
      case 'c':
        if (parts[2]) state.locFilter = parts[2];
        return renderCompany(parts[1]);
      case 'l':
        if (parts[2] === 'advanced') {
          if (parts[4]) return renderParadas(parts[1], parts[3], parts[4]);
          if (parts[3]) return renderCalle(parts[1], parts[3]);
          return renderAdvanced(parts[1]);
        }
        return renderLine(parts[1]);
      case 's': return renderStop(parts[1], parts.slice(2).join('/'));
      case 'map': return renderMap(parts[1]);
      case 'nearby': return renderNearby(parts[1]);
      case 'spider': return renderSpider();
      case 'track': return renderTracker(parts[1], parts[2], parts[3], parts[4]);
      case 'favs': return renderFavs();
      case 'settings': return renderSettings();
      default: return renderHome();
    }
  } catch (e) {
    if (e.status === 503 && (e.data?.building || e.data?.ready === false)) return renderGeoBuilding(e.data);
    errorBox(e.message);
  }
}

/* ── home: elegir localidad ─────────────────────────────────────────── */
async function renderHome() {
  const seq = state.renderSeq;
  setHeader('EFS-CLL', 'Arribos en tiempo real', false, null);
  state.screen = 'home';
  try {
    await loadGeoLocalities();
  } catch (e) {
    if (e.status === 503) return renderGeoBuilding(e.data);
    throw e;
  }
  if (seq !== state.renderSeq) return;
  const locs = state.geoLocalities;
  const recents = load('efs-cll.recents', []).map((k) => locs.find((l) => l.key === k)).filter(Boolean);
  const companies = activeCompanies();
  const lines = Object.values(state.catalog.lines).filter((l) => !l.disabled);
  const favMini = corners.slice(0, 4);
  app.innerHTML = `<div class="home-page">
    <section>
      <div class="step-head">
        <div class="step-title">Elegí una localidad</div>
        <div class="step-meta">${locs.length} localidades · ${lines.length} líneas · ${companies.length} empresas</div>
      </div>
      <div class="quick-grid">
        <button class="quick quick-blue" data-act="geo-near">${svg('i-loc')}<span>Cerca mío</span></button>
        <a class="quick quick-amber" href="#/favs">${svg('i-star')}<span>Favoritos</span></a>
        <a class="quick quick-slate" href="#/lineas">${svg('i-bus')}<span>Por línea</span></a>
      </div>
      ${recents.length ? `<div class="step-meta" style="margin:-2px 0 6px">Recientes</div><div class="chips" aria-label="Localidades recientes">${recents.map((l) => `<button class="chip" data-act="locality" data-key="${esc(l.key)}">${esc(l.name)}</button>`).join('')}</div>` : ''}
      <div class="list-tools">
        <div class="search">${svg('i-search')}<input id="q" type="search" autocomplete="off" placeholder="Buscar localidad, calle o barrio…" value="${esc(state.homeQ)}" aria-label="Buscar localidad o calle"></div>
        <div class="search-hint" id="search-hint">Buscá por nombre de localidad o de calle.</div>
      </div>
      <div id="loc-list"></div>
      <div id="street-hits"></div>
    </section>
    <aside class="side-panel">
      <div class="panel-card">
        <div class="panel-title">Tu ubicación</div>
        <p class="small muted">Encontrá el cruce más cercano y entrá directo a los arribos.</p>
        <button class="btn block" data-act="geo-near">${svg('i-loc')} Usar mi ubicación</button>
        <div id="near-result" class="small muted" style="margin-top:8px"></div>
      </div>
      <div class="panel-card">
        <div class="panel-title">Cruces guardados</div>
        ${favMini.length ? `<div class="fav-mini">${favMini.map((c) => `<a href="#/g/${enc(c.locality)}/${enc(c.calle)}/${enc(c.inter)}"><b>${esc(c.calleName)} y ${esc(c.interName)}</b><span>${esc(c.localityName)}</span></a>`).join('')}</div>` : `<p class="small muted" style="margin:0">Todavía no guardaste cruces. Marcá la ${fa('star', 'regular')} en un cruce o en una parada.</p>`}
      </div>
      <div class="panel-card">
        <div class="panel-title">Cómo funciona</div>
        <p class="small muted" style="margin:0 0 7px"><b>1.</b> Elegí localidad.</p>
        <p class="small muted" style="margin:0 0 7px"><b>2.</b> Elegí calle.</p>
        <p class="small muted" style="margin:0 0 7px"><b>3.</b> Elegí intersección y dirección.</p>
        <p class="small muted" style="margin:0"><b>4.</b> Mirá los arribos en vivo.</p>
      </div>
    </aside>
  </div>`;
  const input = $('#q');
  input.oninput = () => {
    state.homeQ = input.value;
    state.homeHits = null;
    drawLocalityList();
    clearTimeout(renderHome._t);
    if (fold(input.value).length >= 2) renderHome._t = setTimeout(() => searchStreets(input.value), 180);
    else $('#street-hits').innerHTML = '';
  };
  input.onkeydown = (e) => { if (e.key === 'Escape') { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); } };
  attachClear(input);
  drawLocalityList();
  if (fold(state.homeQ).length >= 2) searchStreets(state.homeQ);
  fillDistances();
}
function drawLocalityList() {
  const el = $('#loc-list'); if (!el) return;
  const q = fold(state.homeQ);
  let list = state.geoLocalities || [];
  if (q) list = list.filter((l) => fold(l.name).includes(q) || fold(l.key).includes(q));
  list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'es'));
  if (!list.length) {
    el.innerHTML = state.homeHits?.calles?.length ? '' : emptyState(fa('magnifying-glass'), 'Sin localidades', 'Probá con otro nombre o buscá una calle.');
    return;
  }
  el.innerHTML = `<div class="menu-list cols">${list.map((l) => menuItem({
    href: `#/g/${enc(l.key)}`,
    name: l.name,
    meta: `${l.stops} paradas · ${l.streets} calles · ${l.lines} líneas`,
    icon: svg('i-loc'),
    extra: `data-remember="${esc(l.key)}"`,
  })).join('')}</div>`;
}
async function searchStreets(q) {
  const box = $('#street-hits'); if (!box) return;
  box.innerHTML = '<div class="loading"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>Buscando calles…</div>';
  try {
    const d = await api(`/api/geo/search?q=${enc(q)}`);
    if (fold(state.homeQ) !== fold(q)) return;
    state.homeHits = d;
    drawLocalityList();
    if (!d.calles.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="step-head" style="margin-top:4px"><div class="step-title">Calles encontradas</div><div class="step-meta">${Math.min(12, d.calles.length)} de ${d.calles.length} coincidencias</div></div>
      <div class="menu-list">${d.calles.slice(0, 12).map((x) => menuItem({
        href: `#/g/${enc(x.locality.key)}/${enc(x.calle.key)}`,
        name: x.calle.name,
        meta: `${x.locality.name} · ${x.calle.stops} paradas · ${x.calle.lines.length} líneas`,
        icon: svg('i-road'),
        extra: `data-remember="${esc(x.locality.key)}"`,
      })).join('')}</div>`;
  } catch { box.innerHTML = ''; }
}
function renderGeoBuilding(status) {
  setHeader('Preparando calles', 'Un momento…', false, null);
  if (status?.error) {
    app.innerHTML = `<div class="flow-page"><div class="error-box"><b>No se pudo armar el índice</b><p class="small" style="margin:6px 0 12px">${esc(status.error)}</p><button class="btn" onclick="location.reload()">Reintentar</button></div></div>`;
    return;
  }
  const done = status?.done || 0, total = status?.total || 0;
  app.innerHTML = `<div class="flow-page"><div class="card" style="text-align:center;padding:28px">
    <i class="fa-solid fa-spinner fa-spin" aria-hidden="true" style="font-size:26px;color:var(--brand);margin:0 auto 14px;display:block"></i>
    <h2 style="margin:0 0 6px;font-size:19px">Armando el índice de calles</h2>
    <p class="muted small">Se consultan las paradas de todas las líneas activas. Tarda unos segundos y queda guardado.</p>
    ${total ? `<p class="small"><b>${done}</b> / ${total} líneas</p>` : `<p class="small">${status?.stops || 0} paradas indexadas</p>`}
    <button class="btn ghost" onclick="location.reload()">Reintentar</button>
  </div></div>`;
  addTimer(setTimeout(() => render(), 1600));
}

/* ── flow: calles ───────────────────────────────────────────────────── */
async function renderGeoCalles(locKey) {
  const seq = state.renderSeq;
  setHeader('Calles', 'Elegí una calle', true, null);
  state.screen = 'calles';
  const loc = geoLocality(locKey);
  if (!loc) throw new Error('Localidad no encontrada');
  state.flow = { locality: loc, calle: null, inter: null };
  state.calleQ = '';
  loading('Cargando calles…');
  const d = await getGeoCalles(loc.key);
  if (seq !== state.renderSeq) return;
  setHeader(loc.name, `${d.calles.length} calles`, true, null);
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Localidades', href: '#/' }, { label: loc.name }])}
    <div class="step-head">
      <div class="step-title">Elegí una calle</div>
      <div class="step-meta">${d.calles.length} calles · ${loc.stops} paradas · ${loc.lines} líneas</div>
    </div>
    <div class="quick-grid">
      <button class="quick quick-blue" data-act="geo-near">${svg('i-loc')}<span>Cerca mío</span></button>
      <a class="quick quick-amber" href="#/favs">${svg('i-star')}<span>Favoritos</span></a>
      <a class="quick quick-slate" href="#/lineas">${svg('i-bus')}<span>Por línea</span></a>
    </div>
    <div class="list-tools"><div class="search">${svg('i-search')}<input id="q" type="search" autocomplete="off" placeholder="Buscar calle…" aria-label="Buscar calle"></div></div>
    <div id="calle-list"></div>
  </div>`;
  const input = $('#q');
  input.oninput = () => { state.calleQ = input.value; state.listLimits.calles = 120; drawCalles(); };
  attachClear(input);
  drawCalles();
}
function drawCalles() {
  const el = $('#calle-list'); if (!el) return;
  const q = fold(state.calleQ);
  const all = (state.geoCalles?.calles || []).filter((c) => !q || fold(c.name).includes(q) || fold(c.key).includes(q));
  const limit = state.listLimits.calles || 120;
  const list = all.slice(0, limit);
  el.innerHTML = list.length ? `<div class="menu-list cols">${list.map((c) => menuItem({
    href: `#/g/${enc(state.flow.locality.key)}/${enc(c.key)}`,
    name: c.name,
    meta: `${c.stops} paradas · ${c.inters} intersecciones · ${c.lines.length} líneas`,
    icon: svg('i-road'),
  })).join('')}</div>${listMore('calle-list', list.length, all.length, 'calles')}` : emptyState(fa('magnifying-glass'), 'Sin calles', 'Probá con otro nombre.');
}

/* ── flow: intersecciones ───────────────────────────────────────────── */
async function renderGeoInters(locKey, calleKey) {
  const seq = state.renderSeq;
  setHeader('Intersecciones', 'Elegí la esquina', true, null);
  state.screen = 'inters';
  const loc = geoLocality(locKey);
  if (!loc) throw new Error('Localidad no encontrada');
  state.flow = { locality: loc, calle: { key: calleKey, name: calleKey }, inter: null };
  state.interQ = '';
  loading('Cargando intersecciones…');
  const d = await getGeoInters(loc.key, calleKey);
  if (seq !== state.renderSeq) return;
  state.flow.calle = d.calle;
  setHeader(`${d.calle.name}`, loc.name, true, null);
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Localidades', href: '#/' }, { label: loc.name, href: `#/g/${enc(loc.key)}` }, { label: d.calle.name }])}
    <div class="step-head">
      <div class="step-title">Elegí la intersección</div>
      <div class="step-meta">${d.inters.length} intersecciones · ${d.calle.stops} paradas · ${d.calle.lines.length} líneas</div>
    </div>
    <div class="list-tools"><div class="search">${svg('i-search')}<input id="q" type="search" autocomplete="off" placeholder="Buscar intersección…" aria-label="Buscar intersección"></div></div>
    <div id="inter-list"></div>
  </div>`;
  const input = $('#q');
  input.oninput = () => { state.interQ = input.value; state.listLimits.inters = 120; drawInters(); };
  attachClear(input);
  drawInters();
}
function drawInters() {
  const el = $('#inter-list'); if (!el) return;
  const q = fold(state.interQ);
  const all = (state.geoInters?.inters || []).filter((x) => !q || fold(x.name).includes(q) || fold(x.key).includes(q));
  const limit = state.listLimits.inters || 120;
  const list = all.slice(0, limit);
  el.innerHTML = list.length ? `<div class="menu-list cols">${list.map((x) => menuItem({
    href: `#/g/${enc(state.flow.locality.key)}/${enc(state.flow.calle.key)}/${enc(x.key)}`,
    name: x.name,
    meta: `${x.stops} paradas · ${x.lines.length} líneas`,
    icon: svg('i-cross'),
    badges: `<span class="menu-badges">${x.lines.slice(0, 5).map((l) => linePill(l, true)).join('')}${x.lines.length > 5 ? `<span class="badge">+${x.lines.length - 5}</span>` : ''}</span>`,
  })).join('')}</div>${listMore('inter-list', list.length, all.length, 'inters')}` : emptyState(fa('magnifying-glass'), 'Sin intersecciones', 'Probá con otro nombre.');
}

/* ── flow: direcciones ──────────────────────────────────────────────── */
async function renderGeoDirections(locKey, calleKey, interKey) {
  const seq = state.renderSeq;
  setHeader('Direcciones', 'Elegí una dirección', true, null);
  state.screen = 'directions';
  const loc = geoLocality(locKey);
  if (!loc) throw new Error('Localidad no encontrada');
  loading('Cargando direcciones…');
  const d = await getGeoStops(loc.key, calleKey, interKey);
  if (seq !== state.renderSeq) return;
  state.flow = { locality: loc, calle: d.calle, inter: d.inter };
  const fav = isFavCorner(loc.key, d.calle.key, d.inter.key);
  setHeader(`${d.calle.name} y ${d.inter.name}`, loc.name, true, fav ? 'star-on' : 'star');
  state.favContext = { type: 'corner', locality: loc.key, calle: d.calle.key, inter: d.inter.key, localityName: loc.name, calleName: d.calle.name, interName: d.inter.name, lines: d.inter.lines };
  const stops = [...d.inter.stops].sort((a, b) => {
    const na = Number(a.line), nb = Number(b.line);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return String(a.bandera || '').localeCompare(String(b.bandera || ''), 'es');
  });
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Localidades', href: '#/' }, { label: loc.name, href: `#/g/${enc(loc.key)}` }, { label: d.calle.name, href: `#/g/${enc(loc.key)}/${enc(d.calle.key)}` }, { label: d.inter.name }])}
    <div class="step-head">
      <div class="step-title">Elegí la dirección</div>
      <div class="step-meta">${stops.length} paradas · ${d.inter.lines.length} líneas · ${loc.name}</div>
    </div>
    ${stops.length > 1 ? `<a class="dir-primary" href="#/g/${enc(loc.key)}/${enc(d.calle.key)}/${enc(d.inter.key)}/all">
      <span class="row">${svg('i-bus')} Ver todos los arribos del cruce</span><span>${fa('chevron-right')}</span></a>` : ''}
    <div class="dir-list">${stops.map((s) => {
      const l = lineOf(s.line);
      const color = l ? companyColor(l.company) : '#334155';
      return `<a class="dir-card" style="--c:${color}" href="#/g/${enc(loc.key)}/${enc(d.calle.key)}/${enc(d.inter.key)}/${enc(s.line)}/${enc(s.id)}">
        <span class="dir-rail"></span>
        <span class="dir-line"><b>${esc(lineLabel(s.line))}</b><span>${esc(l?.company ? companyName(l.company) : s.company)}</span></span>
        <span class="dir-main">
          <span class="dir-label">${esc(s.bandera || 'Sin bandera')}</span>
          <span class="dir-meta">Parada ${esc(s.id)}${distOf(s.lat, s.lon) ? ' · ' + esc(distOf(s.lat, s.lon)) : ''}</span>
        </span>
        <span class="dir-chevron">${fa('chevron-right')}</span>
      </a>`;
    }).join('')}</div>
    <div class="actions" style="margin-top:14px">
      <button class="btn ghost" data-act="fav-corner">${fav ? fa('star') : fa('star', 'regular')} ${fav ? 'Guardado' : 'Guardar cruce'}</button>
      <button class="btn ghost" data-act="share-corner">${fa('share-nodes')} Compartir</button>
    </div>
  </div>`;
  fillDistances();
}

/* ── arribos ────────────────────────────────────────────────────────── */
function arrivalCard(a, showLine) {
  const l = lineOf(a.line);
  const color = l ? companyColor(l.company) : '#334155';
  const eta = etaParts(a.arribo);
  const age = gpsAge(a.gps);
  const fav = buses.some((b) => String(b.line) === String(a.line) && String(b.coche) === String(a.coche));
  const distance = distOf(a.lat, a.lon);
  return `<article class="arrival-card" style="--c:${color}">
    <div class="arrival-top">
      <div style="min-width:0">
        ${showLine ? `<div class="row wrap" style="gap:6px;margin-bottom:4px">${linePill(a.line)}<span class="company-pill">${esc(companyName(a.company || l?.company))}</span></div>` : ''}
        <div class="arrival-bandera">${esc(a.bandera || 'Sin bandera')}</div>
        <div class="arrival-sub">${esc(companyName(a.company || l?.company))}${a.stop ? ` · Parada ${esc(a.stop.id)}` : ''}</div>
      </div>
      <div class="arrival-eta">${esc(eta.big)}${eta.unit ? `<small>${esc(eta.unit)} aprox.</small>` : `<small>${esc(eta.raw || '')}</small>`}</div>
    </div>
    <div class="arrival-grid">
      <div class="field"><span>Coche</span><b>${esc(a.coche || '—')}</b></div>
      <div class="field wide"><span>Chofer</span><b>${esc(a.chofer || '—')}</b></div>
      <div class="field"><span>Desvío</span><b>${esc(a.desvio || '—')}</b></div>
      <div class="field"><span>GPS</span><b><span class="badge ${age.cls}">${esc(age.text)}</span></b></div>
      ${distance ? `<div class="field"><span>Distancia</span><b>${esc(distance)}</b></div>` : ''}
      ${a.adaptado ? `<div class="field"><span>Accesibilidad</span><b>${fa('wheelchair')} Adaptado</b></div>` : ''}
    </div>
    <div class="arrival-actions">
      ${a.coche ? `<a class="btn" href="#/track/${enc(a.line)}/${enc(a.coche)}">${svg('i-bus')} Seguir</a>` : ''}
      ${isNum(a.lat) && isNum(a.lon) ? `<button class="btn ghost" data-act="open-map" data-lat="${a.lat}" data-lon="${a.lon}">${fa('location-dot')} Ver ubicación</button>` : ''}
      ${a.coche ? `<button class="btn ghost" data-act="fav-bus" data-line="${esc(a.line)}" data-coche="${esc(a.coche)}" data-bandera="${esc(a.bandera || '')}">${fav ? fa('star') : fa('star', 'regular')} Coche</button>` : ''}
      <button class="btn ghost" data-act="share-bus" data-line="${esc(a.line)}" data-coche="${esc(a.coche || '')}" data-bandera="${esc(a.bandera || '')}" data-lat="${a.lat ?? ''}" data-lon="${a.lon ?? ''}">${fa('share-nodes')} Compartir</button>
    </div>
  </article>`;
}
function arrivalsBody() {
  const st = state.arrivals;
  if (!st) return '';
  const all = (st.data?.buses || []).filter((a) => !st.filter || String(a.line) === String(st.filter));
  if (!all.length) {
    return emptyState(fa('bus'), 'No hay arribos ahora', st.data?.mensaje && st.data.mensaje !== 'ok' ? st.data.mensaje : 'Probá actualizar en unos segundos.');
  }
  const lines = [...new Set((st.data?.buses || []).map((a) => String(a.line)))];
  const chips = lines.length > 1 ? `<div class="chips"><button class="chip ${!st.filter ? 'on' : ''}" data-act="arrival-filter" data-line="">Todas (${lines.length})</button>${lines.map((l) => `<button class="chip ${st.filter === l ? 'on' : ''}" data-act="arrival-filter" data-line="${esc(l)}">${esc(lineLabel(l))} (${(st.data.buses.filter((b) => String(b.line) === l)).length})</button>`).join('')}</div>` : '';
  return `${chips}${all.map((a) => arrivalCard(a, lines.length > 1 || st.mode === 'all')).join('')}`;
}
function renderArrivalsShell(hero, crumbHtml = '') {
  app.innerHTML = `<div class="flow-page">
    ${crumbHtml}
    ${hero}
    <div class="refresh-line"><span id="arrival-updated">Actualizando…</span><span class="refresh-bar"><i id="arrival-progress"></i></span></div>
    <div id="arrivals-body">${arrivalsBody()}</div>
  </div>`;
  fillDistances();
  updateArrivalProgress();
}
function updateArrivalProgress() {
  const bar = $('#arrival-progress'); if (bar) bar.style.width = `${Math.max(0, Math.min(100, state.countdown / 25 * 100))}%`;
  const upd = $('#arrival-updated');
  if (upd) upd.textContent = state.arrivals?.ts ? `Actualizado ${shortDate(state.arrivals.ts)} · se refresca solo` : 'Actualizando…';
}
function startArrivalClock() {
  if (state.arrivalTick) clearInterval(state.arrivalTick);
  state.countdown = 25;
  updateArrivalProgress();
  state.arrivalTick = setInterval(() => {
    if (document.hidden) return;
    state.countdown -= 1;
    if (state.countdown <= 0) { state.countdown = 25; refreshArrivals(); }
    updateArrivalProgress();
  }, 1000);
  addTimer(state.arrivalTick);
}
async function refreshArrivals() {
  const st = state.arrivals; if (!st) return;
  try {
    let data;
    if (st.demo) data = { ok: true, mensaje: 'demo', buses: mockBuses(st.lineCode) };
    else if (st.mode === 'all') {
      const d = await api(`/api/geo/arrivals?locality=${enc(st.loc.key)}&calle=${enc(st.calle.key)}&inter=${enc(st.inter.key)}`);
      data = d;
    } else {
      const d = await api(`/api/arrivals?line=${enc(st.lineCode)}&stop=${enc(st.stop.id)}`);
      data = { ...d, buses: (d.arrivals || []).map((a) => ({ ...a, line: st.lineCode, company: st.line?.company, stop: st.stop, eta: etaMinutes(a.arribo) })) };
    }
    if (!document.querySelector('#arrivals-body')) return;
    st.data = data;
    st.ts = Date.now();
    const body = $('#arrivals-body');
    if (body) body.innerHTML = arrivalsBody();
    updateArrivalProgress();
    if (!data.ok && data.mensaje) toast(data.mensaje);
  } catch (e) {
    const upd = $('#arrival-updated'); if (upd) upd.textContent = 'Sin conexión · reintentando';
  }
}
function gpsNow() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function mockBuses(lineCode) {
  return [
    { line: lineCode || '98', company: 'moqsa', bandera: 'HACIA CAPITAL', arribo: '3 min. aprox.', coche: '262', chofer: '2334.1 - GAMBARTE H.', desvio: '-04:53', gps: gpsNow(), adaptado: false, lat: -34.754, lon: -58.2124, eta: 3 },
    { line: lineCode || '98', company: 'moqsa', bandera: 'HACIA PROVINCIA', arribo: 'Arribando', coche: '228', chofer: '1900 - PEREZ RAMON', desvio: '+01:10', gps: gpsNow(), adaptado: true, lat: -34.75, lon: -58.22, eta: 0 },
  ];
}

/* ── arribos: cruce completo ────────────────────────────────────────── */
async function renderGeoAllArrivals(locKey, calleKey, interKey) {
  const seq = state.renderSeq;
  setHeader('Arribos del cruce', 'Todas las líneas', true, null);
  state.screen = 'arrivals';
  const loc = geoLocality(locKey);
  if (!loc) throw new Error('Localidad no encontrada');
  loading('Consultando todas las líneas…');
  const [stops, data] = await Promise.all([
    getGeoStops(loc.key, calleKey, interKey),
    api(`/api/geo/arrivals?locality=${enc(loc.key)}&calle=${enc(calleKey)}&inter=${enc(interKey)}`),
  ]);
  if (seq !== state.renderSeq) return;
  state.flow = { locality: loc, calle: stops.calle, inter: stops.inter };
  state.arrivals = { mode: 'all', loc, calle: stops.calle, inter: stops.inter, data, ts: Date.now(), filter: null };
  const fav = isFavCorner(loc.key, stops.calle.key, stops.inter.key);
  setHeader(`${stops.calle.name} y ${stops.inter.name}`, `${data.buses.length} coches · ${data.stops} paradas`, true, fav ? 'star-on' : 'star');
  state.favContext = { type: 'corner', locality: loc.key, calle: stops.calle.key, inter: stops.inter.key, localityName: loc.name, calleName: stops.calle.name, interName: stops.inter.name, lines: stops.inter.lines };
  const hero = `<div class="stop-hero" style="--c:${banderaColor('CAPITAL')}">
    <div class="hero-top"><span class="company-pill">${fa('location-dot')} ${esc(loc.name)}</span><span class="badge brand">Cruce</span><span class="badge">${data.stops} paradas</span></div>
    <div class="hero-title">${esc(stops.calle.name)} y ${esc(stops.inter.name)}</div>
    <div class="hero-address">${stops.inter.lines.slice(0, 8).map((l) => linePill(l, true)).join(' ')} ${stops.inter.lines.length > 8 ? `<span class="badge">+${stops.inter.lines.length - 8}</span>` : ''}</div>
    <div class="hero-actions">
      <button class="btn" data-act="refresh-arrivals">${svg('i-refresh')} Actualizar</button>
      <button class="btn ghost" data-act="share-corner">${fa('share-nodes')} Compartir</button>
      <a class="btn ghost" href="#/g/${enc(loc.key)}/${enc(stops.calle.key)}/${enc(stops.inter.key)}">${fa('arrow-left')} Direcciones</a>
    </div>
  </div>`;
  const crumbHtml = crumb([
    { label: 'Localidades', href: '#/' }, { label: loc.name, href: `#/g/${enc(loc.key)}` },
    { label: stops.calle.name, href: `#/g/${enc(loc.key)}/${enc(stops.calle.key)}` },
    { label: `${stops.calle.name} y ${stops.inter.name}` },
  ]);
  renderArrivalsShell(hero, crumbHtml);
  startArrivalClock();
}

/* ── arribos: una línea / parada ────────────────────────────────────── */
async function renderGeoLineArrival(locKey, calleKey, interKey, lineCode, stopId) {
  const seq = state.renderSeq;
  setHeader('Arribos', 'Línea y parada', true, null);
  state.screen = 'arrivals';
  const loc = geoLocality(locKey);
  if (!loc) throw new Error('Localidad no encontrada');
  loading('Consultando arribos…');
  const stops = await getGeoStops(loc.key, calleKey, interKey);
  if (seq !== state.renderSeq) return;
  const stop = stops.inter.stops.find((s) => String(s.id) === String(stopId) && String(s.line) === String(lineCode)) || stops.inter.stops.find((s) => String(s.id) === String(stopId));
  if (!stop) throw new Error('Parada no encontrada en este cruce');
  await renderLineArrivals(lineCode, stop, {
    loc, calle: stops.calle, inter: stops.inter,
    crumb: crumb([
      { label: 'Localidades', href: '#/' }, { label: loc.name, href: `#/g/${enc(loc.key)}` },
      { label: stops.calle.name, href: `#/g/${enc(loc.key)}/${enc(stops.calle.key)}` },
      { label: stops.inter.name, href: `#/g/${enc(loc.key)}/${enc(stops.calle.key)}/${enc(stops.inter.key)}` },
      { label: lineLabel(lineCode) },
    ]),
  });
}
async function renderLineArrivals(lineCode, stop, opts = {}) {
  const seq = state.renderSeq;
  const l = lineOf(lineCode);
  if (!l) throw new Error('Línea no encontrada');
  state.line = l;
  state.stop = stop;
  const key = `${lineCode}|${stop.id}`;
  loading('Consultando arribos…');
  let data;
  if (state.demo) data = { ok: true, mensaje: 'demo', arrivals: mockBuses(lineCode) };
  else data = await api(`/api/arrivals?line=${enc(lineCode)}&stop=${enc(stop.id)}`);
  if (seq !== state.renderSeq) return;
  const busesList = (data.arrivals || data.buses || []).map((a) => ({ ...a, line: lineCode, company: l.company, stop, eta: etaMinutes(a.arribo) }));
  state.arrivals = {
    mode: 'line', line: l, lineCode, stop, loc: opts.loc || null, calle: opts.calle || null, inter: opts.inter || null,
    data: { ...data, buses: busesList }, ts: Date.now(), filter: null, demo: state.demo,
  };
  const fav = favs.some((f) => String(f.line) === String(lineCode) && String(f.stop) === String(stop.id));
  setHeader(l.desc || lineCode, opts.inter ? `${opts.calle?.name || ''} y ${opts.inter.name}` : companyName(l.company), true, fav ? 'star-on' : 'star');
  state.favContext = { type: 'stop', line: lineCode, stop: stop.id, name: stop.name, bandera: stop.bandera, lat: stop.lat, lon: stop.lon, company: l.company };
  const hero = `<div class="stop-hero" style="--c:${companyColor(l.company)}">
    <div class="hero-top">${linePill(lineCode)}<span class="company-pill">${esc(companyName(l.company))}</span></div>
    <div class="hero-title">${esc(stop.bandera || stop.name || stop.id)}</div>
    <div class="hero-address">${[
      opts.calle ? `<b>${esc(opts.calle.name)} y ${esc(opts.inter?.name || '')}</b>` : '',
      opts.loc?.name ? esc(opts.loc.name) : '',
      `${esc(stop.name || '')} · Parada ${esc(stop.id)}`,
    ].filter(Boolean).join('<br>')}</div>
    <div class="hero-actions">
      <button class="btn" data-act="refresh-arrivals">${svg('i-refresh')} Actualizar</button>
      <a class="btn ghost" href="#/map/${enc(lineCode)}">${fa('map-location-dot')} Mapa</a>
      <button class="btn ghost" data-act="share-stop">${fa('share-nodes')} Compartir</button>
      <button class="btn ghost" data-act="fav-stop">${fav ? fa('star') + ' Guardado' : fa('star', 'regular') + ' Guardar parada'}</button>
    </div>
  </div>`;
  renderArrivalsShell(hero, opts.crumb || '');
  startArrivalClock();
}

/* ── favoritos ──────────────────────────────────────────────────────── */
function isFavCorner(loc, calle, inter) {
  return corners.some((c) => c.locality === loc && c.calle === calle && c.inter === inter);
}
function toggleFavCorner(ctx) {
  if (!ctx) return;
  const i = corners.findIndex((c) => c.locality === ctx.locality && c.calle === ctx.calle && c.inter === ctx.inter);
  if (i >= 0) { corners.splice(i, 1); toast('Cruce quitado'); }
  else { corners.push({ ...ctx }); toast('Cruce guardado'); }
  save('efs-cll.corners', corners);
  render();
}
function toggleFavStop(line, stop, name, bandera, lat, lon, company) {
  const i = favs.findIndex((f) => String(f.line) === String(line) && String(f.stop) === String(stop));
  if (i >= 0) { favs.splice(i, 1); toast('Parada quitada'); }
  else { favs.push({ line, stop, name, bandera, lat, lon, company }); toast('Parada guardada'); }
  save('efs-cll.favs', favs);
  render();
}
function toggleFavBus(line, coche, bandera) {
  const i = buses.findIndex((b) => String(b.line) === String(line) && String(b.coche) === String(coche));
  if (i >= 0) { buses.splice(i, 1); toast('Coche quitado'); }
  else { buses.push({ line, coche, bandera, company: lineOf(line)?.company }); toast('Coche guardado'); }
  save('efs-cll.buses', buses);
  render();
}
function renderFavs() {
  setHeader('Favoritos', 'Tus accesos rápidos', true, null);
  state.screen = 'favs';
  const allEmpty = !corners.length && !favs.length && !buses.length;
  app.innerHTML = `<div class="flow-page">
    ${corners.length ? `<div class="step-head"><div class="step-title">Cruces</div><div class="step-meta">${corners.length} guardados</div></div>
      <div class="fav-list">${corners.map((c) => `<div class="fav-row">
        <a class="menu-item" href="#/g/${enc(c.locality)}/${enc(c.calle)}/${enc(c.inter)}">
          <span class="menu-icon amber">${svg('i-cross')}</span><span class="menu-main"><span class="menu-name">${esc(c.calleName)} y ${esc(c.interName)}</span><span class="menu-meta">${esc(c.localityName)} · ${c.lines?.length || 0} líneas</span></span><span class="menu-chevron">${fa('chevron-right')}</span>
        </a>
        <button class="fav-del" data-act="del-corner" data-loc="${esc(c.locality)}" data-calle="${esc(c.calle)}" data-inter="${esc(c.inter)}" aria-label="Quitar">${fa('xmark')}</button>
      </div>`).join('')}</div>` : ''}
    ${favs.length ? `<div class="step-head" style="margin-top:18px"><div class="step-title">Paradas</div><div class="step-meta">${favs.length} guardadas</div></div>
      <div class="fav-list">${favs.map((f) => `<div class="fav-row">
        <a class="menu-item" href="#/s/${enc(f.line)}/${enc(f.stop)}">
          <span class="menu-main"><span class="menu-name">${esc(f.name || f.stop)}</span><span class="menu-meta">${esc(companyName(f.company || lineOf(f.line)?.company))} · Parada ${esc(f.stop)}</span><span class="menu-badges">${linePill(f.line, true)}</span></span><span class="menu-chevron">${fa('chevron-right')}</span>
        </a>
        <button class="fav-del" data-act="del-fav" data-line="${esc(f.line)}" data-stop="${esc(f.stop)}" aria-label="Quitar">${fa('xmark')}</button>
      </div>`).join('')}</div>` : ''}
    ${buses.length ? `<div class="step-head" style="margin-top:18px"><div class="step-title">Coches</div><div class="step-meta">${buses.length} guardados</div></div>
      <div class="fav-list">${buses.map((b) => `<div class="fav-row">
        <a class="menu-item" href="#/track/${enc(b.line)}/${enc(b.coche)}">
          <span class="menu-icon blue">${fa('bus')}</span><span class="menu-main"><span class="menu-name">Coche ${esc(b.coche)}</span><span class="menu-meta">${esc(lineOf(b.line)?.desc || b.line)} · ${esc(companyName(b.company || lineOf(b.line)?.company))}</span></span><span class="menu-chevron">${fa('chevron-right')}</span>
        </a>
        <button class="fav-del" data-act="del-bus" data-line="${esc(b.line)}" data-coche="${esc(b.coche)}" aria-label="Quitar">${fa('xmark')}</button>
      </div>`).join('')}</div>` : ''}
    ${allEmpty ? emptyState(fa('star'), 'Todavía no hay favoritos', 'Guardá un cruce o una parada con la estrella. Aparecerán acá para entrar en un toque.') : ''}
  </div>`;
}

/* ── explorador por empresa / línea ─────────────────────────────────── */
function renderLineas() {
  setHeader('Líneas', 'Empresas y recorridos', true, null);
  state.screen = 'lineas';
  const companies = activeCompanies();
  const lines = Object.values(state.catalog.lines).filter((l) => !l.disabled);
  app.innerHTML = `<div class="flow-page">
    <div class="step-head"><div class="step-title">Elegí una empresa</div><div class="step-meta">${companies.length} empresas · ${lines.length} líneas activas</div></div>
    <div class="list-tools"><div class="search">${svg('i-search')}<input id="q" type="search" autocomplete="off" placeholder="Buscar empresa, línea o ramal…" value="${esc(state.lineSearch)}" aria-label="Buscar línea o empresa"></div></div>
    <div id="lineas-results"></div>
    <div id="companies"><div class="company-grid">${companies.map((c) => `<a class="company-card" href="#/c/${enc(c.id)}">
      <span class="company-card-top"><span class="num">${activeLines(c).length}</span>${companyLogoHtml(c.id)}</span>
      <span class="name">${esc(c.name)}</span>
    </a>`).join('')}</div></div>
  </div>`;
  const input = $('#q');
  const draw = () => {
    state.lineSearch = input.value;
    const q = fold(input.value);
    if (!q) { $('#lineas-results').innerHTML = ''; $('#companies').style.display = ''; return; }
    $('#companies').style.display = 'none';
    const hits = lines.filter((l) => fold(l.desc).includes(q) || fold(l.code).includes(q) || fold(companyName(l.company)).includes(q)).slice(0, 80);
    $('#lineas-results').innerHTML = hits.length ? `<div class="step-head" style="margin-top:6px"><div class="step-title">Líneas encontradas</div><div class="step-meta">${hits.length} resultados</div></div><div class="menu-list">${hits.map((l) => lineRow(l, companyName(l.company) + ((l.locs || []).length ? ' · ' + l.locs.slice(0, 3).join(' · ') : ''))).join('')}</div>` : emptyState(fa('magnifying-glass'), 'Sin resultados', 'Probá con el número de línea o el nombre de la empresa.');
  };
  input.oninput = draw;
  attachClear(input);
  if (state.lineSearch) draw();
}
async function renderCompany(id) {
  const c = state.catalog.companies.find((x) => x.id === id);
  if (!c) throw new Error('Empresa no encontrada');
  state.company = c;
  setHeader(c.name, 'Líneas de la empresa', true, null);
  state.screen = 'company';
  const all = activeLines(c);
  if (!all.length) { app.innerHTML = emptyState(fa('bus'), 'Sin líneas activas', 'Esta empresa no tiene líneas activas en el catálogo.'); return; }
  const locs = [...new Set(all.flatMap((l) => l.locs || []))].sort((a, b) => a.localeCompare(b, 'es'));
  if (state.locFilter && !locs.includes(state.locFilter)) state.locFilter = '';
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Líneas', href: '#/lineas' }, { label: c.name }])}
    <div class="company-hero">
      ${companyLogoHtml(c.id, 'company-logo-lg')}
      <div><b>${esc(c.name)}</b><span>${all.length} líneas activas</span></div>
    </div>
    <div class="step-head"><div class="step-title">Elegí una línea</div><div class="step-meta">${all.length} líneas</div></div>
    <div class="filter"><select id="loc" aria-label="Filtrar por localidad"><option value="">Todas las localidades</option>${locs.map((x) => `<option value="${esc(x)}" ${state.locFilter === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select><a class="btn ghost" href="#/nearby/${enc(c.id)}">${fa('location-dot')} Cerca mío</a></div>
    <div class="list-tools"><div class="search">${svg('i-search')}<input id="q" type="search" autocomplete="off" placeholder="Buscar línea…" aria-label="Buscar línea"></div></div>
    <div id="lines"></div>
  </div>`;
  const draw = () => {
    const q = fold($('#q')?.value || '');
    const loc = $('#loc')?.value || '';
    state.locFilter = loc;
    const list = all.filter((l) => (!loc || (l.locs || []).includes(loc)) && (!q || fold(l.desc).includes(q) || fold(l.code).includes(q)));
    $('#lines').innerHTML = list.length ? `<div class="menu-list">${list.map((l) => lineRow(l, (l.locs || []).slice(0, 4).join(' · ') || 'Sin localidades')).join('')}</div>` : emptyState(fa('magnifying-glass'), 'Sin líneas', 'Probá con otro filtro.');
  };
  $('#loc').onchange = draw;
  $('#q').oninput = draw;
  attachClear($('#q'));
  draw();
}
async function renderLine(code) {
  const seq = state.renderSeq;
  const l = lineOf(code); if (!l) throw new Error('Línea no encontrada');
  if (state.line?.code !== l.code) state.bandera = '';
  state.line = l;
  setHeader(l.desc, companyName(l.company), true, null);
  state.screen = 'line';
  loading('Cargando paradas…');
  const data = await api(`/api/stops?line=${enc(code)}`);
  if (seq !== state.renderSeq) return;
  const stops = data.stops || [];
  const counts = {};
  for (const s of stops) if (s.bandera) counts[s.bandera] = (counts[s.bandera] || 0) + 1;
  const banderas = (data.banderas || [...new Set(stops.map((s) => s.bandera).filter(Boolean))]).filter((b) => (counts[b] || 0) > 0);
  if (!banderas.includes(state.bandera)) state.bandera = '';
  state.listLimits.stops = 120;
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Líneas', href: '#/lineas' }, { label: companyName(l.company), href: `#/c/${enc(l.company)}` }, { label: l.desc }])}
    <div class="line-hero" style="--c:${companyColor(l.company)}">
      <div class="line-badge">${esc(l.desc)}</div>
      <div class="line-info"><b>${esc(companyName(l.company))}</b><span>${(l.locs || []).length ? esc(l.locs.slice(0, 4).join(' · ')) : 'Sin localidades declaradas'}</span></div>
      ${companyLogoHtml(l.company, 'company-logo-sm')}
    </div>
    <div class="actions" style="margin:0 0 12px">
      <a class="btn" href="#/map/${enc(l.code)}">${fa('map-location-dot')} Mapa</a>
      <a class="btn ghost" href="#/track/${enc(l.code)}">${fa('bus')} Rastrear coche</a>
      <a class="btn ghost" href="#/l/${enc(l.code)}/advanced">${fa('magnifying-glass')} Por calle</a>
    </div>
    <div class="stops-controls">
      <div class="chips"><button class="chip ${!state.bandera ? 'on' : ''}" data-act="bandera" data-bandera="">Todos (${stops.length})</button>${banderas.map((b) => `<button class="chip ${state.bandera === b ? 'on' : ''}" data-act="bandera" data-bandera="${esc(b)}">${esc(b)} (${counts[b] || 0})</button>`).join('')}</div>
      <div class="search">${svg('i-search')}<input id="q" type="search" autocomplete="off" placeholder="Buscar parada, calle o ID…" aria-label="Buscar parada"></div>
    </div>
    <div id="stops"></div>
  </div>`;
  const draw = () => {
    const q = fold($('#q')?.value || '');
    const all = stops.filter((s) => (!state.bandera || s.bandera === state.bandera) &&
      (!q || fold(s.name).includes(q) || fold(s.id).includes(q) || fold(s.calle).includes(q) || fold(s.inter).includes(q) || fold(s.bandera).includes(q)));
    const list = all.slice(0, state.listLimits.stops || 120);
    $('#stops').innerHTML = list.length
      ? list.map((s) => stopCard(l, s)).join('') + listMore('stops', list.length, all.length, 'stops')
      : emptyState(fa('magnifying-glass'), 'Sin paradas', 'Probá con otro filtro.');
    fillDistances();
  };
  state.lineDraw = draw;
  $('#q').oninput = () => { state.listLimits.stops = 120; draw(); };
  attachClear($('#q'));
  draw();
}
function stopCard(l, s) {
  const fav = favs.some((f) => String(f.line) === String(l.code) && String(f.stop) === String(s.id));
  const loc = s.calle ? `${s.calle}${s.inter ? ' y ' + s.inter : ''}` : '';
  const dist = distOf(s.lat, s.lon);
  return `<div class="stop-card">
    <div class="stop-main">
      <div class="stop-head">${ramalBadge(s.bandera)}<b class="stop-name">${esc(loc || s.name)}</b></div>
      ${loc ? `<div class="stop-desc">${esc(s.name)}</div>` : ''}
      <div class="stop-meta">${esc(s.id)}${dist ? ' · ' + esc(dist) : ''}</div>
    </div>
    <div class="stop-actions">
      <button class="star ${fav ? '' : 'empty'}" data-act="fav-stop-row" data-line="${esc(l.code)}" data-stop="${esc(s.id)}" data-name="${esc(s.name)}" data-bandera="${esc(s.bandera || '')}" data-lat="${s.lat ?? ''}" data-lon="${s.lon ?? ''}" aria-label="Favorito">${fav ? fa('star') : fa('star', 'regular')}</button>
      <a class="btn" href="#/s/${enc(l.code)}/${enc(s.id)}">Ver</a>
    </div>
  </div>`;
}
async function renderAdvanced(code) {
  const seq = state.renderSeq;
  const l = lineOf(code); if (!l) throw new Error('Línea no encontrada');
  state.line = l;
  setHeader(`Calles · ${l.desc}`, companyName(l.company), true, null);
  state.screen = 'advanced';
  loading('Cargando calles…');
  const data = await api(`/api/calles?line=${enc(code)}`);
  if (seq !== state.renderSeq) return;
  const calles = data.calles || [];
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Líneas', href: '#/lineas' }, { label: l.desc, href: `#/l/${enc(l.code)}` }, { label: 'Por calle' }])}
    <div class="step-head"><div class="step-title">Elegí una calle</div><div class="step-meta">${calles.length} calles de la línea</div></div>
    <div class="list-tools"><div class="search">${svg('i-search')}<input id="q" type="search" autocomplete="off" placeholder="Buscar calle…" aria-label="Buscar calle"></div></div>
    <div id="calles">${calles.map((c) => menuItem({ href: `#/l/${enc(l.code)}/advanced/${enc(c.code)}`, name: c.name, meta: 'Calle', icon: svg('i-road') })).join('') || emptyState(fa('road'), 'Sin calles', 'La línea no devolvió calles.')}</div>
  </div>`;
  $('#q').oninput = (e) => {
    const q = fold(e.target.value);
    $('#calles').innerHTML = calles.filter((c) => fold(c.name).includes(q) || c.code.includes(q)).map((c) => menuItem({ href: `#/l/${enc(l.code)}/advanced/${enc(c.code)}`, name: c.name, meta: 'Calle', icon: svg('i-road') })).join('') || emptyState(fa('magnifying-glass'), 'Sin calles', 'Probá con otro nombre.');
  };
}
async function renderCalle(code, calle) {
  const seq = state.renderSeq;
  const l = lineOf(code); if (!l) throw new Error('Línea no encontrada');
  state.line = l;
  loading('Cargando intersecciones…');
  let calleName = `Calle ${calle}`;
  try {
    const cs = await api(`/api/calles?line=${enc(code)}`);
    const found = (cs.calles || []).find((c) => String(c.code) === String(calle));
    if (found) calleName = found.name;
  } catch {}
  if (seq !== state.renderSeq) return;
  setHeader(calleName, `${l.desc} · intersecciones`, true, null);
  state.screen = 'calle';
  const data = await api(`/api/intersecciones?line=${enc(code)}&calle=${enc(calle)}`);
  if (seq !== state.renderSeq) return;
  const rows = data.intersecciones || [];
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Líneas', href: '#/lineas' }, { label: l.desc, href: `#/l/${enc(l.code)}` }, { label: 'Por calle', href: `#/l/${enc(l.code)}/advanced` }, { label: calleName }])}
    <div class="step-head"><div class="step-title">Elegí la intersección</div><div class="step-meta">${rows.length} intersecciones</div></div>
    <div class="list-tools"><div class="search">${svg('i-search')}<input id="q" type="search" autocomplete="off" placeholder="Buscar intersección…" aria-label="Buscar intersección"></div></div>
    <div id="ints">${rows.map((x) => menuItem({ href: `#/l/${enc(l.code)}/advanced/${enc(calle)}/${enc(x.code)}`, name: x.name, meta: 'Intersección', icon: svg('i-cross') })).join('') || emptyState(fa('right-left'), 'Sin intersecciones', 'La línea no devolvió intersecciones.')}</div>
  </div>`;
  $('#q').oninput = (e) => {
    const q = fold(e.target.value);
    $('#ints').innerHTML = rows.filter((x) => fold(x.name).includes(q)).map((x) => menuItem({ href: `#/l/${enc(l.code)}/advanced/${enc(calle)}/${enc(x.code)}`, name: x.name, meta: 'Intersección', icon: svg('i-cross') })).join('') || emptyState(fa('magnifying-glass'), 'Sin intersecciones', 'Probá con otro nombre.');
  };
}
async function renderParadas(code, calle, int) {
  const seq = state.renderSeq;
  const l = lineOf(code); if (!l) throw new Error('Línea no encontrada');
  state.line = l;
  setHeader('Direcciones', `${l.desc} · paradas`, true, null);
  state.screen = 'paradas';
  loading('Cargando paradas…');
  const data = await api(`/api/paradas?line=${enc(code)}&calle=${enc(calle)}&int=${enc(int)}`);
  if (seq !== state.renderSeq) return;
  const rows = data.paradas || [];
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Líneas', href: '#/lineas' }, { label: l.desc, href: `#/l/${enc(l.code)}` }, { label: 'Por calle', href: `#/l/${enc(l.code)}/advanced` }, { label: 'Elegí la dirección' }])}
    <div class="step-head"><div class="step-title">Elegí la dirección</div><div class="step-meta">${rows.length} paradas</div></div>
    <div class="dir-list">${rows.map((p) => {
      const color = companyColor(l.company);
      return `<a class="dir-card" style="--c:${color}" href="#/s/${enc(l.code)}/${enc(p.id)}">
        <span class="dir-rail"></span><span class="dir-line"><b>${esc(l.desc)}</b><span>${esc(companyName(l.company))}</span></span>
        <span class="dir-main"><span class="dir-label">${esc(p.name)}</span><span class="dir-meta">${esc(p.calle || '')}${p.inter ? ' y ' + esc(p.inter) : ''} · Parada ${esc(p.id)}</span></span><span class="dir-chevron">${fa('chevron-right')}</span>
      </a>`;
    }).join('') || emptyState(fa('bus'), 'Sin paradas', 'No hay paradas para esa combinación.')}</div>
  </div>`;
}
async function renderStop(code, stopId) {
  const seq = state.renderSeq;
  const l = lineOf(code); if (!l) throw new Error('Línea no encontrada');
  let stop = { id: stopId, name: stopId };
  try {
    const sd = await api(`/api/stops?line=${enc(code)}`);
    const found = (sd.stops || []).find((s) => String(s.id) === String(stopId));
    if (found) stop = found;
  } catch {}
  if (seq !== state.renderSeq) return;
  await renderLineArrivals(code, stop, { crumb: crumb([{ label: 'Líneas', href: '#/lineas' }, { label: l.desc, href: `#/l/${enc(l.code)}` }, { label: stop.name }]) });
}

/* ── mapa ───────────────────────────────────────────────────────────── */
function tileLayer(map) {
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
}
function stopPopup(s, l) {
  return `<div class="map-popup">
    <div class="row wrap" style="gap:6px;margin-bottom:6px">
      <span class="bandera-badge" style="background:${banderaColor(s.bandera)}">${esc(s.bandera || '—')}</span>
      <span class="badge">${esc(s.id)}</span>
    </div>
    <b class="map-popup-title">${esc(s.calle || s.name)}${s.inter ? ' y ' + esc(s.inter) : ''}</b>
    <div class="small muted" style="margin-bottom:2px">${esc(s.name)}</div>
    <div class="actions">
      <a class="btn sm" href="#/s/${enc(l.code)}/${enc(s.id)}">Ver arribos</a>
      <a class="btn ghost sm" href="#/l/${enc(l.code)}">Línea</a>
    </div>
  </div>`;
}

function fitLineMap(visible) {
  if (!state.map || !state.mapData) return;
  const pts = [];
  for (const s of visible) if (isNum(s.lat) && isNum(s.lon)) pts.push([s.lat, s.lon]);
  for (const p of state.mapData.pts) {
    if (!state.mapBandera || p.bandera === state.mapBandera) pts.push([p.lat, p.lon]);
  }
  if (!pts.length) return;
  if (pts.length === 1) { state.map.setView(pts[0], 15); return; }
  state.map.fitBounds(L.latLngBounds(pts), { padding: [26, 26], maxZoom: 15 });
}

function drawMapStopList(visible) {
  const el = $('#map-stop-list'); if (!el) return;
  const d = state.mapData; if (!d) return;
  if (!visible.length) { el.innerHTML = emptyState(fa('magnifying-glass'), 'Sin paradas', 'Probá con otra bandera o búsqueda.'); return; }
  const limit = state.mapListLimit || 150;
  const list = visible.slice(0, limit);
  el.innerHTML = list.map((s) => `<div class="map-stop-item">
    <button class="map-stop-main" data-act="map-focus" data-stop="${esc(s.id)}">
      <span class="bandera-dot" style="background:${banderaColor(s.bandera)}"></span>
      <span class="map-stop-text">
        <b>${esc(s.calle || s.name)}${s.inter ? ' y ' + esc(s.inter) : ''}</b>
        <span>${esc(s.bandera || '—')} · ${esc(s.name)} · ${esc(s.id)}</span>
      </span>
    </button>
    <a class="btn sm" href="#/s/${enc(d.l.code)}/${enc(s.id)}">Arribos</a>
  </div>`).join('') + (visible.length > list.length ? `<button class="more-btn" data-act="map-more">Mostrar todas (${visible.length - list.length} más)</button>` : '');
}

function drawLineMap(fit) {
  const d = state.mapData;
  if (!d || !state.map) return;
  const band = state.mapBandera || '';
  const q = fold(state.mapQ || '');
  const visible = d.stops.filter((s) => (!band || s.bandera === band) &&
    (!q || fold(s.name).includes(q) || fold(s.calle).includes(q) || fold(s.inter).includes(q) || fold(s.id).includes(q) || fold(s.bandera).includes(q)));

  const chips = $('#map-banderas');
  if (chips) {
    const bands = [...new Set(d.stops.map((s) => s.bandera).filter(Boolean))];
    chips.innerHTML = `<button class="chip ${!band ? 'on' : ''}" data-act="map-bandera" data-bandera="">Todos (${d.stops.length})</button>` +
      bands.map((b) => `<button class="chip ${band === b ? 'on' : ''}" data-act="map-bandera" data-bandera="${esc(b)}">${esc(b)} (${d.stops.filter((s) => s.bandera === b).length})</button>`).join('');
  }

  if (state.mapRoutes) state.mapRoutes.clearLayers();
  const routes = {};
  for (const p of d.pts) {
    if (!band || p.bandera === band) (routes[p.bandera || '—'] ||= []).push([p.lat, p.lon]);
  }
  for (const [b, arr] of Object.entries(routes)) {
    L.polyline(arr, { color: banderaColor(b), weight: 4, opacity: .5 }).addTo(state.mapRoutes);
  }

  if (state.mapStopsLayer) state.mapStopsLayer.clearLayers();
  state.mapMarkers = new Map();
  for (const s of visible) {
    if (!isNum(s.lat) || !isNum(s.lon)) continue;
    const m = L.circleMarker([s.lat, s.lon], {
      radius: 6, color: '#ffffff', weight: 2.5,
      fillColor: banderaColor(s.bandera), fillOpacity: 1,
    }).addTo(state.mapStopsLayer);
    m.bindPopup(stopPopup(s, d.l), { maxWidth: 320, minWidth: 230, autoPanPadding: [20, 20] });
    m.bindTooltip(`${esc(s.calle || s.name)}${s.inter ? ' y ' + esc(s.inter) : ''}`, { direction: 'top' });
    state.mapMarkers.set(String(s.id), m);
  }

  if (state.mapUserLayer) {
    state.mapUserLayer.clearLayers();
    if (state.pos) {
      L.circleMarker([state.pos.lat, state.pos.lon], { radius: 8, color: '#2563eb', fillColor: '#2563eb', fillOpacity: 1 })
        .addTo(state.mapUserLayer).bindPopup('Vos');
    }
  }

  drawMapStopList(visible);
  const count = $('#map-stop-count');
  if (count) count.textContent = `${visible.length} de ${d.stops.length}`;
  if (fit) fitLineMap(visible);
}

async function renderMap(code) {
  const seq = state.renderSeq;
  state.screen = 'map';
  if (!code) {
    setHeader('Mapa', 'Cerca mío', true, null);
    const companies = activeCompanies();
    const def = state.company?.id || companies[0]?.id || '';
    app.innerHTML = `<div class="flow-page">
      ${crumb([{ label: 'Inicio', href: '#/' }, { label: 'Mapa' }])}
      <div class="step-head"><div class="step-title">Paradas cerca de vos</div><div class="step-meta">Elegí una empresa y activá la ubicación.</div></div>
      <div class="filter"><select id="nearby-company" aria-label="Empresa">${companies.map((c) => `<option value="${esc(c.id)}" ${c.id === def ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select><button class="btn" data-act="nearby-map">${fa('location-dot')} Usar mi ubicación</button></div>
      <div id="map" class="map big"></div><p class="muted small">Después podés tocar una parada para ver sus arribos.</p>
    </div>`;
    state.map = L.map('map').setView([OBELISCO.lat, OBELISCO.lon], 12);
    tileLayer(state.map);
    return;
  }
  const l = lineOf(code); if (!l) throw new Error('Línea no encontrada');
  setHeader(`Mapa · ${l.desc}`, companyName(l.company), true, null);
  loading('Cargando recorrido y paradas…');
  const [route, stopsData] = await Promise.all([
    api(`/api/route?line=${enc(code)}`),
    api(`/api/stops?line=${enc(code)}`),
  ]);
  if (seq !== state.renderSeq) return;
  const pts = (route.points || []).filter((p) => isNum(p.lat) && isNum(p.lon));
  const stops = (stopsData.stops || []).filter((s) => isNum(s.lat) && isNum(s.lon));
  state.mapData = { l, pts, stops };
  state.mapBandera = '';
  state.mapQ = '';
  state.mapListLimit = 150;
  state.mapMarkers = new Map();
  const bands = [...new Set(stops.map((s) => s.bandera).filter(Boolean))];
  app.innerHTML = `<div class="map-layout">
    <aside class="map-side">
      <div class="line-hero" style="--c:${companyColor(l.company)}"><div class="line-badge">${esc(l.desc)}</div><div class="line-info"><b>${esc(companyName(l.company))}</b><span>${(l.locs || []).slice(0, 3).map(esc).join(' · ')}</span></div>${companyLogoHtml(l.company, 'company-logo-sm')}</div>
      <div class="panel-card">
        <div class="panel-title">Recorrido</div>
        <div class="kv"><span>Puntos</span><b>${pts.length}</b></div>
        <div class="kv"><span>Paradas</span><b>${stops.length}</b></div>
        <div class="kv"><span>Banderas</span><b>${bands.length}</b></div>
        <div class="actions">
          <a class="btn ghost" href="#/l/${enc(l.code)}">${fa('arrow-left')} Volver a la línea</a>
          <button class="btn ghost" data-act="map-geo">${svg('i-loc')} Mi ubicación</button>
        </div>
      </div>
    </aside>
    <div>
      <div class="map-toolbar">
        <div class="chips" id="map-banderas"></div>
        <div class="search">${svg('i-search')}<input id="map-q" type="search" autocomplete="off" placeholder="Buscar parada, calle o ID…" aria-label="Buscar parada en el mapa"></div>
        <div class="map-toolbar-actions">
          <a class="btn ghost sm" href="#/l/${enc(l.code)}">${fa('arrow-left')} Línea</a>
          <button class="btn ghost sm" data-act="map-geo">${svg('i-loc')} Mi ubicación</button>
        </div>
      </div>
      <div id="map" class="map big"></div>
      <div class="panel-card" style="margin-top:10px">
        <div class="panel-title">Paradas en el mapa · <span id="map-stop-count"></span></div>
        <div id="map-stop-list" class="map-stop-list"></div>
      </div>
    </div>
  </div>`;
  state.map = L.map('map', { zoomControl: true }).setView([OBELISCO.lat, OBELISCO.lon], 12);
  tileLayer(state.map);
  state.mapRoutes = L.layerGroup().addTo(state.map);
  state.mapStopsLayer = L.layerGroup().addTo(state.map);
  state.mapUserLayer = L.layerGroup().addTo(state.map);
  const input = $('#map-q');
  input.oninput = () => { state.mapQ = input.value; state.mapListLimit = 150; drawLineMap(false); };
  attachClear(input);
  drawLineMap(true);
  setTimeout(() => {
    try {
      state.map?.invalidateSize();
      if (state.mapData && state.screen === 'map') drawLineMap(true);
    } catch {}
  }, 120);
}
async function nearbyMap() {
  if (!state.pos) {
    getPosition(() => nearbyMap());
    return;
  }
  const company = $('#nearby-company')?.value || state.company?.id || '';
  const data = await api(`/api/nearby?lat=${state.pos.lat}&lon=${state.pos.lon}&company=${enc(company)}`);
  if (state.map) { state.map.remove(); state.map = null; }
  state.map = L.map('map').setView([state.pos.lat, state.pos.lon], 14);
  tileLayer(state.map);
  L.circleMarker([state.pos.lat, state.pos.lon], { radius: 7, color: '#2563eb' }).addTo(state.map).bindPopup('Vos');
  for (const s of data.stops || []) {
    if (!isNum(s.lat) || !isNum(s.lon)) continue;
    L.circleMarker([s.lat, s.lon], { radius: 5, color: '#087a55' }).addTo(state.map).bindPopup(`<b>${esc(s.name)}</b><br>${esc(s.lineas)}`);
  }
}
function renderNearby(companyId) {
  const c = state.catalog.companies.find((x) => x.id === companyId);
  if (!c) throw new Error('Empresa no encontrada');
  state.company = c;
  setHeader(`Cerca mío · ${c.name}`, 'Paradas cercanas', true, null);
  app.innerHTML = `<div class="flow-page"><button class="btn" data-act="nearby-map">${fa('location-dot')} Usar mi ubicación</button><div id="map" class="map big"></div><p class="muted small">Se muestran paradas de ${esc(c.name)} alrededor tuyo.</p></div>`;
  state.map = L.map('map').setView([-34.72, -58.25], 12);
  tileLayer(state.map);
}

/* ── rastreador ─────────────────────────────────────────────────────── */
async function renderTracker(code, coche, lat, lon) {
  const seq = state.renderSeq;
  const l = lineOf(code); if (!l) throw new Error('Línea no encontrada');
  setHeader(`Rastrear · ${l.desc}`, coche ? `Coche ${coche}` : 'Elegí un coche', true, null);
  state.screen = 'tracker';
  if (state.trackTimer) { clearInterval(state.trackTimer); state.trackTimer = null; }
  if (state.map) { state.map.remove(); state.map = null; }
  if (!coche) {
    app.innerHTML = `<div class="flow-page"><div class="card"><p>Ingresá el número de coche (sin la línea):</p><div class="search"><input id="coche" placeholder="Ej. 262" aria-label="Número de coche"><button class="btn" data-act="track-go" data-line="${esc(l.code)}">Buscar</button></div></div></div>`;
    return;
  }
  loading(`Buscando coche ${coche}…`);
  const seedLat = lat ?? state.pos?.lat, seedLon = lon ?? state.pos?.lon;
  let data;
  try {
    data = await api(`/api/track?line=${enc(code)}&coche=${enc(coche)}${seedLat != null && seedLon != null ? `&lat=${seedLat}&lon=${seedLon}` : ''}`);
  } catch (e) { throw e; }
  if (seq !== state.renderSeq) return;
  state.tracker = data;
  if (!data.found) {
    app.innerHTML = `<div class="flow-page">${crumb([{ label: 'Líneas', href: '#/lineas' }, { label: l.desc, href: `#/l/${enc(l.code)}` }, { label: 'Rastrear' }])}<div class="card"><b>No encontrado</b><p class="muted small">${esc(data.error || '')}</p><button class="btn" data-act="track-retry" data-line="${esc(l.code)}" data-coche="${esc(coche)}">Reintentar</button></div></div>`;
    return;
  }
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Líneas', href: '#/lineas' }, { label: l.desc, href: `#/l/${enc(l.code)}` }, { label: `Coche ${coche}` }])}
    <div class="card" style="margin-bottom:12px">
      <div class="row wrap" style="justify-content:space-between"><div class="row">${linePill(l.code)}<b>Coche ${esc(data.coche)}</b></div><span class="badge ${gpsAge(data.gps).cls}">${esc(gpsAge(data.gps).text)}</span></div>
      <div class="arrival-grid" style="margin-top:12px">
        <div class="field wide"><span>Chofer</span><b>${esc(data.chofer || '—')}</b></div>
        <div class="field"><span>Bandera</span><b>${esc(data.bandera || '—')}</b></div>
        <div class="field"><span>Desvío</span><b>${esc(data.desvio || '—')}</b></div>
        <div class="field wide"><span>Parada</span><b>${esc(data.stop?.name || '—')}</b></div>
        <div class="field"><span>Distancia</span><b>${esc(distOf(data.lat, data.lon) || '—')}</b></div>
      </div>
      <div class="actions"><button class="btn" data-act="open-map" data-lat="${data.lat}" data-lon="${data.lon}">${fa('location-dot')} Ver en mapa</button><button class="btn ghost" data-act="track-retry" data-line="${esc(l.code)}" data-coche="${esc(coche)}">${fa('rotate-right')} Actualizar</button></div>
    </div>
    <div id="map" class="map big"></div>
  </div>`;
  state.map = L.map('map').setView([data.lat, data.lon], 15);
  tileLayer(state.map);
  L.marker([data.lat, data.lon]).addTo(state.map).bindPopup(`Coche ${esc(data.coche)}`).openPopup();
  if (isNum(data.stop?.lat) && isNum(data.stop?.lon)) L.circle([data.stop.lat, data.stop.lon], { radius: 80, color: '#087a55' }).addTo(state.map);
  state.trackTimer = setInterval(() => renderTracker(l.code, coche), 15000);
  addTimer(state.trackTimer);
}

/* ── araña ──────────────────────────────────────────────────────────── */
function spiderState() {
  if (!state.spider) {
    let last = null;
    try { last = JSON.parse(localStorage.getItem('efs-cll.spider.last')); } catch {}
    state.spider = {
      companies: new Set(activeCompanies().map((c) => c.id)),
      radius: 5000, maxStops: 200, iterations: 1, maxAge: 15,
      buses: last?.buses || [], last, autoTimer: null, busy: false,
      busMap: new Map(), markers: new Map(), listTimer: null,
    };
  }
  return state.spider;
}
function renderSpider() {
  const sp = spiderState();
  setHeader('Araña', 'Radar de flota · experimental', true, null);
  state.screen = 'spider';
  const companies = activeCompanies();
  const center = state.pos || OBELISCO;
  const openOpts = matchMedia('(min-width:980px)').matches ? 'open' : '';
  app.innerHTML = `<div class="spider-layout">
    <aside class="spider-side">
      <div class="panel-card spider-controls">
        <div class="panel-title">Centro del barrido</div>
        <div class="spider-center-row">
          <button class="btn" data-act="spider-geo">${svg('i-loc')} Mi ubicación</button>
          <span id="spider-center" class="muted small">${state.pos ? `${center.lat.toFixed(5)}, ${center.lon.toFixed(5)}` : 'Obelisco de Buenos Aires · -34.60370, -58.38160'}</span>
        </div>
        <details class="spider-options" ${openOpts}>
          <summary>${fa('chevron-right', 'solid', 'spider-caret')} ${fa('gear')} Ajustes del barrido</summary>
          <details class="spider-companies">
            <summary>${fa('chevron-right', 'solid', 'spider-caret')} Empresas (${sp.companies.size}/${companies.length})</summary>
            <div class="actions" style="margin:6px 0"><button class="btn ghost sm" data-act="spider-all" data-on="1">Todas</button><button class="btn ghost sm" data-act="spider-all" data-on="0">Ninguna</button></div>
            <div class="checks">${companies.map((c) => `<label><input type="checkbox" class="spider-company" value="${esc(c.id)}" ${sp.companies.has(c.id) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('')}</div>
          </details>
          <label class="spider-row">Radio <input id="sp-radius" type="range" min="1000" max="150000" step="1000" value="${sp.radius}"> <b id="sp-radius-v">${(sp.radius / 1000).toFixed(1)} km</b></label>
          <label class="spider-row">Máx. paradas <input id="sp-stops" type="number" min="1" value="${sp.maxStops}"> <span class="muted small">sin límite</span></label>
          <label class="spider-row">Vueltas <select id="sp-iter"><option value="0" ${sp.iterations === 0 ? 'selected' : ''}>0</option><option value="1" ${sp.iterations === 1 ? 'selected' : ''}>1</option><option value="2" ${sp.iterations === 2 ? 'selected' : ''}>2</option></select></label>
          <label class="spider-row">GPS máximo <select id="sp-age"><option value="5" ${sp.maxAge === 5 ? 'selected' : ''}>5 min</option><option value="10" ${sp.maxAge === 10 ? 'selected' : ''}>10 min</option><option value="15" ${sp.maxAge === 15 ? 'selected' : ''}>15 min</option><option value="30" ${sp.maxAge === 30 ? 'selected' : ''}>30 min</option></select></label>
        </details>
        <div class="actions"><button class="btn block" data-act="spider-launch">${fa('spider')} Lanzar araña</button>
          <button class="btn ghost" data-act="spider-force">${fa('rotate-right')} Forzar</button>
          <label class="small row"><input id="sp-auto" type="checkbox"> Auto 30 s</label></div>
        <div class="actions"><button class="btn ghost sm" data-act="spider-export">${fa('download')} Exportar CSV</button></div>
      </div>
    </aside>
    <section class="spider-main">
      <div class="spider-statusbar"><span id="spider-status" class="muted">Listo para barrer.</span><span id="spider-count" class="badge brand">${sp.buses.length} coches</span></div>
      <div class="spider-progress"><i id="spider-progress"></i></div>
      <div id="spider-map" class="map spider-map"></div>
      <div id="spider-list"></div>
    </section>
  </div>`;
  $('#sp-radius').oninput = (e) => { $('#sp-radius-v').textContent = `${(Number(e.target.value) / 1000).toFixed(1)} km`; };
  state.map = L.map('spider-map').setView([center.lat, center.lon], 12);
  tileLayer(state.map);
  L.circleMarker([center.lat, center.lon], { radius: 7, color: '#2563eb' }).addTo(state.map).bindPopup('Centro');
  if (sp.last) {
    drawSpiderMap({ buses: sp.buses, radius: sp.last.radius || sp.radius, center }, center);
    $('#spider-status').innerHTML = `Última captura: ${agoText(sp.last.ts)} · ${sp.buses.length} coches${sp.last.center ? `<br><span class="muted">Centro anterior: ${sp.last.center.lat.toFixed(4)}, ${sp.last.center.lon.toFixed(4)}</span>` : ''}`;
    drawSpiderList(sp.buses);
  } else drawSpiderList([]);
}
function spiderAll(on) {
  $$('.spider-company').forEach((x) => { x.checked = on; });
}
function getPosition(cb) {
  if (!navigator.geolocation) return toast('Este dispositivo no tiene geolocalización');
  toast('Obteniendo ubicación…');
  navigator.geolocation.getCurrentPosition((p) => {
    state.pos = { lat: p.coords.latitude, lon: p.coords.longitude };
    fillDistances();
    cb && cb();
  }, () => modal('Ubicación', '<p>No se pudo obtener la ubicación. Revisá los permisos del navegador o del sistema.</p>'), { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
}
function spiderGeo() {
  getPosition(() => {
    const el = $('#spider-center'); if (el) el.textContent = `${state.pos.lat.toFixed(5)}, ${state.pos.lon.toFixed(5)}`;
    if (state.map) state.map.setView([state.pos.lat, state.pos.lon], 13);
    toast('Centro actualizado');
  });
}
function addSpiderBus(b) {
  const sp = spiderState();
  const key = `${b.line}|${b.coche}`;
  const prev = sp.busMap.get(key);
  if (prev && prev.age <= b.age) return;
  sp.busMap.set(key, b);
  if (isNum(b.lat) && isNum(b.lon) && state.map) {
    let m = sp.markers.get(key);
    if (!m) {
      m = L.circleMarker([b.lat, b.lon], { radius: 7, color: '#ffffff', weight: 2, fillColor: companyColor(b.company), fillOpacity: 1 }).addTo(state.map);
      m.on('click', () => go(`#/track/${enc(b.line)}/${enc(b.coche)}`));
      sp.markers.set(key, m);
    } else {
      m.setLatLng([b.lat, b.lon]);
      m.setStyle({ color: companyColor(b.company) });
    }
    m.bindPopup(`<b>Coche ${esc(b.coche)}</b><br>${esc(companyName(b.company))} · ${esc(lineLabel(b.line))}<br>${esc(b.bandera)} · ${esc(b.arribo)}<br>GPS ${b.age} min · ${esc(b.stop?.calle || b.stop?.name || '')}`);
  }
  sp.buses = [...sp.busMap.values()].sort((a, b) => a.age - b.age);
  const count = $('#spider-count'); if (count) count.textContent = `${sp.buses.length} coches`;
  console.log(`EFS-CLL · ${companyName(b.company)} · ${lineLabel(b.line)} · Coche ${b.coche} · ${b.chofer || '—'} · ${b.bandera} · ${b.arribo} · GPS ${b.age} min · ${b.stop?.calle || b.stop?.name || ''}`);
  spiderScheduleList();
}
function spiderScheduleList() {
  const sp = spiderState();
  if (sp.listTimer) return;
  sp.listTimer = setTimeout(() => {
    sp.listTimer = null;
    if (state.screen === 'spider') drawSpiderList(sp.buses);
  }, 400);
}
async function spiderLaunch(auto, force) {
  const sp = spiderState();
  if (sp.busy) return;
  if (sp.es) { try { sp.es.close(); } catch {} sp.es = null; }
  sp.busy = true;
  const status = $('#spider-status');
  const companies = $$('.spider-company:checked').map((x) => x.value);
  const center = state.pos || OBELISCO;
  const radius = Number($('#sp-radius')?.value || sp.radius);
  const maxStops = Math.max(1, Number($('#sp-stops')?.value || sp.maxStops || 200));
  const iterations = Number($('#sp-iter')?.value || sp.iterations);
  const maxAge = Number($('#sp-age')?.value || sp.maxAge);
  sp.radius = radius; sp.maxStops = maxStops; sp.iterations = iterations; sp.maxAge = maxAge;
  sp.companies = new Set(companies);
  sp.buses = []; sp.busMap = new Map(); sp.markers = new Map();
  drawSpiderMap({ buses: [], radius, center }, center);
  drawSpiderList([]);
  if (status) status.textContent = 'Conectando…';
  const params = new URLSearchParams({ lat: center.lat, lon: center.lon, radius, maxStops, iterations, maxAge, companies: companies.join(',') });
  if (force) params.set('refresh', '1');
  const es = new EventSource('/api/spider/stream?' + params.toString());
  sp.es = es;
  let finished = false;
  const close = () => { if (sp.es === es) { try { es.close(); } catch {} sp.es = null; } };
  es.addEventListener('indexing', (e) => {
    const j = JSON.parse(e.data);
    if (status) status.textContent = `Indexando ${j.done}/${j.total} líneas… (${j.stops} paradas)`;
  });
  es.addEventListener('start', (e) => {
    const j = JSON.parse(e.data);
    if (status) status.textContent = `Escaneando ${j.total} paradas…`;
  });
  es.addEventListener('bus', (e) => { addSpiderBus(JSON.parse(e.data)); });
  es.addEventListener('progress', (e) => {
    const j = JSON.parse(e.data);
    if (status) status.textContent = `Escaneando ${j.scanned}/${j.total} · ${j.buses} coches`;
    const bar = $('#spider-progress'); if (bar && j.total) bar.style.width = `${Math.min(100, j.scanned / j.total * 100)}%`;
  });
  es.addEventListener('done', (e) => {
    const j = JSON.parse(e.data); finished = true; close(); sp.busy = false;
    sp.buses = j.buses || sp.buses;
    sp.last = { ts: Date.now(), center, radius, buses: sp.buses, scanned: j.scanned, companies };
    save('efs-cll.spider.last', sp.last);
    drawSpiderList(sp.buses);
    logSpiderBuses(sp.buses, { scanned: j.scanned, cached: !!j.cached, elapsed: j.elapsed });
    if (status) status.textContent = j.cached
      ? `Cache de hace ${j.cachedAge}s · ${sp.buses.length} coches`
      : `${sp.buses.length} coches en ${j.scanned} paradas (${(j.elapsed / 1000).toFixed(1)} s)`;
    const bar = $('#spider-progress'); if (bar) bar.style.width = '100%';
    if (sp.autoTimer) { clearInterval(sp.autoTimer); sp.autoTimer = null; }
    if ($('#sp-auto')?.checked) {
      sp.autoTimer = setInterval(() => spiderLaunch(true), 30000);
      addTimer(sp.autoTimer);
    }
  });
  es.addEventListener('error', (e) => {
    if (e.data) { try { const j = JSON.parse(e.data); if (status) status.textContent = 'Error: ' + (j.error || 'desconocido'); } catch {} }
  });
  es.onerror = () => {
    if (finished) return;
    close(); sp.busy = false;
    if (status) status.textContent = 'Conexión perdida. Reintentá.';
  };
}
function logSpiderBuses(buses, meta) {
  const rows = (buses || []).map((b) => ({
    Empresa: companyName(b.company), Línea: lineLabel(b.line), Coche: b.coche, Chofer: b.chofer || '—',
    Bandera: b.bandera, ETA: b.arribo, 'GPS min': b.age,
    Parada: b.stop?.calle || b.stop?.name || '', Lat: b.lat, Lon: b.lon,
  }));
  const head = `EFS-CLL · ${rows.length} coches · ${meta.scanned} paradas · ${meta.cached ? 'cache' : 'live'} · ${(meta.elapsed / 1000).toFixed(1)} s`;
  console.groupCollapsed(`%c${head}`, 'color:#087a55;font-weight:700;font-size:13px');
  if (rows.length) console.table(rows); else console.warn('Sin coches en esta captura');
  console.log('Crudo:', buses);
  console.groupEnd();
}
function drawSpiderMap(data, center) {
  if (state.map) { try { state.map.remove(); } catch {} }
  const el = $('#spider-map'); if (!el) return;
  state.map = L.map('spider-map').setView([center.lat, center.lon], 13);
  tileLayer(state.map);
  L.circle([center.lat, center.lon], { radius: data.radius, color: '#2563eb', fillOpacity: .03, weight: 1 }).addTo(state.map);
  L.circleMarker([center.lat, center.lon], { radius: 7, color: '#2563eb' }).addTo(state.map).bindPopup('Centro');
  for (const b of data.buses || []) {
    if (!isNum(b.lat) || !isNum(b.lon)) continue;
    const m = L.circleMarker([b.lat, b.lon], { radius: 7, color: '#ffffff', weight: 2, fillColor: companyColor(b.company), fillOpacity: 1 }).addTo(state.map);
    m.bindPopup(`<b>Coche ${esc(b.coche)}</b><br>${esc(companyName(b.company))} · ${esc(lineLabel(b.line))}<br>${esc(b.bandera)} · ${esc(b.arribo)}<br>GPS ${b.age} min · ${esc(b.stop?.calle || b.stop?.name || '')}`);
    m.on('click', () => go(`#/track/${enc(b.line)}/${enc(b.coche)}`));
  }
}
function drawSpiderList(buses) {
  const el = $('#spider-list'); if (!el) return;
  const count = $('#spider-count'); if (count) count.textContent = `${buses.length} coches`;
  if (!buses.length) { el.innerHTML = emptyState(fa('spider'), 'Sin coches todavía', 'Lanzá la araña o ampliá el radio para buscar unidades.'); return; }
  const y = window.scrollY;
  el.innerHTML = `<div class="step-head" style="margin-top:6px"><div class="step-title">Unidades encontradas</div><div class="step-meta">${buses.length} coches · ordenados por GPS</div></div>` + buses.map((b) => `<div class="spider-bus">
    <div class="head">${linePill(b.line, true)}<b>Coche ${esc(b.coche)}</b><span class="company-pill">${esc(companyName(b.company))}</span><span class="badge ${gpsAge(b.gps).cls}">${esc(gpsAge(b.gps).text)}</span></div>
    <div class="line">${esc(b.bandera)} · ${esc(b.arribo)} · desvío ${esc(b.desvio || '—')}</div>
    <div class="driver">${esc(b.chofer || 'sin chofer')}</div>
    <div class="place">${fa('location-dot')} ${esc(b.stop?.calle || b.stop?.name || '')}${b.stop?.inter ? ' y ' + esc(b.stop.inter) : ''}</div>
    <div class="actions"><a class="btn sm" href="#/track/${enc(b.line)}/${enc(b.coche)}">${fa('bus')} Seguir</a><a class="btn ghost sm" href="#/s/${enc(b.line)}/${enc(b.stop?.id || '')}">Ver parada</a></div>
  </div>`).join('');
  if (Math.abs(window.scrollY - y) > 4) window.scrollTo(0, y);
}
function spiderExport() {
  const sp = spiderState();
  if (!sp.buses.length) return toast('No hay coches para exportar');
  const head = ['empresa', 'linea', 'coche', 'chofer', 'bandera', 'eta', 'gps_min', 'parada', 'lat', 'lon'];
  const rows = sp.buses.map((b) => [companyName(b.company), lineLabel(b.line), b.coche, b.chofer, b.bandera, b.arribo, b.age, b.stop?.calle || b.stop?.name || '', b.lat, b.lon]);
  const csv = [head, ...rows].map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `efs-cll-aranas-${Date.now()}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('CSV exportado');
}

/* ── ajustes ────────────────────────────────────────────────────────── */
async function renderSettings() {
  const seq = state.renderSeq;
  setHeader('Ajustes', 'Local', true, null);
  state.screen = 'settings';
  let health = { ok: false }, geo = { ready: false };
  try { health = await api('/api/health'); } catch {}
  try { geo = await api('/api/geo/status'); } catch {}
  if (seq !== state.renderSeq) return;
  const pref = themePref();
  const disabled = Object.values(state.catalog.lines).filter((l) => l.disabled);
  const disabledGroups = new Map();
  for (const l of disabled) {
    const key = `${l.company}\u0000${l.desc || l.code}`;
    const g = disabledGroups.get(key) || { company: l.company, desc: l.desc || lineLabel(l.code), count: 0 };
    g.count += 1;
    disabledGroups.set(key, g);
  }
  app.innerHTML = `<div class="flow-page">
    ${crumb([{ label: 'Inicio', href: '#/' }, { label: 'Ajustes' }])}
    <div class="panel-card settings-section">
      <div class="panel-title">Apariencia</div>
      <div class="theme-seg" role="group" aria-label="Tema">
        <button data-act="theme" data-pref="auto" class="${pref === 'auto' ? 'on' : ''}">Automático</button>
        <button data-act="theme" data-pref="light" class="${pref === 'light' ? 'on' : ''}">Claro</button>
        <button data-act="theme" data-pref="dark" class="${pref === 'dark' ? 'on' : ''}">Oscuro</button>
      </div>
      <p class="small muted" style="margin:9px 0 0">El tema automático sigue al sistema. También podés cambiarlo desde el navegador.</p>
    </div>
    <div class="panel-card settings-section">
      <div class="panel-title">Servidor</div>
      <div class="kv"><span>Estado</span><b>${health.ok ? 'OK' : 'sin conexión'}</b></div>
      <div class="kv"><span>Credenciales</span><b>${health.creds ? 'cargadas' : 'faltan'}</b></div>
      <div class="kv"><span>Líneas</span><b>${health.lines || '—'}</b></div>
      <div class="kv"><span>Índice de calles</span><b>${geo.ready ? `${geo.localities} localidades · ${geo.calles} calles` : 'sin construir'}</b></div>
      <div class="kv"><span>Paradas indexadas</span><b>${geo.stops || '—'}</b></div>
      ${!geo.ready ? `<div class="actions"><button class="btn" data-act="geo-build">Construir índice</button></div>` : ''}
    </div>
    <div class="panel-card settings-section">
      <div class="panel-title">Datos locales</div>
      <div class="switch-row"><div class="switch-label">Modo demo<small>Arribos de ejemplo, sin consultar la API.</small></div><button class="btn ${state.demo ? 'amber' : 'ghost'} sm" data-act="demo">${state.demo ? 'ON' : 'OFF'}</button></div>
      <div class="switch-row"><div class="switch-label">Caché del navegador<small>Fuerza una recarga limpia de la app.</small></div><button class="btn ghost sm" data-act="reload">Recargar</button></div>
      <div class="switch-row"><div class="switch-label">Favoritos y datos<small>Borra cruces, paradas, coches y caché local.</small></div><button class="btn danger sm" data-act="clear-all">Borrar</button></div>
    </div>
    <div class="panel-card settings-section">
      <div class="panel-title">Líneas desactivadas (${disabled.length})</div>
      ${disabled.length ? [...disabledGroups.values()].map((g) => `<div class="kv"><span>${esc(g.desc)}${g.count > 1 ? ` (${g.count})` : ''}</span><b class="muted">${esc(companyName(g.company))}</b></div>`).join('') : '<p class="small muted">Ninguna.</p>'}
      <p class="small muted" style="margin:9px 0 0">Las líneas sin nombre numérico que no devolvieron arribos quedan ocultas, no borradas. La lista completa sigue en el catálogo.</p>
    </div>
    <div class="panel-card settings-section">
      <div class="panel-title">Acerca de</div>
      <p class="small muted" style="margin:0 0 8px">EFS-CLL es una app local para consultar arribos de todas las líneas y empresas de EFISAT. No pide credenciales en el navegador: el Worker de Cloudflare las guarda como secretos y nunca llegan al navegador.</p>
      <p class="small muted" style="margin:0">Datos en vivo provistos por el SOAP de SmartMove. La araña y el índice de calles son experimentales.</p>
    </div>
  </div>`;
}

/* ── acciones delegadas ─────────────────────────────────────────────── */
function geoNearAction() {
  getPosition(async () => {
    try {
      const j = await api(`/api/geo/near?lat=${state.pos.lat}&lon=${state.pos.lon}`);
      state.near = j;
      rememberLocality(j.locality.key);
      const res = $('#near-result');
      if (res) res.textContent = `${j.calle.name} y ${j.inter.name} · ${j.distance} m`;
      go(`#/g/${enc(j.locality.key)}/${enc(j.calle.key)}/${enc(j.inter.key)}`);
      toast(`${j.calle.name} y ${j.inter.name}`);
    } catch (e) { toast(e.message); }
  });
}
function share(text, url) {
  if (navigator.share) navigator.share({ title: 'EFS-CLL', text, url }).catch(() => {});
  else if (navigator.clipboard) navigator.clipboard.writeText(`${text} ${url}`).then(() => toast('Link copiado')).catch(() => toast('No se pudo compartir'));
  else toast('No se pudo compartir');
}
function shareCorner() {
  const c = state.favContext;
  if (!c || c.type !== 'corner') return;
  share(`${c.calleName} y ${c.interName} · ${c.localityName}`, `${location.origin}/#/g/${enc(c.locality)}/${enc(c.calle)}/${enc(c.inter)}/all`);
}
function shareStopAction() {
  const c = state.favContext;
  if (!c || c.type !== 'stop') return;
  share(`Parada ${c.name} · Línea ${lineLabel(c.line)}`, `${location.origin}/#/s/${enc(c.line)}/${enc(c.stop)}`);
}
function handleAction(act, d) {
  switch (act) {
    case 'geo-near': return geoNearAction();
    case 'locality': rememberLocality(d.key); return go(`#/g/${enc(d.key)}`);
    case 'more': {
      state.listLimits[d.key] = Number(d.total);
      if (d.key === 'calles') drawCalles();
      else if (d.key === 'inters') drawInters();
      else if (d.key === 'stops' && state.lineDraw) state.lineDraw();
      return;
    }
    case 'bandera': state.bandera = d.bandera || ''; return renderLine(state.line.code);
    case 'fav-stop-row': return toggleFavStop(d.line, d.stop, d.name, d.bandera, d.lat === '' ? null : Number(d.lat), d.lon === '' ? null : Number(d.lon), lineOf(d.line)?.company);
    case 'fav-stop': { const c = state.favContext; if (c?.type === 'stop') return toggleFavStop(c.line, c.stop, c.name, c.bandera, c.lat, c.lon, c.company); return; }
    case 'fav-corner': return toggleFavCorner(state.favContext);
    case 'fav-bus': return toggleFavBus(d.line, d.coche, d.bandera);
    case 'del-fav': favs = favs.filter((f) => !(String(f.line) === String(d.line) && String(f.stop) === String(d.stop))); save('efs-cll.favs', favs); toast('Parada quitada'); return render();
    case 'del-bus': buses = buses.filter((b) => !(String(b.line) === String(d.line) && String(b.coche) === String(d.coche))); save('efs-cll.buses', buses); toast('Coche quitado'); return render();
    case 'del-corner': corners = corners.filter((c) => !(c.locality === d.loc && c.calle === d.calle && c.inter === d.inter)); save('efs-cll.corners', corners); toast('Cruce quitado'); return render();
    case 'share-corner': return shareCorner();
    case 'share-stop': return shareStopAction();
    case 'share-bus': return share(`Coche ${d.coche} · ${d.bandera}`, `${location.origin}/#/track/${enc(d.line)}/${enc(d.coche)}`);
    case 'open-map': return window.open(`https://www.google.com/maps?q=${d.lat},${d.lon}`, '_blank');
    case 'refresh-arrivals': state.countdown = 25; return refreshArrivals();
    case 'arrival-filter': state.arrivals.filter = d.line || null; $('#arrivals-body').innerHTML = arrivalsBody(); return;
    case 'nearby-map': return nearbyMap();
    case 'map-bandera': state.mapBandera = d.bandera || ''; state.mapListLimit = 150; drawLineMap(true); return;
    case 'map-more': state.mapListLimit = (state.mapListLimit || 150) + 300; drawLineMap(false); return;
    case 'map-focus': {
      const m = state.mapMarkers?.get(String(d.stop));
      if (m && state.map) {
        state.map.setView(m.getLatLng(), 16, { animate: true });
        m.openPopup();
        if (matchMedia('(max-width:979px)').matches) $('#map')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }
    case 'map-geo': return getPosition(() => {
      if (!state.map || !state.pos) return;
      state.map.setView([state.pos.lat, state.pos.lon], 15);
      drawLineMap(false);
    });
    case 'track-go': { const v = $('#coche')?.value.trim(); if (v) go(`#/track/${enc(d.line)}/${enc(v)}`); return; }
    case 'track-retry': return renderTracker(d.line, d.coche);
    case 'spider-geo': return spiderGeo();
    case 'spider-all': return spiderAll(d.on === '1');
    case 'spider-launch': return spiderLaunch();
    case 'spider-force': return spiderLaunch(false, true);
    case 'spider-export': return spiderExport();
    case 'theme': return setTheme(d.pref);
    case 'demo': state.demo = !state.demo; localStorage.setItem('efs-cll.demo', state.demo ? '1' : '0'); toast(`Demo ${state.demo ? 'ON' : 'OFF'}`); return render();
    case 'reload': return location.reload();
    case 'clear-all': {
      favs = []; buses = []; corners = []; state.demo = false; state.spider = null;
      save('efs-cll.favs', favs); save('efs-cll.buses', buses); save('efs-cll.corners', corners);
      localStorage.removeItem('efs-cll.spider.last'); localStorage.removeItem('efs-cll.recents'); localStorage.removeItem('efs-cll.demo');
      caches?.keys?.().then((ks) => ks.forEach((k) => caches.delete(k))).catch(() => {});
      toast('Datos locales borrados'); return render();
    }
    case 'geo-build': api('/api/geo/build').then(() => { toast('Construyendo índice…'); setTimeout(render, 1500); }).catch((e) => toast(e.message)); return;
    default: return;
  }
}
document.addEventListener('click', (e) => {
  const mem = e.target.closest('[data-remember]');
  if (mem) rememberLocality(mem.dataset.remember);
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'more' || act === 'theme' || act === 'bandera' || act === 'arrival-filter' || act === 'track-go') {
    // estos no navegan; el resto tampoco, pero se manejan igual
  }
  handleAction(act, el.dataset);
});

/* ── init ───────────────────────────────────────────────────────────── */
$('#back').onclick = () => history.length > 1 ? history.back() : go('#/');
$('#action').onclick = () => {
  if (!state.favContext) return;
  if (state.favContext.type === 'corner') toggleFavCorner(state.favContext);
  else if (state.favContext.type === 'stop') {
    const c = state.favContext;
    toggleFavStop(c.line, c.stop, c.name, c.bandera, c.lat, c.lon, c.company);
  }
};
$$('#bottomnav button').forEach((b) => { b.onclick = () => go(b.dataset.nav); });
window.addEventListener('hashchange', render);
window.addEventListener('resize', () => { if (state.map) setTimeout(() => state.map.invalidateSize(), 150);
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (themePref() === 'auto') applyTheme(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.arrivals) { state.countdown = 25; refreshArrivals(); } });

applyTheme();
render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
