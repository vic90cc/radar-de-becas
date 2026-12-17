# Plan — qa-shopify

Herramienta interna de QA para tiendas Shopify. Solo línea de comandos: sin panel,
sin login, sin base de datos. Cada ejecución es una carpeta con un `hallazgos.json`
y sus capturas.

## Flujo

```
revisar  →  hallazgos "por verificar"  →  verificar / aprobar / descartar  →  reporte (HTML + PDF)
```

1. **revisar**: recibe la URL de la tienda y un JSON de configuración (agencia, logo,
   búsquedas, productos). Primero confirma que la tienda es **Shopify** consultando
   `/cart.js` (debe devolver un carrito con `token`, `item_count` e `items`); si no,
   avisa y termina (código 3) sin crear carpeta ni hacer otra solicitud. Luego abre dos
   navegadores aislados, móvil (Pixel 7) y escritorio (1366×900), uno después del
   otro, y corre las revisiones elegidas.
2. Cada hallazgo se guarda con: id, severidad, dispositivo, URL, pasos, resultado
   esperado, resultado actual, captura, fecha y estado **"por verificar"**.
3. **verificar / aprobar / descartar**: una persona decide. Nada pasa al reporte sin
   aprobación.
4. **reporte**: genera `reporte.html` (autocontenido, imágenes incrustadas) y
   `reporte.pdf` en español, con el nombre y logo de la agencia, solo con los aprobados.

## Revisiones

| # | Id | Qué revisa | Estado |
|---|----|-----------|--------|
| 1 | `productos-internos` | Productos internos (REGALO, BONIFICACIÓN, TESTER, MUESTRA, PRUEBA) o de $0/$1 | **Hecha** |
| 2 | `busqueda` | Búsquedas sin resultados o con resultados irrelevantes (por palabras esperadas) | Pendiente de visto bueno |
| 3 | `variante-sin-opcion` | Productos con variantes que se agregan sin elegir opción | Pendiente de visto bueno |
| 4 | `precio-carrito` | Diferencia entre el precio mostrado en el producto y el del carrito | Pendiente de visto bueno |
| 5 | `promesas` | Promesas contra precio: banners, sellos, precio anterior/actual y descuento calculado contra catálogo y políticas | **Hecha** (`--revision promesas`) |

### Revisión 1 en detalle

1. **Candidatos**: lee `/products.json` por páginas de 250 y busca cada palabra clave en
   el buscador de la tienda (`/search?q=…&type=product`). Compara título, handle, tipo y
   etiquetas sin acentos y aceptando plurales; las frases de `exclusiones` ("a prueba de
   agua") no cuentan. También es candidato todo producto con alguna variante de precio
   menor o igual al umbral. Lo encontrado solo en el buscador o en la configuración se
   confirma con `/products/<handle>.js`, que además une handles viejos con el actual.
2. **Descartados sin abrir**: falsos positivos, productos que no son internos ni baratos
   y resultados del buscador que ya no existen (404). Quedan anotados con su motivo.
3. **En cada dispositivo** abre cada candidato (la variante disponible más barata),
   guarda la URL final tras redirecciones, el precio visible (o que no hay) y una captura;
   luego pulsa "Agregar al carrito" y revisa `/cart.js`.
4. **Clasificación** (un solo hallazgo por producto, que indica en qué dispositivos ocurre;
   si un dispositivo da otro resultado, va en "Diferencias"):
   - **comprable**: entró al carrito *y* hay captura del carrito mostrándolo en cada
     dispositivo donde ocurre. Severidad: crítica a $0, alta hasta $1.
   - **visible pero no comprable**: la página es pública pero no hay botón, está
     deshabilitado o la tienda no lo agrega. Severidad baja.
   - **revisar a mano** (sin severidad): solo coincide la palabra y el precio es mayor a
     $1; captura fallida; error (HTTP 5xx, excepción); o resultado dudoso (precio del
     carrito distinto al del catálogo). Nunca se usa "descartado" para esto.
   - **descartado**: falso positivo, no es interno ni barato, 404 o redirige fuera del
     producto. No genera hallazgo.
5. **Cobertura**: si `/products.json` o el buscador fallan o bloquean, si el catálogo
   tiene más páginas de las leídas, o si hay más de 20 candidatos, la ejecución queda
   como **cobertura incompleta** (nunca "sin hallazgos").
6. **Límites**: máximo 20 productos por tienda (los de precio bajo primero), con pausas;
   se detiene ante 429, bloqueo o CAPTCHA, une lo revisado y vacía el carrito.

Cada revisión es un módulo en `src/revisiones/` con la misma interfaz
(`preparar()` una vez por ejecución y `ejecutar()` por dispositivo), así que agregar las
demás no cambia el resto de la herramienta.

## Control positivo (antes de cualquier revisión)

En cada dispositivo se agrega al carrito un producto normal y disponible (el de
`controlPositivo` en la configuración para esa tienda, o el primero del catálogo sin
palabras clave y con precio mayor al umbral), con la misma lógica de botón que usan las
revisiones; se confirma con `/cart.js`, se toma captura del carrito y se vacía. Si falla,
la tienda queda en **cobertura incompleta** y la columna Comprables dice "sin dato (falló
el control positivo)", nunca "0". `--solo-control` corre solo este paso.

## Revisión `promesas`

Lee el catálogo completo (páginas hasta una vacía), toma los 10 productos en oferta de mayor
descuento y guarda, en móvil y escritorio: banners de texto del inicio, sellos de texto,
precio anterior y actual (catálogo y página), descuento calculado, y el texto de la política
de envío y de las páginas de envío/promociones que enlaza el inicio. Compara: precio de la
página contra catálogo, % y "ahorra $X" de los sellos contra el descuento calculado, "hasta X%"
y "X%" de los banners contra los descuentos del catálogo, y "envío gratis desde $X" contra las
políticas. Lo que no coincide va junto, con capturas, como **revisar a mano** sin severidad.
Los sellos dentro de imágenes no se leen. Todo lo leído queda en `hallazgos.json` → `datos.promesas`.

## Recursos que no cargan

La bitácora agrupa por host los recursos de la página que fallaron (`recursosFallidos`), por
ejemplo scripts de terceros que la red o un proxy rechazan.

## Límites (aplican a todas las revisiones)

- **Ritmo lento**: una sola acción a la vez (navegar, clic o consulta) con pausa de
  3 s + variación aleatoria de hasta 1.5 s por defecto. Contra tiendas que no son
  locales la pausa nunca baja de 2 s aunque la configuración lo pida.
- **Nunca pagar**: el navegador aborta toda solicitud a `/checkout(s)`, `/payments`,
  `/wallets`, al envío de "Pagar" del carrito y a dominios de pago (Shop Pay, PayPal,
  Stripe, Mercado Pago, Klarna, Afterpay). La herramienta no llena ningún campo.
- **Sin evasión**: si aparece CAPTCHA, desafío, página de contraseña, HTTP 403 o 429,
  la revisión se detiene, lo deja en la bitácora, marca cobertura incompleta y termina
  con código 2. No reintenta.
- **Máximo 20 productos por tienda** (tope duro; la configuración solo puede bajarlo).
- **Carrito vacío al final**: se vacía antes de empezar, después de cada prueba y al
  final de cada dispositivo (aunque haya error o bloqueo), y se confirma que quedó en 0.

## Pruebas

Tienda local de ejemplo (`tienda-ejemplo/servidor.ts`) que imita las rutas públicas
de Shopify (`/products/<handle>(.js)`, `/products.json`, `/search`, `/cart`, `/cart.js`,
`/cart/add`, `/cart/clear.js`) con casos sembrados (producto oculto que solo sale en el
buscador, handle viejo con redirección, resultado 404, "a prueba de agua", producto sin
precio visible, agotado, rechazado), más modos `captcha`, `limite` y `no-shopify`. `npm test` corre todo de punta a punta.
