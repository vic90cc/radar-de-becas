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
  "descubrirProductos": { "activo": true, "limite": 20 },
  "umbralPrecio": 1,
  "ritmo": { "pausaMinMs": 3000, "variacionMs": 1500 }
}
```

- `logo`: ruta relativa al archivo de configuración (PNG, JPG, SVG o WebP).
- `productos`: handles o URLs de producto.
- `descubrirProductos`: además, toma hasta `limite` productos de `/products.json` (máx. 50).
- `umbralPrecio`: precio máximo, en la moneda de la tienda, que se considera sospechoso.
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

Otros comandos: `hallazgos` (listar), `aprobar H-001 H-003 [--nota "..."]`,
`descartar H-002`. Con `--dispositivos movil` o `--dispositivos escritorio` se
limita a uno; con `--revision <id>` se elige la revisión.

Cada ejecución crea `resultados/<tienda>-<fecha>/` con `hallazgos.json`,
`capturas/`, y tras `reporte`, `reporte.html` y `reporte.pdf`. El código de salida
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
