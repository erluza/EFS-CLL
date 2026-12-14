/* EFS-CLL — Cloudflare Worker.
 * Sirve el sitio estático (assets en public/) y actúa como proxy de la API
 * SOAP de EFISAT/SmartMove agregando CORS. Las credenciales viven en los
 * secretos del Worker (EFISAT_USER / EFISAT_PASS), nunca en el navegador.
 *
 * El sitio es 100% estático: no hay servidor Node. Este Worker es el único
 * componente de backend y reemplaza al antiguo server.js.
 */
'use strict';

const SOAP_URL_DEFAULT = 'https://clswbsas.smartmovepro.net/ModuloParadas/SWParadas.asmx';
const NS = 'http://clsw.smartmovepro.net/';
const TTL = { stops: 6 * 3600e3, route: 15 * 60e3, arr: 8e3, track: 15e3, calles: 10 * 60e3, inter: 10 * 60e3, paradas: 10 * 60e3, spider: 120e3 };

const stopsCache = new Map();
const routeCache = new Map();
const arrCache = new Map();
const trackCache = new Map();
const callesCache = new Map();
const interCache = new Map();
const paradasCache = new Map();
const spiderCache = new Map();

let CATALOG = null;
let indexState = { ready: false, building: false, total: 0, done: 0, stops: [], ts: 0, error: null };
let geoState = { ready: false, building: false, ts: 0, sourceTs: 0, localities: {}, stops: 0, calles: 0, error: null };
let dataPromise = null;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlDecode = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const normKey = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[.,;:]/g, ' ').replace(/\s+/g, ' ').trim();
const normLoc = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();

function lineSort(a, b) {
  const na = Number(a), nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  if (Number.isFinite(na)) return -1;
  if (Number.isFinite(nb)) return 1;
  return String(a).localeCompare(String(b), 'es');
}

function haversine(a, b, c, d) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (c - a) * rad, dLon = (d - b) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function parseGps(s) {
  const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return 0;
  // El GPS viene en hora de Argentina (UTC-3, sin DST). El Worker corre en
  // UTC: sin esta corrección la edad del GPS se infla ~3 h y la araña
  // descarta todas las unidades por "viejas".
  return Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] + 3, +m[5], +m[6]);
}

function etaMinutes(s) {
  const t = String(s || '').toLowerCase();
  if (!t) return 999;
  if (t.includes('arrib') || t.includes('ahora') || t.includes('inmin')) return 0;
  const m = t.match(/(\d+)/);
  return m ? Number(m[1]) : 999;
}

/* ── datos estáticos (assets) ───────────────────────────────────────── */
async function fetchAssetJson(ctx, pathName) {
  const url = new URL(pathName, ctx.origin);
  let res;
  if (ctx.env && ctx.env.ASSETS && typeof ctx.env.ASSETS.fetch === 'function') {
    res = await ctx.env.ASSETS.fetch(new Request(url));
  } else {
    res = await fetch(url);
  }
  if (!res.ok) throw new Error(`No se pudo cargar ${pathName} (${res.status})`);
  return res.json();
}

function ensureData(ctx) {
  if (!dataPromise) {
    dataPromise = (async () => {
      const [catalog, stopIndex, streetIndex] = await Promise.all([
        fetchAssetJson(ctx, '/data/catalog.json'),
        fetchAssetJson(ctx, '/data/stop-index.json'),
        fetchAssetJson(ctx, '/data/street-index.json'),
      ]);
      CATALOG = catalog;
      indexState = {
        ready: Array.isArray(stopIndex.stops) && stopIndex.stops.length > 0,
        building: false,
        total: stopIndex.lines?.length || 0,
        done: stopIndex.lines?.length || 0,
        stops: stopIndex.stops || [],
        ts: stopIndex.ts || 0,
        error: null,
      };
      geoState = {
        ready: !!(streetIndex.localities && Object.keys(streetIndex.localities).length),
        building: false,
        ts: streetIndex.ts || 0,
        sourceTs: streetIndex.sourceTs || 0,
        localities: streetIndex.localities || {},
        stops: streetIndex.stops || 0,
        calles: streetIndex.calles || 0,
        error: null,
      };
      return true;
    })().catch((e) => { dataPromise = null; throw e; });
  }
  return dataPromise;
}

function indexStatus() {
  return { ready: indexState.ready, building: indexState.building, total: indexState.total,
    done: indexState.done, stops: indexState.stops.length, ts: indexState.ts, error: indexState.error };
}
function geoStatus() {
  return {
    ready: geoState.ready, building: geoState.building, ts: geoState.ts,
    sourceTs: geoState.sourceTs, localities: Object.keys(geoState.localities).length,
    stops: geoState.stops, calles: geoState.calles, error: geoState.error,
  };
}
function geoLocality(key) { return geoState.localities[normKey(key)] || null; }
function geoCalle(loc, key) { return loc?.streets[normKey(key)] || null; }
function geoInter(calle, key) { return calle?.inters[normKey(key)] || null; }

function lineOf(code) {
  const l = CATALOG.lines[String(code)];
  if (!l) throw new Error(`Línea ${code} no está en el catálogo`);
  return l;
}
function companyById(id) { return CATALOG.companies.find((c) => c.id === id) || null; }

function localitiesOf(company) {
  const map = new Map();
  const sin = [];
  for (const code of company.lines) {
    const l = CATALOG.lines[code];
    const locs = l.locs || [];
    if (!locs.length) { sin.push(code); continue; }
    for (const loc of locs) {
      if (!map.has(loc)) map.set(loc, []);
      map.get(loc).push(code);
    }
  }
  const out = [...map.entries()].map(([name, lines]) => ({ name, lines }))
    .sort((a, b) => b.lines.length - a.lines.length || a.name.localeCompare(b.name));
  if (sin.length) out.push({ name: 'Sin localidad', lines: sin });
  return out;
}

/* ── SOAP ───────────────────────────────────────────────────────────── */
function envelope(op, params) {
  const body = Object.entries(params).map(([k, v]) => {
    const t = typeof v === 'number' ? 'd:int' : typeof v === 'boolean' ? 'd:boolean' : 'd:string';
    const val = typeof v === 'boolean' ? (v ? 'true' : 'false') : v;
    return `      <${k} i:type="${t}">${esc(val)}</${k}>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<v:Envelope xmlns:i="http://www.w3.org/2001/XMLSchema-instance" xmlns:d="http://www.w3.org/2001/XMLSchema" xmlns:c="http://schemas.xmlsoap.org/soap/encoding/" xmlns:v="http://schemas.xmlsoap.org/soap/envelope/">
  <v:Header />
  <v:Body>
    <${op} xmlns="${NS}" id="o0" c:root="1">
${body}
    </${op}>
  </v:Body>
</v:Envelope>`;
}

async function soap(ctx, op, params) {
  const user = ctx.env?.EFISAT_USER || '';
  const pass = ctx.env?.EFISAT_PASS || '';
  if (!user || !pass) throw new Error('Faltan EFISAT_USER / EFISAT_PASS en los secretos del Worker');
  const soapUrl = ctx.env?.SOAP_URL || SOAP_URL_DEFAULT;
  const body = envelope(op, { usuario: user, clave: pass, ...params });
  const res = await fetch(soapUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml;charset=utf-8',
      'SOAPAction': NS + op,
      'User-Agent': 'EFS-CLL-worker/1.0',
    },
    body,
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`SOAP HTTP ${res.status}`);
  const m = text.match(/<([A-Za-z0-9_]+Result)>([\s\S]*?)<\/\1>/);
  if (!m) {
    const f = text.match(/<faultstring>([\s\S]*?)<\/faultstring>/);
    throw new Error(f ? xmlDecode(f[1]) : 'Respuesta SOAP sin Result');
  }
  return JSON.parse(xmlDecode(m[2]));
}

/* ── paradas / recorridos / arribos ─────────────────────────────────── */
function flattenStops(data) {
  const out = new Map();
  const banderas = new Set();
  const paradas = data && data.paradas;
  if (paradas && typeof paradas === 'object') {
    for (const [bandera, rows] of Object.entries(paradas)) {
      for (const p of rows || []) {
        const id = p.Identificador || p.Codigo;
        if (!id) continue;
        banderas.add(p.AbreviaturaBandera || bandera);
        if (!out.has(id)) {
          out.set(id, {
            id: String(id),
            name: p.Descripcion || String(id),
            codigo: p.Codigo || '',
            bandera: p.AbreviaturaBandera || bandera,
            banderaAmpliada: p.AbreviaturaAmpliadaBandera || '',
            lat: p.LatitudParada ? Number(p.LatitudParada) : null,
            lon: p.LongitudParada ? Number(p.LongitudParada) : null,
          });
        }
      }
    }
  }
  return { stops: [...out.values()], banderas: [...banderas] };
}

async function getStops(ctx, code) {
  const key = String(code);
  const hit = stopsCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.stops) return hit;
  const params = { codigoLineaParada: Number(code), isSublinea: false, isInteligente: false };
  let data = await soap(ctx, 'RecuperarParadasCompletoPorLinea', params);
  let flat = flattenStops(data);
  if (!flat.stops.length) {
    data = await soap(ctx, 'RecuperarParadasConBanderaYDestinoPorLinea', params);
    flat = flattenStops(data);
  }
  const locMap = {};
  try {
    const d9 = await soap(ctx, 'RecuperarParadasPorLineaParaCuandoLlega', {
      codigoLineaParada: Number(code), isSubLinea: false, isInteligente: false,
    });
    for (const row of d9.lineas || []) {
      if (row.Identificador) locMap[row.Identificador] = {
        calle: row.CallePrincipal || '', inter: row.CalleInterseccion || '',
      };
    }
  } catch {}
  flat.stops = flat.stops.map((s) => ({
    ...s, calle: locMap[s.id]?.calle || '', inter: locMap[s.id]?.inter || '',
  }));
  const val = { ts: Date.now(), ...flat };
  stopsCache.set(key, val);
  return val;
}

async function getRoute(ctx, code) {
  const key = String(code);
  const hit = routeCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.route) return hit;
  const params = { codigoLineaParada: Number(code), isSublinea: false };
  let data = await soap(ctx, 'RecuperarRecorridoParaMapaAbrevYAmpliPorEntidadYLinea', params);
  let pts = data.puntos || [];
  if (!pts.length) {
    data = await soap(ctx, 'RecuperarRecorridoParaMapaPorEntidadYLinea', params);
    pts = data.puntos || [];
  }
  const points = pts.map((p) => ({
    lat: Number(p.Latitud), lon: Number(p.Longitud),
    bandera: p.AbreviaturaBanderaSMP || '', desc: p.Descripcion || '', paso: !!p.IsPuntoPaso,
  })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  const val = { ts: Date.now(), points };
  routeCache.set(key, val);
  return val;
}

function normalizeArrival(a) {
  return {
    linea: a.DescripcionLinea || '',
    bandera: a.DescripcionBandera || '',
    banderaCorta: a.DescripcionCortaBandera || '',
    cartel: a.DescripcionCartelBandera || '',
    arribo: a.Arribo || '',
    lat: a.Latitud ? Number(a.Latitud) : null,
    lon: a.Longitud ? Number(a.Longitud) : null,
    latParada: a.LatitudParada ? Number(a.LatitudParada) : null,
    lonParada: a.LongitudParada ? Number(a.LongitudParada) : null,
    coche: a.IdentificadorCoche || '',
    chofer: a.IdentificadorChofer || '',
    desvio: a.DesvioHorario || '',
    gps: a.UltimaFechaHoraGPS || '',
    adaptado: String(a.EsAdaptado).toLowerCase() === 'true',
    error: a.MensajeError || '',
    codigoLinea: a.CodigoLineaParada || '',
  };
}

async function getArrivals(ctx, code, stopId) {
  const key = `${code}|${stopId}`;
  const hit = arrCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.arr) return hit.data;
  const line = lineOf(code);
  const data = await soap(ctx, 'RecuperarProximosArribos', {
    identificadorParada: String(stopId),
    codigoLineaParada: Number(code),
    codigoAplicacion: line.app ?? 0,
    localidad: line.localidad || 'BUENOS AIRES',
    isSublinea: false,
    isSoloAdaptados: false,
  });
  const out = {
    ok: data.CodigoEstado === 0,
    codigo: data.CodigoEstado,
    mensaje: data.MensajeEstado || '',
    arrivals: (data.arribos || []).map(normalizeArrival),
  };
  arrCache.set(key, { ts: Date.now(), data: out });
  return out;
}

async function track(ctx, code, coche, lat, lon) {
  const key = `${code}|${coche}|${lat || ''}|${lon || ''}`;
  const hit = trackCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.track) return hit.data;
  const { stops } = await getStops(ctx, code);
  const withCoord = stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  if (!withCoord.length) return { found: false, error: 'La línea no tiene paradas con coordenadas' };

  let seed = { lat: Number(lat), lon: Number(lon) };
  const hasSeed = Number.isFinite(seed.lat) && Number.isFinite(seed.lon);
  let ranked;
  if (hasSeed) {
    ranked = withCoord.map((s) => ({ s, d: haversine(seed.lat, seed.lon, s.lat, s.lon) }))
      .sort((a, b) => a.d - b.d).slice(0, 42);
  } else {
    const N = Math.min(24, withCoord.length);
    const seen = new Set();
    ranked = [];
    for (let i = 0; i < N; i++) {
      const s = withCoord[Math.floor(i * (withCoord.length - 1) / Math.max(1, N - 1))];
      if (!seen.has(s.id)) { seen.add(s.id); ranked.push({ s, d: 0 }); }
    }
  }
  let best = null;
  for (let i = 0; i < ranked.length; i += 4) {
    const batch = ranked.slice(i, i + 4);
    const res = await Promise.all(batch.map(({ s }) => getArrivals(ctx, code, s.id).catch(() => null)));
    for (let j = 0; j < res.length; j++) {
      const r = res[j]; if (!r || !r.ok) continue;
      const a = r.arrivals.find((x) => String(x.coche) === String(coche));
      if (a) {
        const ts = parseGps(a.gps);
        if (!best || ts > best.ts) best = { ts, stop: batch[j].s, a };
      }
    }
    if (best) break;
  }
  const out = best ? {
    found: true, coche: String(coche), lat: best.a.lat, lon: best.a.lon,
    gps: best.a.gps, age: Math.round((Date.now() - best.ts) / 1000),
    bandera: best.a.bandera, desvio: best.a.desvio, chofer: best.a.chofer,
    stop: { id: best.stop.id, name: best.stop.name, lat: best.stop.lat, lon: best.stop.lon },
  } : { found: false, error: 'No se encontró el coche en las paradas consultadas', probed: ranked.length };
  trackCache.set(key, { ts: Date.now(), data: out });
  return out;
}

async function nearby(ctx, lat, lon, code, companyId) {
  let empresas;
  if (code) {
    empresas = lineOf(code).empresas;
  } else if (companyId) {
    const c = companyById(companyId);
    if (!c) throw new Error('Empresa desconocida');
    empresas = [...new Set(c.lines.map((x) => CATALOG.lines[x].emp).filter(Boolean))].join(';');
  } else {
    empresas = '191;7';
  }
  if (!empresas) empresas = '191;7';
  const data = await soap(ctx, 'RecuperarParadasMasCercanasPorLocalidadProvinciaPais', {
    latitud: Number(lat), longitud: Number(lon), listaCodigosEmpresa: empresas,
    descripcionProvincia: 'BUENOS AIRES', descripcionPais: 'ARGENTINA', isInteligente: false,
  });
  return {
    ok: data.CodigoEstado === 0, codigo: data.CodigoEstado, mensaje: data.MensajeEstado || '',
    stops: (data.paradas || []).map((p) => ({
      id: p.Identificador, name: p.Descripcion, calle: p.CallePrincipal || '',
      inter: p.CalleInterseccion || '', lineas: p.Lineas || '',
      lat: p.Latitud ? Number(p.Latitud) : null, lon: p.Longitud ? Number(p.Longitud) : null,
    })),
  };
}

async function getCalles(ctx, code) {
  const key = String(code);
  const hit = callesCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.calles) return hit.rows;
  const data = await soap(ctx, 'RecuperarCallesPrincipalPorLinea', { codigoLineaParada: Number(code), isSubLinea: false });
  const rows = (data.calles || []).map((c) => ({ code: String(c.Codigo), name: c.Descripcion || String(c.Codigo) }));
  callesCache.set(key, { ts: Date.now(), rows });
  return rows;
}

async function getIntersecciones(ctx, code, calle) {
  const key = `${code}|${calle}`;
  const hit = interCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.inter) return hit.rows;
  const data = await soap(ctx, 'RecuperarInterseccionPorLineaYCalle', {
    codigoLineaParada: Number(code), codigoCalle: Number(calle), isSubLinea: false,
  });
  const rows = (data.calles || data.interseccion || []).map((c) => ({ code: String(c.Codigo), name: c.Descripcion || String(c.Codigo) }));
  interCache.set(key, { ts: Date.now(), rows });
  return rows;
}

async function getParadasDir(ctx, code, calle, int) {
  const key = `${code}|${calle}|${int}`;
  const hit = paradasCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.paradas) return hit.rows;
  const data = await soap(ctx, 'RecuperarParadasPorLineaCalleEInterseccion', {
    codigoLinea: Number(code), codigoCalle: Number(calle), codigoInterseccion: Number(int),
    isSublinea: false, isInteligente: false,
  });
  const rows = (data.paradas || []).map((p) => ({
    id: String(p.Identificador || p.Codigo),
    name: p.Descripcion || String(p.Identificador || p.Codigo),
    calle: p.CallePrincipal || '', inter: p.CalleInterseccion || '',
    lineas: p.Lineas || '', lat: p.Latitud ? Number(p.Latitud) : null, lon: p.Longitud ? Number(p.Longitud) : null,
  }));
  paradasCache.set(key, { ts: Date.now(), rows });
  return rows;
}

async function pool(items, limit, fn) {
  const q = [...items];
  const workers = Array.from({ length: Math.min(limit, q.length) }, async () => {
    while (q.length) { const x = q.shift(); try { await fn(x); } catch {} }
  });
  await Promise.all(workers);
}

async function geoArrivals(ctx, inter) {
  const stops = inter.stops || [];
  const results = new Array(stops.length);
  await pool(stops.map((_, i) => i), 10, async (i) => {
    const s = stops[i];
    try {
      const r = await getArrivals(ctx, s.line, s.id);
      results[i] = { stop: s, ok: r.ok, mensaje: r.mensaje, arrivals: r.arrivals || [] };
    } catch (e) {
      results[i] = { stop: s, ok: false, mensaje: e.message, arrivals: [] };
    }
  });
  const map = new Map();
  for (const g of results) {
    if (!g) continue;
    for (const a of g.arrivals) {
      if (!a.coche) continue;
      const k = `${g.stop.line}|${a.coche}`;
      const eta = etaMinutes(a.arribo);
      const b = { ...a, line: g.stop.line, company: g.stop.company, stop: g.stop, eta };
      const prev = map.get(k);
      if (!prev || eta < prev.eta || (eta === prev.eta && parseGps(b.gps) > parseGps(prev.gps))) map.set(k, b);
    }
  }
  const buses = [...map.values()].sort((a, b) => a.eta - b.eta || lineSort(a.line, b.line));
  return {
    ok: results.some((g) => g?.ok), stops: stops.length,
    groups: results, buses,
    mensaje: results.every((g) => g && !g.ok) ? (results[0]?.mensaje || 'Sin datos') : 'ok',
  };
}

/* ── araña ──────────────────────────────────────────────────────────── */
function spiderCandidates(lat, lon, radius, companies, maxStops) {
  const comps = companies.length ? new Set(companies) : null;
  let candidates = indexState.stops.filter((s) => (!comps || comps.has(s.company)) &&
    !CATALOG.lines[s.line]?.disabled && haversine(lat, lon, s.lat, s.lon) <= radius);
  candidates.sort((a, b) => haversine(lat, lon, a.lat, a.lon) - haversine(lat, lon, b.lat, b.lon));
  return { comps, candidates: candidates.slice(0, maxStops) };
}

async function spider(ctx, lat, lon, radius, companies, maxStops, iterations, maxAge, refresh) {
  const cacheKey = `${lat.toFixed(4)}|${lon.toFixed(4)}|${radius}|${[...companies].sort().join(',')}|${iterations}|${maxAge}|${maxStops}`;
  if (!refresh) {
    const hit = spiderCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < TTL.spider) {
      return { ...hit.data, cached: true, cachedAge: Math.round((Date.now() - hit.ts) / 1000) };
    }
  }
  if (!indexState.ready) return { indexing: true, status: indexStatus() };
  const { comps, candidates } = spiderCandidates(lat, lon, radius, companies, maxStops);
  const buses = new Map(); const scanned = new Set();
  const scan = async (s) => {
    const key = `${s.line}|${s.id}`;
    if (scanned.has(key)) return;
    scanned.add(key);
    const r = await getArrivals(ctx, s.line, s.id);
    for (const a of r.arrivals || []) {
      if (!a.coche) continue;
      const ts = parseGps(a.gps);
      const age = ts ? Math.round((Date.now() - ts) / 60000) : 999;
      if (age > maxAge) continue;
      const bk = `${s.line}|${a.coche}`;
      const b = { line: s.line, company: s.company, coche: a.coche, chofer: a.chofer,
        bandera: a.bandera, arribo: a.arribo, lat: a.lat, lon: a.lon, gps: a.gps, age,
        stop: { id: s.id, name: s.name, calle: s.calle, inter: s.inter },
        desvio: a.desvio, adaptado: a.adaptado };
      if (!buses.has(bk) || age < buses.get(bk).age) buses.set(bk, b);
    }
  };
  const t0 = Date.now();
  await pool(candidates, 10, scan);
  if (iterations > 0 && buses.size) {
    const extra = [];
    for (const b of buses.values()) {
      if (!Number.isFinite(b.lat) || !Number.isFinite(b.lon)) continue;
      const near = indexState.stops.filter((s) => (!comps || comps.has(s.company)) &&
        !CATALOG.lines[s.line]?.disabled && haversine(b.lat, b.lon, s.lat, s.lon) <= Math.max(1500, radius / 2) &&
        !scanned.has(`${s.line}|${s.id}`));
      near.sort((x, y) => haversine(b.lat, b.lon, x.lat, x.lon) - haversine(b.lat, b.lon, y.lat, y.lon));
      extra.push(...near.slice(0, 8));
      if (extra.length >= 80) break;
    }
    const uniq = []; const seen = new Set();
    for (const s of extra) { const k = `${s.line}|${s.id}`; if (!seen.has(k)) { seen.add(k); uniq.push(s); } }
    await pool(uniq.slice(0, 80), 10, scan);
  }
  const data = { ok: true, buses: [...buses.values()].sort((a, b) => a.age - b.age),
    scanned: scanned.size, totalStops: candidates.length, center: { lat, lon }, radius,
    companies: comps ? [...comps] : [], elapsed: Date.now() - t0 };
  spiderCache.set(cacheKey, { ts: Date.now(), data });
  return data;
}

function spiderStreamResponse(ctx, request, lat, lon, radius, companies, maxStops, iterations, maxAge, refresh) {
  const encoder = new TextEncoder();
  const cacheKey = `${lat.toFixed(4)}|${lon.toFixed(4)}|${radius}|${[...companies].sort().join(',')}|${iterations}|${maxAge}|${maxStops}`;
  let cancelled = false;
  let controllerRef = null;
  let closed = false;
  const sse = (event, data) => {
    if (closed || !controllerRef) return;
    try { controllerRef.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { closed = true; }
  };
  try { request.signal?.addEventListener('abort', () => { cancelled = true; }); } catch {}

  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller;
      controller.enqueue(encoder.encode(': connected\n\n'));
      (async () => {
        try {
          await ensureData(ctx);
          if (!refresh) {
            const hit = spiderCache.get(cacheKey);
            if (hit && Date.now() - hit.ts < TTL.spider) {
              for (const b of hit.data.buses) sse('bus', b);
              sse('progress', { scanned: hit.data.scanned, total: hit.data.totalStops, buses: hit.data.buses.length });
              sse('done', { ...hit.data, cached: true, cachedAge: Math.round((Date.now() - hit.ts) / 1000) });
              closed = true; try { controller.close(); } catch {}
              return;
            }
          }
          if (!indexState.ready) { sse('error', { error: indexState.error || 'Índice de paradas no listo' }); closed = true; try { controller.close(); } catch {} return; }
          const { comps, candidates } = spiderCandidates(lat, lon, radius, companies, maxStops);
          sse('start', { total: candidates.length, center: { lat, lon }, radius });
          const busMap = new Map(); let scanned = 0; const t0 = Date.now();
          const scan = async (s) => {
            if (cancelled) return;
            let r;
            try { r = await getArrivals(ctx, s.line, s.id); } catch { return; }
            if (cancelled) return;
            for (const a of r.arrivals || []) {
              if (!a.coche) continue;
              const ts = parseGps(a.gps);
              const age = ts ? Math.round((Date.now() - ts) / 60000) : 999;
              if (age > maxAge) continue;
              const bk = `${s.line}|${a.coche}`;
              const b = { line: s.line, company: s.company, coche: a.coche, chofer: a.chofer,
                bandera: a.bandera, arribo: a.arribo, lat: a.lat, lon: a.lon, gps: a.gps, age,
                stop: { id: s.id, name: s.name, calle: s.calle, inter: s.inter },
                desvio: a.desvio, adaptado: a.adaptado };
              const prev = busMap.get(bk);
              if (!prev || age < prev.age) { busMap.set(bk, b); sse('bus', b); }
            }
            scanned += 1;
            if (scanned % 5 === 0 || scanned === candidates.length) {
              sse('progress', { scanned, total: candidates.length, buses: busMap.size });
            }
          };
          await pool(candidates, 10, scan);
          if (iterations > 0 && busMap.size && !cancelled) {
            const extra = [];
            for (const b of busMap.values()) {
              if (!Number.isFinite(b.lat) || !Number.isFinite(b.lon)) continue;
              const near = indexState.stops.filter((s) => (!comps || comps.has(s.company)) &&
                !CATALOG.lines[s.line]?.disabled && haversine(b.lat, b.lon, s.lat, s.lon) <= Math.max(1500, radius / 2));
              near.sort((x, y) => haversine(b.lat, b.lon, x.lat, x.lon) - haversine(b.lat, b.lon, y.lat, y.lon));
              extra.push(...near.slice(0, 8));
              if (extra.length >= 80) break;
            }
            const uniq = []; const seen = new Set();
            for (const s of extra) { const k = `${s.line}|${s.id}`; if (!seen.has(k)) { seen.add(k); uniq.push(s); } }
            await pool(uniq.slice(0, 80), 10, scan);
          }
          if (cancelled) { closed = true; try { controller.close(); } catch {} return; }
          const data = { ok: true, buses: [...busMap.values()].sort((a, b) => a.age - b.age),
            scanned, totalStops: candidates.length, center: { lat, lon }, radius,
            companies: comps ? [...comps] : [], elapsed: Date.now() - t0 };
          spiderCache.set(cacheKey, { ts: Date.now(), data });
          sse('done', data);
          closed = true; try { controller.close(); } catch {}
        } catch (e) {
          sse('error', { error: e.message });
          closed = true; try { controller.close(); } catch {}
        }
      })();
    },
    cancel() { cancelled = true; },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

/* ── HTTP ───────────────────────────────────────────────────────────── */
function jsonResponse(code, obj) {
  return new Response(JSON.stringify(obj), {
    status: code,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

async function handleApi(ctx, u) {
  const p = u.pathname;
  if (p === '/api/catalog') return jsonResponse(200, CATALOG);
  if (p === '/api/health') return jsonResponse(200, { ok: true, creds: !!(ctx.env?.EFISAT_USER && ctx.env?.EFISAT_PASS), lines: Object.keys(CATALOG.lines).length });
  if (p === '/api/stops') {
    const code = u.searchParams.get('line');
    const data = await getStops(ctx, code);
    return jsonResponse(200, { ok: true, line: lineOf(code), ...data });
  }
  if (p === '/api/arrivals') {
    const code = u.searchParams.get('line'), stop = u.searchParams.get('stop');
    if (!code || !stop) return jsonResponse(400, { error: 'Faltan line/stop' });
    return jsonResponse(200, await getArrivals(ctx, code, stop));
  }
  if (p === '/api/route') {
    const code = u.searchParams.get('line');
    return jsonResponse(200, { ok: true, ...(await getRoute(ctx, code)) });
  }
  if (p === '/api/track') {
    const code = u.searchParams.get('line'), coche = u.searchParams.get('coche');
    if (!code || !coche) return jsonResponse(400, { error: 'Faltan line/coche' });
    return jsonResponse(200, await track(ctx, code, coche, u.searchParams.get('lat'), u.searchParams.get('lon')));
  }
  if (p === '/api/nearby') {
    const lat = u.searchParams.get('lat'), lon = u.searchParams.get('lon');
    if (!lat || !lon) return jsonResponse(400, { error: 'Faltan lat/lon' });
    return jsonResponse(200, await nearby(ctx, lat, lon, u.searchParams.get('line'), u.searchParams.get('company')));
  }
  if (p === '/api/localities') {
    const c = companyById(u.searchParams.get('company'));
    if (!c) return jsonResponse(404, { error: 'Empresa desconocida' });
    return jsonResponse(200, { ok: true, company: c, localities: localitiesOf(c) });
  }
  if (p === '/api/lines') {
    const c = companyById(u.searchParams.get('company'));
    if (!c) return jsonResponse(404, { error: 'Empresa desconocida' });
    const loc = u.searchParams.get('locality');
    let codes = c.lines;
    if (loc && loc !== 'Sin localidad') {
      codes = codes.filter((code) => (CATALOG.lines[code].locs || []).some((x) => normLoc(x) === normLoc(loc)));
    } else if (loc === 'Sin localidad') {
      codes = codes.filter((code) => !(CATALOG.lines[code].locs || []).length);
    }
    return jsonResponse(200, { ok: true, lines: codes.map((code) => CATALOG.lines[code]) });
  }
  if (p === '/api/calles') {
    const code = u.searchParams.get('line');
    if (!code) return jsonResponse(400, { error: 'Falta line' });
    return jsonResponse(200, { ok: true, line: lineOf(code), calles: await getCalles(ctx, code) });
  }
  if (p === '/api/intersecciones') {
    const code = u.searchParams.get('line'), calle = u.searchParams.get('calle');
    if (!code || !calle) return jsonResponse(400, { error: 'Faltan line/calle' });
    return jsonResponse(200, { ok: true, line: lineOf(code), intersecciones: await getIntersecciones(ctx, code, calle) });
  }
  if (p === '/api/paradas') {
    const code = u.searchParams.get('line'), calle = u.searchParams.get('calle'), int = u.searchParams.get('int');
    if (!code || !calle || !int) return jsonResponse(400, { error: 'Faltan line/calle/int' });
    return jsonResponse(200, { ok: true, line: lineOf(code), paradas: await getParadasDir(ctx, code, calle, int) });
  }
  if (p === '/api/geo/status') return jsonResponse(200, geoStatus());
  if (p === '/api/geo/build') return jsonResponse(202, geoStatus());
  if (p === '/api/geo/localities') {
    if (!geoState.ready) return jsonResponse(503, { error: 'Índice de calles no listo', ...geoStatus() });
    const localities = Object.values(geoState.localities).map((l) => ({
      key: l.key, name: l.name, center: l.center, stops: l.stops,
      streets: Object.keys(l.streets).length, lines: l.lines.length, companies: l.companies.length,
    })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return jsonResponse(200, { ok: true, ts: geoState.ts, localities });
  }
  if (p === '/api/geo/calles') {
    const loc = geoLocality(u.searchParams.get('locality'));
    if (!loc) return jsonResponse(404, { error: 'Localidad desconocida' });
    const calles = Object.values(loc.streets).map((s) => ({
      key: s.key, name: s.name, stops: s.stops, inters: Object.keys(s.inters).length, lines: s.lines,
    })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return jsonResponse(200, {
      ok: true, locality: { key: loc.key, name: loc.name, center: loc.center, stops: loc.stops, streets: Object.keys(loc.streets).length, lines: loc.lines },
      calles,
    });
  }
  if (p === '/api/geo/inters') {
    const loc = geoLocality(u.searchParams.get('locality'));
    const calle = geoCalle(loc, u.searchParams.get('calle'));
    if (!loc || !calle) return jsonResponse(404, { error: 'Calle desconocida' });
    const inters = Object.values(calle.inters).map((x) => ({
      key: x.key, name: x.name, stops: x.stops.length, lines: x.lines, companies: x.companies,
    })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return jsonResponse(200, {
      ok: true,
      locality: { key: loc.key, name: loc.name },
      calle: { key: calle.key, name: calle.name, stops: calle.stops, lines: calle.lines },
      inters,
    });
  }
  if (p === '/api/geo/stops') {
    const loc = geoLocality(u.searchParams.get('locality'));
    const calle = geoCalle(loc, u.searchParams.get('calle'));
    const inter = geoInter(calle, u.searchParams.get('inter'));
    if (!loc || !calle || !inter) return jsonResponse(404, { error: 'Intersección desconocida' });
    return jsonResponse(200, {
      ok: true,
      locality: { key: loc.key, name: loc.name },
      calle: { key: calle.key, name: calle.name },
      inter: { key: inter.key, name: inter.name, stops: inter.stops, lines: inter.lines, companies: inter.companies },
    });
  }
  if (p === '/api/geo/arrivals') {
    const loc = geoLocality(u.searchParams.get('locality'));
    const calle = geoCalle(loc, u.searchParams.get('calle'));
    const inter = geoInter(calle, u.searchParams.get('inter'));
    if (!loc || !calle || !inter) return jsonResponse(404, { error: 'Intersección desconocida' });
    const data = await geoArrivals(ctx, inter);
    return jsonResponse(200, {
      ok: data.ok, mensaje: data.mensaje, stops: data.stops,
      locality: { key: loc.key, name: loc.name },
      calle: { key: calle.key, name: calle.name },
      inter: { key: inter.key, name: inter.name },
      groups: data.groups, buses: data.buses,
    });
  }
  if (p === '/api/geo/search') {
    if (!geoState.ready) return jsonResponse(503, { error: 'Índice de calles no listo', ...geoStatus() });
    const q = normKey(u.searchParams.get('q'));
    if (q.length < 2) return jsonResponse(200, { ok: true, localities: [], calles: [] });
    const localities = [];
    const calles = [];
    for (const loc of Object.values(geoState.localities)) {
      if (normKey(loc.name).includes(q)) {
        localities.push({ key: loc.key, name: loc.name, stops: loc.stops, streets: Object.keys(loc.streets).length, lines: loc.lines.length, companies: loc.companies.length });
      }
      for (const st of Object.values(loc.streets)) {
        if (st.key.includes(q) || normKey(st.name).includes(q)) {
          calles.push({
            locality: { key: loc.key, name: loc.name },
            calle: { key: st.key, name: st.name, stops: st.stops, inters: Object.keys(st.inters).length, lines: st.lines },
          });
        }
      }
    }
    calles.sort((a, b) => b.calle.stops - a.calle.stops);
    return jsonResponse(200, { ok: true, localities: localities.slice(0, 20), calles: calles.slice(0, 40) });
  }
  if (p === '/api/geo/near') {
    if (!geoState.ready) return jsonResponse(503, { error: 'Índice de calles no listo', ...geoStatus() });
    const lat = Number(u.searchParams.get('lat')), lon = Number(u.searchParams.get('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return jsonResponse(400, { error: 'Faltan lat/lon' });
    let best = null;
    for (const loc of Object.values(geoState.localities)) {
      for (const st of Object.values(loc.streets)) {
        for (const it of Object.values(st.inters)) {
          for (const s of it.stops) {
            const d = haversine(lat, lon, s.lat, s.lon);
            if (!best || d < best.distance) {
              best = {
                distance: Math.round(d),
                locality: { key: loc.key, name: loc.name },
                calle: { key: st.key, name: st.name },
                inter: { key: it.key, name: it.name, stops: it.stops.length, lines: it.lines },
                stop: s,
              };
            }
          }
        }
      }
    }
    if (!best) return jsonResponse(404, { error: 'Sin paradas cercanas' });
    return jsonResponse(200, { ok: true, ...best });
  }
  if (p === '/api/index/status') return jsonResponse(200, indexStatus());
  if (p === '/api/index/build') return jsonResponse(202, indexStatus());
  if (p === '/api/spider/stream') {
    const lat = Number(u.searchParams.get('lat') || -34.6037);
    const lon = Number(u.searchParams.get('lon') || -58.3816);
    const radius = Math.min(150000, Math.max(500, Number(u.searchParams.get('radius') || 5000)));
    const maxStops = Math.max(1, Number(u.searchParams.get('maxStops') || 200));
    const iterations = Math.min(2, Math.max(0, Number(u.searchParams.get('iterations') || 1)));
    const maxAge = Math.min(60, Math.max(1, Number(u.searchParams.get('maxAge') || 15)));
    const companies = (u.searchParams.get('companies') || '').split(',').filter(Boolean);
    const refresh = u.searchParams.get('refresh') === '1';
    return spiderStreamResponse(ctx, ctx.request, lat, lon, radius, companies, maxStops, iterations, maxAge, refresh);
  }
  if (p === '/api/spider') {
    const lat = Number(u.searchParams.get('lat') || -34.6037);
    const lon = Number(u.searchParams.get('lon') || -58.3816);
    const radius = Math.min(150000, Math.max(500, Number(u.searchParams.get('radius') || 5000)));
    const maxStops = Math.max(1, Number(u.searchParams.get('maxStops') || 200));
    const iterations = Math.min(2, Math.max(0, Number(u.searchParams.get('iterations') || 1)));
    const maxAge = Math.min(60, Math.max(1, Number(u.searchParams.get('maxAge') || 15)));
    const companies = (u.searchParams.get('companies') || '').split(',').filter(Boolean);
    const refresh = u.searchParams.get('refresh') === '1';
    const r = await spider(ctx, lat, lon, radius, companies, maxStops, iterations, maxAge, refresh);
    return jsonResponse(r.indexing ? 202 : 200, r);
  }
  return jsonResponse(404, { error: 'Not found' });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ctx = { env, origin: url.origin, request };
    if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, SOAPAction, Authorization',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
    if (url.pathname.startsWith('/api/')) {
      try {
        await ensureData(ctx);
        return await handleApi(ctx, url);
      } catch (e) {
        return jsonResponse(502, { error: 'Error del proveedor SOAP', detail: e.message });
      }
    }
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
};
