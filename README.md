# 🍽️ Mis Sitios

App web (sin servidor) para guardar restaurantes, bares, cafeterías y eventos que ves en Reels, TikToks o Shorts.

- **Añadir desde un vídeo**: pega el enlace y la app saca nombre, tipo de comida, precio, dirección y ciudad.
- **Pendientes / Probados**: dos apartados separados. Al escribir la reseña, el sitio pasa a *Probados*.
- **Ordenar por preferencia**: arrastra los sitios (⠿) para crear tu propio ranking. También puedes ordenar por precio, valoración, fecha o nombre.
- **Reseñas propias** con estrellas, fecha, gasto, "¿volverías?", lo mejor, texto y fotos.
- **Filtros** por tipo de comida, tipo de sitio, precio, ciudad, valoración y búsqueda libre.
- **Instalable** en el móvil y, en Android, aparece en el menú *Compartir* de Instagram/TikTok.

## Cómo saca los datos del vídeo

1. Lee los datos públicos del vídeo (descripción, autor y miniatura). Funciona con TikTok y YouTube. **Instagram no permite leerlos**: copia la descripción del reel y pégala en el campo *Descripción*.
2. **Con clave de API de Anthropic** (Ajustes): Claude lee la descripción, busca el sitio en la web y rellena dirección, ciudad, tipo de cocina, precio, web e Instagram. Cada vídeo cuesta unos céntimos según el modelo elegido.
3. **Sin clave**: analiza la descripción (📍, €, palabras como *sushi*, *brunch*…) y tú completas lo que falte.

Siempre ves un formulario para revisar y corregir los datos antes de guardar.

## Dónde se guardan los datos

Todo se guarda **en el navegador del dispositivo** (IndexedDB), incluidas las fotos. No hay servidor ni cuentas.
Para pasar los datos a otro dispositivo, o como copia de seguridad: *Ajustes → Exportar* y luego *Importar* en el otro.

> La clave de API también se guarda solo en el navegador y se envía únicamente a `api.anthropic.com`.

## Publicar en GitHub Pages

```bash
git init
git add .
git commit -m "Primera versión de Mis Sitios"
git branch -M main
git remote add origin https://github.com/TU_USUARIO/mis-sitios.git
git push -u origin main
```

En GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `(root)`**. En un par de minutos estará en `https://TU_USUARIO.github.io/mis-sitios/`.

En el móvil, abre esa dirección y usa *Añadir a pantalla de inicio* (Android: menú ⋮ → *Instalar app*; iPhone: Compartir → *Añadir a pantalla de inicio*).

## Probar en local

Hace falta un servidor (los módulos JS no funcionan abriendo el archivo directamente):

```bash
python -m http.server 8000
# abre http://localhost:8000
```

## Estructura

```
index.html            Página y vistas
css/styles.css        Estilos (modo claro/oscuro)
js/app.js             Listas, filtros, orden, reseñas, fotos, copias de seguridad
js/db.js              Almacenamiento IndexedDB
js/extract.js         Lectura del vídeo, heurística y extracción con Claude
sw.js                 Service worker (instalación y uso sin conexión)
manifest.webmanifest  Datos de la app instalable y "Compartir con…"
```
