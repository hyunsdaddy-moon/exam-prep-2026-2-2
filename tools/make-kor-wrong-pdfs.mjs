#!/usr/bin/env node
/*
 * 문제은행 > 국어 틀린 문제 모음 A4 문제지·해답지 PDF 생성기
 *   node tools/make-kor-wrong-pdfs.mjs [학습자명=문현]
 *
 * Firestore 기록에서 해당 학습자의 국어 문제은행 미극복 오답(needsRetry)을 읽어
 * A4 2단 학교 시험지 양식의 문제지·해답지 PDF를 생성한다.
 *   결과:
 *     books/kor-wrong-paper.pdf
 *     books/kor-wrong-answers.pdf
 *     ../인쇄용_책/국어_틀린문제_모음_문제지.pdf
 *     ../인쇄용_책/국어_틀린문제_모음_해답지.pdf
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, readFileSync, writeFileSync,
  copyFileSync, rmSync, existsSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FIREBASE_CONFIG, EXAM_ID } from '../firebase-config.js';
import { buildItemHistories, evaluateItem, normQ } from '../scoring.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_PRINT = resolve(ROOT, '..', '인쇄용_책');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LEARNER = process.argv[2] || '문현';
const CDP = 9341;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nfc = (s) => String(s || '').normalize('NFC');

/* ── 1. Firestore에서 국어 기록 조회 ─────────────────────── */

function fromFirestoreValue(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in v) {
    const o = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) o[k] = fromFirestoreValue(val);
    return o;
  }
  return null;
}

async function fetchKorRecords() {
  const authRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FIREBASE_CONFIG.apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnSecureToken: true }),
    }
  );
  const authData = await authRes.json();
  if (!authData.idToken) throw new Error(`Firebase 익명 인증 실패: ${JSON.stringify(authData)}`);

  const qUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/(default)/documents/exams/${EXAM_ID}:runQuery`;
  const qRes = await fetch(qUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${authData.idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'records' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'subject' },
            op: 'EQUAL',
            value: { stringValue: 'kor' },
          },
        },
      },
    }),
  });
  const rows = await qRes.json();
  if (!Array.isArray(rows)) throw new Error(`Firestore 조회 실패: ${JSON.stringify(rows)}`);
  return rows
    .filter((r) => r.document)
    .map((r) => {
      const o = {};
      for (const [k, val] of Object.entries(r.document.fields || {})) o[k] = fromFirestoreValue(val);
      return o;
    });
}

/* ── 2. 문제은행 국어 전체 문항 로드 및 오답 필터 ─────────── */

function loadKorWrongItems(records) {
  const exam = JSON.parse(readFileSync(join(ROOT, 'data/exam.json'), 'utf8'));
  const kor = exam.subjects.find((s) => s.code === 'kor');
  const docTitleByFile = new Map((kor.docs || []).map((d) => [nfc(d.file), d.title]));

  const drillData = JSON.parse(readFileSync(join(ROOT, 'data/drill/kor.json'), 'utf8'));
  const unitsData = JSON.parse(readFileSync(join(ROOT, 'data/units/kor.json'), 'utf8'));
  const docquizData = JSON.parse(readFileSync(join(ROOT, 'data/docquiz/kor.json'), 'utf8'));
  const passagesData = JSON.parse(readFileSync(join(ROOT, 'data/passages.json'), 'utf8'));

  const allItems = [];
  for (const [file, sets] of Object.entries(drillData.docs || {})) {
    const docTitle = docTitleByFile.get(nfc(file)) || file;
    for (const set of sets || []) {
      const unitTitle = docTitle;
      const sectionTitle = set.title || set.label || '';
      for (const it of set.items || []) {
        allItems.push({ source: 'drill', kind: it.k || 'qa', unitTitle, sectionTitle, item: it });
      }
    }
  }
  for (const u of unitsData.units || []) {
    const unitTitle = u.short || u.title || u.id;
    const groupsMap = new Map((u.groups || []).map((g) => [g.id, g]));
    for (const q of u.questions || []) {
      allItems.push({
        source: 'units',
        kind: q.type === 'choice' ? 'choice' : 'essay',
        unitTitle,
        sectionTitle: q.section || '',
        group: q.group ? groupsMap.get(q.group) || null : null,
        item: q,
      });
    }
  }
  for (const [file, quiz] of Object.entries(docquizData.docs || {})) {
    const docTitle = docTitleByFile.get(nfc(file)) || quiz.title || file;
    for (const q of quiz.questions || []) {
      allItems.push({
        source: 'docquiz',
        kind: q.type === 'choice' ? 'choice' : 'essay',
        unitTitle: docTitle,
        sectionTitle: q.section || '',
        item: q,
      });
    }
  }

  const histMaps = buildItemHistories(records, LEARNER, 'kor');
  const getHist = (e) =>
    e.source === 'drill'
      ? (histMaps.drill.get(e.item.id) || [])
      : (histMaps.q.get(normQ(e.item.id)) || []);

  const wrongs = [];
  for (const e of allItems) {
    const h = getHist(e);
    const st = evaluateItem(h);
    if (!st.needsRetry) continue;
    const passage = e.item.passageRef?.unit ? passagesData.units?.[e.item.passageRef.unit] || null : null;
    wrongs.push({
      no: wrongs.length + 1,
      source: e.source,
      kind: e.kind,
      unitTitle: e.unitTitle,
      sectionTitle: e.sectionTitle,
      wrongCount: st.wrongCount,
      group: e.group || null,
      passage,
      item: e.item,
    });
  }
  return wrongs;
}

/* ── 3. A4 시험지·해답지 HTML 템플릿 생성 ─────────────────── */

function buildHtml(kind, payload) {
  const dataJson = JSON.stringify(payload).replace(/<\/script>/gi, '<\\/script>');
  const title = kind === 'paper' ? '국어 틀린 문제 모음 문제지' : '국어 틀린 문제 모음 정답 및 해설';
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="/vendor/katex.min.css">
<link rel="stylesheet" href="/styles.css">
<script src="/vendor/markdown-it.min.js"></script>
<script src="/vendor/katex.min.js"></script>
<style>
  body { background: #fff; margin: 0; }
  .print-stage { background: #fff; padding: 0; }
  .wrong-tag {
    display: inline-block;
    font-size: 7.5pt;
    font-weight: 700;
    color: #c22525;
    background: #fff0f0;
    border: 0.5pt solid #f3b3b3;
    border-radius: 3pt;
    padding: 0.5pt 4pt;
    margin-left: 3pt;
    vertical-align: 1pt;
    white-space: nowrap;
  }
  .wrong-sec-chip {
    display: inline-block;
    font-size: 7.5pt;
    font-weight: 600;
    color: #495057;
    background: #f1f3f5;
    border-radius: 3pt;
    padding: 0.5pt 4.5pt;
    margin-left: auto;
    max-width: 58%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .p-context.wrong-passage {
    background: #fafafa;
    border: 0.7pt solid #777;
    padding: 6.5pt 8.5pt;
    margin: 0 0 8pt;
    font-size: 9pt;
    line-height: 1.55;
  }
  .p-context.wrong-passage h3 {
    font-size: 9pt;
    margin: 0 0 4pt;
    padding-bottom: 3pt;
    border-bottom: 0.4pt solid #bbb;
    color: #111;
  }
  .p-context.wrong-passage p { margin: 0 0 3.5pt; }
  .p-context.wrong-passage p:last-child { margin-bottom: 0; }

  /* 해답지 상세 스타일 */
  .ans-card {
    break-inside: avoid;
    margin: 0 0 9pt;
    padding: 0 0 7pt;
    border-bottom: 0.4pt dashed #ccc;
  }
  .ans-card:last-child { border-bottom: 0; }
  .ans-head {
    display: flex;
    align-items: baseline;
    gap: 6pt;
    margin: 0 0 3pt;
  }
  .ans-head b { font-size: 10pt; color: #111; }
  .ans-head .p-answer { font-size: 9.8pt; color: #b42318; font-weight: 700; }
  .ans-why {
    font-size: 8.8pt;
    line-height: 1.48;
    margin: 0 0 3.5pt;
    color: #111;
  }
  .ans-why-label {
    font-weight: 700;
    color: #0a4fa3;
    margin-right: 3pt;
  }
  .ans-bogi {
    margin: 3pt 0 3.5pt;
    padding: 3.5pt 6pt;
    background: #f8f9fa;
    border-left: 1.8pt solid #6c757d;
    font-size: 8.3pt;
    line-height: 1.45;
  }
  .ans-bogi-row { margin: 1.5pt 0; }
  .ans-bogi-row b { margin-right: 3pt; }
  .ans-bogi-row .md p { margin: 0; display: inline; }
  .ans-choices {
    list-style: none;
    margin: 2.5pt 0 0;
    padding: 0;
    font-size: 8.2pt;
    line-height: 1.44;
    color: #333;
  }
  .ans-choices li {
    display: flex;
    gap: 3.5pt;
    margin: 1.2pt 0;
  }
  .ans-choices li.is-ans {
    color: #111;
    font-weight: 600;
  }
  .ans-choices li > span { flex: none; font-weight: 700; }
  .ans-choices .md p { margin: 0; }
  .ans-why .md p { margin: 0; display: inline; }
  .ans-head-wrap { margin-bottom: 6pt; }
  .ans-head-wrap .quick { margin-bottom: 6pt; }
  .p-q { margin-bottom: 10pt; }
  .p-choices li { margin: 1pt 0; font-size: 9.5pt; }
  .p-stem { font-size: 9.8pt; line-height: 1.48; }
  .p-text blockquote { margin: 4pt 0; padding: 4.5pt 7.5pt; font-size: 9.2pt; line-height: 1.48; }
</style>
</head>
<body>
<div class="print-stage" id="stage"></div>
<script id="payload" type="application/json">${dataJson}</script>
<script type="module">
  import { el, CIRCLED, a4Pages } from '/dom.js';
  import { renderMarkdown } from '/markdown.js';

  const md = (text, cls = 'md') => {
    const box = el('div.' + cls);
    renderMarkdown(String(text || '').replace(/_{6,}/g, ''), box, { breaks: true });
    return box;
  };
  const imagesSettled = (root) => Promise.all(
    [...root.querySelectorAll('img')].map((img) =>
      img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; })
    )
  );

  const data = JSON.parse(document.getElementById('payload').textContent);
  const kind = ${JSON.stringify(kind)};
  const stage = document.getElementById('stage');

  function makeHead(kindLabel, note, withFields) {
    return el('header.sheet-head', {},
      el('div.sheet-title', {},
        el('small', { text: '2026 2학기 2회고사 · 문제은행 오답 모음' }),
        el('h1', {}, '국어', el('span', { text: ' 틀린 문제 모음 ' + kindLabel }))
      ),
      el('p.sheet-note', { text: note }),
      withFields
        ? el('div.sheet-fields', {},
            ['학년 · 반 · 번호', '이름', '날짜', '점수'].map((l) => el('div', {}, el('span', { text: l }), el('i')))
          )
        : null
    );
  }

  function renderInlineMd(text) {
    const box = el('span.md');
    renderMarkdown(String(text || ''), box, { breaks: true });
    return box;
  }

  let sheet;
  if (kind === 'paper') {
    const note = data.summaryNote + ' · 답을 가리고 직접 풀어 본 뒤 해답지로 채점·복습하세요.';
    const flow = [];
    let lastUnit = null;
    for (const entry of data.items) {
      if (entry.unitTitle !== lastUnit) {
        lastUnit = entry.unitTitle;
        flow.push(el('h3.p-group', { text: entry.unitTitle }));
      }
      if (entry.passage) {
        const pTitle = '📖 ' + (entry.passage.label || entry.passage.title) + (entry.passage.pages ? ' (' + entry.passage.pages + ')' : '');
        const pBody = md(entry.passage.markdown || '', 'md');
        flow.push(el('section.p-context.wrong-passage', {}, el('h3', { text: pTitle }), pBody));
      }
      const q = entry.item;
      const stemBox = md(q.stem, 'md p-text');
      let stemBody = null;
      if (stemBox.firstElementChild?.tagName === 'P' && stemBox.children.length > 1) {
        stemBody = el('div.md.p-text.p-body');
        while (stemBox.children.length > 1) stemBody.append(stemBox.children[1]);
      }
      const badge = entry.wrongCount >= 2 ? el('span.wrong-tag', { text: entry.wrongCount + '회 오답' }) : null;
      const node = el('article.p-q', {},
        el('div.p-stem', {}, el('b.p-no', { text: entry.no + '.' }), stemBox, badge),
        stemBody || '',
        el('ol.p-choices', {}, (q.choices || []).map((c, i) =>
          el('li', {}, el('span', { text: CIRCLED[i] }), md(c, 'md p-text'))
        ))
      );
      flow.push(node);
    }
    const pages = a4Pages(makeHead('문제지', note, true), flow, 'sheet');
    pages.node.layout = pages.layout;
    sheet = pages.node;
  } else {
    const note = data.summaryNote + ' · 빠른 정답표와 문항별 핵심 해설 · 선지별 정오 풀이를 함께 실었습니다.';
    const quickCols = data.items.length === 26 ? 'cols-13'
      : data.items.length === 24 ? 'cols-12'
      : data.items.length === 20 ? 'cols-10' : 'cols-13';
    const quick = el('div.quick.' + quickCols, {},
      data.items.map((entry) => {
        const a = Array.isArray(entry.item.answer) ? entry.item.answer[0] : entry.item.answer;
        return el('div', {}, el('span', { text: String(entry.no) }), el('b', { text: CIRCLED[(a || 1) - 1] || String(a) }));
      })
    );
    const headWrap = el('div.ans-head-wrap', {}, makeHead('정답 및 해설', note, false), quick);

    const flow = [];
    let lastUnit = null;
    for (const entry of data.items) {
      if (entry.unitTitle !== lastUnit) {
        lastUnit = entry.unitTitle;
        flow.push(el('h3.p-group', { text: entry.unitTitle }));
      }
      const q = entry.item;
      const ans = Array.isArray(q.answer) ? q.answer[0] : q.answer;
      const head = el('div.ans-head', {},
        el('b', { text: entry.no + '번' }),
        el('span.p-answer', { text: '답) ' + (CIRCLED[(ans || 1) - 1] || ans) }),
        entry.wrongCount >= 2 ? el('span.wrong-tag', { text: entry.wrongCount + '회 오답' }) : null,
        entry.sectionTitle ? el('span.wrong-sec-chip', { text: entry.sectionTitle }) : null
      );

      const whyNode = q.explanation
        ? el('div.ans-why', {}, el('span.ans-why-label', { text: '이유)' }), renderInlineMd(q.explanation))
        : null;

      let bogiNode = null;
      if (q.bogiNotes && typeof q.bogiNotes === 'object') {
        const rows = Object.entries(q.bogiNotes).map(([k, v]) =>
          el('div.ans-bogi-row', {}, el('b', { text: k + '.' }), renderInlineMd(v))
        );
        if (rows.length) bogiNode = el('div.ans-bogi', {}, rows);
      }

      let choiceNode = null;
      if (Array.isArray(q.choiceNotes) && q.choiceNotes.length) {
        choiceNode = el('ol.ans-choices', {},
          q.choiceNotes.map((noteText, i) =>
            el('li' + (i + 1 === ans ? '.is-ans' : ''), {},
              el('span', { text: CIRCLED[i] }),
              md(noteText, 'md')
            )
          )
        );
      }

      flow.push(el('article.ans-card', {}, head, whyNode, bogiNode, choiceNode));
    }

    const pages = a4Pages(headWrap, flow, 'sheet');
    pages.node.layout = pages.layout;
    sheet = pages.node;
  }

  stage.append(sheet);
  await document.fonts.ready;
  sheet.layout?.();
  await imagesSettled(sheet);
  sheet.layout?.();
  document.documentElement.dataset.printReady = '1';
</script>
</body>
</html>`;
}

/* ── 4. 정적+가상 HTML 서버 및 헤드리스 크롬 PDF 출력 ─────── */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const records = await fetchKorRecords();
const wrongs = loadKorWrongItems(records);
if (!wrongs.length) {
  console.error(`${LEARNER}의 국어 틀린 문제가 없습니다.`);
  process.exit(1);
}

const korACount = wrongs.filter((w) => w.unitTitle.includes('국어A')).length;
const korBCount = wrongs.filter((w) => w.unitTitle.includes('국어B')).length;
const repeatCount = wrongs.filter((w) => w.wrongCount >= 2).length;
const today = new Date().toLocaleDateString('ko-KR');
const payload = {
  learner: LEARNER,
  date: today,
  count: wrongs.length,
  summaryNote: `${LEARNER} · 객관식 ${wrongs.length}문항 (국어A ${korACount}문항 · 국어B ${korBCount}문항 · 2회 이상 오답 ${repeatCount}문항 · ${today} 기준)`,
  items: wrongs,
};

console.log(`추출 완료: ${LEARNER} 국어 틀린 문제 ${wrongs.length}문항 (국어A ${korACount} · 국어B ${korBCount} · 반복오답 ${repeatCount})`);

const htmlByRoute = {
  '/__wrong_paper.html': buildHtml('paper', payload),
  '/__wrong_answers.html': buildHtml('answers', payload),
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (htmlByRoute[urlPath]) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlByRoute[urlPath]);
    return;
  }
  const filePath = join(ROOT, urlPath.replace(/^\/+/, ''));
  if (!filePath.startsWith(ROOT) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const mime = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime });
  res.end(readFileSync(filePath));
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const HTTP_PORT = server.address().port;

mkdirSync(join(ROOT, 'books'), { recursive: true });
mkdirSync(OUT_PRINT, { recursive: true });

const profile = mkdtempSync(join(tmpdir(), 'kor-wrong-pdf-'));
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
  try { server.close(); } catch {}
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
const evaluate = async (expr) =>
  (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;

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

const jobs = [
  {
    kind: 'paper',
    route: '/__wrong_paper.html',
    outRel: 'books/kor-wrong-paper.pdf',
    copyName: '국어_틀린문제_모음_문제지.pdf',
  },
  {
    kind: 'answers',
    route: '/__wrong_answers.html',
    outRel: 'books/kor-wrong-answers.pdf',
    copyName: '국어_틀린문제_모음_해답지.pdf',
  },
];

for (const job of jobs) {
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP_PORT}${job.route}` });
  let ready = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    await sleep(300);
    const ok = await evaluate(`document.documentElement.dataset.printReady === '1'`).catch(() => false);
    if (ok) { ready = true; break; }
  }
  if (!ready) throw new Error(`${job.kind}: printReady 타임아웃`);
  await sleep(400);

  const info = await evaluate(`(() => {
    const pages = [...document.querySelectorAll('.a4-pages > .sheet.a4')];
    return pages.map((p, i) => ({
      page: i + 1,
      tall: p.classList.contains('a4-tall'),
      items: [...p.querySelectorAll('.p-no, .ans-head b')].map((n) => n.textContent.trim()),
    }));
  })()`);
  console.log(`[${job.kind} A4 쪽 나눔 (${info.length}쪽)]`, JSON.stringify(info));

  const buf = await printPdf();
  const outPath = join(ROOT, job.outRel);
  writeFileSync(outPath, buf);
  const copyPath = join(OUT_PRINT, job.copyName);
  copyFileSync(outPath, copyPath);
  console.log(`생성 완료: ${job.outRel} (${(buf.length / 1024).toFixed(1)} KB) -> 인쇄용_책/${job.copyName}`);
}

ws.close();
process.exit(0);
