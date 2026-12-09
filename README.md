# Beca al Día — paquete para GitHub Pages

Sitio estático listo para publicar con la marca **Beca al Día** y el dominio elegido **becaaldia.com.mx**.

> Importante: al preparar este paquete, el dominio **todavía no estaba comprado** y el correo **contacto@becaaldia.com.mx todavía debe crearse y configurarse**. No afirmes que el dominio o el correo ya funcionan hasta completar esos pasos y probarlos.

No necesitas programar. El orden recomendado es:

1. Comprar el dominio.
2. Subir el sitio a GitHub Pages.
3. Conectar el dominio y activar HTTPS.
4. Crear/configurar el correo de contacto.
5. Conectar Search Console y Analytics.
6. Solicitar AdSense cuando el sitio esté publicado con dominio, contenido y páginas legales.

## 1. Comprar el dominio becaaldia.com.mx

1. Entra al registrador que elijas y busca exactamente `becaaldia.com.mx`.
2. Confirma disponibilidad, precio del primer año, precio de renovación, moneda e impuestos antes de pagar.
3. Registra el dominio a tu nombre y guarda acceso a la cuenta del registrador.
4. Activa renovación automática si quieres evitar perderlo por olvido.
5. No compres servicios extra que no entiendas, como hosting, si vas a usar GitHub Pages. El correo sí puede requerir un servicio aparte o reenvío de correo según el registrador.

La disponibilidad puede cambiar hasta completar la compra.

## 2. Subir el sitio a GitHub desde la web

1. Descomprime `beca-al-dia-sitio-github.zip`.
2. Entra a GitHub y crea un repositorio público, por ejemplo `beca-al-dia`.
3. En el repositorio vacío, elige **uploading an existing file**.
4. Arrastra **el contenido** de la carpeta `beca-al-dia-sitio-github`, no la carpeta completa. En la raíz del repositorio deben quedar `index.html`, `404.html`, `sitemap.xml`, `robots.txt`, `assets/` y las carpetas de guías.
5. Confirma con **Commit changes**.
6. Ve a **Settings > Pages**.
7. En **Build and deployment**, elige **Deploy from a branch**, rama `main`, carpeta `/ (root)` y guarda.
8. Espera unos minutos y abre la URL temporal que muestre GitHub para revisar que el sitio carga.

Para actualizar un archivo después: entra al archivo en GitHub, usa el lápiz de editar o **Add file > Upload files** para reemplazarlo y confirma el cambio.

## 3. Conectar becaaldia.com.mx a GitHub Pages

1. En GitHub entra a **Settings > Pages > Custom domain**.
2. Escribe `becaaldia.com.mx` y guarda.
3. GitHub te pedirá configurar DNS. En el panel DNS de tu registrador, crea **exactamente los registros que GitHub indique en ese momento** para el dominio raíz. No copies valores viejos de tutoriales sin verificarlos en la ayuda oficial actual de GitHub.
4. Si también quieres que funcione `www.becaaldia.com.mx`, sigue la indicación de GitHub para ese subdominio; normalmente implica un registro CNAME hacia `TU-USUARIO.github.io`, sustituyendo `TU-USUARIO` por tu usuario real de GitHub.
5. Espera la propagación DNS. Puede tardar desde minutos hasta varias horas.
6. Cuando GitHub lo permita, activa **Enforce HTTPS**.
7. Prueba en celular y computadora:
   - `https://becaaldia.com.mx/`
   - `https://www.becaaldia.com.mx/` si lo configuraste.
   - Una guía interna, por ejemplo `https://becaaldia.com.mx/cuando-pagan-beca-benito-juarez/`.

Este paquete ya usa `becaaldia.com.mx` en canonical, Open Graph, `sitemap.xml`, `robots.txt` y enlaces absolutos. No debes reemplazarlo por la URL temporal de GitHub si vas a publicar con el dominio propio.

## 4. Crear el correo contacto@becaaldia.com.mx

El sitio muestra **contacto@becaaldia.com.mx** como correo sugerido, pero eso no crea el buzón automáticamente.

1. Revisa si tu registrador incluye reenvío de correo o buzones.
2. Crea `contacto@becaaldia.com.mx` o configúralo para reenviar a un correo que sí revises.
3. Si usas un proveedor de correo externo, agrega los registros DNS que ese proveedor indique, normalmente MX y registros de autenticación como SPF, DKIM y DMARC.
4. Envía un correo de prueba desde otra cuenta y confirma que llega.
5. Responde la prueba para verificar que también puedes enviar o que el reenvío funciona como esperas.

No solicites AdSense ni difundas el sitio como terminado hasta que el correo de contacto funcione o lo cambies por uno real.

## 5. Google Search Console

1. Entra a Google Search Console con tu cuenta de Google.
2. Agrega una propiedad de dominio para `becaaldia.com.mx` si puedes verificar por DNS, o una propiedad de prefijo URL para `https://becaaldia.com.mx/`.
3. Sigue el método de verificación que Google indique. Si es por DNS, agrega el registro TXT exacto en tu registrador.
4. Cuando esté verificado, ve a **Sitemaps** y envía:
   `https://becaaldia.com.mx/sitemap.xml`
5. Revisa en los días siguientes si Google indexa la página principal y las guías. Corrige errores de cobertura, canonical o HTTPS si aparecen.

## 6. Google Analytics

1. Crea una propiedad de Google Analytics 4 para Beca al Día.
2. Crea un flujo de datos web para `https://becaaldia.com.mx/`.
3. Copia el ID de medición que Google entregue. No inventes un ID.
4. Agrega la etiqueta de Google en las páginas siguiendo las instrucciones actuales de Analytics, o pide ayuda para insertarla en este paquete antes de volver a subirlo.
5. Actualiza la política de privacidad para nombrar Analytics si lo activas.
6. Entra al sitio y confirma en el informe en tiempo real que tu visita aparece.

## 7. AdSense y ads.txt

- Los espacios dicen **Publicidad** y tienen comentarios HTML que indican dónde pegar cada unidad.
- No pegues código de ejemplo ni inventes un ID de editor.
- Solicita AdSense solo cuando el dominio, HTTPS, contenido, navegación, privacidad, acerca de, contacto y términos estén publicados y funcionando.
- Cuando AdSense apruebe tu sitio, pega el código principal donde Google indique y cada unidad en su espacio reservado.
- Crea `ads.txt` en la raíz del repositorio solo cuando AdSense te entregue la línea exacta con tu ID de editor. `ads.txt.example` es solo una referencia y no debe renombrarse sin reemplazar el ID.
- Después de subir `ads.txt`, comprueba que abra en `https://becaaldia.com.mx/ads.txt`.
- Nunca hagas clic en tus propios anuncios ni pidas clics. No pongas anuncios pegados a botones oficiales de forma que provoquen clics accidentales.

## 8. Cómo actualizar el calendario de pagos

1. Espera el aviso oficial.
2. Actualiza la página principal y `cuando-pagan-beca-benito-juarez/index.html`.
3. Cambia fechas, letras, bimestre, fecha de actualización y fuente oficial.
4. Revisa también las guías de los programas afectados. No mezcles Rita Cetina con media superior/superior si los avisos son separados.
5. Actualiza `lastmod` en `sitemap.xml`.
6. Sube los archivos modificados a GitHub y verifica en celular.
7. Si una fecha todavía no es oficial, dilo claramente como pendiente o estimada; no la presentes como confirmada.

## Estructura del paquete

- `index.html`: calculadora, calendario y página principal.
- Carpetas con `index.html`: 10 guías y páginas legales con URL limpia.
- `privacidad/`, `acerca-de/`, `contacto/`, `terminos/`: páginas de confianza.
- `assets/styles.css` y `assets/site.js`: estilos y comportamiento compartidos de guías/legales.
- `sitemap.xml`, `robots.txt`, `404.html`: SEO y errores.
- `ads.txt.example`: ejemplo no válido hasta tener ID real de AdSense.

## Lista de verificación antes de difundir

- [ ] Dominio `becaaldia.com.mx` comprado a tu nombre.
- [ ] Sitio subido a GitHub Pages.
- [ ] Dominio conectado y HTTPS activo.
- [ ] Correo `contacto@becaaldia.com.mx` creado/configurado y probado, o reemplazado por un correo real.
- [ ] Página principal y 10 guías abren en celular.
- [ ] Search Console verificado y sitemap enviado.
- [ ] Analytics instalado solo con ID real y privacidad actualizada.
- [ ] AdSense solicitado solo con contenido y páginas legales publicados.
- [ ] `ads.txt` creado solo con la línea exacta de AdSense.
