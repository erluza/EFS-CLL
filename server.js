/* EFS-CLL — servidor Node sin dependencias.
 * Flujo principal localidad→calle→intersección→dirección→arribos (estilo L98
 * PRO), más el explorador empresa→línea→parada y la araña de flota.
 * Credenciales SIEMPRE por entorno o config.local.json.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 3000);
const SOAP_URL = process.env.SOAP_URL || 'https://clswbsas.smartmovepro.net/ModuloParadas/SWParadas.asmx';
const NS = 'http://clsw.smartmovepro.net/';
function loadCreds() {
  if (process.env.EFISAT_USER && process.env.EFISAT_PASS) {
    return { user: process.env.EFISAT_USER, pass: process.env.EFISAT_PASS };
  }
  try {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.local.json'), 'utf8'));
    if (c.user && c.pass) return { user: c.user, pass: c.pass };
  } catch {}
  return { user: '', pass: '' };
}
const CREDS = loadCreds();
const USER = CREDS.user;
const PASS = CREDS.pass;
const CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, 'data/catalog.json'), 'utf8'));
const CACHE_DIR = path.join(__dirname, 'data/cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });

const stopsCache = new Map();   // code -> {ts, stops, banderas}
const routeCache = new Map();   // code -> {ts, points}
const arrCache = new Map();     // key -> {ts, data}
const trackCache = new Map();   // key -> {ts, data}
const callesCache = new Map();  // code -> {ts, rows}
const interCache = new Map();   // code|calle -> {ts, rows}
const paradasCache = new Map(); // code|calle|int -> {ts, rows}
const spiderCache = new Map();   // key -> {ts, data}
const TTL = { stops: 6 * 3600e3, route: 15 * 60e3, arr: 8e3, track: 15e3, calles: 10 * 60e3, inter: 10 * 60e3, paradas: 10 * 60e3, spider: 120e3 };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlDecode = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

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

async function soap(op, params) {
  if (!USER || !PASS) throw new Error('Faltan EFISAT_USER / EFISAT_PASS en el entorno');
  const body = envelope(op, { usuario: USER, clave: PASS, ...params });
  const res = await fetch(SOAP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml;charset=utf-8',
      'SOAPAction': NS + op,
      'User-Agent': 'L98PRO-local/1.0',
      'Connection': 'close',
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

function lineOf(code) {
  const l = CATALOG.lines[String(code)];
  if (!l) throw new Error(`Línea ${code} no está en el catálogo`);
  return l;
}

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

async function getStops(code) {
  const key = String(code);
  const hit = stopsCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.stops) return hit;
  try {
    const disk = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `stops-${key}.json`), 'utf8'));
    if (disk.stops?.length && disk.stops[0].calle !== undefined && Date.now() - disk.ts < TTL.stops) {
      stopsCache.set(key, disk); return disk;
    }
  } catch {}
  const params = { codigoLineaParada: Number(code), isSublinea: false, isInteligente: false };
  let data = await soap('RecuperarParadasCompletoPorLinea', params);
  let flat = flattenStops(data);
  if (!flat.stops.length) {
    data = await soap('RecuperarParadasConBanderaYDestinoPorLinea', params);
    flat = flattenStops(data);
  }
  // op9 trae CallePrincipal / CalleInterseccion por parada: se usa para ubicar la parada
  const locMap = {};
  try {
    const d9 = await soap('RecuperarParadasPorLineaParaCuandoLlega', {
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
  try { fs.writeFileSync(path.join(CACHE_DIR, `stops-${key}.json`), JSON.stringify(val)); } catch {}
  return val;
}

async function getRoute(code) {
  const key = String(code);
  const hit = routeCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.route) return hit;
  const params = { codigoLineaParada: Number(code), isSublinea: false };
  let data = await soap('RecuperarRecorridoParaMapaAbrevYAmpliPorEntidadYLinea', params);
  let pts = data.puntos || [];
  if (!pts.length) {
    data = await soap('RecuperarRecorridoParaMapaPorEntidadYLinea', params);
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

async function getArrivals(code, stopId) {
  const key = `${code}|${stopId}`;
  const hit = arrCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.arr) return hit.data;
  const line = lineOf(code);
  const data = await soap('RecuperarProximosArribos', {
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

function haversine(a, b, c, d) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (c - a) * rad, dLon = (d - b) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function parseGps(s) {
  const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return 0;
  return new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +m[6]).getTime();
}

async function track(code, coche, lat, lon) {
  const key = `${code}|${coche}|${lat || ''}|${lon || ''}`;
  const hit = trackCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.track) return hit.data;
  const { stops } = await getStops(code);
  const withCoord = stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  if (!withCoord.length) return { found: false, error: 'La línea no tiene paradas con coordenadas' };

  let seed = { lat: Number(lat), lon: Number(lon) };
  const hasSeed = Number.isFinite(seed.lat) && Number.isFinite(seed.lon);
  let ranked;
  if (hasSeed) {
    ranked = withCoord.map((s) => ({ s, d: haversine(seed.lat, seed.lon, s.lat, s.lon) }))
      .sort((a, b) => a.d - b.d).slice(0, 42);
  } else {
    // sin semilla: muestreo parejo de toda la línea (no el centro geométrico)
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
    const res = await Promise.all(batch.map(({ s }) => getArrivals(code, s.id).catch(() => null)));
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

async function nearby(lat, lon, code, companyId) {
  let empresas;
  if (code) {
    empresas = lineOf(code).empresas;
  } else if (companyId) {
    const c = companyById(companyId);
    if (!c) throw new Error('Empresa desconocida');
    empresas = [...new Set(c.lines.map((x) => CATALOG.lines[x].emp).filter(Boolean))].join(';');
  } else {
    // sin empresa: MOQSA por defecto (evita PathTooLong con la lista completa)
    empresas = '191;7';
  }
  if (!empresas) empresas = '191;7';
  const data = await soap('RecuperarParadasMasCercanasPorLocalidadProvinciaPais', {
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

const normLoc = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();

async function getCalles(code) {
  const key = String(code);
  const hit = callesCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.calles) return hit.rows;
  const data = await soap('RecuperarCallesPrincipalPorLinea', { codigoLineaParada: Number(code), isSubLinea: false });
  const rows = (data.calles || []).map((c) => ({ code: String(c.Codigo), name: c.Descripcion || String(c.Codigo) }));
  callesCache.set(key, { ts: Date.now(), rows });
  return rows;
}

async function getIntersecciones(code, calle) {
  const key = `${code}|${calle}`;
  const hit = interCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.inter) return hit.rows;
  const data = await soap('RecuperarInterseccionPorLineaYCalle', {
    codigoLineaParada: Number(code), codigoCalle: Number(calle), isSubLinea: false,
  });
  const rows = (data.calles || data.interseccion || []).map((c) => ({ code: String(c.Codigo), name: c.Descripcion || String(c.Codigo) }));
  interCache.set(key, { ts: Date.now(), rows });
  return rows;
}

async function getParadasDir(code, calle, int) {
  const key = `${code}|${calle}|${int}`;
  const hit = paradasCache.get(key);
  if (hit && Date.now() - hit.ts < TTL.paradas) return hit.rows;
  const data = await soap('RecuperarParadasPorLineaCalleEInterseccion', {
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

function companyById(id) {
  return CATALOG.companies.find((c) => c.id === id) || null;
}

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

/* ── índice geográfico: localidad → calle → intersección ─────────────── */
const GEO_PATH = path.join(__dirname, 'data/street-index.json');
const GEO_CENTERS_PATH = path.join(__dirname, 'data/localities-geo.json');
const GEO_ALIAS = { 'BUENOS AIRES': 'CABA' };
// Centros corregidos a mano: Nominatim confunde nombres repetidos.
const GEO_FIX = {
  'PILAR CENTRO': [-34.4571, -58.9142],
  'POMPEYA': [-34.6407, -58.4163],
  'LIMA': [-34.0447, -59.1961],
  'SÁENZ PEÑA': [-34.5995, -58.5316],
  'SAN CARLOS': [-34.9294, -58.0001],
  'MALVINAS ARGENTINAS': [-34.4962, -58.6996],
  'ANGEL ECHEVERRY': [-35.0227, -58.0780],
  'ABASTO': [-34.9207, -57.9538],
  'ESCALADA': [-34.1610, -59.1174],
  'EL LIBERTADOR': [-34.5772, -58.5377],
  'BILLINGHURST': [-34.5752, -58.5747],
  'GUILLERMO HUDSON': [-34.7906, -58.1554],
};
const normKey = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[.,;:]/g, ' ').replace(/\s+/g, ' ').trim();

function loadGeoCenters() {
  const centers = {};
  try {
    const raw = JSON.parse(fs.readFileSync(GEO_CENTERS_PATH, 'utf8'));
    for (const [name, v] of Object.entries(raw)) {
      if (v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lon))) {
        centers[name] = { lat: Number(v.lat), lon: Number(v.lon) };
      }
    }
  } catch {}
  if (centers['BUENOS AIRES'] && !centers['CABA']) centers['CABA'] = centers['BUENOS AIRES'];
  delete centers['BUENOS AIRES'];
  for (const [name, [lat, lon]] of Object.entries(GEO_FIX)) centers[name] = { lat, lon };
  return centers;
}

const lineSort = (a, b) => {
  const na = Number(a), nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  if (Number.isFinite(na)) return -1;
  if (Number.isFinite(nb)) return 1;
  return String(a).localeCompare(String(b), 'es');
};

let geoState = { ready: false, building: false, ts: 0, sourceTs: 0, localities: {}, stops: 0, calles: 0, error: null };

function geoStatus() {
  return {
    ready: geoState.ready, building: geoState.building, ts: geoState.ts,
    sourceTs: geoState.sourceTs, localities: Object.keys(geoState.localities).length,
    stops: geoState.stops, calles: geoState.calles, error: geoState.error,
  };
}

function loadGeoIndex() {
  try {
    const d = JSON.parse(fs.readFileSync(GEO_PATH, 'utf8'));
    if (d.localities && d.ts && Date.now() - d.ts < 12 * 3600e3) {
      geoState = {
        ready: true, building: false, ts: d.ts, sourceTs: d.sourceTs || 0,
        localities: d.localities, stops: d.stops || 0, calles: d.calles || 0, error: null,
      };
      return true;
    }
  } catch {}
  return false;
}

async function buildGeoIndex() {
  if (geoState.building) return geoState;
  geoState.building = true;
  geoState.error = null;
  const t0 = Date.now();
  try {
    const stops = indexState.stops.length ? indexState.stops
      : (JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8')).stops || []);
    const centers = loadGeoCenters();
    const centerList = Object.entries(centers);
    const localities = {};

    for (const s of stops) {
      if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
      const line = CATALOG.lines[String(s.line)];
      if (!line || line.disabled) continue;
      const names = [...new Set((line.locs || []).map((x) => GEO_ALIAS[x] || x))];
      let chosen = null, best = Infinity;
      for (const name of names) {
        const c = centers[name];
        if (!c) continue;
        const d = haversine(s.lat, s.lon, c.lat, c.lon);
        if (d < best) { best = d; chosen = name; }
      }
      if (!chosen) {
        for (const [name, c] of centerList) {
          const d = haversine(s.lat, s.lon, c.lat, c.lon);
          if (d < best) { best = d; chosen = name; }
        }
      }
      if (!chosen) continue;
      const c = centers[chosen];
      const locKey = normKey(chosen);
      const loc = localities[locKey] || (localities[locKey] = {
        key: locKey, name: chosen, center: [c.lat, c.lon], streets: {},
        lines: new Set(), companies: new Set(),
      });
      const calleName = s.calle || 'Sin calle';
      const calleKey = normKey(calleName) || 'SIN CALLE';
      const street = loc.streets[calleKey] || (loc.streets[calleKey] = {
        key: calleKey, name: calleName, inters: {}, lines: new Set(),
      });
      const interName = s.inter || 'Sin intersección';
      const interKey = normKey(interName) || 'SIN INTERSECCION';
      const inter = street.inters[interKey] || (street.inters[interKey] = {
        key: interKey, name: interName, stops: [], lines: new Set(), companies: new Set(), seen: new Set(),
      });
      const sk = `${s.line}|${s.id}`;
      if (!inter.seen.has(sk)) {
        inter.seen.add(sk);
        inter.stops.push({
          id: s.id, line: s.line, company: s.company, bandera: s.bandera || '',
          name: s.name || s.id, lat: s.lat, lon: s.lon,
        });
      }
      inter.lines.add(String(s.line));
      inter.companies.add(String(s.company));
      street.lines.add(String(s.line));
      loc.lines.add(String(s.line));
      loc.companies.add(String(s.company));
    }

    const outLoc = {};
    let totalStops = 0, totalCalles = 0;
    for (const [lk, loc] of Object.entries(localities)) {
      const streets = {};
      let locStops = 0;
      for (const [sk, st] of Object.entries(loc.streets)) {
        const inters = {};
        let stStops = 0;
        for (const [ik, it] of Object.entries(st.inters)) {
          delete it.seen;
          it.lines = [...it.lines].sort(lineSort);
          it.companies = [...it.companies].sort();
          it.stops.sort((a, b) => lineSort(a.line, b.line) || String(a.bandera).localeCompare(String(b.bandera), 'es'));
          inters[ik] = it;
          stStops += it.stops.length;
        }
        streets[sk] = {
          key: st.key, name: st.name, stops: stStops,
          lines: [...st.lines].sort(lineSort), inters,
        };
        locStops += stStops;
        totalCalles += 1;
      }
      outLoc[lk] = {
        key: lk, name: loc.name, center: loc.center, stops: locStops,
        lines: [...loc.lines].sort(lineSort), companies: [...loc.companies].sort(), streets,
      };
      totalStops += locStops;
    }

    const out = { ts: Date.now(), sourceTs: indexState.ts || 0, stops: totalStops, calles: totalCalles, localities: outLoc };
    fs.writeFileSync(GEO_PATH, JSON.stringify(out));
    geoState = {
      ready: true, building: false, ts: out.ts, sourceTs: out.sourceTs,
      localities: outLoc, stops: totalStops, calles: totalCalles, error: null,
    };
    console.log(`[geo] ${Object.keys(outLoc).length} localidades · ${totalCalles} calles · ${totalStops} paradas · ${Date.now() - t0} ms`);
  } catch (e) {
    geoState.building = false;
    geoState.error = e.message;
    console.error('[geo]', e.message);
  }
  return geoState;
}

function geoLocality(key) { return geoState.localities[normKey(key)] || null; }
function geoCalle(loc, key) { return loc?.streets[normKey(key)] || null; }
function geoInter(calle, key) { return calle?.inters[normKey(key)] || null; }

function etaMinutes(s) {
  const t = String(s || '').toLowerCase();
  if (!t) return 999;
  if (t.includes('arrib') || t.includes('ahora') || t.includes('inmin')) return 0;
  const m = t.match(/(\d+)/);
  return m ? Number(m[1]) : 999;
}

async function geoArrivals(inter) {
  const stops = inter.stops || [];
  const results = new Array(stops.length);
  await pool(stops.map((_, i) => i), 10, async (i) => {
    const s = stops[i];
    try {
      const r = await getArrivals(s.line, s.id);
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

const INDEX_PATH = path.join(__dirname, 'data/stop-index.json');
let indexState = { ready: false, building: false, total: 0, done: 0, stops: [], ts: 0, error: null };
try {
  const d = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
  if (d.stops?.length) {
    indexState = { ready: true, building: false, total: d.lines?.length || 0, done: d.lines?.length || 0,
      stops: d.stops, ts: d.ts || 0, error: null };
    if (Date.now() - indexState.ts > 12 * 3600e3) indexState.ready = false;
  }
} catch {}

// El índice de calles se arma solo una vez y se reutiliza.
if (!loadGeoIndex() || (indexState.ts && geoState.sourceTs !== indexState.ts)) buildGeoIndex();

function indexStatus() {
  return { ready: indexState.ready, building: indexState.building, total: indexState.total,
    done: indexState.done, stops: indexState.stops.length, ts: indexState.ts, error: indexState.error };
}

async function pool(items, limit, fn) {
  const q = [...items];
  const workers = Array.from({ length: Math.min(limit, q.length) }, async () => {
    while (q.length) { const x = q.shift(); try { await fn(x); } catch {} }
  });
  await Promise.all(workers);
}

async function buildIndex() {
  if (indexState.building) return indexState;
  const lines = Object.values(CATALOG.lines).filter((l) => !l.disabled).map((l) => l.code);
  indexState = { ready: false, building: true, total: lines.length, done: 0, stops: [], ts: 0, error: null };
  const queue = [...lines]; const out = [];
  const worker = async () => {
    while (queue.length) {
      const code = queue.shift();
      try {
        const { stops } = await getStops(code);
        const l = CATALOG.lines[code];
        for (const s of stops) {
          if (Number.isFinite(s.lat) && Number.isFinite(s.lon)) {
            out.push({ line: code, company: l.company, id: s.id, name: s.name, bandera: s.bandera,
              calle: s.calle || '', inter: s.inter || '', lat: s.lat, lon: s.lon });
          }
        }
      } catch {}
      indexState.done += 1;
    }
  };
  try {
    await Promise.all(Array.from({ length: 6 }, worker));
    indexState.stops = out; indexState.ready = true; indexState.ts = Date.now();
    fs.writeFileSync(INDEX_PATH, JSON.stringify({ ts: indexState.ts, lines, stops: out }));
  } catch (e) { indexState.error = e.message; }
  indexState.building = false;
  return indexState;
}

async function spider(lat, lon, radius, companies, maxStops, iterations, maxAge, refresh) {
  const cacheKey = `${lat.toFixed(4)}|${lon.toFixed(4)}|${radius}|${[...companies].sort().join(',')}|${iterations}|${maxAge}|${maxStops}`;
  if (!refresh) {
    const hit = spiderCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < TTL.spider) {
      return { ...hit.data, cached: true, cachedAge: Math.round((Date.now() - hit.ts) / 1000) };
    }
  }
  if (!indexState.ready || Date.now() - indexState.ts > 12 * 3600e3) {
    buildIndex();
    return { indexing: true, status: indexStatus() };
  }
  const comps = companies.length ? new Set(companies) : null;
  let candidates = indexState.stops.filter((s) => (!comps || comps.has(s.company)) &&
    !CATALOG.lines[s.line]?.disabled && haversine(lat, lon, s.lat, s.lon) <= radius);
  candidates.sort((a, b) => haversine(lat, lon, a.lat, a.lon) - haversine(lat, lon, b.lat, b.lon));
  candidates = candidates.slice(0, maxStops);
  const buses = new Map(); const scanned = new Set();
  const scan = async (s) => {
    const key = `${s.line}|${s.id}`;
    if (scanned.has(key)) return;
    scanned.add(key);
    const r = await getArrivals(s.line, s.id);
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

function sse(res, event, data) {
  if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function spiderStream(req, res, lat, lon, radius, companies, maxStops, iterations, maxAge, refresh) {
  const cacheKey = `${lat.toFixed(4)}|${lon.toFixed(4)}|${radius}|${[...companies].sort().join(',')}|${iterations}|${maxAge}|${maxStops}`;
  if (!refresh) {
    const hit = spiderCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < TTL.spider) {
      for (const b of hit.data.buses) sse(res, 'bus', b);
      sse(res, 'progress', { scanned: hit.data.scanned, total: hit.data.totalStops, buses: hit.data.buses.length });
      sse(res, 'done', { ...hit.data, cached: true, cachedAge: Math.round((Date.now() - hit.ts) / 1000) });
      res.end(); return;
    }
  }
  let cancelled = false;
  req.on('close', () => { cancelled = true; });
  if (!indexState.ready || Date.now() - indexState.ts > 12 * 3600e3) {
    buildIndex();
    while (!indexState.ready && !cancelled) {
      sse(res, 'indexing', indexStatus());
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (cancelled) return;
    if (indexState.error) { sse(res, 'error', { error: indexState.error }); res.end(); return; }
  }
  const comps = companies.length ? new Set(companies) : null;
  let candidates = indexState.stops.filter((s) => (!comps || comps.has(s.company)) &&
    !CATALOG.lines[s.line]?.disabled && haversine(lat, lon, s.lat, s.lon) <= radius);
  candidates.sort((a, b) => haversine(lat, lon, a.lat, a.lon) - haversine(lat, lon, b.lat, b.lon));
  candidates = candidates.slice(0, maxStops);
  sse(res, 'start', { total: candidates.length, center: { lat, lon }, radius });
  const busMap = new Map(); let scanned = 0; const t0 = Date.now();
  const scan = async (s) => {
    if (cancelled) return;
    let r;
    try { r = await getArrivals(s.line, s.id); } catch { return; }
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
      if (!prev || age < prev.age) { busMap.set(bk, b); sse(res, 'bus', b); }
    }
    scanned += 1;
    if (scanned % 5 === 0 || scanned === candidates.length) {
      sse(res, 'progress', { scanned, total: candidates.length, buses: busMap.size });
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
  if (cancelled) return;
  const data = { ok: true, buses: [...busMap.values()].sort((a, b) => a.age - b.age),
    scanned, totalStops: candidates.length, center: { lat, lon }, radius,
    companies: comps ? [...comps] : [], elapsed: Date.now() - t0 };
  spiderCache.set(cacheKey, { ts: Date.now(), data });
  sse(res, 'done', data);
  res.end();
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (u.pathname === '/api/catalog') return json(res, 200, CATALOG);
    if (u.pathname === '/api/health') return json(res, 200, { ok: true, creds: !!USER, lines: Object.keys(CATALOG.lines).length });
    if (u.pathname === '/api/stops') {
      const code = u.searchParams.get('line');
      const data = await getStops(code);
      return json(res, 200, { ok: true, line: lineOf(code), ...data });
    }
    if (u.pathname === '/api/arrivals') {
      const code = u.searchParams.get('line'), stop = u.searchParams.get('stop');
      if (!code || !stop) return json(res, 400, { error: 'Faltan line/stop' });
      return json(res, 200, await getArrivals(code, stop));
    }
    if (u.pathname === '/api/route') {
      const code = u.searchParams.get('line');
      return json(res, 200, { ok: true, ...(await getRoute(code)) });
    }
    if (u.pathname === '/api/track') {
      const code = u.searchParams.get('line'), coche = u.searchParams.get('coche');
      if (!code || !coche) return json(res, 400, { error: 'Faltan line/coche' });
      return json(res, 200, await track(code, coche, u.searchParams.get('lat'), u.searchParams.get('lon')));
    }
    if (u.pathname === '/api/nearby') {
      const lat = u.searchParams.get('lat'), lon = u.searchParams.get('lon');
      if (!lat || !lon) return json(res, 400, { error: 'Faltan lat/lon' });
      return json(res, 200, await nearby(lat, lon, u.searchParams.get('line'), u.searchParams.get('company')));
    }
    if (u.pathname === '/api/localities') {
      const c = companyById(u.searchParams.get('company'));
      if (!c) return json(res, 404, { error: 'Empresa desconocida' });
      return json(res, 200, { ok: true, company: c, localities: localitiesOf(c) });
    }
    if (u.pathname === '/api/lines') {
      const c = companyById(u.searchParams.get('company'));
      if (!c) return json(res, 404, { error: 'Empresa desconocida' });
      const loc = u.searchParams.get('locality');
      let codes = c.lines;
      if (loc && loc !== 'Sin localidad') {
        codes = codes.filter((code) => (CATALOG.lines[code].locs || []).some((x) => normLoc(x) === normLoc(loc)));
      } else if (loc === 'Sin localidad') {
        codes = codes.filter((code) => !(CATALOG.lines[code].locs || []).length);
      }
      return json(res, 200, { ok: true, lines: codes.map((code) => CATALOG.lines[code]) });
    }
    if (u.pathname === '/api/calles') {
      const code = u.searchParams.get('line');
      if (!code) return json(res, 400, { error: 'Falta line' });
      return json(res, 200, { ok: true, line: lineOf(code), calles: await getCalles(code) });
    }
    if (u.pathname === '/api/intersecciones') {
      const code = u.searchParams.get('line'), calle = u.searchParams.get('calle');
      if (!code || !calle) return json(res, 400, { error: 'Faltan line/calle' });
      return json(res, 200, { ok: true, line: lineOf(code), intersecciones: await getIntersecciones(code, calle) });
    }
    if (u.pathname === '/api/paradas') {
      const code = u.searchParams.get('line'), calle = u.searchParams.get('calle'), int = u.searchParams.get('int');
      if (!code || !calle || !int) return json(res, 400, { error: 'Faltan line/calle/int' });
      return json(res, 200, { ok: true, line: lineOf(code), paradas: await getParadasDir(code, calle, int) });
    }
    /* ── API geográfica: localidad → calle → intersección ─────────────── */
    if (u.pathname === '/api/geo/status') return json(res, 200, geoStatus());
    if (u.pathname === '/api/geo/build') {
      if (!geoState.building) buildGeoIndex();
      return json(res, 202, geoStatus());
    }
    if (u.pathname === '/api/geo/localities') {
      if (!geoState.ready) return json(res, 503, { error: 'Índice de calles no listo', ...geoStatus() });
      const localities = Object.values(geoState.localities).map((l) => ({
        key: l.key, name: l.name, center: l.center, stops: l.stops,
        streets: Object.keys(l.streets).length, lines: l.lines.length, companies: l.companies.length,
      })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
      return json(res, 200, { ok: true, ts: geoState.ts, localities });
    }
    if (u.pathname === '/api/geo/calles') {
      const loc = geoLocality(u.searchParams.get('locality'));
      if (!loc) return json(res, 404, { error: 'Localidad desconocida' });
      const calles = Object.values(loc.streets).map((s) => ({
        key: s.key, name: s.name, stops: s.stops, inters: Object.keys(s.inters).length, lines: s.lines,
      })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
      return json(res, 200, {
        ok: true, locality: { key: loc.key, name: loc.name, center: loc.center, stops: loc.stops, streets: Object.keys(loc.streets).length, lines: loc.lines },
        calles,
      });
    }
    if (u.pathname === '/api/geo/inters') {
      const loc = geoLocality(u.searchParams.get('locality'));
      const calle = geoCalle(loc, u.searchParams.get('calle'));
      if (!loc || !calle) return json(res, 404, { error: 'Calle desconocida' });
      const inters = Object.values(calle.inters).map((x) => ({
        key: x.key, name: x.name, stops: x.stops.length, lines: x.lines, companies: x.companies,
      })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
      return json(res, 200, {
        ok: true,
        locality: { key: loc.key, name: loc.name },
        calle: { key: calle.key, name: calle.name, stops: calle.stops, lines: calle.lines },
        inters,
      });
    }
    if (u.pathname === '/api/geo/stops') {
      const loc = geoLocality(u.searchParams.get('locality'));
      const calle = geoCalle(loc, u.searchParams.get('calle'));
      const inter = geoInter(calle, u.searchParams.get('inter'));
      if (!loc || !calle || !inter) return json(res, 404, { error: 'Intersección desconocida' });
      return json(res, 200, {
        ok: true,
        locality: { key: loc.key, name: loc.name },
        calle: { key: calle.key, name: calle.name },
        inter: { key: inter.key, name: inter.name, stops: inter.stops, lines: inter.lines, companies: inter.companies },
      });
    }
    if (u.pathname === '/api/geo/arrivals') {
      const loc = geoLocality(u.searchParams.get('locality'));
      const calle = geoCalle(loc, u.searchParams.get('calle'));
      const inter = geoInter(calle, u.searchParams.get('inter'));
      if (!loc || !calle || !inter) return json(res, 404, { error: 'Intersección desconocida' });
      const data = await geoArrivals(inter);
      return json(res, 200, {
        ok: data.ok, mensaje: data.mensaje, stops: data.stops,
        locality: { key: loc.key, name: loc.name },
        calle: { key: calle.key, name: calle.name },
        inter: { key: inter.key, name: inter.name },
        groups: data.groups, buses: data.buses,
      });
    }
    if (u.pathname === '/api/geo/search') {
      if (!geoState.ready) return json(res, 503, { error: 'Índice de calles no listo', ...geoStatus() });
      const q = normKey(u.searchParams.get('q'));
      if (q.length < 2) return json(res, 200, { ok: true, localities: [], calles: [] });
      const localities = [];
      const calles = [];
      for (const loc of Object.values(geoState.localities)) {
        if (normKey(loc.name).includes(q)) {
          localities.push({ key: loc.key, name: loc.name, stops: loc.stops, streets: loc.streets, lines: loc.lines.length, companies: loc.companies.length });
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
      return json(res, 200, { ok: true, localities: localities.slice(0, 20), calles: calles.slice(0, 40) });
    }
    if (u.pathname === '/api/geo/near') {
      if (!geoState.ready) return json(res, 503, { error: 'Índice de calles no listo', ...geoStatus() });
      const lat = Number(u.searchParams.get('lat')), lon = Number(u.searchParams.get('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json(res, 400, { error: 'Faltan lat/lon' });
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
      if (!best) return json(res, 404, { error: 'Sin paradas cercanas' });
      return json(res, 200, { ok: true, ...best });
    }
    if (u.pathname === '/api/index/status') return json(res, 200, indexStatus());
    if (u.pathname === '/api/index/build') {
      const force = u.searchParams.get('force') === '1';
      if ((force || !indexState.ready) && !indexState.building) buildIndex();
      return json(res, 202, indexStatus());
    }
    if (u.pathname === '/api/spider/stream') {
      const lat = Number(u.searchParams.get('lat') || -34.6037);
      const lon = Number(u.searchParams.get('lon') || -58.3816);
      const radius = Math.min(150000, Math.max(500, Number(u.searchParams.get('radius') || 5000)));
      const maxStops = Math.max(1, Number(u.searchParams.get('maxStops') || 200));
      const iterations = Math.min(2, Math.max(0, Number(u.searchParams.get('iterations') || 1)));
      const maxAge = Math.min(60, Math.max(1, Number(u.searchParams.get('maxAge') || 15)));
      const companies = (u.searchParams.get('companies') || '').split(',').filter(Boolean);
      const refresh = u.searchParams.get('refresh') === '1';
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      try { await spiderStream(req, res, lat, lon, radius, companies, maxStops, iterations, maxAge, refresh); }
      catch (e) { sse(res, 'error', { error: e.message }); try { res.end(); } catch {} }
      return;
    }
    if (u.pathname === '/api/spider') {
      const lat = Number(u.searchParams.get('lat') || -34.6037);
      const lon = Number(u.searchParams.get('lon') || -58.3816);
      const radius = Math.min(150000, Math.max(500, Number(u.searchParams.get('radius') || 5000)));
      const maxStops = Math.max(1, Number(u.searchParams.get('maxStops') || 200));
      const iterations = Math.min(2, Math.max(0, Number(u.searchParams.get('iterations') || 1)));
      const maxAge = Math.min(60, Math.max(1, Number(u.searchParams.get('maxAge') || 15)));
      const companies = (u.searchParams.get('companies') || '').split(',').filter(Boolean);
      const refresh = u.searchParams.get('refresh') === '1';
      const r = await spider(lat, lon, radius, companies, maxStops, iterations, maxAge, refresh);
      return json(res, r.indexing ? 202 : 200, r);
    }
    // estáticos
    let file = u.pathname === '/' ? '/index.html' : u.pathname;
    const full = path.join(__dirname, 'public', path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
    if (!full.startsWith(path.join(__dirname, 'public'))) return json(res, 403, { error: 'Forbidden' });
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    console.error('[API]', e.message);
    json(res, 502, { error: 'Error del proveedor SOAP', detail: e.message });
  }
});

server.listen(PORT, () => {
  console.log(`EFS-CLL en http://localhost:${PORT}`);
  console.log(`Credenciales: ${USER ? 'OK' : 'FALTAN (EFISAT_USER/EFISAT_PASS)'}`);
  console.log(`Catálogo: ${CATALOG.companies.length} empresas, ${Object.keys(CATALOG.lines).length} líneas`);
});
