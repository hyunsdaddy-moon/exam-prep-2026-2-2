#!/usr/bin/env node
/*
 * 최종 모의고사 문제지·해답지 A4 PDF 생성기
 *   node tools/make-final-pdfs.mjs [exam-id...]   (없으면 data/final/index.json 전체)
 *   결과: books/final-<id>-paper.pdf, books/final-<id>-answers.pdf
 *        ../인쇄용_책/<제목>_문제지.pdf, ../인쇄용_책/<제목>_해답지.pdf
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_PRINT = resolve(ROOT, '..', '인쇄용_책');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HTTP = 8769;
const CDP = 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const idx = JSON.parse(readFileSync(join(ROOT, 'data/final/index.json'), 'utf8'));
const filter = process.argv.slice(2);
const targets = filter.length ? idx.exams.filter((e) => filter.includes(e.id)) : idx.exams;
if (!targets.length) {
  console.error('대상 최종 모의고사가 없습니다.');
  process.exit(1);
}

mkdirSync(join(ROOT, 'books'), { recursive: true });
mkdirSync(OUT_PRINT, { recursive: true });

const server = spawn('python3', ['-m', 'http.server', String(HTTP)], { cwd: ROOT, stdio: 'ignore' });
const profile = mkdtempSync(join(tmpdir(), 'final-pdf-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--window-size=1280,1000',
  `--remote-debugging-port=${CDP}`,
  `--user-data-dir=${profile}`,
  'about:blank',
], { stdio: 'ignore' });

const cleanup = () => {
  try { chrome.kill(); } catch {}
  try { server.kill(); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('크롬 CDP 연결 실패');
}

const ws = new WebSocket(await connect());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const waiting = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waiting.has(m.id)) {
    const { ok, no } = waiting.get(m.id);
    waiting.delete(m.id);
    m.error ? no(new Error(m.error.message)) : ok(m.result);
  }
});
const send = (method, params = {}) => new Promise((ok, no) => {
  const id = ++seq;
  waiting.set(id, { ok, no });
  ws.send(JSON.stringify({ id, method, params }));
  if (method === 'Page.printToPDF') {
    setTimeout(() => { if (waiting.delete(id)) no(new Error('printToPDF 시간 초과')); }, 60000);
  }
});
const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;

async function printPdf() {
  const { stream } = await send('Page.printToPDF', {
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: false,
    transferMode: 'ReturnAsStream',
  });
  const chunks = [];
  for (;;) {
    const r = await send('IO.read', { handle: stream, size: 1 << 20 });
    chunks.push(Buffer.from(r.data, r.base64Encoded ? 'base64' : 'utf8'));
    if (r.eof) break;
  }
  await send('IO.close', { handle: stream });
  return Buffer.concat(chunks);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });

for (const meta of targets) {
  const safeName = meta.title.replace(/\s+/g, '_');
  const jobs = [
    { kind: 'paper', outRel: meta.paperPdf || `books/final-${meta.id}-paper.pdf`, copyName: `${safeName}_문제지.pdf` },
    { kind: 'answers', outRel: meta.answersPdf || `books/final-${meta.id}-answers.pdf`, copyName: `${safeName}_해답지.pdf` },
  ];

  for (const job of jobs) {
    const hash = `#/final/${meta.id}/print/${job.kind}`;
    await send('Page.navigate', { url: `http://localhost:${HTTP}/?pdf=${Date.now()}${hash}` });
    let ready = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 60000) {
      await sleep(400);
      const ok = await evaluate(`document.documentElement.dataset.printReady === '1' && location.hash === ${JSON.stringify(hash)}`).catch(() => false);
      if (ok) { ready = true; break; }
    }
    if (!ready) throw new Error(`${meta.id} ${job.kind}: printReady 타임아웃`);
    await sleep(600);

    if (job.kind === 'paper') {
      const info = await evaluate(`(() => {
        const pages = [...document.querySelectorAll('.a4-pages > .sheet.a4')];
        return pages.map((p, i) => ({
          page: i + 1,
          tall: p.classList.contains('a4-tall'),
          nos: [...p.querySelectorAll('.p-no')].map((n) => n.textContent.trim()),
        }));
      })()`);
      console.log(`[${meta.id} paper A4 쪽 나눔]`, JSON.stringify(info));
    }

    const buf = await printPdf();
    const outPath = join(ROOT, job.outRel);
    writeFileSync(outPath, buf);
    const copyPath = join(OUT_PRINT, job.copyName);
    copyFileSync(outPath, copyPath);
    console.log(`생성 완료: ${job.outRel} (${(buf.length / 1024).toFixed(1)} KB) -> 인쇄용_책/${job.copyName}`);
  }
}

ws.close();
process.exit(0);
