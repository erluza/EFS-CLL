<div align="center">

# EFS-CLL

**Arribos de colectivos en tiempo real para todas las líneas y empresas de EFISAT.**

Flujo principal estilo Línea 98 PRO, adaptado a todo el catálogo:

### LOCALIDAD → CALLE → INTERSECCIÓN → DIRECCIÓN → ARRIBOS

Sitio **100% estático** (`public/`) + un **Cloudflare Worker** que actúa como proxy del SOAP y guarda las credenciales como secretos.

</div>

> **Estado:** sitio estático + Cloudflare Worker. Las credenciales viven como secretos del Worker; la interfaz nunca pide credenciales al usuario.

---

## Correr

Desarrollo local (con Wrangler):

```bash
git clone https://github.com/erluza/EFS-CLL.git
cd EFS-CLL
cp .dev.vars.example .dev.vars   # completá EFISAT_USER / EFISAT_PASS
npx wrangler dev
# http://localhost:8787
```

Despliegue (Cloudflare Workers + Static Assets):

```bash
npx wrangler secret put EFISAT_USER
npx wrangler secret put EFISAT_PASS
npx wrangler deploy
```

El sitio estático vive en `public/` y el Worker (`worker/index.js`) atiende las rutas `/api/*` en el mismo origen, reenviando al SOAP de SmartMove por HTTPS y agregando CORS. Las credenciales viven solo como secretos del Worker: nunca llegan al navegador.

## Flujo principal

1. **Localidad** — 120 localidades con cantidad de paradas, calles y líneas. Búsqueda por nombre y búsqueda global de calles (“MITRE” muestra todas las calles Mitre, separadas por localidad).
2. **Calle** — calles de esa localidad, con paradas, intersecciones y líneas.
3. **Intersección** — esquinas de la calle, con las líneas que pasan.
4. **Dirección** — una tarjeta por línea/bandera. También hay acceso directo a **todos los arribos del cruce**.
5. **Arribos** — ETA grande, coche, chofer con nombre y legajo completos, desvío, frescura del GPS, adaptado, distancia, favoritos, compartir, ver ubicación y seguir coche. Se refresca solo cada 25 s y pausa con la pestaña oculta.

El botón **Cerca mío** usa el GPS y salta a la esquina más cercana del índice. El botón **Favoritos** guarda cruces, paradas y coches.

La UI muestra siempre el **nombre público** de la línea (`159 1`, `98`, `LINEA 338 (TALP)`), no el código interno del catálogo. El código interno queda solo en las URLs y en las consultas al servidor.

## Qué incluye

- **Flujo geográfico completo** LOCALIDAD → CALLE → INTERSECCIÓN → DIRECCIÓN → ARRIBOS, con índice propio de 27.545 paradas, 4.507 calles y 120 localidades.
- **Explorador alternativo** EMPRESA → LÍNEA → PARADA → ARRIBOS, con búsqueda en cada paso y botón **Mapa** en cada fila de línea.
- **Atajo “Por calle”** dentro de cada línea (operaciones clásicas de calles/intersecciones/paradas).
- **Arribos multiempresa por cruce**: todas las líneas que paran en una esquina, con filtro por línea.
- **Mapa de línea**: recorrido + **todas las paradas** con `fitBounds`, filtros por bandera, búsqueda, popups con información y botón directo a los arribos. Lista de paradas debajo del mapa.
- **Rastreador de coches**: busca una unidad en las paradas alrededor de su última posición (o muestrea la línea si no hay semilla) y devuelve el GPS más fresco.
- **Araña (experimental)**: radar de flota. Centro por defecto en el **Obelisco de Buenos Aires** (cambiable con “Mi ubicación”), radio de 1 a 150 km, empresas seleccionables, vueltas de expansión, GPS máximo y máx. paradas configurable sin tope. Las unidades aparecen en el mapa en vivo por SSE (`/api/spider/stream`), se reportan una por una en la consola del navegador con tabla resumen, se cachean 120 s y la última captura se guarda en `localStorage`. Exporta CSV.
- **Logos de empresa** locales (`public/logos/`), descargados e identificados con BondiMaps y asociados en `data/catalog.json`. Se muestran en tarjetas de empresa, encabezado de empresa y héroe de línea, sin repetirlos en cada parada. Las empresas que agrupan operadores muestran sus logos **unidos**: Unión Platense + TALP, y Comunales F. Varela (Primera Junta + La Colorada + San Vicente). Hay logo en **20 de 22 empresas activas**; faltan TUBUS y SIT Zárate.
- **Diseño responsive real**:
  - móvil: navegación inferior con safe-area, búsqueda sticky, tarjetas grandes, objetivos táctiles de 44 px, mapas de 42–48 dvh;
  - escritorio: navegación superior, panel lateral, listas en dos columnas, mapas hasta 650 px y sidebars sticky;
  - tema **automático / claro / oscuro**.
- **Iconografía Font Awesome 6.7.2 Free local** en `public/vendor/fontawesome` (sin CDN). Emojis e iconos SVG propios reemplazados por Font Awesome, incluidos zoom y cierre del popup de Leaflet.
- **PWA** y **modo demo** en Ajustes.

## Índice geográfico

`public/data/stop-index.json` tiene 27.545 paradas de 179 líneas activas. A partir de ese índice y de las localidades declaradas por cada línea se generó `public/data/street-index.json`:

- 120 localidades
- 4.507 calles
- 27.545 paradas

Cada parada se asigna a la localidad más cercana entre las que declara su línea, con centros geocodificados (`data/localities-geo.json`) y correcciones manuales para nombres repetidos (Hudson, Lima, Sáenz Peña, Abasto, Escalada, etc.). Ambos índices son archivos JSON estáticos versionados; el Worker los lee desde los assets. `/api/index/build` y `/api/geo/build` reportan el estado listo (no reconstruyen en runtime).

## Endpoints

| Endpoint | Qué hace |
|---|---|
| `/api/catalog` | empresas, líneas, localidades |
| `/api/geo/localities` | localidades del flujo principal |
| `/api/geo/calles?locality=QUILMES` | calles de una localidad |
| `/api/geo/inters?locality=QUILMES&calle=AV%20MITRE` | intersecciones |
| `/api/geo/stops?locality=…&calle=…&inter=…` | paradas/direcciones de un cruce |
| `/api/geo/arrivals?locality=…&calle=…&inter=…` | arribos de todas las líneas del cruce |
| `/api/geo/search?q=MITRE` | búsqueda global de calles/localidades |
| `/api/geo/near?lat=&lon=` | localidad/calle/esquina más cercana |
| `/api/geo/status` / `/api/geo/build` | estado y construcción del índice |
| `/api/localities?company=moqsa` | localidades de la empresa |
| `/api/lines?company=moqsa&locality=QUILMES` | líneas de esa localidad |
| `/api/calles?line=77` | calles (op2) |
| `/api/intersecciones?line=77&calle=50522` | intersecciones (op3) |
| `/api/paradas?line=77&calle=50522&int=50521` | paradas (op4) |
| `/api/stops?line=77` | todas las paradas (op16/op17) |
| `/api/arrivals?line=77&stop=MO-00646` | arribos (op6) |
| `/api/route?line=77` | recorrido (op8/op20) |
| `/api/track?line=77&coche=262&lat=&lon=` | rastreador |
| `/api/nearby?lat=&lon=&line=77` | paradas cercanas (op5) |
| `/api/spider?lat=&lon=&radius=&companies=&maxStops=` | araña de coches (JSON) |
| `/api/spider/stream?...` | araña en vivo (SSE) |
| `/api/index/status` / `/api/index/build` | índice de paradas |

## Datos

`public/data/catalog.json`: 24 empresas, 202 líneas. Metropol agrupa las 19 empresas del grupo en una sola. 22 empresas activas; 20 con logo y 2 sin logo. Queda 1 par sin nombre, 229/318 (sus líneas `X` están desactivadas). Las localidades por línea vienen del contrabarrido Alfa/Beta (calles propias de cada línea, validadas con `RecuperarLineaPorLocalidad`).

Nombres incorporados: **Vuelta de Rocha S.A.T.C.I.** (línea 64, ent 627/emp 1046), **Línea 71 S.A.** (línea 71, ent 73/emp 134), **Emp. Tandilense S.A.** (línea 152, ent 81/emp 141), **Línea 213 S.A.T.** (operadora de la línea 53, ent 86/emp 145). **MOSJSA (Desaparecida)** pasó a llamarse **Líneas Comunales F. Varela**. **El Nuevo Halcón S.A. (Desaparecida)** quedó desactivada.

`data/disabled-sweep.json`: barrido completo de líneas desactivadas (23 líneas, 639 paradas con chequeo, 1.883 consultas de arribos, 0 arribos encontrados).

## Notas

- El SOAP exige el envelope .NET (`c:root="1"`, `i:type="d:…"`, `<v:Header />`).
- Caché: paradas 6 h, calles/intersecciones/paradas 10 min, recorridos 15 min, arribos 8 s, rastreador 15 s, araña 120 s.
- `SSURQUIZA (92)` no tiene paradas por SOAP; su pantalla queda vacía.
- La asignación de localidad es geográfica y puede fallar en límites muy finos; el breadcrumb y la búsqueda global permiten llegar igual.
- Credenciales: secretos del Worker (`wrangler secret put EFISAT_USER` / `EFISAT_PASS`). Para local, copiá `.dev.vars.example` a `.dev.vars` (gitignoreado).
- Logos e iconografía: logos locales de empresas y Font Awesome Free local. Los datos en vivo provienen del SOAP de SmartMove.

---

<div align="center">

Consultas/DMCA: [erluzamanca@gmail.com](mailto:erluzamanca@gmail.com)

</div>
