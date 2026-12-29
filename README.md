# 🍽️ Mis Sitios

App web para llevar **entre varias personas una lista compartida** de restaurantes, bares, cafeterías y eventos que veis en Reels, TikToks o Shorts. Se publica en GitHub Pages y no necesita servidor propio.

- **Añadir desde un vídeo**: pegas el enlace y la app saca el nombre, el tipo de comida, el precio, la dirección y la ciudad.
- **Añadir por nombre**: buscas «Casa Lucio Madrid» y eliges el sitio. Los datos salen de OpenStreetMap.
- **Importar una lista de Google Maps**: subes la lista exportada de Google (o pegas los nombres) y la app busca cada sitio en OpenStreetMap. No usa ninguna API de Google.
- **Pendientes / Probados**: son dos apartados separados. Al escribir la reseña, el sitio pasa a *Probados*.
- **📅 Reservado**: cuando ya habéis reservado un sitio, pulsad *📅 Reservado* en su ficha (o *Hemos reservado* en la ruleta) y poned el día (por defecto, hoy), la hora, las personas y una nota. El sitio sube a *Reservados*, arriba de Pendientes, hasta que escribáis la reseña. Al escribirla, la fecha de la visita y la categoría probable (comida, cena…) ya vienen puestas, y la reserva se da por hecha. Desde la ficha se puede añadir a Google Calendar o descargar como `.ics`, con un aviso 1 hora antes.
- **🔔 Actividad y notificaciones**: la campana muestra las próximas reservas y lo último que ha hecho cada uno (sitios añadidos, reseñas, reservas, ruleta). En *Ajustes → Notificaciones*, cada móvil elige de qué quiere avisos y activa los recordatorios de reservas: ese día, un rato antes y después, para escribir la reseña.
- **📋 Planes**: cread un plan por cada cosa que os guste hacer (🥾 Senderismo, 🎬 Cine, 🍻 Ruta de tapas…) y apuntad en él cada día que lo hagáis, con el lugar, una valoración, notas, fotos y, si queréis, sitios de la lista. Las fotos funcionan igual que las de las reseñas: una miniatura en la lista compartida y el original en el álbum de Google Fotos; la última sale como portada del plan. Cada plan muestra cuántas veces lo habéis hecho, cuántas este año y los días desde la última, con los días agrupados por año. Si apuntáis una fecha futura, queda como *Próximo* y se puede añadir a Google Calendar. Desde la ficha de un sitio, *📋 A un plan* apunta un día con ese sitio.
- **Ordenar por preferencia**: arrastráis los sitios (⠿) para hacer vuestro ranking. También se puede ordenar por precio, valoración, fecha o nombre.
- **Reseñas conjuntas**: cada sitio puede tener varias, cada una con su categoría (desayuno, brunch, aperitivo, comida, cena, cóctel, copas, postre, café u otro). Todos podéis editarlas. Cada reseña lleva estrellas, fecha, gasto, «¿volveríais?», lo mejor, texto y fotos, y guarda quién la editó por última vez. La tarjeta muestra la media de estrellas, y en *Probados* se puede filtrar por categoría.
- **✨ Wrapped**: vuestro resumen del año, al estilo Spotify, en diapositivas a pantalla completa. Cuenta las visitas (cada sitio y día con reseña, o apuntado en un plan), los sitios nuevos y los repetidos, el mes y el día favoritos, las rachas, los kilómetros recorridos de sitio en sitio por Madrid (con el recorrido dibujado), los barrios, las cocinas, las notas, el gasto, las reservas y los planes. Con esos datos os asigna una personalidad (Trotamundos, Fieles al barrio, Noctámbulos, Previsores, Exploradores…) y se puede compartir como texto.
- **Filtros** por tipo de comida, tipo de sitio, precio, ciudad y valoración, además de la búsqueda libre.
- **Tiempo real y sin conexión**: lo que añade una persona le aparece al momento a la otra, y la app funciona aunque no haya red.
- **Instalable** en el móvil. En Android aparece en el menú *Compartir* de Instagram y TikTok.

## Coste

**Todo es gratis.** Ninguno de estos servicios pide tarjeta:

| Servicio | Para qué | Límite gratuito |
|---|---|---|
| GitHub Pages | Alojar la web | — |
| Firebase (plan Spark) | Lista compartida e inicio de sesión | 1 GiB de datos, 50.000 lecturas y 20.000 escrituras al día |
| Google Fotos (Photos Library API) | Fotos originales | — (ocupan espacio de vuestra cuenta de Google) |
| OpenStreetMap (Nominatim) | Buscar sitios y direcciones | 1 búsqueda por segundo |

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
   - **Si ya teníais la app configurada**, vuelve a pegar las reglas cuando se actualicen (por ejemplo, la sección `activity` del historial de notificaciones o la sección `plans` de los planes y sus fotos) y pulsa **Publicar**. Mientras no lo hagas, la app funciona, pero sin historial ni avisos de actividad, y sin planes.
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
- Todas las fotos originales acaban en el álbum «Mis Sitios» **del propietario** de la lista. Solo el propietario necesita conectar Google Fotos.
- Google no deja que una app suba fotos al álbum de otra cuenta. Por eso, las fotos de las demás personas esperan en una cola de Firestore (`uploadQueue`) y el móvil del propietario las sube a su álbum cuando abre la app con Google Fotos conectado. Si no hay sesión de Google, la app lo avisa y se suben con *Ajustes → Subir fotos pendientes*. Al subirse, salen de la cola.
- Para que el álbum sea común, el propietario pulsa **Ajustes → Abrir mi álbum**, lo comparte desde Google Fotos (*Compartir*, con colaboración activada) y pega el enlace en **Ajustes → Lista compartida → Enlace del álbum compartido**. Ese enlace aparece en todas las reseñas con fotos. Compartid ese álbum y no otro creado a mano: la app no puede subir a álbumes que no ha creado ella.
- El propietario ve todas las fotos en grande. Las demás personas las ven en tamaño reducido; los originales están en el álbum.
- La app **solo ve las fotos que ella misma ha subido**. Las que añadáis a mano en Google Fotos no aparecen en la app.
- Si el propietario quita una foto o borra un sitio, la foto sale del álbum, pero **sigue en tu biblioteca** de Google Fotos (la API no permite borrarla).
- Sin conexión, las fotos quedan **pendientes** en el móvil y se suben con *Ajustes → Subir fotos pendientes*.

## Notificaciones: qué llega y cuándo

La app no tiene servidor propio, así que no puede enviar notificaciones *push* como una app nativa:

| Aviso | App abierta o en segundo plano | App cerrada |
|---|---|---|
| Lo que hace la otra persona (sitios, reseñas, reservas, ruleta) | Al momento | Al volver a abrirla (resumen en 🔔) |
| Recordatorios de reservas | A su hora | Solo en Android (Chrome/Edge) con la app **instalada**. El móvil decide cuándo despierta a la app, normalmente como mucho cada hora, así que pueden llegar con retraso |

En iPhone, las notificaciones solo funcionan con la app añadida a la pantalla de inicio (iOS 16.4 o posterior). Para no perderte una reserva, añádela también al calendario desde su ficha.

## Cómo saca los datos de un vídeo

1. Lee los datos públicos del vídeo (descripción, autor y miniatura). Funciona con TikTok y YouTube. **Instagram no deja leerlos**: copia la descripción del reel y pégala en el campo *Descripción*.
2. Analiza la descripción (📍 Nombre, Ciudad; los €; palabras como *sushi*, *brunch*…).
3. Busca el sitio en **OpenStreetMap** para completar la dirección, el barrio, la ciudad y la web. Si el sitio no está en OpenStreetMap, rellenas tú lo que falte. El botón **📍 Buscar** del formulario repite la búsqueda.
4. **Opcional y de pago:** con una clave de API de Anthropic (*Ajustes → Extracción con IA*), Claude busca el sitio en internet y suele acertar más. La clave se guarda solo en ese navegador.

Siempre ves un formulario para revisar y corregir los datos antes de guardar.

## Importar una lista de Google Maps

En **+ Añadir → 📋 Lista de Google Maps**. No se usa ninguna API de Google: la app lee el archivo que exporta Google y completa los datos con OpenStreetMap.

| Qué quieres importar | Cómo sacarlo |
|---|---|
| Listas guardadas (Favoritos, Quiero ir, las tuyas) | [Google Takeout](https://takeout.google.com/) → marca solo **Guardado**. Cada lista llega como un `.csv`. |
| Sitios destacados (⭐) | Takeout → **Maps (tus sitios)** → el `.json` de sitios guardados (trae coordenadas). |
| Un mapa de My Maps | Menú ⋮ → **Exportar a KML/KMZ** → marca «Exportar como KML». |
| Cualquier otra cosa | Pega los sitios, uno por línea: nombres, «Nombre · Dirección» o enlaces largos de Google Maps. |

Para cada sitio, la app busca el nombre en OpenStreetMap (1 por segundo). Si el enlace de Google trae coordenadas, solo acepta resultados a menos de 400 m, para no confundir locales de una misma cadena; si no lo encuentra por nombre, usa el punto de Google para la ubicación y la dirección. Antes de guardar ves la lista con lo encontrado, y los sitios que ya tenéis vienen desmarcados. Todo entra en *Pendientes*, con la nota de Google en *Notas* y el botón 🗺️ Google Maps apuntando al enlace original.

Los enlaces cortos (`maps.app.goo.gl`) no se pueden leer sin la API de Google: si los pegas, pon el nombre del sitio delante.

## Privacidad: qué se guarda y dónde

| Dato | Dónde |
|---|---|
| Sitios, reseñas, reservas, orden, miniaturas e historial de actividad | Firestore (vuestro proyecto de Firebase). Solo pueden leerlos las cuentas autorizadas por las reglas. |
| Fotos originales | Google Fotos de quien las sube, en un álbum privado hasta que lo compartáis |
| Configuración de Firebase, ID de cliente de Google y clave de Anthropic | En el navegador de cada dispositivo. **Nunca en el repositorio.** |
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
js/app.js             Listas, filtros, orden, reseñas por categoría, fotos, ajustes
js/cloud.js           Firebase: inicio de sesión, lista compartida en tiempo real
js/osm.js             Búsqueda de sitios y direcciones en OpenStreetMap
js/wrapped.js         Wrapped: estadísticas del año, personalidades y diapositivas
js/gmaps.js           Lectura de listas de Google Maps (Takeout CSV/JSON, KML, texto) sin API
js/extract.js         Lectura del vídeo, análisis de la descripción y extracción con Claude
js/gphotos.js         Subida y lectura de fotos en Google Fotos
js/db.js              Almacenamiento local (fotos pendientes de subir)
js/remind-core.js     Recordatorios de reservas (lo usan la página y el service worker)
firestore.rules       Reglas de seguridad para pegar en Firebase
sw.js                 Service worker (instalación y uso sin conexión)
manifest.webmanifest  Datos de la app instalable y "Compartir con…"
```
