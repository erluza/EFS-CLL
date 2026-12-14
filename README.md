<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-white-bg.png">
    <img src="assets/logo.png" alt="EFS-CLL" width="420">
  </picture>
</p>

# EFS-CLL

Consulta de arribos de colectivos en tiempo real para todas las líneas y empresas de EFISAT. El recorrido habitual es localidad, calle, intersección, dirección y arribos, en ese orden. También se puede navegar por empresa y línea.

Sitio publicado: https://efs-cll.videodoomerargentina.workers.dev

La app muestra el nombre público de cada línea (`159 1`, `98`, `LINEA 338 (TALP)`). El código interno del catálogo solo aparece en las URLs.

## Uso

### Local

```bash
git clone https://github.com/erluza/EFS-CLL.git
cd EFS-CLL
cp .dev.vars.example .dev.vars   # EFISAT_USER y EFISAT_PASS
npx wrangler dev
```

### Cloudflare

```bash
npx wrangler secret put EFISAT_USER
npx wrangler secret put EFISAT_PASS
npx wrangler deploy
```

`public/` contiene el sitio estático. `worker/index.js` atiende las rutas `/api/*`, llama al SOAP de SmartMove por HTTPS y agrega CORS. Las credenciales quedan como secretos del Worker y no llegan al navegador.

## Cómo se usa

En el inicio se elige una localidad. Después se elige calle e intersección, y en el último paso la dirección o bandera. Cada tarjeta muestra línea, empresa y parada; el acceso superior junta todos los arribos del cruce.

La pantalla de arribos muestra ETA, coche, chofer, desvío, edad del GPS y accesibilidad. Se actualiza cada 25 segundos y se pausa con la pestaña oculta. Desde ahí se puede seguir un coche, ver su ubicación, compartirlo o guardarlo en favoritos.

El botón Cerca mío usa el GPS y abre la esquina más cercana. La búsqueda del inicio encuentra localidades y calles en todo el catálogo.

## Funciones

Hay un explorador alternativo por empresa, línea y parada, con búsqueda en cada paso y acceso directo al mapa de cada línea. El mapa dibuja el recorrido y todas las paradas, permite filtrar por bandera y abre una ficha por parada con enlace a sus arribos.

La araña es un radar de flota experimental. Parte del Obelisco por defecto, abarca hasta 150 km con empresas y paradas configurables, y dibuja las unidades a medida que aparecen por SSE. También exporta CSV y deja una tabla resumen en la consola del navegador.

El diseño tiene dos columnas en escritorio y una en el teléfono, con tema claro, oscuro o automático. Los íconos son Font Awesome local. Hay modo demo y PWA en Ajustes.

## Datos

El catálogo (`public/data/catalog.json`) lista 24 empresas y 202 líneas, de las cuales 22 empresas y 179 líneas están activas. Metropol agrupa a sus 19 empresas en una sola entrada.

Los índices estáticos suman 120 localidades, 4.507 calles y 27.545 paradas. Cada parada se asigna a la localidad más cercana entre las que declara su línea. Los centros usados para esa asignación están en `data/localities-geo.json`, con correcciones manuales para nombres repetidos.

Siguen desactivadas las líneas sin arribos tras un barrido completo: 23 líneas, 639 paradas chequeadas y 0 arribos (`data/disabled-sweep.json`). El Nuevo Halcón S.A. está entre ellas.

SSURQUIZA (línea 92) sí devuelve paradas por SOAP: 87 en la consulta actual.

Los logos de empresa están en `public/logos/`, identificados con BondiMaps. Veinte de las 22 empresas activas tienen logo. Unión Platense y TALP, y las tres operadoras de las comunales de Florencio Varela, se muestran en un solo grupo.

## Endpoints del Worker

El Worker expone el catálogo y la salud en `/api/catalog` y `/api/health`. Para el flujo geográfico usa `/api/geo/localities`, `/api/geo/calles`, `/api/geo/inters`, `/api/geo/stops`, `/api/geo/arrivals`, `/api/geo/search` y `/api/geo/near`.

Para el explorador por línea usa `/api/stops`, `/api/arrivals`, `/api/route`, `/api/track`, `/api/nearby`, `/api/lines` y `/api/localities`, además de `/api/calles`, `/api/intersecciones` y `/api/paradas` en el atajo por calle.

La araña responde en `/api/spider` y en `/api/spider/stream` por SSE. El estado de los índices se consulta en `/api/index/status` y `/api/geo/status`.

## Notas

El SOAP pide el envelope .NET con `c:root="1"`, `i:type="d:…"` y `<v:Header />`. Los tiempos de caché son 6 h para paradas, 10 min para calles e intersecciones, 15 min para recorridos y rastreo, 8 s para arribos y 120 s para la araña.

La asignación por localidad puede fallar en límites finos entre barrios. El breadcrumb y la búsqueda global permiten llegar a la parada correcta aunque la localidad asignada no sea la esperada.

---

Consultas/DMCA: [erluzamanca@gmail.com](mailto:erluzamanca@gmail.com)
