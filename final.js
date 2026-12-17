/*
 * 시험 준비 웹앱 — 최종 모의고사 (#/final)
 *
 *   #/final                            최종 모의고사 홈 (과목별 카드 · 온라인 응시 · 문제지/해답지 PDF)
 *   #/final/<id>                       응시 시작 / 시험지 풀이 (A4 2단 + 타이머 + OMR)
 *   #/final/<id>/result/<sessionId>    결과 · 채점 · 상세 해설
 *   #/final/<id>/print/<paper|answers|omr>  인쇄 · PDF 저장 미리보기
 *
 * 기록: Firestore 규칙을 유지하려고 mode 'assess' 에 round = 81…(수준평가 1·2, 단원평가 11~, 마무리 40+, 문제은행 90과 겹치지 않음)으로 저장한다.
 */

import { el, newId, CIRCLED, a4Pages, versioned } from './dom.js?v=20261217-1545';
import { loadRecords, getCurrentLearner, getSavedLearners } from './store.js?v=20261217-1545';
import { mergeRecords, recordLearner, listLearners, summarize } from './grade.mjs?v=20261217-1545';
import { runExam, renderResult, readExamState } from './solve.js?v=20261217-1545';
import { questionFlow, answerBlocks, imagesSettled } from './print.js?v=20261217-1545';

const ROUND_MIN = 80;
const ROUND_MAX = 89;
const PRINT_KINDS = { paper: '문제지', answers: '정답 및 해설', omr: '답안 표시판' };

const finalKey = (id) => `examprep.final.${getCurrentLearner()}.${id}`;

let indexPromise = null;
function loadFinalIndex(ctx) {
  if (!indexPromise) {
    indexPromise = ctx.getJson('data/final/index.json').then(
      (d) => d.exams || [],
      () => {
        indexPromise = null;
        return [];
      }
    );
  }
  return indexPromise;
}

const paperCache = new Map();
function loadFinalPaper(ctx, meta) {
  if (!paperCache.has(meta.id)) {
    paperCache.set(meta.id, ctx.getJson(meta.file).then(
      (d) => ({
        ...d,
        groupsMap: new Map((d.groups || []).map((g) => [g.id, g])),
      }),
      (err) => {
        paperCache.delete(meta.id);
        throw err;
      }
    ));
  }
  return paperCache.get(meta.id);
}

/** 이름 → meta.id → [{ score, session, at }] (오래된 순) */
async function loadFinalScores(ctx, list) {
  const loaded = await loadRecords({ fast: true });
  const merged = mergeRecords(loaded.records);
  const byRound = new Map();
  await Promise.all(list.map(async (meta) => {
    const paper = await loadFinalPaper(ctx, meta).catch(() => null);
    if (paper) byRound.set(`${meta.code}/${meta.round}`, { meta, paper });
  }));
  const scores = new Map();
  const sessions = [...merged.sessions.values()]
    .filter((x) => x.mode === 'assess' && x.round >= ROUND_MIN && x.round <= ROUND_MAX)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const sess of sessions) {
    const hit = byRound.get(`${sess.subject}/${sess.round}`);
    if (!hit) continue;
    const name = recordLearner(sess);
    if (!scores.has(name)) scores.set(name, new Map());
    const arr = scores.get(name).get(hit.meta.id) || [];
    const sum = summarize(hit.paper.questions, merged.attempts.filter((a) => a.session === sess.session));
    arr.push({ score: sum.earned, session: sess.session, at: sess.at });
    scores.get(name).set(hit.meta.id, arr);
  }
  const names = listLearners(loaded.records, [...getSavedLearners(), getCurrentLearner()]);
  for (const n of scores.keys()) if (!names.includes(n)) names.push(n);
  return { ok: loaded.ok, scores, names };
}

const statsOf = (arr) => (arr && arr.length
  ? { first: arr[0].score, best: Math.max(...arr.map((x) => x.score)), last: arr.at(-1), tries: arr.length }
  : null);

const subjectOf = (exam, meta) =>
  exam.subjects.find((s) => s.code === meta.code) || { code: meta.code, subject: meta.subject };

/* ── 홈 (#/final) ─────────────────────────────────────────── */

async function renderFinalHome(ctx, exam, query) {
  document.title = `최종 모의고사 — ${exam.title}`;
  ctx.setNav('final');
  const list = await loadFinalIndex(ctx);
  const data = await loadFinalScores(ctx, list);
  const me = getCurrentLearner();
  const mine = data.scores.get(me) || new Map();
  const others = data.names.filter((n) => n !== me);

  const subjectOrder = [];
  for (const meta of list) {
    if (!subjectOrder.some((x) => x.code === meta.code)) {
      subjectOrder.push({ code: meta.code, subject: meta.subject });
    }
  }
  const sel = subjectOrder.some((s) => s.code === query?.get('s')) ? query.get('s') : 'all';
  const shown = list.filter((m) => sel === 'all' || m.code === sel);
  const go = (code) => (location.hash = code === 'all' ? '#/final' : `#/final?s=${code}`);

  const buildCard = (meta) => {
    const st = statsOf(mine.get(meta.id));
    const saved = readExamState(meta.code, finalKey(meta.id));
    const rivals = others
      .map((n) => ({ n, st: statsOf(data.scores.get(n)?.get(meta.id)) }))
      .filter((x) => x.st);

    return el(`article.card.final-card${st ? '.done' : ''}`, {},
      el('div.assess-top', {},
        el('div.final-title-wrap', {},
          el(`span.final-sub-badge.sub-${meta.code}`, { text: meta.subject }),
          el('h2', { text: meta.title })
        ),
        st ? el('span.badge.graduated', { text: `${st.tries}번 응시` }) : el('span.badge.assess', { text: `실전 ${meta.questionCount}문항` })
      ),
      el('p.meta', {
        text: meta.essayCount
          ? `선택형 ${meta.choiceCount ?? (meta.questionCount - meta.essayCount)}문항 · 서술형 ${meta.essayCount}문항 · ${meta.totalPoints}점 · ${meta.minutes}분`
          : `${meta.questionCount}문항 · 5지선다 객관식 · ${meta.totalPoints}점 · ${meta.minutes}분`,
      }),
      meta.scope ? el('p.final-scope', {}, el('strong', { text: '시험 범위 ' }), meta.scope) : null,
      meta.breakdown?.length
        ? el('div.final-breakdown', {}, meta.breakdown.map((b) =>
            el('span.final-unit-chip', { text: `${b.unit.replace(/\?$/, '')} (${b.range})` })
          ))
        : null,
      st
        ? el('div.assess-score', {},
            el('b', { text: String(st.best) }),
            el('small', { text: ' 최고점' }),
            el('span.unit-sub', { text: st.tries > 1 ? ` 처음 ${st.first} · 최근 ${st.last.score}` : '' })
          )
        : el('p.meta', { text: saved ? '풀던 시험이 저장되어 있습니다.' : '아직 응시하지 않았습니다.' }),
      rivals.length ? el('p.unit-rivals', { text: `다른 참여자 최고점: ${rivals.map((x) => `${x.n} ${x.st.best}점`).join(' · ')}` }) : null,
      el('div.final-actions-group', {},
        el('div.hero-actions.left', {},
          el(`a.pill${st && !saved ? '.ghost' : ''}`, {
            href: `#/final/${meta.id}`,
            text: saved ? '이어서 풀기' : st ? `${st.tries + 1}차 재시험 풀기` : '온라인으로 풀기',
          }),
          st ? el('a.pill.ghost', { href: `#/final/${meta.id}/result/${st.last.session}`, text: '최근 결과 보기' }) : null
        ),
        el('div.final-pdf-row', {},
          el('a.chip', { href: `#/final/${meta.id}/print/paper`, text: '🖨️ 문제지 인쇄 · PDF' }),
          el('a.chip', { href: `#/final/${meta.id}/print/answers`, text: '📄 해답지 보기 · 인쇄' }),
          el('a.chip', { href: `#/final/${meta.id}/print/omr`, text: '📝 OMR 답안지' }),
          meta.paperPdf ? el('a.chip.final-dl', { href: versioned(meta.paperPdf), download: `${meta.title.replace(/\s+/g, '_')}_문제지.pdf`, target: '_blank', rel: 'noopener', text: '⬇ 문제지 PDF' }) : null,
          meta.answersPdf ? el('a.chip.final-dl', { href: versioned(meta.answersPdf), download: `${meta.title.replace(/\s+/g, '_')}_해답지.pdf`, target: '_blank', rel: 'noopener', text: '⬇ 해답지 PDF' }) : null
        )
      )
    );
  };

  const filterBar = subjectOrder.length > 1
    ? el('div.filter-bar', {},
        el('div.chips', {},
          el('button.chip.pick', { type: 'button', 'aria-pressed': String(sel === 'all'), text: `전체 (${list.length})`, onclick: () => go('all') }),
          subjectOrder.map((s) => {
            const cnt = list.filter((m) => m.code === s.code).length;
            return el('button.chip.pick', { type: 'button', 'aria-pressed': String(sel === s.code), text: `${s.subject} (${cnt})`, onclick: () => go(s.code) });
          })
        )
      )
    : null;

  const sections = subjectOrder
    .filter((s) => sel === 'all' || sel === s.code)
    .map((s) => {
      const items = shown.filter((m) => m.code === s.code);
      return el('section.section', {},
        subjectOrder.length > 1
          ? el('div.section-head', {}, el('h2', { text: s.subject }), el('p', { text: `최종 모의고사 ${items.length}회` }))
          : null,
        el('div.final-list', {}, items.map(buildCard))
      );
    });

  ctx.show(
    el('section.hero', {},
      el('p.eyebrow', { text: `${me} · 최종 모의고사` }),
      el('h1', { text: '최종 모의고사' }),
      el('p.sub', { text: '실제 기출 유형과 시험 범위에 맞춰 만든 최종 점검 모의고사입니다. 온라인에서 바로 풀어 자동 채점할 수 있고, 문제지와 해답지를 A4 PDF로 인쇄하거나 내려받을 수도 있습니다.' }),
      !data.ok ? el('p.save-warn', { text: '서버에서 기록을 읽지 못했습니다. 이 브라우저에 보관된 기록만 보입니다.' }) : null
    ),
    el('div.wrap', {},
      filterBar,
      list.length
        ? sections
        : el('div.empty', {}, el('h2', { text: '준비된 최종 모의고사가 없습니다.' }))
    )
  );
}

/* ── 응시 (#/final/<id>) ─────────────────────────────────────────── */

async function renderFinalStart(ctx, exam, meta) {
  const subject = subjectOf(exam, meta);
  const paper = await loadFinalPaper(ctx, meta);
  document.title = `${meta.title} — ${exam.title}`;
  ctx.setNav('final');

  const data = await loadFinalScores(ctx, [meta]);
  const st = statsOf((data.scores.get(getCurrentLearner()) || new Map()).get(meta.id));
  const key = finalKey(meta.id);
  const saved = readExamState(meta.code, key);
  const limit = (meta.minutes || 45) * 60;

  const choiceQs = paper.questions.filter((q) => q.type !== 'essay');
  const essayQs = paper.questions.filter((q) => q.type === 'essay');
  const sumPts = (arr) => Math.round(arr.reduce((s, q) => s + (q.points || 0), 0) * 10) / 10;
  const compNote = essayQs.length
    ? `선택형 ${choiceQs.length}문항(${sumPts(choiceQs)}점) · 서술형 ${essayQs.length}문항(${sumPts(essayQs)}점)`
    : `선택형 ${paper.questions.length}문항 (5지선다)`;

  const suffix = meta.title.replace(new RegExp(`^${meta.subject}\\s*`), '').trim() || '최종 모의고사';
  const begin = (state) => runExam(ctx, subject, paper.questions, paper.groupsMap, limit, state, {
    mode: 'assess',
    key,
    round: meta.round,
    title: meta.title,
    inkScope: `final.${meta.id}`,
    paper: {
      kicker: `${exam.title} · 최종 모의고사`,
      kind: suffix,
      note: `${compNote} · 총 ${meta.totalPoints}점 · ${meta.minutes}분 · 답 번호를 누르면 표시되고, 한 번 더 누르면 지워집니다.`,
    },
    resultHref: (sid) => `#/final/${meta.id}/result/${sid}`,
  });

  ctx.show(
    el('section.hero', {},
      el('a.back', { href: '#/final', text: '최종 모의고사' }),
      el('p.eyebrow', { text: `${getCurrentLearner()} · ${meta.subject}` }),
      el('h1', { text: meta.title }),
      el('p.sub', { text: `${essayQs.length ? compNote : `선택형 ${paper.questions.length}문항 (5지선다 객관식)`} · 총 ${meta.totalPoints}점 · ${meta.minutes}분` }),
      meta.scope ? el('p.scope', { text: `출제 범위: ${meta.scope}` }) : null,
      el('p.scope', {
        text: st
          ? `지금까지 ${st.tries}번 응시 · 최고 ${st.best}점. 다시 풀면 새 기록으로 저장됩니다.`
          : `시작을 누르면 ${meta.minutes || 45}분 타이머가 흐릅니다. ${paper.questions.length}문제를 모두 풀고 제출하면 바로 채점과 상세 해답지를 보여 줍니다.`,
      }),
      el('div.hero-actions', {},
        saved ? el('button.pill', { type: 'button', text: '풀던 시험 이어서', onclick: () => begin(saved) }) : null,
        el(`button.pill${saved ? '.ghost' : ''}`, {
          type: 'button',
          text: saved ? '처음부터 새로' : st ? `${st.tries + 1}차 재시험 시작` : '시험 시작',
          onclick: () => begin({ session: newId('fm'), startedAt: Date.now(), answers: {} }),
        }),
        el('a.pill.ghost', { href: `#/final/${meta.id}/print/paper`, text: '문제지 인쇄 · PDF' }),
        el('a.pill.ghost', { href: `#/final/${meta.id}/print/answers`, text: '해답지 보기 · PDF' })
      )
    )
  );
}

/* ── 결과 (#/final/<id>/result/<sessionId>) ─────────────────────────────────────────── */

async function renderFinalResult(ctx, exam, meta, sessionId) {
  const subject = subjectOf(exam, meta);
  const paper = await loadFinalPaper(ctx, meta);
  const data = await loadFinalScores(ctx, [meta]);
  const me = getCurrentLearner();
  const st = statsOf((data.scores.get(me) || new Map()).get(meta.id));
  const nextTry = (st?.tries || 1) + 1;

  return renderResult(ctx, subject, sessionId, {
    paper: { questions: paper.questions, groups: paper.groupsMap },
    title: meta.title,
    backHref: '#/final',
    backText: '최종 모의고사',
    extra: (sum) => {
      const lines = [];
      if (st && st.tries > 1) lines.push(`${meta.title} ${st.tries}번째 기록 · 처음 ${st.first}점 · 최고 ${st.best}점 · 이번 ${sum.earned}점`);
      const others = data.names
        .filter((n) => n !== me)
        .map((n) => ({ n, st: statsOf(data.scores.get(n)?.get(meta.id)) }))
        .filter((x) => x.st);
      if (others.length) lines.push(`다른 참여자 최고점: ${others.map((x) => `${x.n} ${x.st.best}점`).join(' · ')}`);
      return lines.length ? el('div.assess-note', {}, lines.map((t) => el('p', { text: t }))) : null;
    },
    actions: () => [
      el('a.pill', { href: `#/final/${meta.id}`, text: `${nextTry}차 재시험 풀기` }),
      el('a.pill.ghost', { href: `#/final/${meta.id}/print/answers`, text: '해답지 인쇄 · PDF' }),
      el('a.pill.ghost', { href: `#/final/${meta.id}/print/paper`, text: '문제지 인쇄 · PDF' }),
      el('a.pill.ghost', { href: '#/final', text: '최종 모의고사 목록' }),
    ],
  });
}

/* ── 인쇄 · PDF (#/final/<id>/print/<paper|answers|omr>) ─────────────────────────────────────────── */

function finalSheetHead(exam, meta, kindLabel, note) {
  const suffix = meta.title.replace(new RegExp(`^${meta.subject}\\s*`), '').trim() || '최종 모의고사';
  return el('header.sheet-head', {},
    el('div.sheet-title', {},
      el('small', { text: `${exam.title} · 최종 모의고사` }),
      el('h1', {}, meta.subject, el('span', { text: ` ${suffix} ${kindLabel}` }))
    ),
    note ? el('p.sheet-note', { text: note }) : null,
    el('div.sheet-fields', {}, ['학년 · 반 · 번호', '이름', '날짜', '점수'].map((label) => el('div', {}, el('span', { text: label }), el('i'))))
  );
}

async function renderFinalPrint(ctx, exam, meta, kind, query) {
  if (!PRINT_KINDS[kind]) return ctx.renderMissing('그런 인쇄물은 없습니다.');
  const paper = await loadFinalPaper(ctx, meta);
  document.title = `${meta.title} ${PRINT_KINDS[kind]} — ${exam.title}`;
  ctx.setNav('final');

  const mono = query.get('mono') === '1';
  const choiceQs = paper.questions.filter((q) => q.type !== 'essay');
  const essayQs = paper.questions.filter((q) => q.type === 'essay');
  const sumPts = (arr) => Math.round(arr.reduce((s, q) => s + (q.points || 0), 0) * 10) / 10;
  const compNote = essayQs.length
    ? `선택형 ${choiceQs.length}문항(${sumPts(choiceQs)}점) · 서술형 ${essayQs.length}문항(${sumPts(essayQs)}점)`
    : `선택형 ${paper.questions.length}문항 (5지선다)`;
  const pts = (n) => `${Math.round(n * 10) / 10}점`;

  let sheet;
  if (kind === 'paper') {
    const note = `${compNote} · 총 ${meta.totalPoints}점 · ${meta.minutes}분 · 범위: ${meta.scope}`;
    const pages = a4Pages(
      finalSheetHead(exam, meta, '문제지', note),
      questionFlow(paper.questions, paper.groupsMap),
      mono ? 'sheet.mono' : 'sheet'
    );
    pages.node.layout = pages.layout;
    sheet = pages.node;
  } else if (kind === 'answers') {
    const blocks = answerBlocks(paper.questions);
    const quick = blocks[0];
    if (quick && quick.classList.contains('quick')) {
      if (choiceQs.length === 20) quick.classList.add('cols-10');
      else if (choiceQs.length === 24) quick.classList.add('cols-12');
      else if (choiceQs.length === 13 || choiceQs.length === 25) quick.classList.add('cols-13');
    }
    sheet = el('div.sheet', {},
      finalSheetHead(exam, meta, '정답 및 해설', `${compNote} · 총 ${meta.totalPoints}점 · 범위: ${meta.scope}`),
      blocks
    );
  } else {
    const omrNote = essayQs.length
      ? `선택형(1~${choiceQs.length}번)은 고른 번호를 까맣게 칠하고, 서술형(${essayQs.length}문항)은 아래 칸에 적으세요.`
      : `고른 번호를 까맣게 칠하세요. (1~${choiceQs.length}번, 5지선다)`;
    sheet = el('div.sheet', {},
      finalSheetHead(exam, meta, '답안 표시판', omrNote),
      el('div.omr-grid', {},
        choiceQs.map((q) =>
          el('div.omr-row', {}, el('b', { text: String(q.no) }), Array.from({ length: 5 }, (_, i) => el('i', { text: CIRCLED[i] })))
        )
      ),
      essayQs.map((q) =>
        el('div.omr-essay', {}, el('b', { text: `서술형 ${q.no}  [${pts(q.points)}]` }), el('div.p-lines', {}, Array.from({ length: 6 }, () => el('i'))))
      )
    );
  }

  sheet.classList.toggle('mono', mono);

  const link = (changes) => {
    const next = new URLSearchParams(query);
    for (const [k, v] of Object.entries(changes)) {
      if (v == null) next.delete(k);
      else next.set(k, v);
    }
    const qs = next.toString();
    return `#/final/${meta.id}/print/${kind}${qs ? `?${qs}` : ''}`;
  };

  const pdfHref = kind === 'paper' ? meta.paperPdf : kind === 'answers' ? meta.answersPdf : null;
  const pdfName = kind === 'paper' ? `${meta.title.replace(/\s+/g, '_')}_문제지.pdf` : `${meta.title.replace(/\s+/g, '_')}_해답지.pdf`;
  const button = el('button.pill', { type: 'button', text: '준비 중…', disabled: true, onclick: () => window.print() });

  const bar = el('div.reader-bar.print-bar', {},
    el('div.wrap', {},
      el('a.back', { href: '#/final', text: '최종 모의고사' }),
      el('div.title', { text: `${meta.title} ${PRINT_KINDS[kind]}` }),
      el('div.print-kinds', {}, Object.entries(PRINT_KINDS).map(([k, label]) =>
        el('a', { href: `#/final/${meta.id}/print/${k}`, text: label, 'aria-current': k === kind ? 'page' : null })
      )),
      pdfHref ? el('a.pill.ghost.small', { href: versioned(pdfHref), download: pdfName, target: '_blank', rel: 'noopener', text: 'PDF 파일 받기' }) : null,
      button
    ),
    el('div.wrap.print-options', {},
      el('a.print-toggle', { href: link({ mono: mono ? null : '1' }), 'aria-pressed': String(mono), text: '흑백으로' }),
      el('a.print-toggle', { href: `#/final/${meta.id}`, text: '온라인 응시 화면으로' }),
      el('span.hint', { text: '「인쇄 / PDF 저장」을 눌러 종이로 인쇄하거나 PDF로 저장하세요.' })
    )
  );

  ctx.show(bar, el('div.print-stage', {}, sheet));
  sheet.layout?.();
  sheet.querySelectorAll('img').forEach((img) => {
    img.loading = 'eager';
    img.removeAttribute('role');
    img.removeAttribute('tabindex');
  });
  await imagesSettled(sheet);
  sheet.layout?.();
  button.disabled = false;
  button.textContent = '인쇄 / PDF 저장';
  document.documentElement.dataset.printReady = '1';
  ctx.onLeave(() => delete document.documentElement.dataset.printReady);
}

/* ── 라우터 진입점 ─────────────────────────────────────────── */

export function renderFinalRoute(ctx, exam, parts, query) {
  if (parts[0] !== 'final') return null;
  if (parts.length === 1) return renderFinalHome(ctx, exam, query);
  return (async () => {
    const list = await loadFinalIndex(ctx);
    const meta = list.find((x) => x.id === parts[1] || x.code === parts[1]);
    if (!meta) return ctx.renderMissing('그런 최종 모의고사가 없습니다.');
    if (parts.length === 2) return renderFinalStart(ctx, exam, meta);
    if (parts.length === 4 && parts[2] === 'result') return renderFinalResult(ctx, exam, meta, parts[3]);
    if (parts.length === 4 && parts[2] === 'print') return renderFinalPrint(ctx, exam, meta, parts[3], query);
    return ctx.renderMissing('주소가 올바르지 않습니다.');
  })();
}
