# Plan — qa-shopify

Herramienta interna de QA para tiendas Shopify. Solo línea de comandos: sin panel,
sin login, sin base de datos. Cada ejecución es una carpeta con un `hallazgos.json`
y sus capturas.

## Flujo

```
revisar  →  hallazgos "por verificar"  →  verificar / aprobar / descartar  →  reporte (HTML + PDF)
```

1. **revisar**: recibe la URL de la tienda y un JSON de configuración (agencia, logo,
   búsquedas, productos). Abre dos navegadores aislados, móvil (Pixel 7) y escritorio
   (1366×900), uno después del otro, y corre las revisiones elegidas.
2. Cada hallazgo se guarda con: id, severidad, dispositivo, URL, pasos, resultado
   esperado, resultado actual, captura, fecha y estado **"por verificar"**.
3. **verificar / aprobar / descartar**: una persona decide. Nada pasa al reporte sin
   aprobación.
4. **reporte**: genera `reporte.html` (autocontenido, imágenes incrustadas) y
   `reporte.pdf` en español, con el nombre y logo de la agencia, solo con los aprobados.

## Revisiones

| # | Id | Qué revisa | Estado |
|---|----|-----------|--------|
| 1 | `precio-minimo` | Productos de $0 o $1 (umbral configurable) que se pueden agregar al carrito | **Hecha** |
| 2 | `busqueda` | Búsquedas sin resultados o con resultados irrelevantes (por palabras esperadas) | Pendiente de visto bueno |
| 3 | `variante-sin-opcion` | Productos con variantes que se agregan sin elegir opción | Pendiente de visto bueno |
| 4 | `precio-carrito` | Diferencia entre el precio mostrado en el producto y el del carrito | Pendiente de visto bueno |
| 5 | `promesas` | Promesas de envío o descuento (banners, producto) contra políticas y carrito | Pendiente de visto bueno |

Cada revisión es un módulo en `src/revisiones/` con la misma interfaz
(`ejecutar({ sesion, config, productos, registrar, log })`), así que agregar las
demás no cambia el resto de la herramienta.

## Límites (aplican a todas las revisiones)

- **Ritmo lento**: una sola acción a la vez (navegar, clic o consulta) con pausa de
  3 s + variación aleatoria de hasta 1.5 s por defecto. Contra tiendas que no son
  locales la pausa nunca baja de 2 s aunque la configuración lo pida.
- **Nunca pagar**: el navegador aborta toda solicitud a `/checkout(s)`, `/payments`,
  `/wallets`, al envío de "Pagar" del carrito y a dominios de pago (Shop Pay, PayPal,
  Stripe, Mercado Pago, Klarna, Afterpay). La herramienta no llena ningún campo.
- **Sin evasión**: si aparece CAPTCHA, desafío, página de contraseña, HTTP 403 o 429,
  la revisión se detiene, lo deja en la bitácora y termina con código 2. No reintenta.
- **Carrito vacío al final**: se vacía antes de empezar, después de cada prueba y al
  final de cada dispositivo (aunque haya error o bloqueo), y se confirma que quedó en 0.

## Pruebas

Tienda local de ejemplo (`tienda-ejemplo/servidor.ts`) que imita las rutas públicas
de Shopify (`/products/<handle>(.js)`, `/products.json`, `/cart`, `/cart.js`,
`/cart/add`, `/cart/clear.js`) con errores sembrados, más modos `captcha` y `limite`
para probar los límites. `npm test` corre todo de punta a punta.
