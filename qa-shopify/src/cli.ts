#!/usr/bin/env -S npx tsx
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { cargarConfiguracion } from './config.ts';
import { revisarTienda } from './ejecutar.ts';
import { cambiarEstado, leerEjecucion } from './hallazgos.ts';
import { generarReporte } from './reporte.ts';
import { REVISIONES, buscarRevisiones } from './revisiones/index.ts';
import type { Dispositivo, Hallazgo } from './tipos.ts';

const AYUDA = `qa-shopify — QA interno para tiendas Shopify

Uso:
  qa-shopify revisar --url <tienda> --config <archivo.json> [--revision <id>] [--dispositivos movil,escritorio] [--salida resultados]
  qa-shopify hallazgos --ejecucion <carpeta>             Lista los hallazgos y su estado
  qa-shopify verificar --ejecucion <carpeta>             Revisa uno por uno los "por verificar" (a=aprobar, d=descartar, s=saltar)
  qa-shopify aprobar   --ejecucion <carpeta> H-001 ...   [--nota "texto"]
  qa-shopify descartar --ejecucion <carpeta> H-002 ...   [--nota "texto"]
  qa-shopify reporte   --ejecucion <carpeta>             Genera reporte.html y reporte.pdf solo con los aprobados

Revisiones disponibles:
${REVISIONES.map((r) => `  ${r.id.padEnd(16)} ${r.nombre}`).join('\n')}
`;

const DISPOSITIVOS: Record<string, Dispositivo> = { movil: 'móvil', móvil: 'móvil', escritorio: 'escritorio' };

function resumen(h: Hallazgo) {
  return `${h.id}  [${h.estado}]  ${h.severidad.padEnd(7)} ${h.dispositivo.padEnd(10)} ${h.titulo}`;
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
      const r = await revisarTienda({ url, config, revisiones: buscarRevisiones(v.revision), dispositivos, carpetaSalida: v.salida! });
      console.log(`\n${r.ejecucion.hallazgos.length} hallazgo(s) en estado "por verificar".`);
      console.log(`Carpeta: ${r.carpeta}`);
      console.log(`Siguiente paso: qa-shopify verificar --ejecucion "${r.carpeta}"`);
      if (r.bloqueo) {
        console.error(`\nATENCIÓN: ${r.bloqueo.message}`);
        process.exitCode = 2;
      }
      break;
    }
    case 'hallazgos': {
      const ej = await leerEjecucion(requiere('ejecucion'));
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
          console.log(`\n${h.id} · ${h.titulo}\n  Severidad: ${h.severidad} · ${h.dispositivo}\n  URL: ${h.url}`);
          h.pasos.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
          console.log(`  Esperado: ${h.esperado}\n  Actual:   ${h.actual}\n  Captura:  ${carpeta}/${h.captura}`);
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
