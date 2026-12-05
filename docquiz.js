/*
 * 시험 준비 웹앱 — 읽기 문서 끝의 「단원 평가」
 *
 * 문항: data/docquiz/<과목 코드>.json  { docs: { "<문서 경로>": { title, questions: [...] } } }
 *   객관식 { id, type:'choice', section, level, stem, choices, answer(1부터), explanation }
 *   서술형 { id, type:'essay',  section, stem, model, keywords }  — 모범 답안을 보고 스스로 ○/× 를 매긴다
 *
 * 수준 평가처럼 흰 시험지 2단으로 그린다. 답을 고른 뒤 「제출」하면 채점하고 해설을 보여 준다.
 * 제출할 때마다 1차·2차·3차… 기록이 남는다.
 *   기록: Firestore 규칙을 바꾸지 않으려고 mode 'assess' 의 session·attempt 로 남긴다.
 *         session.round = 40 + 문서 번호(과목 안 순서). 수준 평가(1·2)·단원 평가(11~16)와 겹치지 않는다.
 *         서술형은 제출 뒤 스스로 ○/× 를 매기면 같은 session 에 attempt 를 하나 더 남긴다(나중 것이 이긴다).
 *   고르는 중인 답(아직 제출 전)은 이 브라우저에만 둔다.
 */

import { el, CIRCLED, newId, showBlankAlert, a4Pages } from './dom.js?v=20261205-1637';
import { renderMarkdown } from './markdown.js?v=20261205-1637';
import { getCurrentLearner, loadRecords, saveRecords } from './store.js?v=20261205-1637';
import { mergeRecordsForLearner } from './grade.mjs?v=20261205-1637';
import { explainButton } from './explain.js?v=20261205-1637';
import { inkTools } from './ink.js?v=20261205-1637';
import { passageBlock } from './solve.js?v=20261205-1637';
import { createCheer } from './cheer.js?v=20261205-1637';
import { importantCheckbox } from './important.js?v=20261205-1637';

/* 채점 표시 — 선생님이 빨간 색연필로 그은 것처럼: 손으로 그린 동그라미(맞음)·빗금(틀림)에
 * 연필 결(알갱이)과 살짝 떨리는 선을 SVG 필터로 입힌다. 필터는 문서에 한 번만 넣는다. */
function ensurePencilDefs() {
  if (document.getElementById('red-pencil')) return;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.position = 'absolute';
  svg.innerHTML = `<defs><filter id="red-pencil" x="-10%" y="-10%" width="120%" height="120%">
    <feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="2" seed="3" result="wob"/>
    <feDisplacementMap in="SourceGraphic" in2="wob" scale="3" xChannelSelector="R" yChannelSelector="G" result="line"/>
    <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="7" result="grain"/>
    <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -1.7 0 0 0 1.75" result="mask"/>
    <feComposite in="line" in2="mask" operator="in"/>
  </filter></defs>`;
  document.body.append(svg);
}
const PENCIL_PATHS = {
  // 한 번에 휙 돌리고 끝이 시작점을 지나가는 동그라미 + 덧칠한 두 번째 획
  o: ['M60 9C30 5 7 27 9 54C11 81 44 95 71 85C93 76 97 43 80 22C70 9 52 6 36 13', 'M57 13C33 11 14 30 16 54C18 76 45 88 68 80'],
  // 위에서 아래로 힘 있게 그은 빗금 두 번
  x: ['M88 -4C71 32 48 66 12 104', 'M81 2C66 36 45 66 18 99'],
};
function pencilMark(kind) {
  if (!PENCIL_PATHS[kind]) return '';
  ensurePencilDefs();
  const tilt = Math.round(Math.random() * 16 - 8);
  const [a, b] = PENCIL_PATHS[kind];
  return `<svg viewBox="0 0 100 100" aria-hidden="true" style="transform:rotate(${tilt}deg)"><g filter="url(#red-pencil)" fill="none" stroke="#e0101e" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="${a}" stroke-width="7.5"/><path d="${b}" stroke-width="4.5" opacity=".7"/></g></svg>`;
}
export function setGrade(node, kind) {
  node.innerHTML = pencilMark(kind);
  node.setAttribute('aria-label', kind === 'o' ? '맞음' : kind === 'x' ? '틀림' : '');
}

const ROUND_BASE = 40;
const PART_SIZE = 15; // 15문제씩 끊어 풀기
const SESSION_PREFIX = 'dqs-';
/** 처음 배포본은 문항 id 가 soc-d1-01 꼴이라 수준 평가(d1·d2)와 겹쳤다 → soc-q1-01 로 바꿨다. 옛 기록도 새 id 로 읽는다 */
const normQ = (q) => String(q).replace(/^([a-z]+)-d(\d+)-(\d+)$/, '$1-q$2-$3');
/** 이 단원 평가가 남긴 기록인가 */
export const isDocQuizSession = (session) => String(session || '').startsWith(SESSION_PREFIX);

const files = new Map();
function loadQuiz(ctx, code) {
  if (!files.has(code)) files.set(code, ctx.getJson(`data/docquiz/${code}.json`).catch(() => ({ docs: {} })));
  return files.get(code);
}

const md = (text, tag = 'div.md.p-text') => {
  const box = el(tag);
  renderMarkdown(text, box, { breaks: true });
  return box;
};

const shortDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}.${d.getDate()}`;
};

/** 보기마다 맞고 틀린 까닭 (data 의 choiceNotes · bogiNotes 가 있을 때만) */
export function choiceNotes(q, pick) {
  if (!q.choiceNotes?.length && !q.bogiNotes) return '';
  const box = el('div.dq-notes', {}, el('b.dq-notes-title', { text: '보기별 해설' }));
  if (q.bogiNotes) {
    box.append(el('ul.dq-bogi', {}, Object.entries(q.bogiNotes).map(([k, v]) => el('li', {}, el('b', { text: `${k}. ` }), md(v, 'span.md.p-text')))));
  }
  if (q.choiceNotes?.length) {
    box.append(el('ul.dq-cn', {}, q.choiceNotes.map((note, i) => el(`li${i + 1 === q.answer ? '.ok' : ''}${i + 1 === pick && pick !== q.answer ? '.mine' : ''}`, {},
      el('span.dq-cn-no', { text: CIRCLED[i] }),
      md(note, 'span.md.p-text'),
      i + 1 === pick && pick !== q.answer ? el('small.dq-cn-tag', { text: '내가 고른 답' }) : null
    ))));
  }
  return box;
}

/** 오답 노트용: 단원 평가에서 마지막으로 틀린 문제들 (units.unitWrongs 와 같은 모양) */
export async function docWrongs(ctx, subjects, attempts) {
  const mine = attempts.filter((a) => a.mode === 'assess' && a.correct != null && isDocQuizSession(a.session)).map((a) => ({ ...a, q: normQ(a.q) })).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const last = new Map();
  for (const a of mine) last.set(a.q, a);
  const out = [];
  for (const sub of subjects) {
    const data = await loadQuiz(ctx, sub.code);
    for (const [file, quiz] of Object.entries(data.docs || {})) {
      const doc = (sub.docs || []).find((d) => d.file === file || d.file.normalize('NFC') === file);
      const docIndex = (sub.docs || []).indexOf(doc);
      let no = 0;
      let essayNo = 0;
      for (const q of quiz.questions || []) {
        const n = q.type === 'choice' ? ++no : ++essayNo;
        const a = last.get(q.id);
        if (!a || a.correct !== false) continue;
        const question = q.type === 'choice'
          ? { ...q, subject: sub.subject, no: n, answer: [q.answer], points: 1 }
          : { ...q, subject: sub.subject, no: n, modelAnswer: q.model + (q.keywords?.length ? `\n\n꼭 들어갈 말: ${q.keywords.join(' · ')}` : ''), points: 1 };
        out.push({
          subject: sub,
          round: { title: `마무리 평가 · ${doc?.title || file}` },
          question,
          group: null,
          attempt: a,
          href: docIndex >= 0 ? `#/s/${sub.code}/${docIndex}` : null,
        });
      }
    }
  }
  return out;
}

/** 이 문서의 지난 제출 기록: [{ n, session, at, byQ: Map(q → attempt) }] (1차부터) */
async function loadTries(code, round, ids) {
  const loaded = await loadRecords();
  const merged = mergeRecordsForLearner(loaded.records, getCurrentLearner());
  const sessions = [...merged.sessions.values()]
    .filter((s) => s.mode === 'assess' && s.subject === code && s.round === round)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const bySession = new Map(sessions.map((s) => [s.session, new Map()]));
  const attempts = merged.attempts
    .filter((a) => bySession.has(a.session))
    .map((a) => ({ ...a, q: normQ(a.q) }))
    .filter((a) => ids.has(a.q))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const a of attempts) bySession.get(a.session).set(a.q, a); // 같은 문제는 나중 것
  return { ok: loaded.ok, tries: sessions.map((s, i) => ({ n: i + 1, session: s.session, at: s.at, byQ: bySession.get(s.session) })) };
}

const scoreOf = (qs, byQ) => {
  const right = qs.filter((q) => byQ.get(q.id)?.correct === true).length;
  return { right, total: qs.length, pct: Math.round((right / qs.length) * 100) };
};

/**
 * 문서에 단원 평가가 있으면 { section, heading } 을 돌려준다. 없으면 null
 * opts: { subject: '과학', docTitle: '5.2 힘과 우리 생활', docIndex: 1 }
 */
export async function buildDocQuiz(ctx, code, file, opts = {}) {
  const data = await loadQuiz(ctx, code);
  const quiz = data.docs?.[file] || data.docs?.[file.normalize('NFC')];
  if (!quiz?.questions?.length) return null;
  const qs = quiz.questions;
  const ids = new Set(qs.map((q) => q.id));
  const round = ROUND_BASE + (Number(opts.docIndex) || 0);
  const learner = getCurrentLearner();

  // 전체 기준 문항 번호를 미리 매겨 두어 몇 부에서 보더라도 종이 책·오답 노트와 번호가 일치한다
  const qMeta = new Map();
  {
    let cNo = 0;
    let eNo = 0;
    for (const q of qs) {
      if (q.type === 'choice') {
        cNo += 1;
        qMeta.set(q.id, { no: cNo, stemLabel: `${cNo}.`, label: `${cNo}번` });
      } else {
        eNo += 1;
        qMeta.set(q.id, { no: eNo, stemLabel: `서술형 ${eNo}.`, label: `서술형 ${eNo}번` });
      }
    }
  }

  // 15문제씩 끊어 부(part)로 나눈다
  const parts = [];
  for (let i = 0; i < qs.length; i += PART_SIZE) {
    const slice = qs.slice(i, i + PART_SIZE);
    const pChoice = slice.filter((q) => q.type === 'choice');
    const pEssay = slice.filter((q) => q.type !== 'choice');
    const cRange = pChoice.length
      ? (pChoice.length === 1 ? `${qMeta.get(pChoice[0].id).no}` : `${qMeta.get(pChoice[0].id).no}~${qMeta.get(pChoice.at(-1).id).no}`)
      : '';
    const eRange = pEssay.length
      ? (pEssay.length === 1 ? `서${qMeta.get(pEssay[0].id).no}` : `서${qMeta.get(pEssay[0].id).no}~${qMeta.get(pEssay.at(-1).id).no}`)
      : '';
    const rangeLabel = [cRange ? `${cRange}번` : '', eRange].filter(Boolean).join('·');
    parts.push({
      index: parts.length,
      qs: slice,
      ids: new Set(slice.map((q) => q.id)),
      choiceQs: pChoice,
      essayCount: pEssay.length,
      rangeLabel,
    });
  }

  // 제출 전 답안(이 브라우저) { picks: {q: n}, texts: {q: 글}, activePart, submittedByPart, retakingByPart }
  const draftKey = `examprep.docquiz2.${learner}.${code}.${file}`;
  let draft = { picks: {}, texts: {}, activePart: 0, submittedByPart: {}, retakingByPart: {} };
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey) || '{}');
    draft = {
      picks: saved.picks || {},
      texts: saved.texts || {},
      activePart: Number.isInteger(saved.activePart) && saved.activePart >= 0 && saved.activePart < parts.length ? saved.activePart : 0,
      submittedByPart: saved.submittedByPart || {},
      retakingByPart: saved.retakingByPart || {},
    };
    // 옛 형식(단일 submitted/retaking) 호환
    if (saved.submitted && !Object.keys(draft.submittedByPart).length) {
      for (const p of parts) draft.submittedByPart[p.index] = saved.submitted;
    }
    if (saved.retaking && !Object.keys(draft.retakingByPart).length) {
      for (const p of parts) draft.retakingByPart[p.index] = true;
    }
  } catch { /* 새로 시작 */ }
  const persist = () => { try { localStorage.setItem(draftKey, JSON.stringify(draft)); } catch { /* 저장 못 해도 푸는 데는 지장 없다 */ } };
  const hasDraftFor = (part) =>
    part.qs.some((q) => (q.type === 'choice' ? Boolean(draft.picks[q.id]) : String(draft.texts[q.id] || '').trim().length > 0));

  let { ok, tries: allTries } = await loadTries(code, round, ids);
  const triesFor = (part) => allTries
    .filter((t) => part.qs.some((q) => t.byQ.has(q.id)))
    .map((t, i) => ({ ...t, n: i + 1 }));

  // 제출 기록이 사라졌으면(다른 참여자 등) 해당 부의 submitted 정리
  for (const p of parts) {
    const sub = draft.submittedByPart[p.index];
    if (sub && !triesFor(p).some((t) => t.session === sub)) {
      delete draft.submittedByPart[p.index];
      delete draft.retakingByPart[p.index];
    }
  }

  let activePart = draft.activePart;
  const partNow = () => parts[activePart];
  const resolveViewing = (p) => {
    const pTries = triesFor(p);
    const sub = draft.submittedByPart[p.index];
    if (sub && pTries.some((t) => t.session === sub)) return sub;
    if (pTries.length && !draft.retakingByPart[p.index] && !hasDraftFor(p)) return pTries.at(-1).session;
    return null;
  };
  let viewingSession = resolveViewing(partNow());
  const current = () => (viewingSession ? triesFor(partNow()).find((t) => t.session === viewingSession) || null : null);

  /* ── 머리글 · 부 선택 바 · 하단 도구줄 ── */
  const scoreField = el('i');
  const noteEl = el('p.sheet-note');
  const status = el('p.sheet-note.dq-progress');
  const footStatus = el('p.sheet-note.dq-progress');
  const historyBox = el('div.dq-history');
  const submitBtn = el('button.dq-submit', { type: 'button', text: '제출' });
  const footSubmitBtn = el('button.dq-submit', { type: 'button', text: '제출' });
  const nextBtn = el('button.dq-submit.dq-retry', { type: 'button' });
  const footNextBtn = el('button.dq-submit.dq-retry', { type: 'button' });
  const nextPartBtn = el('button.dq-submit.dq-next-part', { type: 'button' });
  const footNextPartBtn = el('button.dq-submit.dq-next-part', { type: 'button' });
  const topPartBar = el('div.dq-parts');
  const footPartBar = el('div.dq-parts.dq-parts-foot');
  const field = (label, value) => el('div', {}, el('span', { text: label }), typeof value === 'string' ? el('i', { text: value }) : value);
  const titleSpan = el('span', { text: ` ${quiz.title || '마무리 평가'}` });
  const head = el('header.sheet-head', {},
    el('div.sheet-title', {},
      el('small', { text: `2026 2학기 2회고사 · 마무리 평가${opts.docTitle ? ` · ${opts.docTitle}` : ''}` }),
      el('h1', {}, opts.subject || '', titleSpan)
    ),
    noteEl,
    el('div.sheet-fields', {},
      field('과목', opts.subject || ''),
      field('이름', learner),
      field('날짜', new Date().toLocaleDateString('ko-KR')),
      field('점수', scoreField)
    ),
    historyBox,
    el('div.dq-tools', {}, status, submitBtn, nextBtn, nextPartBtn),
    !ok ? el('p.sheet-note.dq-warn', { text: '서버에서 기록을 읽지 못했습니다. 이 브라우저에 보관된 기록만 보입니다.' }) : null
  );

  // 「PDF 저장」 — 지금 보고 있는 시험지만 A4 빈 시험지로 뽑는다
  let blank = false;
  let pages = null;
  const pdfBtn = el('button.dq-submit.dq-pdf', { type: 'button', text: 'PDF 저장', title: '이 시험지를 PDF 파일로 저장합니다 (인쇄 창에서 「PDF 로 저장」)', onclick: () => {
    const root = document.documentElement;
    const title = document.title;
    let restored = false;
    const done = () => {
      if (restored) return;
      restored = true;
      root.classList.remove('dq-print');
      document.title = title;
      window.removeEventListener('afterprint', done);
      blank = false;
      paintAll();
      pages?.layout();
    };
    const partTag = parts.length > 1 ? `${activePart + 1}부` : '';
    document.title = [opts.subject, quiz.title || '마무리 평가', opts.docTitle, partTag].filter(Boolean).join(' ').replace(/[\\/:*?"<>|]/g, ' ');
    blank = true;
    paintAll();
    pages?.layout();
    root.classList.add('dq-print');
    window.addEventListener('afterprint', done);
    window.print();
    setTimeout(done, 60000);
  } });
  const footTools = el('div.dq-tools.dq-foot-tools', {}, footStatus, pdfBtn, footSubmitBtn, footNextBtn, footNextPartBtn);

  const pagesHost = el('div.dq-pages-host');
  const sheet = el('div.dq-pages.exam-paper', {}, topPartBar, pagesHost, footPartBar, footTools);
  const heading = el('h2', { id: 'doc-quiz', text: `📝 ${quiz.title || '마무리 평가'}` });
  const section = el('section.dq', {}, heading, sheet);

  // 읽기 문서 아래에 붙으므로 첫 문제에 손댄 시점에 응원을 시작하고, 부 전환·제출·화면 이탈 시 정리한다
  let cheer = null;
  let cheerPart = -1;
  const resetCheer = () => {
    cheer?.destroy();
    cheer = null;
    cheerPart = -1;
  };
  const isAnsweredInPart = (q) => (q.type === 'choice' ? Boolean(draft.picks[q.id]) : (draft.texts[q.id] || '').trim().length > 0);
  const ensureCheer = (part) => {
    if (current()) return null;
    if (cheer && cheerPart === part.index) return cheer;
    resetCheer();
    cheerPart = part.index;
    cheer = createCheer({
      mode: 'docquiz',
      total: part.qs.length,
      initialAnswered: Math.max(0, part.qs.filter(isAnsweredInPart).length - 1),
      learner,
    });
    return cheer;
  };
  let docSeen = false;
  const docWatch = new MutationObserver(() => {
    if (section.isConnected) { docSeen = true; return; }
    if (!docSeen) return;
    docWatch.disconnect();
    resetCheer();
  });
  docWatch.observe(document.body, { childList: true, subtree: true });

  let painters = [];
  let qInfo = new Map();

  const histIcons = (q, pTries) => {
    const box = el('span.dq-hist');
    for (const t of pTries) {
      const a = t.byQ.get(q.id);
      const v = a?.correct === true ? 'o' : a?.correct === false ? 'x' : '-';
      box.append(el(`i.dq-h.${v === 'o' ? 'ok' : v === 'x' ? 'ng' : 'na'}`, { title: `${t.n}차 ${v === 'o' ? '맞음' : v === 'x' ? '틀림' : '채점 안 함'}`, text: `${t.n}${v === 'o' ? '○' : v === 'x' ? '✕' : '·'}` }));
    }
    return box;
  };

  /* ── 현재 부(part)의 문제지 생성 ── */
  const renderPart = () => {
    const part = partNow();
    const ink = { pending: [], add(b, id) { this.pending.push([b, id]); } };
    const cols = el('div.cols');
    const essays = el('div.dq-essays');
    painters = [];
    qInfo = new Map();
    let lastSection = null;

    /* 같은 지문을 보는 선택형 문제가 이어지면 묶음 앞에 지문을 한 번만 펼쳐 둔다 */
    const passageRuns = new Map();
    const inRun = new Set();
    {
      const keyOf = (q) => (q.type === 'choice' && q.passageRef ? JSON.stringify(q.passageRef) : null);
      let run = [];
      const flush = () => {
        if (run.length >= 2) {
          passageRuns.set(run[0].q.id, { from: run[0].n, to: run[run.length - 1].n });
          run.forEach((r) => inRun.add(r.q.id));
        }
        run = [];
      };
      for (const q of part.qs) {
        if (q.type !== 'choice') continue;
        const n = qMeta.get(q.id).no;
        const k = keyOf(q);
        if (k && run.length && keyOf(run[0].q) === k && (run[0].q.section || '') === (q.section || '')) run.push({ q, n });
        else { flush(); if (k) run.push({ q, n }); }
      }
      flush();
    }

    for (const q of part.qs) {
      const target = q.type === 'choice' ? cols : essays;
      if (q.type === 'choice' && q.section && q.section !== lastSection) {
        lastSection = q.section;
        cols.append(el('h3.p-group', { text: q.section }));
      }
      const runInfo = passageRuns.get(q.id);
      if (runInfo) {
        cols.append(el('div.p-passage-lead', {},
          el('p.p-lead', { text: `[${runInfo.from}~${runInfo.to}] 다음 글을 읽고, 물음에 답하시오.` }),
          passageBlock(q, true) || ''
        ));
      }
      const meta = qMeta.get(q.id);
      const grade = el('span.dq-grade', { 'aria-live': 'polite' });
      const hist = el('div.dq-hist-row');
      const block = el(`article.p-q${q.type === 'essay' ? '.essay' : ''}`, {},
        el('div.p-stem', {}, el('b.p-no', {}, grade, meta.stemLabel), md(q.stem), q.level && q.level !== '서술형' ? el('span.p-points', { text: `[${q.level}]` }) : null, importantCheckbox(q.id, { subject: code, compact: true })),
        hist,
        inRun.has(q.id) ? '' : (passageBlock(q, true) || '')
      );
      qInfo.set(q.id, { label: meta.label, block });
      const feedback = el('div.dq-exp');

      if (q.type === 'choice') {
        const items = q.choices.map((c, i) => el('li', {},
          el('button.p-pick', { type: 'button', 'aria-label': `${i + 1}번 고르기`, onclick: () => {
            if (current()) return;
            const nextVal = draft.picks[q.id] === i + 1 ? undefined : i + 1;
            draft.picks[q.id] = nextVal;
            persist();
            paintAll();
            const ch = ensureCheer(part);
            if (ch) {
              const qi = part.qs.indexOf(q);
              let skippedBefore = 0;
              for (let k = 0; k < qi; k++) if (!isAnsweredInPart(part.qs[k])) skippedBefore += 1;
              ch.onAnswer({
                qId: q.id,
                qType: 'choice',
                answered: nextVal != null,
                answeredCount: part.qs.filter(isAnsweredInPart).length,
                skippedBefore,
              });
            }
          } }, el('span.p-mark', { text: CIRCLED[i] }), md(c))
        ));
        const exBtn = explainButton(q, { label: meta.label });
        block.append(el('ol.p-choices.p-choose', {}, items), exBtn, feedback);
        painters.push(() => {
          const pTries = triesFor(partNow());
          const t = blank ? null : current();
          exBtn.hidden = !t;
          const a = t?.byQ.get(q.id);
          const pick = blank ? undefined : t ? a?.picked?.[0] : draft.picks[q.id];
          const graded = !!t;
          items.forEach((li, i) => {
            const n = i + 1;
            li.classList.toggle('on', n === pick);
            li.classList.toggle('answer', graded && n === q.answer);
            li.classList.toggle('miss', graded && n === pick && pick !== q.answer);
            li.firstChild.disabled = graded;
            li.querySelector('.p-mark').textContent = n === pick ? String(n) : CIRCLED[i];
          });
          const right = graded && pick === q.answer;
          block.classList.toggle('is-right', right);
          block.classList.toggle('is-wrong', graded && !right);
          setGrade(grade, graded ? (right ? 'o' : 'x') : null);
          feedback.replaceChildren();
          if (graded) {
            feedback.append(
              el('b.dq-verdict', { text: right ? '정답' : pick ? `오답 · 정답 ${CIRCLED[q.answer - 1]}` : `안 풂 · 정답 ${CIRCLED[q.answer - 1]}` }),
              md(q.explanation),
              choiceNotes(q, pick)
            );
          }
          hist.replaceChildren(pTries.length && !blank ? histIcons(q, pTries) : '');
        });
      } else {
        const input = el('textarea.p-write', { rows: 4, placeholder: '여기에 답을 써 보세요.' });
        input.value = draft.texts[q.id] || '';
        input.addEventListener('input', () => {
          const had = (draft.texts[q.id] || '').trim().length > 0;
          draft.texts[q.id] = input.value;
          persist();
          const has = input.value.trim().length > 0;
          const ch = ensureCheer(part);
          if (!ch) return;
          if (had && has) ch.touchActivity('essay');
          else {
            const qi = part.qs.indexOf(q);
            let skippedBefore = 0;
            for (let k = 0; k < qi; k++) if (!isAnsweredInPart(part.qs[k])) skippedBefore += 1;
            ch.onAnswer({
              qId: q.id,
              qType: 'essay',
              answered: has,
              answeredCount: part.qs.filter(isAnsweredInPart).length,
              skippedBefore,
            });
          }
        });
        const exBtn = explainButton(q, { label: meta.label });
        block.append(input, exBtn, feedback);
        painters.push(() => {
          const pTries = triesFor(partNow());
          const t = blank ? null : current();
          exBtn.hidden = !t;
          const a = t?.byQ.get(q.id);
          input.readOnly = !!t;
          if (blank) input.value = '';
          else if (t && a?.text != null) input.value = a.text;
          else if (!t) input.value = draft.texts[q.id] || '';
          const v = a?.correct === true ? 'o' : a?.correct === false ? 'x' : null;
          block.classList.toggle('is-right', v === 'o');
          block.classList.toggle('is-wrong', v === 'x');
          setGrade(grade, v);
          feedback.replaceChildren();
          if (t) {
            const mark = (val, text) => el(`button.dq-btn${v === val ? '.on' : ''}`, { type: 'button', text, onclick: async () => {
              await saveRecords([{ type: 'attempt', id: newId('dqa'), session: t.session, mode: 'assess', q: q.id, qtype: 'essay', subject: code, picked: [], correct: val === 'o', points: 1, earned: val === 'o' ? 1 : 0, text: input.value }]);
              await reload();
            } });
            feedback.append(
              el('b.dq-verdict', { text: '모범 답안' }),
              md(q.model),
              q.keywords?.length ? el('p.dq-keys', { text: `꼭 들어갈 말: ${q.keywords.join(' · ')}` }) : null,
              el('p.dq-keys', { text: v ? '' : '모범 답안과 비교해 스스로 채점하세요.' }),
              el('div.dq-marks', {}, mark('o', '○ 맞게 썼어요'), mark('x', '／ 빠뜨렸어요'))
            );
          }
          hist.replaceChildren(pTries.length && !blank ? histIcons(q, pTries) : '');
        });
      }
      target.append(block);
      ink.add(block, q.id);
    }

    pages = a4Pages(head, [...cols.children, ...(part.essayCount ? [el('h3.p-group.dq-essay-title', { text: '서술형' })] : []), ...essays.children], 'sheet.exam-paper.dq-paper');
    pagesHost.replaceChildren(pages.node);
    const pen = inkTools(pagesHost, `doc.${code}.${file}`);
    for (const [b, id] of ink.pending) pen.add(b, id);
  };

  /* ── 부 전환 ── */
  const selectPart = (idx, { scroll = false } = {}) => {
    if (idx < 0 || idx >= parts.length) return;
    resetCheer();
    activePart = idx;
    draft.activePart = idx;
    persist();
    viewingSession = resolveViewing(partNow());
    renderPart();
    paintAll();
    if (scroll) section.querySelector('.dq-paper')?.scrollIntoView({ behavior: 'smooth' });
  };

  /* ── 부 선택 바 그리기 ── */
  const paintPartBars = () => {
    const fill = (bar) => {
      bar.replaceChildren();
      if (parts.length <= 1) { bar.hidden = true; return; }
      bar.hidden = false;
      bar.append(
        el('span.dq-parts-label', { text: `총 ${qs.length}문항 · ${PART_SIZE}문제씩` }),
        ...parts.map((p) => {
          const pTries = triesFor(p);
          const last = pTries.at(-1);
          const score = last ? scoreOf(p.qs, last.byQ) : null;
          return el(`button.dq-part${p.index === activePart ? '.on' : ''}${score ? '.done' : ''}`, {
            type: 'button',
            onclick: () => selectPart(p.index, { scroll: true }),
          },
            el('b', { text: `${p.index + 1}부` }),
            ` (${p.rangeLabel})`,
            score ? el('small', { text: ` ${score.pct}점` }) : null
          );
        })
      );
    };
    fill(topPartBar);
    fill(footPartBar);
  };

  /* ── 위쪽·아래쪽 기록 · 버튼 ── */
  const setStatusText = (msg) => {
    status.textContent = msg;
    footStatus.textContent = msg;
  };
  const paintHead = () => {
    const part = partNow();
    const pTries = triesFor(part);
    const t = current();
    titleSpan.textContent = ` ${quiz.title || '마무리 평가'}${parts.length > 1 ? ` · ${part.index + 1}부` : ''}`;
    const countText = [
      part.choiceQs.length ? `선택형 ${part.choiceQs.length}문항` : '',
      part.essayCount ? `서술형 ${part.essayCount}문항` : '',
    ].filter(Boolean).join(' · ');
    noteEl.textContent = `${parts.length > 1 ? `전체 ${qs.length}문항 중 ${part.index + 1}/${parts.length}부 (${countText})` : countText} · 문제를 모두 푼 뒤 「제출」을 누르면 바로 채점됩니다.`;
    paintPartBars();

    historyBox.replaceChildren();
    if (blank) { scoreField.textContent = ''; return; }
    if (pTries.length) {
      historyBox.append(
        el('span.dq-history-label', { text: parts.length > 1 ? `${part.index + 1}부 기록` : '기록' }),
        ...pTries.map((x) => {
          const s = scoreOf(part.qs, x.byQ);
          const wrong = part.qs.filter((q) => x.byQ.get(q.id)?.correct === false).length;
          const attrs = t
            ? { type: 'button', title: `${x.n}차 결과 보기 · 틀린 문제 ${wrong}개`, onclick: () => { viewingSession = x.session; paintAll(); } }
            : { title: `틀린 문제 ${wrong}개` };
          return el(`${t ? 'button' : 'span'}.dq-try${x === t ? '.on' : ''}`, attrs,
            el('b', { text: `${x.n}차` }), ` ${s.right}/${s.total} · ${s.pct}점`, el('small', { text: ` ${shortDate(x.at)} · 틀림 ${wrong}` }));
        })
      );
    }
    const hasNextPart = activePart + 1 < parts.length;
    if (t) {
      const s = scoreOf(part.qs, t.byQ);
      scoreField.textContent = `${s.pct}점`;
      setStatusText(`${parts.length > 1 ? `${part.index + 1}부 ` : ''}${t.n}차 채점 결과 · 맞힘 ${s.right} / ${s.total}${part.essayCount ? ' (서술형은 스스로 채점)' : ''}`);
      submitBtn.style.display = 'none';
      footSubmitBtn.style.display = 'none';
      nextBtn.style.display = '';
      footNextBtn.style.display = '';
      const nextLabel = hasDraftFor(part) ? `${pTries.length + 1}차 재시험 이어서` : `${pTries.length + 1}차 재시험`;
      nextBtn.textContent = nextLabel;
      footNextBtn.textContent = nextLabel;
      nextPartBtn.style.display = hasNextPart ? '' : 'none';
      footNextPartBtn.style.display = hasNextPart ? '' : 'none';
      if (hasNextPart) {
        const npLabel = `${activePart + 2}부 풀기 →`;
        nextPartBtn.textContent = npLabel;
        footNextPartBtn.textContent = npLabel;
      }
    } else {
      const done = part.choiceQs.filter((q) => draft.picks[q.id]).length;
      scoreField.textContent = '제출 후';
      setStatusText(`${parts.length > 1 ? `${part.index + 1}부 ` : ''}${pTries.length + 1}차 · ${done} / ${part.choiceQs.length}문제 고름`);
      submitBtn.style.display = '';
      footSubmitBtn.style.display = '';
      nextBtn.style.display = 'none';
      footNextBtn.style.display = 'none';
      nextPartBtn.style.display = 'none';
      footNextPartBtn.style.display = 'none';
    }
  };
  const paintAll = () => {
    for (const p of painters) p();
    paintHead();
  };

  const reload = async () => {
    ({ ok, tries: allTries } = await loadTries(code, round, ids));
    paintAll();
  };

  const onSubmit = async () => {
    const part = partNow();
    const blanks = part.qs.filter((q) => (q.type === 'choice' ? !draft.picks[q.id] : !(draft.texts[q.id] || '').trim()));
    if (blanks.length) {
      showBlankAlert(blanks.map((q) => {
        const info = qInfo.get(q.id);
        return {
          label: info?.label || '어떤',
          go: () => {
            const b = info?.block;
            if (!b) return;
            b.scrollIntoView({ behavior: 'smooth', block: 'start' });
            b.classList.add('blank-flash');
            setTimeout(() => b.classList.remove('blank-flash'), 2500);
            ensureCheer(part)?.onBlankReturn();
          },
        };
      }));
      return;
    }
    resetCheer();
    submitBtn.disabled = true;
    footSubmitBtn.disabled = true;
    submitBtn.textContent = '저장 중…';
    footSubmitBtn.textContent = '저장 중…';
    const session = newId('dqs');
    const records = [{ type: 'session', session, mode: 'assess', subject: code, round, count: part.qs.length }];
    for (const q of part.qs) {
      if (q.type === 'choice') {
        const pick = draft.picks[q.id];
        const correct = pick === q.answer;
        records.push({ type: 'attempt', id: newId('dqa'), session, mode: 'assess', q: q.id, qtype: 'choice', subject: code, picked: pick ? [pick] : [], correct, points: 1, earned: correct ? 1 : 0 });
      } else {
        records.push({ type: 'attempt', id: newId('dqa'), session, mode: 'assess', q: q.id, qtype: 'essay', subject: code, picked: [], correct: null, points: 1, earned: 0, text: (draft.texts[q.id] || '').slice(0, 4000) });
      }
    }
    const res = await saveRecords(records);
    // 이 부의 임시 답안만 비우고 다른 부의 답안은 그대로 둔다
    for (const q of part.qs) {
      delete draft.picks[q.id];
      delete draft.texts[q.id];
    }
    draft.submittedByPart[part.index] = session;
    draft.retakingByPart[part.index] = false;
    viewingSession = session;
    persist();
    await reload();
    submitBtn.disabled = false;
    footSubmitBtn.disabled = false;
    submitBtn.textContent = '제출';
    footSubmitBtn.textContent = '제출';
    if (!res.ok) setStatusText(`${status.textContent} · ${res.message}`);
    section.querySelector('.dq-paper')?.scrollIntoView({ behavior: 'smooth' });
  };
  submitBtn.addEventListener('click', onSubmit);
  footSubmitBtn.addEventListener('click', onSubmit);

  const onNext = () => {
    const part = partNow();
    const resuming = hasDraftFor(part);
    if (!resuming) {
      for (const q of part.qs) {
        delete draft.picks[q.id];
        delete draft.texts[q.id];
      }
      for (const t of section.querySelectorAll('.p-q.essay textarea')) t.value = '';
    }
    draft.submittedByPart[part.index] = null;
    draft.retakingByPart[part.index] = true;
    viewingSession = null;
    persist();
    paintAll();
    section.querySelector('.dq-paper')?.scrollIntoView({ behavior: 'smooth' });
  };
  nextBtn.addEventListener('click', onNext);
  footNextBtn.addEventListener('click', onNext);

  const onNextPart = () => selectPart(activePart + 1, { scroll: true });
  nextPartBtn.addEventListener('click', onNextPart);
  footNextPartBtn.addEventListener('click', onNextPart);

  renderPart();
  paintAll();
  return { section, heading };
}
