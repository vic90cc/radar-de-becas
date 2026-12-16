#!/usr/bin/env -S npx tsx
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { cargarConfiguracion } from './config.ts';
import { resumenEjecucion, revisarTienda } from './ejecutar.ts';
import { cambiarEstado, leerEjecucion } from './hallazgos.ts';
import { generarReporte } from './reporte.ts';
import { REVISIONES, buscarRevisiones } from './revisiones/index.ts';
import { NoEsShopify } from './sesion.ts';
import type { Dispositivo, Ejecucion, Hallazgo } from './tipos.ts';

const AYUDA = `qa-shopify — QA interno para tiendas Shopify

Uso:
  qa-shopify revisar --url <tienda> --config <archivo.json> [--revision <id>] [--dispositivos movil,escritorio] [--salida resultados]
  qa-shopify lote --config <archivo.json> <url1> <url2> ...   Revisa varias tiendas, una por una, y escribe una tabla resumen
  qa-shopify hallazgos --ejecucion <carpeta>             Lista la clasificación de productos y los hallazgos
  qa-shopify verificar --ejecucion <carpeta>             Revisa uno por uno los "por verificar" (a=aprobar, d=descartar, s=saltar)
  qa-shopify aprobar   --ejecucion <carpeta> H-001 ...   [--nota "texto"]
  qa-shopify descartar --ejecucion <carpeta> H-002 ...   [--nota "texto"]
  qa-shopify reporte   --ejecucion <carpeta>             Genera reporte.html y reporte.pdf solo con los aprobados

Revisiones disponibles:
${REVISIONES.map((r) => `  ${r.id.padEnd(16)} ${r.nombre}`).join('\n')}
`;

const DISPOSITIVOS: Record<string, Dispositivo> = { movil: 'móvil', móvil: 'móvil', escritorio: 'escritorio' };

const disp = (d: Dispositivo[]) => (d.length ? d.join(' y ') : 'sin abrir');

function resumen(h: Hallazgo) {
  return `${h.id}  [${h.estado}]  ${(h.severidad ?? 'sin severidad').padEnd(13)} ${disp(h.dispositivos).padEnd(20)} ${h.titulo}`;
}

/** Tabla por tienda: productos, clasificaciones, errores, cobertura y duración. */
function tablaResumen(ej: Ejecucion) {
  const r = resumenEjecucion(ej);
  console.log(`\nResumen de ${ej.tienda}`);
  console.log(`  Productos revisados:        ${r.productosRevisados}`);
  console.log(`  Comprables:                 ${r.comprables}`);
  console.log(`  Visibles pero no comprables:${String(r.visibles).padStart(2)}`);
  console.log(`  Revisar a mano:             ${r.revisarAMano}`);
  console.log(`  Descartados:                ${r.descartados}`);
  console.log(`  Errores:                    ${r.errores}`);
  console.log(`  Cobertura:                  ${r.cobertura}`);
  for (const p of ej.cobertura.problemas) console.log(`    - ${p}`);
  console.log(`  Duración:                   ${r.duracion}`);
  if (!ej.hallazgos.length)
    console.log(ej.cobertura.completa ? '  Sin hallazgos.' : '  Sin hallazgos en lo revisado, pero la COBERTURA ES INCOMPLETA: no se puede afirmar que la tienda no tenga problemas.');
}

function tablaClasificacion(ej: Ejecucion) {
  console.log('\nClasificación de productos:');
  if (!ej.clasificaciones.length) return console.log('  (ninguno evaluado)');
  for (const c of ej.clasificaciones) {
    console.log(`  ${c.clasificacion.padEnd(26)} ${disp(c.dispositivos).padEnd(20)} ${c.producto}${c.hallazgo ? ` → ${c.hallazgo}` : ''}\n      ${c.motivo}`);
  }
}

async function main(argv: string[]) {
  const [comando, ...resto] = argv;
  const { values: v, positionals: ids } = parseArgs({
    args: resto,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      config: { type: 'string' },
      revision: { type: 'string', multiple: true },
      dispositivos: { type: 'string', default: 'movil,escritorio' },
      salida: { type: 'string', default: 'resultados' },
      ejecucion: { type: 'string' },
      nota: { type: 'string' },
    },
  });

  const requiere = (nombre: keyof typeof v) => {
    const valor = v[nombre];
    if (!valor) throw new Error(`Falta --${nombre}.\n\n${AYUDA}`);
    return valor as string;
  };

  switch (comando) {
    case 'revisar': {
      const url = requiere('url');
      if (!/^https?:\/\//.test(url)) throw new Error('--url debe empezar con http:// o https://');
      const config = await cargarConfiguracion(requiere('config'), url);
      const dispositivos = v.dispositivos!.split(',').map((d) => {
        const x = DISPOSITIVOS[d.trim()];
        if (!x) throw new Error(`Dispositivo desconocido "${d}". Usa movil y/o escritorio.`);
        return x;
      });
      let r;
      try {
        r = await revisarTienda({ url, config, revisiones: buscarRevisiones(v.revision), dispositivos, carpetaSalida: v.salida! });
      } catch (e) {
        if (e instanceof NoEsShopify) {
          console.error(`Aviso: ${e.message}`);
          process.exitCode = 3;
          return;
        }
        throw e;
      }
      if (!r.carpeta) {
        console.error(`\nATENCIÓN: ${r.bloqueo?.message ?? 'la revisión no pudo empezar.'}`);
        process.exitCode = 2;
        return;
      }
      tablaClasificacion(r.ejecucion);
      tablaResumen(r.ejecucion);
      console.log(`\n${r.ejecucion.hallazgos.length} hallazgo(s) en estado "por verificar".`);
      console.log(`Carpeta: ${r.carpeta}`);
      console.log(`Siguiente paso: qa-shopify verificar --ejecucion "${r.carpeta}"`);
      if (r.bloqueo) {
        console.error(`\nATENCIÓN: ${r.bloqueo.message}`);
        process.exitCode = 2;
      }
      break;
    }
    case 'lote': {
      if (!ids.length) throw new Error('Indica al menos una URL de tienda.');
      const filas: string[] = [];
      for (const crudo of ids) {
        const url = /^https?:\/\//.test(crudo) ? crudo : `https://${crudo}`;
        const host = new URL(url).host;
        console.log(`\n===== ${host} =====`);
        const inicio = Date.now();
        const dur = () => { const ms = Date.now() - inicio; return `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`; };
        try {
          const config = await cargarConfiguracion(requiere('config'), url);
          const dispositivos = v.dispositivos!.split(',').map((d) => DISPOSITIVOS[d.trim()]);
          const r = await revisarTienda({ url, config, revisiones: buscarRevisiones(v.revision), dispositivos, carpetaSalida: v.salida! });
          if (!r.carpeta) {
            filas.push(`| ${host} | — | — | — | — | — | detenida antes de empezar: ${r.bloqueo?.message ?? 'sin detalle'} | ${dur()} |`);
            continue;
          }
          tablaResumen(r.ejecucion);
          const x = resumenEjecucion(r.ejecucion);
          const cob = r.ejecucion.cobertura.completa ? 'completa' : `cobertura incompleta: ${r.ejecucion.cobertura.problemas.join(' / ')}`;
          filas.push(`| ${host} | ${x.productosRevisados} | ${x.comprables} | ${x.visibles} | ${x.revisarAMano} | ${x.errores} | ${cob.replace(/\|/g, '/')} | ${x.duracion} |`);
          console.log(`Carpeta: ${r.carpeta}`);
        } catch (e) {
          const texto = e instanceof NoEsShopify ? 'no es Shopify' : `error: ${(e as Error).message.split('\n')[0]}`;
          console.error(`Aviso: ${(e as Error).message}`);
          filas.push(`| ${host} | — | — | — | — | — | ${texto.replace(/\|/g, '/')} | ${dur()} |`);
        }
      }
      const tabla = [
        '| Tienda | Productos revisados | Comprables | Visibles | Revisar a mano | Errores | Cobertura | Duración |',
        '|---|---|---|---|---|---|---|---|',
        ...filas,
      ].join('\n');
      await mkdir(v.salida!, { recursive: true });
      const archivo = path.join(v.salida!, `resumen-lote-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.md`);
      await writeFile(archivo, tabla + '\n');
      console.log(`\n${tabla}\n\nTabla guardada en ${archivo}`);
      break;
    }
    case 'hallazgos': {
      const ej = await leerEjecucion(requiere('ejecucion'));
      tablaClasificacion(ej);
      tablaResumen(ej);
      console.log('\nHallazgos:');
      if (!ej.hallazgos.length) console.log('Sin hallazgos.');
      for (const h of ej.hallazgos) console.log(resumen(h));
      break;
    }
    case 'aprobar':
    case 'descartar': {
      if (!ids.length) throw new Error('Indica al menos un id, por ejemplo H-001.');
      const estado = comando === 'aprobar' ? 'aprobado' : 'descartado';
      const cambiados = await cambiarEstado(requiere('ejecucion'), ids, estado, v.nota);
      for (const h of cambiados) console.log(resumen(h));
      break;
    }
    case 'verificar': {
      const carpeta = requiere('ejecucion');
      const pendientes = (await leerEjecucion(carpeta)).hallazgos.filter((h) => h.estado === 'por verificar');
      if (!pendientes.length) return console.log('No hay hallazgos por verificar.');
      // Se leen las líneas como flujo para que funcione igual en terminal y con entrada redirigida.
      const rl = createInterface({ input: process.stdin, terminal: false });
      const lineas = rl[Symbol.asyncIterator]();
      const preguntar = async (texto: string) => {
        process.stdout.write(texto);
        const r = await lineas.next();
        if (r.done) throw new Error('Entrada terminada; los hallazgos restantes siguen "por verificar".');
        return r.value;
      };
      try {
        for (const h of pendientes) {
          console.log(`\n${h.id} · ${h.titulo}\n  Clasificación: ${h.clasificacion} · Severidad: ${h.severidad ?? 'sin severidad'} · Dispositivos: ${disp(h.dispositivos)}`);
          for (const d of h.diferencias) console.log(`  Diferencia: ${d}`);
          console.log(`  URL: ${h.url}${h.urlFinal !== h.url ? `\n  URL final: ${h.urlFinal}` : ''}\n  Precio visible: ${h.precioVisible ?? 'no se muestra'}\n  ${h.origen}`);
          h.pasos.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
          console.log(`  Esperado: ${h.esperado}\n  Actual:   ${h.actual}`);
          for (const c of h.capturas) console.log(`  Captura (${c.tipo}, ${c.dispositivo}): ${carpeta}/${c.archivo}`);
          const r = (await preguntar('¿Aprobar (a), descartar (d) o saltar (s)? ')).trim().toLowerCase();
          if (r === 'a' || r === 'd') {
            const nota = (await preguntar('Nota opcional (Enter para omitir): ')).trim() || undefined;
            await cambiarEstado(carpeta, [h.id], r === 'a' ? 'aprobado' : 'descartado', nota);
          }
        }
      } finally {
        rl.close();
      }
      break;
    }
    case 'reporte': {
      const r = await generarReporte(requiere('ejecucion'));
      console.log(`Reporte con ${r.aprobados} hallazgo(s) aprobado(s).\n  HTML: ${r.html}\n  PDF:  ${r.pdf}`);
      if (r.pendientes) console.log(`Aviso: ${r.pendientes} hallazgo(s) siguen "por verificar" y no se incluyeron.`);
      break;
    }
    default:
      console.log(AYUDA);
      if (comando && comando !== 'ayuda' && comando !== '--help') process.exitCode = 1;
  }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exitCode = 1;
});
