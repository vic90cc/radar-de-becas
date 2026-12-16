import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { fechaLarga } from './formato.ts';
import { leerEjecucion } from './hallazgos.ts';
import type { Ejecucion, Hallazgo, Severidad } from './tipos.ts';

const ORDEN: Severidad[] = ['crítica', 'alta', 'media', 'baja'];
const COLOR: Record<Severidad, string> = { crítica: '#b42318', alta: '#c4320a', media: '#b54708', baja: '#475467' };
const NOMBRE_DISPOSITIVO = { móvil: 'Móvil', escritorio: 'Escritorio' } as const;
/** Orden del reporte: por severidad; "revisar a mano" (sin severidad) al final. */
const rango = (h: Hallazgo) => (h.severidad ? ORDEN.indexOf(h.severidad) : ORDEN.length);
const textoDispositivos = (d: Hallazgo['dispositivos']) => (d.length ? d.map((x) => NOMBRE_DISPOSITIVO[x]).join(' y ') : 'Sin abrir');

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' };

async function comoDataUri(archivo: string): Promise<string> {
  const mime = MIME[path.extname(archivo).toLowerCase()] ?? 'application/octet-stream';
  return `data:${mime};base64,${(await readFile(archivo)).toString('base64')}`;
}

/** Construye el HTML del reporte con SOLO los hallazgos aprobados. Imágenes incrustadas. */
export async function construirHtml(carpeta: string, ej: Ejecucion): Promise<string> {
  const aprobados = ej.hallazgos
    .filter((h) => h.estado === 'aprobado' && tieneEvidencia(h))
    .sort((a, b) => rango(a) - rango(b) || a.id.localeCompare(b.id));

  const logo = ej.agencia.logo ? await comoDataUri(ej.agencia.logo).catch(() => undefined) : undefined;
  const conteo = ORDEN.map((s) => ({ s, n: aprobados.filter((h) => h.severidad === s).length }));
  const fichas = await Promise.all(aprobados.map((h) => ficha(carpeta, h)));

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Reporte de QA — ${esc(new URL(ej.tienda).host)}</title>
<style>
  :root { --texto:#101828; --suave:#475467; --borde:#e4e7ec; --fondo:#f9fafb; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--texto); margin: 0; line-height: 1.5; }
  main { max-width: 900px; margin: 0 auto; padding: 32px 24px; }
  header { display:flex; align-items:center; gap:16px; border-bottom:2px solid var(--texto); padding-bottom:16px; }
  header img { max-height: 56px; max-width: 220px; }
  header h1 { font-size: 1.5rem; margin: 0; }
  header p { margin: 2px 0 0; color: var(--suave); }
  .aviso { border:1px solid #fec84b; background:#fffaeb; border-radius:8px; padding:12px 16px; margin:16px 0; }
  .aviso ul { margin:6px 0 0; padding-left:20px; }
  .resumen { display:flex; gap:12px; margin:24px 0; flex-wrap:wrap; }
  .cifra { border:1px solid var(--borde); border-radius:8px; padding:10px 16px; min-width:110px; }
  .cifra b { display:block; font-size:1.5rem; }
  .meta { color: var(--suave); font-size: .9rem; }
  article { border:1px solid var(--borde); border-radius:10px; padding:20px; margin:20px 0; }
  dl, figure { break-inside: avoid; }
  article h2 { font-size:1.1rem; margin:0 0 8px; }
  .etiquetas span { display:inline-block; font-size:.8rem; padding:2px 8px; border-radius:999px; background:var(--fondo); border:1px solid var(--borde); margin-right:6px; }
  .etiquetas .sev { color:#fff; border:none; font-weight:600; }
  dl { display:grid; grid-template-columns: 170px 1fr; gap:6px 12px; margin:14px 0; }
  dt { color: var(--suave); font-weight:600; }
  dd { margin:0; overflow-wrap:anywhere; }
  ol { margin:0; padding-left:20px; }
  .capturas { display:grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap:16px; align-items:start; }
  figure { margin:12px 0 0; }
  figure img { max-width:100%; max-height:700px; border:1px solid var(--borde); border-radius:6px; display:block; }
  figcaption { color: var(--suave); font-size:.8rem; margin-top:4px; }
  .vacio { padding:24px; background:var(--fondo); border-radius:8px; }
  footer { margin-top:32px; color: var(--suave); font-size:.8rem; border-top:1px solid var(--borde); padding-top:12px; }
  @page { size: A4; margin: 14mm; }
  @media print {
    main { padding: 0; }
    article + article { break-before: page; }
    .capturas { grid-template-columns: 1fr 1fr; }
    figure img { max-height: 120mm; width: auto; max-width: 100%; margin: 0 auto; }
  }
</style>
</head>
<body>
<main>
<header>
  ${logo ? `<img src="${logo}" alt="Logo de ${esc(ej.agencia.nombre)}">` : ''}
  <div>
    <h1>Reporte de calidad de la tienda</h1>
    <p>${esc(ej.agencia.nombre)} · ${esc(ej.tienda)}</p>
  </div>
</header>
<p class="meta">Revisión realizada el ${esc(fechaLarga(ej.inicio))} en ${ej.dispositivos.map((d) => NOMBRE_DISPOSITIVO[d].toLowerCase()).join(' y ')}.
Este reporte incluye únicamente los hallazgos verificados y aprobados por el equipo.</p>
${ej.cobertura && !ej.cobertura.completa ? `<section class="aviso"><b>Cobertura incompleta.</b> La revisión no pudo cubrir toda la tienda, así que la ausencia de hallazgos no significa que no existan:<ul>${ej.cobertura.problemas.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></section>` : ''}
<section class="resumen" aria-label="Resumen por severidad">
  <div class="cifra"><b>${aprobados.length}</b>Hallazgos</div>
  ${conteo.map(({ s, n }) => `<div class="cifra"><b style="color:${COLOR[s]}">${n}</b>${s[0].toUpperCase() + s.slice(1)}</div>`).join('')}
  <div class="cifra"><b>${aprobados.filter((h) => h.severidad === null).length}</b>Revisar a mano</div>
</section>
${fichas.length ? fichas.join('\n') : '<p class="vacio">No hay hallazgos aprobados en esta revisión.</p>'}
<footer>Generado por ${esc(ej.agencia.nombre)} (${esc(fechaLarga(new Date().toISOString()))}).<br>
Durante la revisión no se ingresaron datos de pago ni se completaron compras.
${ej.dispositivos.every((d) => ej.carritoVaciado?.[d]) ? 'El carrito de prueba se vació al terminar.' : 'Aviso: no se pudo confirmar que el carrito de prueba quedara vacío en todos los dispositivos.'}</footer>
</main>
</body>
</html>
`;
}

async function ficha(carpeta: string, h: Hallazgo): Promise<string> {
  const figuras = await Promise.all(
    h.capturas.map(async (c) => {
      const img = await comoDataUri(path.join(carpeta, c.archivo)).catch(() => undefined);
      return img
        ? `<figure><img src="${img}" alt="${esc(c.descripcion)}"><figcaption>${esc(c.descripcion)}.</figcaption></figure>`
        : `<p class="meta">Captura no disponible: ${esc(c.descripcion)}.</p>`;
    }),
  );
  return `<article id="${esc(h.id)}">
  <h2>${esc(h.id)} · ${esc(h.titulo)}</h2>
  <div class="etiquetas">
    ${h.severidad ? `<span class="sev" style="background:${COLOR[h.severidad]}">Severidad ${esc(h.severidad)}</span>` : '<span>Sin severidad</span>'}
    <span>${esc(h.clasificacion[0].toUpperCase() + h.clasificacion.slice(1))}</span>
    <span>${textoDispositivos(h.dispositivos)}</span>
    <span>Verificado</span>
  </div>
  <dl>
    <dt>URL</dt><dd><a href="${esc(h.url)}">${esc(h.url)}</a></dd>
    ${h.urlFinal && h.urlFinal !== h.url ? `<dt>URL final</dt><dd><a href="${esc(h.urlFinal)}">${esc(h.urlFinal)}</a> (tras redirección)</dd>` : ''}
    <dt>Dispositivos</dt><dd>${esc(textoDispositivos(h.dispositivos))}</dd>
    ${h.diferencias.length ? `<dt>Diferencias</dt><dd><ul>${h.diferencias.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></dd>` : ''}
    <dt>Fecha</dt><dd>${esc(fechaLarga(h.fecha))}</dd>
    <dt>Cómo se encontró</dt><dd>${esc(h.origen)}</dd>
    <dt>Precio visible</dt><dd>${esc(h.precioVisible ?? 'No se muestra')}</dd>
    <dt>Pasos para reproducir</dt><dd><ol>${h.pasos.map((p) => `<li>${esc(p)}</li>`).join('')}</ol></dd>
    <dt>Resultado esperado</dt><dd>${esc(h.esperado)}</dd>
    <dt>Resultado actual</dt><dd>${esc(h.actual)}</dd>
    ${h.nota ? `<dt>Nota</dt><dd>${esc(h.nota)}</dd>` : ''}
  </dl>
  <div class="capturas">${figuras.join('\n  ')}</div>
</article>`;
}

/** "Comprable" sin captura del carrito nunca entra al reporte. */
export function tieneEvidencia(h: Hallazgo): boolean {
  if (h.clasificacion !== 'comprable') return true;
  return h.dispositivos.length > 0 && h.dispositivos.every((d) => h.capturas.some((c) => c.tipo === 'carrito' && c.dispositivo === d));
}

/** Genera reporte.html y reporte.pdf en la carpeta de la ejecución. */
export async function generarReporte(carpeta: string): Promise<{ html: string; pdf: string; aprobados: number; pendientes: number }> {
  const ej = await leerEjecucion(carpeta);
  const html = await construirHtml(carpeta, ej);
  const rutaHtml = path.join(carpeta, 'reporte.html');
  const rutaPdf = path.join(carpeta, 'reporte.pdf');
  await writeFile(rutaHtml, html);

  const navegador = await chromium.launch();
  try {
    const pagina = await navegador.newPage();
    // Sin red: el HTML es autocontenido.
    await pagina.route('**/*', (r) => (r.request().url().startsWith('data:') ? r.continue() : r.abort()));
    await pagina.setContent(html, { waitUntil: 'load' });
    await pagina.pdf({ path: rutaPdf, format: 'A4', printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '14mm', right: '14mm' } });
  } finally {
    await navegador.close();
  }
  return {
    html: rutaHtml,
    pdf: rutaPdf,
    aprobados: ej.hallazgos.filter((h) => h.estado === 'aprobado' && tieneEvidencia(h)).length,
    pendientes: ej.hallazgos.filter((h) => h.estado === 'por verificar').length,
  };
}
