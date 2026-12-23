// chart.html: the saved result of one run, drawn like a TradingView chart (see tvchart.js). Pine does not run again, so the picture is the result. No server and no network.
import { writeFileSync, readdirSync, readFileSync, existsSync, renameSync, unlinkSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const CHARTS = new URL('./lightweight-charts.standalone.production.js', import.meta.resolve('lightweight-charts')).href,
  DRAW = new URL('./tvchart.js', import.meta.url).href;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'self' file: data: blob: 'unsafe-inline'; connect-src 'none'">`;
export function writePage(dir, title, theme = 'dark') {
  writeFileSync(
    join(dir, 'chart.html'),
    `<!doctype html><html><head><meta charset="utf-8">${CSP}<title>${esc(title)}</title>
<style>html,body{margin:0;height:100%;background:#0f0f0f;overflow:hidden}#chart{position:absolute;inset:0}</style></head><body><div id="chart"></div>
<script src="${CHARTS}"></script><script src="${DRAW}"></script><script src="model.js"></script>
<script>
try {
  const R = window.RUN, m = R.model; window.chart = TVChart.draw(document.getElementById('chart'), R, { theme: ${JSON.stringify(theme).replace(/</g, '\\u003c')} });
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => { window.DONE = { ok: !window.FAULT, error: window.FAULT, count: Object.fromEntries(['labels', 'lines', 'boxes', 'polylines', 'tables', 'linefills'].map(k => [k, (m[k] ?? []).filter(l => !/:plot(shape|char|arrow)#/.test(l.id)).length])) }; })));
} catch (e) { window.DONE = { ok: false, error: String(e?.stack ?? e).slice(0, 600) }; }
</script></body></html>`,
  );
}
const CHROME = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
].find(f => f && existsSync(f));
export async function shoot(dir, size = '1816,872') {
  // waits until the page says that it is ready (window.DONE), then takes the picture
  const prof = mkdtempSync(join(tmpdir(), 'pine_shot_')),
    png = join(dir, 'chart.png'),
    url = pathToFileURL(join(dir, 'chart.html')).href;
  if (!CHROME)
    return {
      png: null,
      page: {
        ok: false,
        error:
          'no Chrome, Edge or Chromium found. Give its path in the environment variable CHROME, or use --no-shot. chart.html works in any browser',
      },
    };
  const c = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-extensions',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--allow-file-access-from-files',
      '--remote-debugging-port=0',
      `--user-data-dir=${prof}`,
      `--window-size=${size}`,
      'about:blank',
    ],
    { windowsHide: true },
  );
  const gone = new Promise(r => {
    c.on('close', r);
    c.on('error', r);
  });
  let ws, stop;
  const late = new Promise((_, no) => {
    stop = setTimeout(() => no(new Error('no answer in 90 s')), 90000);
  });
  const work = async () => {
    const at = await new Promise(r => {
      let log = '';
      c.stderr.on('data', d => {
        log += d;
        const m = log.match(/DevTools listening on (ws:\S+)/);
        if (m) r(m[1]);
      });
    });
    ws = new WebSocket(at);
    await new Promise((ok, no) => {
      ws.onopen = ok;
      ws.onerror = no;
    });
    let n = 0;
    const wait = new Map();
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id) wait.get(m.id)?.(m);
    };
    const send = (method, params = {}, sessionId) =>
      new Promise((ok, no) => {
        const id = ++n;
        wait.set(id, m => (m.error ? no(new Error(m.error.message)) : ok(m.result)));
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
    const { targetInfos } = await send('Target.getTargets'),
      { sessionId } = await send('Target.attachToTarget', { targetId: targetInfos.find(t => t.type === 'page').targetId, flatten: true });
    const [width, height] = size.split(',').map(Number);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId); // the exact picture size
    await send('Page.navigate', { url }, sessionId);
    let page;
    while (!page) {
      const r = await send(
        'Runtime.evaluate',
        { expression: 'window.DONE ? JSON.stringify(window.DONE) : ""', returnByValue: true },
        sessionId,
      ).catch(() => null);
      if (r?.result?.value) page = JSON.parse(r.result.value);
      else await new Promise(r => setTimeout(r, 50));
    }
    writeFileSync(png, Buffer.from((await send('Page.captureScreenshot', { format: 'png' }, sessionId)).data, 'base64'));
    send('Browser.close').catch(() => {});
    return page;
  };
  let page;
  try {
    page = await Promise.race([
      work(),
      late,
      gone.then(() => {
        throw new Error('Chrome closed too early');
      }),
    ]);
  } catch (e) {
    page = { ok: false, error: String(e.message ?? e) };
    c.kill();
  }
  clearTimeout(stop);
  await gone;
  try {
    ws?.close();
  } catch {}
  try {
    rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
  return { png: existsSync(png) ? png : null, page };
}
export function writeIndex(ws) {
  // runs/index.html: all runs, newest first
  const rows = readdirSync(ws, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .flatMap(a =>
      readdirSync(join(ws, a.name), { withFileTypes: true })
        .filter(d => d.isDirectory())
        .flatMap(r => {
          try {
            return [{ ...JSON.parse(readFileSync(join(ws, a.name, r.name, 'summary.json'), 'utf8')), as: a.name, dir: `${a.name}/${r.name}` }];
          } catch {
            return [];
          }
        }),
    )
    .sort((x, y) => y.at - x.at)
    .slice(0, 300);
  const html = `<!doctype html><html><head><meta charset="utf-8">${CSP}<title>Pine runs</title><style>body{background:#0f1117;color:#e6e8ee;font:15px/1.45 system-ui;margin:24px;max-width:1500px}h1{font-size:22px;margin:0 0 16px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}a{color:inherit;text-decoration:none;display:block;background:#181b24;border-radius:8px;overflow:hidden}a:hover{background:#202431}img{width:100%;aspect-ratio:9/5;object-fit:cover;display:block;background:#0b0d12}p{margin:0;padding:2px 12px}p:last-child{padding-bottom:12px}b{font-weight:600}.m{color:#9aa1b2}.bad{color:#ff8a7a}.warn{color:#f0c35a}.ok{color:#6fd39b}</style></head><body><h1>Pine runs</h1><div class="g">
${rows.map(r => `<a href="${esc(r.dir)}/${r.page ? 'chart.html' : 'run.json'}">${r.png ? `<img loading="lazy" alt="" src="${esc(r.dir)}/chart.png">` : ''}<p style="padding-top:10px"><b>${esc(r.name)}</b></p><p class="m">${esc(r.as)} · ${esc(r.sym)} ${esc(r.tf)} · ends ${esc(r.endAt)}</p><p class="${r.errors ? 'bad' : r.warnings ? 'warn' : 'ok'}">${r.errors ? 'Error' : r.warnings ? r.warnings + ' warning(s)' : 'No faults found'}</p></a>`).join('\n')}</div></body></html>`;
  const t = join(ws, `.index.${process.pid}.tmp`);
  writeFileSync(t, html);
  for (let i = 0; i < 5; i++)
    try {
      renameSync(t, join(ws, 'index.html'));
      return;
    } catch {}
  try {
    unlinkSync(t);
  } catch {}
}
