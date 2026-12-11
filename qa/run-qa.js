// Suite de QA automatizada para Beca al Día.
// Uso:  node qa/run-qa.js   (levanta un servidor local, corre las pruebas y escribe qa/reporte/)
const { chromium, devices } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'reporte');
const PORT = 8765;
const BASE = `http://localhost:${PORT}`;
const PROD = 'https://becaaldia.com.mx';

// ---------- Servidor estático mínimo (simula GitHub Pages) ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript', '.xml': 'application/xml', '.txt': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon' };
function resolveFile(urlPath) {
  let p = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  let f = path.join(ROOT, p);
  if (!f.startsWith(ROOT)) return null;
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  return fs.existsSync(f) ? f : null;
}
const server = http.createServer((req, res) => {
  const f = resolveFile(req.url);
  if (!f) { res.writeHead(404, { 'Content-Type': MIME['.html'] }); return res.end(fs.readFileSync(path.join(ROOT, '404.html'))); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});

// ---------- Registro de resultados ----------
const results = []; // {suite, test, status: PASS|FAIL|WARN, detail}
function record(suite, test, status, detail = '') { results.push({ suite, test, status, detail }); }
function check(suite, test, ok, detail, warnOnly = false) { record(suite, test, ok ? 'PASS' : (warnOnly ? 'WARN' : 'FAIL'), ok ? '' : detail); }

// ---------- Oráculo independiente (calendario oficial, escrito a mano) ----------
const EXPECTED_DAY = {};
[['Lunes 7 de diciembre', 'ABC'], ['Martes 8 de diciembre', 'DEFG'], ['Miércoles 9 de diciembre', 'HIJKL'],
 ['Jueves 10 de diciembre', 'MNÑO'], ['Viernes 11 de diciembre', 'PQR'], ['Lunes 14 de diciembre', 'STUVWXYZ']]
  .forEach(([d, ls]) => [...ls].forEach(l => (EXPECTED_DAY[l] = d)));
const EXPECTED_AMOUNT = { benito: '$1,900 MXN', jovenes: '$5,800 MXN', gertrudis: '$1,900 MXN' };

function sitemapUrls() {
  const xml = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
}
function htmlPages() {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['.git', 'qa', 'node_modules'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name === 'index.html') out.push('/' + path.relative(ROOT, path.dirname(full)).replace(/\\/g, '/') + (dir === ROOT ? '' : '/'));
    }
  })(ROOT);
  return out.map(p => p.replace('//', '/')).sort();
}

(async () => {
  fs.mkdirSync(path.join(OUT, 'capturas'), { recursive: true });
  await new Promise(r => server.listen(PORT, r));
  const browser = await chromium.launch();
  const pages = htmlPages();
  const sitemap = sitemapUrls();
  const t0 = Date.now();

  // ================= Suite 1: SEO y estructura por página =================
  const titles = {}, descs = {};
  for (const p of pages) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const resp = await page.goto(BASE + p, { waitUntil: 'load' });
    const S = 'SEO y estructura';
    check(S, `${p} responde 200`, resp.status() === 200, `HTTP ${resp.status()}`);
    const info = await page.evaluate(() => ({
      title: document.title,
      desc: document.querySelector('meta[name="description"]')?.content || '',
      canonical: document.querySelector('link[rel="canonical"]')?.href || '',
      lang: document.documentElement.lang,
      h1: document.querySelectorAll('h1').length,
      viewport: !!document.querySelector('meta[name="viewport"]'),
      imgsNoAlt: [...document.images].filter(i => !i.hasAttribute('alt')).map(i => i.src),
      ogTitle: !!document.querySelector('meta[property="og:title"]'),
    }));
    titles[info.title] = (titles[info.title] || []).concat(p);
    descs[info.desc] = (descs[info.desc] || []).concat(p);
    check(S, `${p} tiene <title>`, !!info.title, 'Sin título');
    check(S, `${p} título ≤ 65 caracteres`, info.title.length <= 65, `${info.title.length} caracteres: "${info.title}"`, true);
    check(S, `${p} meta description 70–160 caracteres`, info.desc.length >= 70 && info.desc.length <= 160, `${info.desc.length} caracteres`, true);
    check(S, `${p} idioma español válido`, /^es(-[A-Z]{2})?$/.test(info.lang), `lang="${info.lang}"`);
    check(S, `${p} idioma es-MX (consistente con el resto del sitio)`, info.lang === 'es-MX', `lang="${info.lang}"`, true);
    check(S, `${p} exactamente un <h1>`, info.h1 === 1, `${info.h1} encabezados h1`);
    check(S, `${p} meta viewport`, info.viewport, 'Falta meta viewport');
    check(S, `${p} imágenes con alt`, info.imgsNoAlt.length === 0, `Sin alt: ${info.imgsNoAlt.join(', ')}`);
    if (p !== '/404.html/' && !p.startsWith('/404')) {
      const expectedCanon = PROD + p;
      check(S, `${p} canonical correcto`, info.canonical === expectedCanon, `canonical="${info.canonical}", esperado "${expectedCanon}"`);
      check(S, `${p} incluida en sitemap.xml`, sitemap.includes(expectedCanon), 'No aparece en sitemap.xml');
      check(S, `${p} etiquetas Open Graph`, info.ogTitle, 'Falta og:title', true);
    }
    await ctx.close();
  }
  for (const [t, ps] of Object.entries(titles)) if (ps.length > 1) record('SEO y estructura', 'Títulos únicos', 'WARN', `"${t}" repetido en ${ps.join(', ')}`);
  for (const [d, ps] of Object.entries(descs)) if (ps.length > 1) record('SEO y estructura', 'Descripciones únicas', 'WARN', `Repetida en ${ps.join(', ')}`);
  for (const u of sitemap) {
    const local = u.replace(PROD, '');
    check('SEO y estructura', `sitemap → ${local} existe`, !!resolveFile(local), 'URL del sitemap sin página');
  }
  check('SEO y estructura', 'robots.txt apunta al sitemap', /sitemap:\s*https:\/\/becaaldia\.com\.mx\/sitemap\.xml/i.test(fs.readFileSync(path.join(ROOT, 'robots.txt'), 'utf8')), 'robots.txt no declara el sitemap', true);

  // ================= Suite 2: enlaces internos =================
  const linkMap = new Map(); // destino -> páginas de origen
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    for (const p of pages) {
      await page.goto(BASE + p);
      const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => ({ href: a.href, raw: a.getAttribute('href') })));
      for (const { href, raw } of links) {
        const u = new URL(href);
        if (u.origin !== new URL(BASE).origin) continue;
        const key = u.pathname + (raw.includes('#') ? '#' + u.hash.slice(1) : '');
        if (!linkMap.has(key)) linkMap.set(key, new Set());
        linkMap.get(key).add(p);
      }
    }
    let broken = 0;
    for (const [target, from] of linkMap) {
      const [pathname, hash] = target.split('#');
      const file = resolveFile(pathname);
      if (!file) { broken++; record('Enlaces internos', `Enlace a ${target}`, 'FAIL', `Página inexistente (en: ${[...from].join(', ')})`); continue; }
      if (hash) {
        const html = fs.readFileSync(file, 'utf8');
        const ok = new RegExp(`id=["']${hash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`).test(html);
        if (!ok) { broken++; record('Enlaces internos', `Ancla ${target}`, 'FAIL', `El ancla #${hash} no existe en ${pathname} (en: ${[...from].join(', ')})`); }
      }
    }
    record('Enlaces internos', `${linkMap.size} destinos internos verificados`, broken ? 'FAIL' : 'PASS', broken ? `${broken} rotos` : '');
    const r404 = await page.goto(BASE + '/pagina-que-no-existe/');
    check('Enlaces internos', 'URL inexistente muestra la página 404', r404.status() === 404 && (await page.title()).length > 0, `HTTP ${r404.status()}`);
    await ctx.close();
  }

  // ================= Suite 3: errores de JavaScript y responsive (escritorio + móvil) =================
  const VIEWPORTS = { 'Escritorio 1366': { viewport: { width: 1366, height: 800 } }, 'Móvil iPhone 13': devices['iPhone 13'], 'Móvil Android chico (360)': { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true } };
  for (const [vpName, opts] of Object.entries(VIEWPORTS)) {
    const ctx = await browser.newContext(opts);
    for (const p of pages) {
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', e => errs.push('JS: ' + e.message));
      page.on('console', m => { if (m.type() === 'error') errs.push('consola: ' + m.text()); });
      page.on('requestfailed', r => { if (r.url().startsWith(BASE)) errs.push('recurso falló: ' + r.url()); });
      await page.goto(BASE + p, { waitUntil: 'networkidle' }).catch(() => {});
      const overflow = await page.evaluate(() => {
        const w = document.documentElement.clientWidth;
        const off = [...document.querySelectorAll('body *')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > w + 1; })
          .slice(0, 3).map(el => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''));
        return { scroll: document.documentElement.scrollWidth, w, off };
      });
      const S = `JS y responsive · ${vpName}`;
      check(S, `${p} sin errores de JavaScript`, errs.length === 0, errs.join(' | '));
      check(S, `${p} sin scroll horizontal`, overflow.scroll <= overflow.w + 1, `ancho ${overflow.scroll}px vs pantalla ${overflow.w}px; elementos: ${overflow.off.join(', ')}`);
      if (vpName.startsWith('Móvil')) {
        const small = await page.evaluate(() => [...document.querySelectorAll('button, .letter, .beca-opt')]
          .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.width < 32 || r.height < 32); }).length);
        check(S, `${p} botones táctiles ≥ 32px`, small === 0, `${small} botones demasiado pequeños para el dedo`, true);
      }
      await page.close();
    }
    await ctx.close();
  }

  // ================= Suite 4: calculadora (funcional, 27 letras × 3 becas = 81 casos) =================
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.goto(BASE + '/');
    const S = 'Calculadora de pago';
    const visibleBefore = await page.locator('#calcResult').evaluate(el => getComputedStyle(el).display !== 'none' && el.classList.contains('show'));
    check(S, 'Resultado oculto antes de elegir letra', !visibleBefore, 'El resultado se muestra sin selección');
    const letters = await page.locator('#letters .letter').allTextContents();
    check(S, 'Muestra 27 letras (incluye Ñ)', letters.length === 27 && letters.includes('Ñ'), `Letras: ${letters.join('')}`);
    let fails = 0;
    for (const beca of ['benito', 'jovenes', 'gertrudis']) {
      await page.click(`.beca-opt[data-beca="${beca}"]`);
      for (const l of letters) {
        await page.click(`#letters .letter:text-is("${l}")`);
        const big = await page.textContent('#resultBig');
        const detail = await page.textContent('#resultDetail');
        const ok = big === `Tu pago: ${EXPECTED_DAY[l]}` && detail.includes(EXPECTED_AMOUNT[beca]) && detail.includes(`letra ${l}`);
        if (!ok) { fails++; record(S, `${beca} / letra ${l}`, 'FAIL', `Obtenido: "${big}" — "${detail}"`); }
      }
    }
    record(S, '81 combinaciones beca × letra contra calendario oficial', fails ? 'FAIL' : 'PASS', fails ? `${fails} incorrectas` : '');
    const pressed = await page.locator('#letters .letter[aria-pressed="true"]').count();
    check(S, 'Solo una letra seleccionada a la vez', pressed === 1, `${pressed} letras marcadas`);
    const checked = await page.locator('.beca-opt[aria-checked="true"]').count();
    check(S, 'Solo una beca seleccionada a la vez', checked === 1, `${checked} becas marcadas`);
    await page.click('.beca-opt[data-beca="jovenes"]');
    await page.click('#letters .letter:text-is("Ñ")');
    await page.locator('#calculadora').screenshot({ path: path.join(OUT, 'capturas', 'calculadora-movil.png') });
    // Teclado: accesibilidad
    await page.goto(BASE + '/');
    await page.locator('#letters .letter').first().focus();
    await page.keyboard.press('Enter');
    check(S, 'Se puede usar con teclado (Enter)', (await page.textContent('#resultBig')).includes('Lunes 7'), 'Enter no selecciona la letra');
    await ctx.close();
  }

  // ================= Suite 5: aviso "Hoy" según la fecha (reloj simulado) =================
  {
    const S = 'Aviso del día (fecha simulada)';
    const cases = [
      ['2026-12-01T10:00:00', 'Los pagos empiezan', 'A, B y C'],
      ['2026-12-07T10:00:00', 'Hoy, lunes 7', 'A, B'],
      ['2026-12-10T10:00:00', 'Hoy, jueves 10', 'Ñ'],
      ['2026-12-11T23:30:00', 'Hoy, viernes 11', 'P, Q'],
      ['2026-12-12T10:00:00', 'Hoy, sábado 12', 'no hay dispersión'],
      ['2026-12-14T10:00:00', 'Hoy, lunes 14', 'S, T'],
      ['2026-12-15T00:05:00', 'ya terminó', '14 de diciembre'],
    ];
    for (const [when, expTitle, expText] of cases) {
      const ctx = await browser.newContext({ timezoneId: 'America/Mexico_City' });
      const page = await ctx.newPage();
      await page.clock.setFixedTime(new Date(when + '-06:00'));
      await page.goto(BASE + '/');
      const title = await page.textContent('#todayTitle');
      const text = await page.textContent('#todayText');
      const todayCards = await page.locator('.cal-day.is-today').count();
      check(S, `${when.replace('T', ' ')} (hora CDMX)`, title.includes(expTitle) && text.includes(expText), `Título: "${title}" — Texto: "${text}"`);
      const shouldHighlight = /Hoy, (lunes|martes|miércoles|jueves|viernes)/.test(expTitle);
      check(S, `${when.slice(0, 10)} resalta ${shouldHighlight ? 'un día' : 'ningún día'} en el calendario`, todayCards === (shouldHighlight ? 1 : 0), `${todayCards} días resaltados`);
      await ctx.close();
    }
  }

  // Capturas de referencia
  for (const [name, opts] of [['inicio-escritorio', { viewport: { width: 1366, height: 800 } }], ['inicio-movil', devices['iPhone 13']]]) {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'networkidle' }).catch(() => {});
    await page.screenshot({ path: path.join(OUT, 'capturas', name + '.png') });
    await ctx.close();
  }

  await browser.close();
  server.close();

  // ================= Reporte =================
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const count = s => results.filter(r => r.status === s).length;
  const suites = [...new Set(results.map(r => r.suite))];
  let md = `# Reporte de QA — Beca al Día\n\nFecha: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · Duración: ${secs} s · Páginas: ${pages.length}\n\n`;
  md += `| Resultado | Cantidad |\n|---|---|\n| ✅ PASS | ${count('PASS')} |\n| ❌ FAIL | ${count('FAIL')} |\n| ⚠️ WARN | ${count('WARN')} |\n| **Total** | **${results.length}** |\n\n`;
  md += `## Resumen por suite\n\n| Suite | PASS | FAIL | WARN |\n|---|---|---|---|\n`;
  for (const s of suites) { const r = results.filter(x => x.suite === s); md += `| ${s} | ${r.filter(x => x.status === 'PASS').length} | ${r.filter(x => x.status === 'FAIL').length} | ${r.filter(x => x.status === 'WARN').length} |\n`; }
  for (const st of ['FAIL', 'WARN']) {
    const list = results.filter(r => r.status === st);
    md += `\n## ${st === 'FAIL' ? '❌ Fallas' : '⚠️ Advertencias'} (${list.length})\n\n`;
    if (!list.length) md += 'Ninguna.\n';
    for (const r of list) md += `- **[${r.suite}]** ${r.test} — ${r.detail}\n`;
  }
  fs.writeFileSync(path.join(OUT, 'reporte.md'), md);
  fs.writeFileSync(path.join(OUT, 'resultados.json'), JSON.stringify(results, null, 2));
  console.log(md);
  process.exitCode = count('FAIL') ? 1 : 0;
})().catch(e => { console.error(e); server.close(); process.exit(2); });
