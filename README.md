<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-white-bg.png">
    <img src="assets/logo.png" alt="EFS-CLL" width="440">
  </picture>
</p>

<h1 align="center">EFS-CLL</h1>

<p align="center">
  Arribos de colectivos en tiempo real para todas las líneas y empresas de EFISAT.<br>
  Localidad → calle → intersección → dirección → arribos.
</p>

<p align="center">
  <a href="https://efscll.vercel.app"><img alt="Sitio en vivo (Vercel)" src="https://img.shields.io/badge/Vercel-efscll.vercel.app-111827?style=for-the-badge"></a>
  <a href="https://efs-cll.videodoomerargentina.workers.dev"><img alt="Worker (Cloudflare)" src="https://img.shields.io/badge/Cloudflare_Worker-API%20SOAP-F48120?style=for-the-badge"></a>
  <a href="LICENSE"><img alt="Licencia MIT" src="https://img.shields.io/badge/Licencia-MIT-087a55?style=for-the-badge"></a>
</p>

<p align="center">
  <a href="https://efscll.vercel.app"><b>Sitio en vivo</b></a> ·
  <a href="https://efs-cll.videodoomerargentina.workers.dev">Worker</a> ·
  <a href="#correr-en-local">Correr en local</a> ·
  <a href="#endpoints">Endpoints</a>
</p>

---

## Capturas

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/home.jpg" alt="Inicio: elegir localidad"><br><sub>Inicio: 120 localidades, búsqueda de calles y accesos rápidos.</sub></td>
    <td width="50%"><img src="assets/screenshots/empresas.jpg" alt="Empresas y logos"><br><sub>Empresas con logo. Las líneas muestran su número público, no el código interno.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/screenshots/arribos71.jpg" alt="Arribos línea 71"><br><sub>Arribos de la línea 71 en Maipú: ETA, coche, chofer, desvío y GPS.</sub></td>
    <td width="50%"><img src="assets/screenshots/mapa71.jpg" alt="Mapa de la línea 71"><br><sub>Mapa de la línea 71: recorrido, 245 paradas y filtros por bandera.</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="assets/screenshots/arana.jpg" alt="Araña: radar de flota"><br><sub>Araña: radar de flota desde el Obelisco. Las unidades aparecen en vivo por SSE.</sub></td>
  </tr>
</table>

## Cómo funciona

En el inicio se elige una localidad, después una calle y una intersección. El último paso muestra una tarjeta por línea y bandera, o junta todos los arribos del cruce en una sola pantalla.

La pantalla de arribos muestra ETA, coche, chofer con legajo, desvío, edad del GPS y accesibilidad. Se actualiza cada 25 segundos. Desde ahí se puede compartir la parada, ver la ubicación del coche y seguir una unidad.

También hay navegación por empresa y línea, con botón directo al mapa de cada línea. El botón Cerca mío usa el GPS y abre la esquina más cercana del índice.

## Funciones

- **Mapa de línea:** recorrido completo con todas las paradas, búsqueda, filtros por bandera y ficha por parada con enlace a sus arribos.
- **Araña:** barrido de flota en un radio de hasta 150 km, con empresas seleccionables, centro en el Obelisco por defecto y exportación CSV.
- **Rastreador:** busca un coche por línea y devuelve su GPS más fresco.
- **Favoritos:** cruces, paradas y coches guardados en el navegador.
- **Diseño responsive:** una columna en el teléfono y dos en escritorio, con tema claro, oscuro o automático e iconos Font Awesome locales.

## Datos

| | |
|---|---|
| Empresas activas | 22 (24 en el catálogo, con las desactivadas) |
| Líneas activas | 179 |
| Localidades | 120 |
| Calles en el índice | 4.507 |
| Paradas indexadas | 27.545 |
| Empresas con logo | 20 de 22 |

Metropol agrupa a sus 19 empresas en una sola entrada. Los logos se identificaron con BondiMaps y viven en `public/logos/`. Unión Platense + TALP y las tres operadoras de las comunales de Florencio Varela se muestran en un solo grupo.

Cada parada se asigna a la localidad más cercana entre las que declara su línea. Los centros de esa asignación están en `data/localities-geo.json`. SSURQUIZA (línea 92) devuelve 87 paradas por SOAP en la consulta actual.

Las líneas sin arribos quedan desactivadas, no borradas. El último barrido completo cubrió 23 líneas y 639 paradas, con 0 arribos (`data/disabled-sweep.json`).

## Endpoints

El Worker atiende estas rutas en el mismo origen que el sitio:

| Ruta | Uso |
|---|---|
| `/api/health` | Estado y credenciales cargadas |
| `/api/catalog` | Empresas, líneas y localidades |
| `/api/geo/localities` · `/api/geo/calles` · `/api/geo/inters` | Localidad, calle e intersección |
| `/api/geo/stops` · `/api/geo/arrivals` | Paradas del cruce y arribos de todas sus líneas |
| `/api/geo/search` · `/api/geo/near` | Búsqueda global de calles y esquina más cercana |
| `/api/stops?line=` | Todas las paradas de una línea |
| `/api/arrivals?line=&stop=` | Arribos en una parada |
| `/api/route?line=` | Recorrido para el mapa |
| `/api/track?line=&coche=` | Posición de un coche |
| `/api/nearby?lat=&lon=` | Paradas cercanas (empresa o línea) |
| `/api/calles` · `/api/intersecciones` · `/api/paradas` | Atajo por calle dentro de una línea |
| `/api/spider` · `/api/spider/stream` | Araña JSON y en vivo por SSE |
| `/api/geo/status` · `/api/index/status` | Estado de los índices |

## Correr en local

```bash
git clone https://github.com/erluza/EFS-CLL.git
cd EFS-CLL
cp .dev.vars.example .dev.vars   # EFISAT_USER y EFISAT_PASS
npx wrangler dev
```

## Despliegue

El sitio es estático (`public/`) y el backend es el Worker (`worker/index.js`). En Cloudflare:

```bash
npx wrangler secret put EFISAT_USER
npx wrangler secret put EFISAT_PASS
npx wrangler deploy
```

En Vercel, `vercel.json` reenvía `/api/*` al Worker, así el navegador sigue hablando con el mismo origen. Las credenciales quedan solo como secretos del Worker.

## Notas

El SOAP pide el envelope .NET con `c:root="1"`, `i:type="d:…"` y `<v:Header />`. Cachés: paradas 6 h, recorridos 15 min, arribos 8 s, araña 120 s.

La asignación por localidad puede fallar en límites finos entre barrios. El breadcrumb y la búsqueda global permiten llegar igual a la parada correcta.

---

<p align="center">
  Consultas/DMCA: <a href="mailto:erluzamanca@gmail.com">erluzamanca@gmail.com</a>
</p>
