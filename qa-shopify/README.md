# qa-shopify

Herramienta interna de QA para tiendas Shopify (Playwright + TypeScript, solo CLI).
Úsala únicamente en tiendas de clientes que autorizaron la revisión. El plan completo
está en [PLAN.md](PLAN.md).

## Instalación

```bash
cd qa-shopify
npm install
npx playwright install chromium   # solo si tu equipo no tiene ya el navegador
```

## Configuración

```json
{
  "agencia": { "nombre": "Mi Agencia", "logo": "logo.png" },
  "busquedas": [{ "termino": "camiseta", "palabrasEsperadas": ["camiseta"] }],
  "productos": ["camiseta-basica", "https://tienda.com/products/llavero"],
  "palabrasClave": ["REGALO", "BONIFICACIÓN", "TESTER", "MUESTRA", "PRUEBA"],
  "exclusiones": ["a prueba de"],
  "paginasCatalogo": 4,
  "umbralPrecio": 1,
  "maxProductos": 20,
  "ritmo": { "pausaMinMs": 3000, "variacionMs": 1500 }
}
```

- `logo`: ruta relativa al archivo de configuración (PNG, JPG, SVG o WebP).
- `productos`: handles o URLs que siempre se evalúan, además de lo encontrado.
- `palabrasClave`: palabras que delatan productos internos (estas son las de omisión).
  Se comparan sin acentos y aceptan plural.
- `exclusiones`: frases que anulan una coincidencia (por omisión, "a prueba de").
- `paginasCatalogo`: páginas de 250 productos a leer de `/products.json` (1 a 20).
- `umbralPrecio`: precio máximo, en la moneda de la tienda, que se considera sospechoso.
- `maxProductos`: productos a abrir por tienda; tope duro de 20.
- `busquedas`: se usarán en la revisión de búsquedas (pendiente).

## Uso

```bash
npm run qa -- revisar --url https://mi-tienda.com --config config.json
```

```bash
npm run qa -- verificar --ejecucion resultados/mi-tienda.com-2026-12-16T10-00-00
```

```bash
npm run qa -- reporte --ejecucion resultados/mi-tienda.com-2026-12-16T10-00-00
```

Varias tiendas, una por una, con tabla resumen (productos revisados, comprables,
visibles, revisar a mano, errores, cobertura y duración):

```bash
npm run qa -- lote --config config-tiendas.json tienda1.com tienda2.com
```

Otros comandos: `hallazgos` (listar), `aprobar H-001 H-003 [--nota "..."]`,
`descartar H-002`. Con `--dispositivos movil` o `--dispositivos escritorio` se
limita a uno; con `--revision <id>` se elige la revisión.

Solo funciona con Shopify: si `/cart.js` no responde como carrito de Shopify, avisa y
termina con código 3 sin hacer nada más.

Cada ejecución crea `resultados/<tienda>-<fecha>/` con `hallazgos.json`,
`capturas/` (producto y, si es comprable, carrito), la clasificación de cada producto
revisado (`comprable`, `visible pero no comprable`, `descartado`), y tras `reporte`, `reporte.html` y `reporte.pdf`. El código de salida
es 2 si la revisión se detuvo por un bloqueo o CAPTCHA.

## Probar con la tienda de ejemplo

```bash
npm test
```

O a mano, en dos terminales:

```bash
npm run tienda-ejemplo -- 4010
```

```bash
npm run qa -- revisar --url http://127.0.0.1:4010 --config tienda-ejemplo/config-ejemplo.json
```
