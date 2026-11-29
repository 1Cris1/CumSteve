# CumSteve
pn cito

## Mapa de manzanas y lotes (`/mapa/` y app Android)

Mapa gratuito tipo Geodir. Se usa como **app Android** (carpeta `android/`, el APK lo compila GitHub Actions en
"App Android (APK)") o como página web en `mapa/index.html` (servida por https).

- **Manzanas**: se calculan en el teléfono restando al terreno las calles de OpenStreetMap, cada una con su ancho
  (zoom 16+). Al tocar una se ven área, perímetro y el frente sobre cada calle.
- **Lotes / construcciones y numeración** de OpenStreetMap (zoom 17–18+).
- **Datos**: mosaicos vectoriales por CDN (OpenFreeMap; respaldo VersaTiles y luego Overpass). Lo descargado se guarda en el
  teléfono 14 días.
- **Catastro oficial COFOPRI**: letra de manzana y número de lote oficiales donde COFOPRI los publica.
- Búsqueda por dirección, distrito, coordenadas decimales, grados/minutos/segundos, UTM (zona 18 Sur por defecto) o enlace de Google Maps.
- Medición de distancia y área, mapa base Mapa / Claro / Satélite / Híbrido, mi ubicación.

`android/app/debug.keystore` es una firma de depuración pública (contraseña `android`) para que cada APK nuevo se instale
encima del anterior; no protege nada.
