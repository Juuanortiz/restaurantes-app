# 🍽️ Mis Sitios

App web para llevar **entre varias personas una lista compartida** de restaurantes, bares, cafeterías y eventos que veis en Reels, TikToks o Shorts. Se publica en GitHub Pages y no necesita servidor propio.

- **Añadir desde un vídeo**: pegas el enlace y la app saca el nombre, el tipo de comida, el precio, la dirección y la ciudad.
- **Añadir por nombre**: buscas «Casa Lucio Madrid» y eliges el sitio. Los datos salen de OpenStreetMap o, si añadís una clave, de **Google Maps**.
- **Pendientes / Probados**: son dos apartados separados. Al escribir la reseña, el sitio pasa a *Probados*.
- **Ordenar por preferencia**: arrastráis los sitios (⠿) para hacer vuestro ranking. También se puede ordenar por precio, valoración, fecha o nombre.
- **Reseña conjunta**: una por sitio, que podéis editar todos. Lleva estrellas, fecha, gasto, «¿volveríais?», lo mejor, texto y fotos, y guarda quién la editó por última vez.
- **Filtros** por tipo de comida, tipo de sitio, precio, ciudad y valoración, además de la búsqueda libre.
- **Tiempo real y sin conexión**: lo que añade una persona le aparece al momento a la otra, y la app funciona aunque no haya red.
- **Instalable** en el móvil. En Android aparece en el menú *Compartir* de Instagram y TikTok.

## Coste

**Todo es gratis.** Los servicios básicos no piden tarjeta:

| Servicio | Para qué | Límite gratuito |
|---|---|---|
| GitHub Pages | Alojar la web | — |
| Firebase (plan Spark) | Lista compartida e inicio de sesión | 1 GiB de datos, 50.000 lecturas y 20.000 escrituras al día |
| Google Fotos (Photos Library API) | Fotos originales | — (ocupan espacio de vuestra cuenta de Google) |
| OpenStreetMap (Nominatim) | Buscar sitios y direcciones | 1 búsqueda por segundo |
| Google Maps (Places API), opcional | Buscar sitios (encuentra más y trae web y precio) | 1.000 búsquedas al mes. **Pide tarjeta**; con el límite diario del paso 5 nunca se cobra |

Lo único de pago es la **IA de Anthropic**, que es opcional y cuesta unos céntimos por vídeo (ver más abajo).

## Configuración (una vez, unos 20 minutos)

### 1. Publicar la web en GitHub Pages

En GitHub, ve a **Settings → Pages → Source: Deploy from a branch → `main` / `(root)`**. La web quedará en `https://TU_USUARIO.github.io/restaurantes-app/`.

### 2. Crear el proyecto de Firebase

1. Entra en <https://console.firebase.google.com/> y crea un proyecto (por ejemplo, «Mis Sitios»). Google Analytics no hace falta. El proyecto se queda en el plan gratuito **Spark**.
2. **Añadir app → Web (`</>`)**: ponle un nombre y **no** actives Firebase Hosting. Copia el bloque `const firebaseConfig = { … }`; lo necesitarás en el paso 5.
3. **Authentication → Comenzar → Google → Habilitar** (elige tu correo como correo de asistencia). Después ve a **Authentication → Configuración → Dominios autorizados → Añadir dominio** y escribe `TU_USUARIO.github.io`.
4. **Firestore Database → Crear base de datos**:
   - Edición *Standard*, ubicación en Europa (por ejemplo, `europe-southwest1`, Madrid) y **modo de producción**.
   - En la pestaña **Reglas**, pega el contenido de [`firestore.rules`](firestore.rules) y **cambia `TU_CORREO@gmail.com` por tu correo**. Pulsa **Publicar**.
   - Esas reglas hacen que **solo tú y las cuentas que autorices** podáis leer o escribir. Tu correo queda solo en la consola de Firebase, no en este repositorio.
5. Abre la web, pega la configuración del paso 2 y entra con Google.

### 3. Invitar a la otra persona

1. En la app, ve a **⚙️ Ajustes → Lista compartida**, añade el correo de Google de la otra persona y pulsa **Copiar enlace de invitación**.
2. Envíale el enlace. Al abrirlo, la app se configura sola y solo tiene que entrar con su cuenta de Google.

El enlace no da acceso por sí solo. Solo pueden entrar los correos que estén en la lista, y solo el propietario puede cambiarla.

### 4. Google Fotos (opcional, para guardar las fotos originales)

Sin Google Fotos, la lista guarda una versión reducida de cada foto (800 px), que veis los dos. Con Google Fotos, además, la foto original se sube a un álbum **«Mis Sitios»** de tu cuenta.

1. En <https://console.cloud.google.com/>, selecciona el **mismo proyecto** que creó Firebase.
2. **APIs y servicios → Biblioteca → Photos Library API → Habilitar**.
3. **Google Auth Platform → Público**: deja la app en **Prueba** y, en **Usuarios de prueba**, añade los correos de las personas que usaréis la app. Con la app en «Prueba», nadie más puede iniciar sesión, ni siquiera en la lista.
4. **Google Auth Platform → Clientes**: abre el cliente «Web client (auto created by Google Service)». En **Orígenes de JavaScript autorizados**, añade `https://TU_USUARIO.github.io` y, para probar en local, `http://localhost:8000`. Copia su **ID de cliente**.
5. En la app, ve a **Ajustes → Fotos en Google Fotos**, pega el ID y pulsa **Conectar**. Google avisará de que «la app no está verificada». Es normal, porque es vuestra propia app: pulsa *Continuar* y marca **todos** los permisos. El ID se incluye en los enlaces de invitación que copies después.

**Cómo quedan las fotos:**
- Cada persona sube sus originales a **su propio** álbum «Mis Sitios». Google no deja que una app suba fotos al álbum de otra cuenta.
- Para tener un álbum común, el propietario lo comparte desde Google Fotos (*Compartir*, con colaboración activada) y pega el enlace en **Ajustes → Lista compartida → Enlace del álbum compartido**. Ese enlace aparece en todas las reseñas con fotos.
- Las fotos que cada persona sube se ven en grande en su propio móvil. Las de la otra persona se ven en tamaño reducido; los originales están en el álbum.
- La app **solo ve las fotos que ella misma ha subido**. Las que añadáis a mano en Google Fotos no aparecen en la app.
- Si quitas una foto o borras un sitio, la foto sale del álbum, pero **sigue en tu biblioteca** de Google Fotos (la API no permite borrarla).
- Sin conexión, las fotos quedan **pendientes** en el móvil y se suben con *Ajustes → Subir fotos pendientes*.

### 5. Búsqueda con Google Maps (opcional)

OpenStreetMap es gratis pero no tiene todos los bares y restaurantes. Google Maps tiene casi todos y además trae la web y el rango de precio.

**¿Es de pago?** Google da **1.000 búsquedas gratis al mes** con los datos que pide la app (SKU *Places API Text Search Enterprise*). A partir de ahí cobra unos 35 $ por cada 1.000. Para activarla hay que **añadir una tarjeta** a una cuenta de facturación de Google Cloud, pero con el límite diario del paso 4 es imposible pasarse del cupo gratuito. Cada búsqueda por nombre, cada pulsación de **📍 Buscar** y cada vídeo analizado gasta 1 búsqueda (las repetidas en la misma sesión no cuentan).

1. En <https://console.cloud.google.com/>, con el **mismo proyecto** de Firebase, ve a **Facturación** y vincula una cuenta de facturación (pide tarjeta; no se cobra nada mientras no se pase del cupo).
2. **APIs y servicios → Biblioteca → Places API (New) → Habilitar**.
3. **APIs y servicios → Credenciales → Crear credenciales → Clave de API**. Edítala:
   - **Restricciones de aplicaciones → Sitios web**: añade `https://TU_USUARIO.github.io/*` y, para probar en local, `http://localhost:8000/*`.
   - **Restricciones de API → Restringir clave → Places API (New)**.
4. **APIs y servicios → Places API (New) → Cuotas**: baja *SearchTextRequest per day* a **30**. Así, como mucho, se hacen unas 900 búsquedas al mes, por debajo de las 1.000 gratis. (Opcional: en **Facturación → Presupuestos y alertas**, crea un presupuesto de 1 € con aviso por correo).
5. En la app, ve a **Ajustes → Búsqueda con Google Maps**, pega la clave y pulsa **Guardar**. La clave se incluye en los enlaces de invitación que copies después.

La clave es visible para quien use la app (va en el navegador), por eso son importantes las restricciones del paso 3 y el límite del paso 4. De Google solo se guarda en la lista lo que revisáis en el formulario y el ID del sitio en Google Maps (para que el botón 🗺️ Google Maps abra la ficha exacta). Si Google no encuentra el sitio o falla, la app usa OpenStreetMap.

## Cómo saca los datos de un vídeo

1. Lee los datos públicos del vídeo (descripción, autor y miniatura). Funciona con TikTok y YouTube. **Instagram no deja leerlos**: copia la descripción del reel y pégala en el campo *Descripción*.
2. Analiza la descripción (📍 Nombre, Ciudad; los €; palabras como *sushi*, *brunch*…).
3. Busca el sitio en **Google Maps** (si hay clave) o en **OpenStreetMap** para completar la dirección, el barrio, la ciudad y la web. Si no lo encuentra, rellenas tú lo que falte. El botón **📍 Buscar** del formulario repite la búsqueda.
4. **Opcional y de pago:** con una clave de API de Anthropic (*Ajustes → Extracción con IA*), Claude busca el sitio en internet y suele acertar más. La clave se guarda solo en ese navegador.

Siempre ves un formulario para revisar y corregir los datos antes de guardar.

## Privacidad: qué se guarda y dónde

| Dato | Dónde |
|---|---|
| Sitios, reseñas, orden y miniaturas | Firestore (vuestro proyecto de Firebase). Solo pueden leerlos las cuentas autorizadas por las reglas. |
| Fotos originales | Google Fotos de quien las sube, en un álbum privado hasta que lo compartáis |
| Configuración de Firebase, ID de cliente de Google, clave de Google Maps y clave de Anthropic | En el navegador de cada dispositivo. **Nunca en el repositorio.** |
| Lista de miembros y correo del propietario | Firestore y consola de Firebase |

El repositorio solo contiene el código de la app. Quien abra la web sin estar autorizado solo ve la pantalla de configuración o «Sin acceso».

## Probar en local

```bash
python -m http.server 8000
# abre http://localhost:8000
```

Recuerda añadir `localhost` en los dominios autorizados de Firebase Authentication, que viene incluido por defecto.

## Estructura

```
index.html            Página y vistas
css/styles.css        Estilos (modo claro/oscuro)
js/app.js             Listas, filtros, orden, reseña conjunta, fotos, ajustes
js/cloud.js           Firebase: inicio de sesión, lista compartida en tiempo real
js/osm.js             Búsqueda de sitios y direcciones en OpenStreetMap
js/gmaps.js           Búsqueda de sitios en Google Maps (Places API, opcional)
js/extract.js         Lectura del vídeo, análisis de la descripción y extracción con Claude
js/gphotos.js         Subida y lectura de fotos en Google Fotos
js/db.js              Almacenamiento local (fotos pendientes de subir)
firestore.rules       Reglas de seguridad para pegar en Firebase
sw.js                 Service worker (instalación y uso sin conexión)
manifest.webmanifest  Datos de la app instalable y "Compartir con…"
```
