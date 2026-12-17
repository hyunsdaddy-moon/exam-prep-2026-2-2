/*
 * 시험 준비 웹앱 — 문제은행 (#/bank · #/bank/<과목 코드>)
 *
 * 확인문제(drill) · 실전 연습(units) · 마무리 평가(docquiz) 세 가지 문제 데이터를
 * 과목별로 한데 모아 A4 2단 시험지 양식으로 풀고, 부(15문제)마다 「제출」해 채점·점수를 본다.
 * 제출 기록은 서버(saveRecords)에도 남아 「나의 진도」(#/mine)에 바로 반영된다.
 */

import { el, CIRCLED, newId, a4Pages, versioned } from './dom.js?v=20261217-1545';
import { renderMarkdown } from './markdown.js?v=20261217-1545';
import { getCurrentLearner, saveRecords, loadRecords, subscribeCloud } from './store.js?v=20261217-1545';
import {
  buildItemHistories, evaluateItem, computeSubjectMetrics,
  normQ, dayKey, XP_BASE, XP_RECOVERY, XP_GRADUATE,
} from './scoring.mjs?v=20261217-1545';
import { choiceNotes, setGrade } from './docquiz.js?v=20261217-1545';
import { passageBlock } from './solve.js?v=20261217-1545';
import { inkTools } from './ink.js?v=20261217-1545';
import { createCheer } from './cheer.js?v=20261217-1545';
import { importantCheckbox, isImportant, syncImportantFromRecords } from './important.js?v=20261217-1545';

const PAGE_SIZE = 15;
const BANK_ROUND = 90; // 수준 평가(1·2)·단원 평가(11~16)·마무리 평가(40+)와 겹치지 않는 번호
const SOURCE_META = {
  all: { label: '전체' },
  important: { label: '★ 중요 문제' },
  wrong: { label: '🔥 틀린 문제' },
  tip: { label: '⭐ 선생님 출제 예고' },
  drill: { label: '확인문제' },
  units: { label: '실전 연습' },
  docquiz: { label: '마무리 평가' },
};
const isTeacherTip = (entry) =>
  Boolean(entry?.item) && (
    String(entry.item.id || '').includes('-tip-') ||
    String(entry.item.section || '').includes('출제 예고')
  );

const nfc = (s) => String(s || '').normalize('NFC');
const fmtPct = (v) => (v > 0 && v < 0.05 ? v.toFixed(2) : v.toFixed(1));
const md = (text, tag = 'div.md.p-text') => {
  const box = el(tag);
  renderMarkdown(String(text || ''), box, { breaks: true });
  return box;
};

/** 확인문제 문장 안의 **굵게** · [[빈칸]] 렌더링 */
function renderDrillText(text, revealAll) {
  const wrap = el('div.md.p-text.bk-drill-q');
  const parts = String(text || '').split(/(\[\[[^\]]+\]\]|\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('[[') && part.endsWith(']]')) {
      const ans = part.slice(2, -2);
      const btn = el(`button.bk-blank${revealAll ? '.open' : ''}`, {
        type: 'button',
        text: revealAll ? ans : '빈칸 보기',
        title: '눌러서 정답 확인',
        onclick: () => {
          const open = btn.classList.toggle('open');
          btn.textContent = open ? ans : '빈칸 보기';
        },
      });
      wrap.append(btn);
    } else if (part.startsWith('**') && part.endsWith('**')) {
      wrap.append(el('strong', { text: part.slice(2, -2) }));
    } else {
      wrap.append(document.createTextNode(part));
    }
  }
  return wrap;
}

/** 과목 하나의 3종 문제 데이터를 통합 목록으로 불러온다 */
async function loadSubjectBank(ctx, subject) {
  const code = subject.code;
  const docTitleByFile = new Map((subject.docs || []).map((d) => [nfc(d.file), d.title]));
  const [drillData, unitsData, docquizData] = await Promise.all([
    ctx.getJson(`data/drill/${code}.json`).catch(() => ({ docs: {} })),
    ctx.getJson(`data/units/${code}.json`).catch(() => ({ units: [] })),
    ctx.getJson(`data/docquiz/${code}.json`).catch(() => ({ docs: {} })),
  ]);

  const items = [];

  // 1) 확인문제 (drill)
  for (const [file, sets] of Object.entries(drillData.docs || {})) {
    const docTitle = docTitleByFile.get(nfc(file)) || file;
    for (const set of sets || []) {
      const groupTitle = `[확인문제] ${[docTitle, set.title || set.label].filter(Boolean).join(' · ')}`;
      for (const it of set.items || []) {
        items.push({
          uid: `drill:${it.id}`,
          source: 'drill',
          kind: it.k || 'qa',
          groupTitle,
          item: it,
        });
      }
    }
  }

  // 2) 실전 연습 (units)
  for (const u of unitsData.units || []) {
    const groupTitle = `[실전 연습] ${u.short || u.title || u.id}`;
    for (const q of u.questions || []) {
      items.push({
        uid: `units:${q.id}`,
        source: 'units',
        kind: q.type === 'choice' ? 'choice' : 'essay',
        groupTitle,
        answer: q.type === 'choice' ? (Array.isArray(q.answer) ? q.answer[0] : q.answer) : null,
        model: q.modelAnswer || q.model || '',
        keywords: q.keywords || [],
        item: q,
      });
    }
  }

  // 3) 마무리 평가 (docquiz)
  for (const [file, quiz] of Object.entries(docquizData.docs || {})) {
    const docTitle = docTitleByFile.get(nfc(file)) || quiz.title || file;
    for (const q of quiz.questions || []) {
      const groupTitle = `[마무리 평가] ${[docTitle, q.section].filter(Boolean).join(' · ')}`;
      items.push({
        uid: `docquiz:${q.id}`,
        source: 'docquiz',
        kind: q.type === 'choice' ? 'choice' : 'essay',
        groupTitle,
        answer: q.type === 'choice' ? (Array.isArray(q.answer) ? q.answer[0] : q.answer) : null,
        model: q.model || q.modelAnswer || '',
        keywords: q.keywords || [],
        item: q,
      });
    }
  }

  return items;
}

/** 한 문항의 채점 여부 (자동 채점: choice · ox, 스스로 채점: blank · qa · essay) */
function isRightEntry(entry, state) {
  if (entry.source === 'drill') {
    if (entry.kind === 'ox') {
      const p = state.picks.get(entry.uid);
      return p != null && p === String(entry.item.a || '').toUpperCase();
    }
    return state.selfMarks.get(entry.uid) === 'o';
  }
  if (entry.kind === 'choice') {
    return state.picks.get(entry.uid) === entry.answer;
  }
  return state.selfMarks.get(entry.uid) === 'o';
}

/** 시험지 안의 문제 1개 (article.p-q — 마무리 평가와 같은 A4 2단 양식) */
function buildQuestionBlock(entry, displayNo, state, graded, onRedraw, pctInfo) {
  const { source, kind, item } = entry;
  const label = kind === 'essay' ? `서술형 ${displayNo}.` : `${displayNo}.`;
  const reveal = graded || state.revealAll;
  const stemNode = source === 'drill' ? renderDrillText(item.q, reveal && kind === 'blank') : md(item.stem);
  const levelNode = item.level && item.level !== '서술형' ? el('span.p-points', { text: `[${item.level}]` }) : null;
  let pctBadge = null;
  if (pctInfo) {
    const st = pctInfo.status;
    if (pctInfo.justRecovered) {
      pctBadge = el('span.bk-pct.recovered', {
        text: `🔥 극복 +${pctInfo.justXp}pt`,
        title: `오답 극복 보너스 포함 +${pctInfo.justXp}pt 획득!`,
      });
    } else if (pctInfo.justEarned) {
      pctBadge = el('span.bk-pct.earned', {
        text: `✓ +${pctInfo.perQStr}% · +${pctInfo.justXp}pt`,
        title: '이번 채점에서 새로 진도율과 포인트 반영됨',
      });
    } else if (st?.graduated) {
      pctBadge = el('span.bk-pct.graduated', {
        text: `★ 정복 +${st.bonusXp}pt`,
        title: `다른 날 재복습까지 완전 정복! 총 ${st.xp}pt 획득`,
      });
    } else if (st?.recovered) {
      pctBadge = el('span.bk-pct.recovered', {
        text: `✓ 극복 +${st.bonusXp}pt`,
        title: `오답 극복 완료(${st.xp}pt) · 다른 날 한 번 더 맞히면 +${XP_GRADUATE}pt 추가`,
      });
    } else if (st?.needsRetry) {
      pctBadge = el('span.bk-pct.retry', {
        text: `🔥 재도전 ${!st.solved ? `+${pctInfo.perQStr}% · ` : ''}+${st.nextXp}pt`,
        title: `틀렸던 문제! 다시 맞히면 오답 극복 보너스(+${XP_RECOVERY}pt) 포함 +${st.nextXp}pt`,
      });
    } else if (st?.solved) {
      pctBadge = el('span.bk-pct.done', { text: '반영됨', title: `이미 맞혀서 진도율에 반영됨 (${st.xp}pt)` });
    } else {
      pctBadge = el('span.bk-pct', {
        text: `+${pctInfo.perQStr}% · +${XP_BASE}pt`,
        title: `맞히면 과목 진도율 +${pctInfo.perQStr}% 및 +${XP_BASE}pt 반영`,
      });
    }
  }
  let histNode = null;
  if (pctInfo?.history?.length) {
    const recent = pctInfo.history.slice(-10);
    const xCnt = pctInfo.history.filter((v) => !v.ok).length;
    const oCnt = pctInfo.history.filter((v) => v.ok).length;
    histNode = el('span.bk-hist', {
      title: `풀이 이력: 맞힘 ${oCnt}회 · 틀림 ${xCnt}회`,
      'aria-label': `맞힘 ${oCnt}회, 틀림 ${xCnt}회`,
    }, recent.map((v) => el(`span.bk-dot.${v.ok ? 'ok' : 'ng'}`, { text: v.ok ? '✓' : '✕' })));
  }
  const impNode = importantCheckbox(item.id, {
    subject: pctInfo?.subjectCode || null,
    compact: true,
    onToggle: () => onRedraw({ impToggle: true }),
  });
  const metaNodes = [levelNode, pctBadge, histNode, impNode].filter(Boolean);
  if (metaNodes.length) {
    const firstP = stemNode.querySelector(':scope > p');
    const host = firstP || stemNode;
    host.append(document.createTextNode(' '), el('span.bk-inline-meta', {}, metaNodes));
  }
  const passage = source !== 'drill' ? (passageBlock(item, true) || '') : '';
  const grade = el('span.dq-grade', { 'aria-live': 'polite' });
  const block = el(`article.p-q${kind === 'essay' ? '.essay' : ''}`, {},
    el('div.p-stem', {}, el('b.p-no', {}, grade, label), stemNode),
    passage
  );
  const feedback = el('div.dq-exp');

  const selfMarkRow = () => {
    const v = state.selfMarks.get(entry.uid) || null;
    const mk = (val, text) => el(`button.dq-btn${v === val ? '.on' : ''}`, {
      type: 'button',
      text,
      onclick: () => {
        state.selfMarks.set(entry.uid, v === val ? null : val);
        onRedraw();
      },
    });
    return el('div.dq-marks', {}, mk('o', '○ 맞혔어요'), mk('x', '／ 틀렸어요'));
  };

  if (source === 'drill') {
    if (kind === 'ox') {
      const picked = state.picks.get(entry.uid);
      const shown = reveal || picked != null;
      const ans = String(item.a || '').toUpperCase();
      const btns = ['O', 'X'].map((v) => el(`button.bk-ox-btn${picked === v ? '.on' : ''}${shown && ans === v ? '.ok' : ''}${shown && picked === v && picked !== ans ? '.ng' : ''}`, {
        type: 'button',
        text: v,
        disabled: graded,
        onclick: () => {
          if (graded) return;
          const nextPick = state.picks.get(entry.uid) === v ? null : v;
          state.picks.set(entry.uid, nextPick);
          const nowShown = reveal || nextPick != null;
          const right = nextPick === ans;
          btns.forEach((b, i) => {
            const val = i === 0 ? 'O' : 'X';
            b.classList.toggle('on', nextPick === val);
            b.classList.toggle('ok', nowShown && ans === val);
            b.classList.toggle('ng', nowShown && nextPick === val && nextPick !== ans);
          });
          block.classList.toggle('is-right', nextPick != null && right);
          block.classList.toggle('is-wrong', nextPick != null && !right);
          setGrade(grade, nextPick != null ? (right ? 'o' : 'x') : null);
          feedback.replaceChildren();
          if (nowShown) {
            feedback.append(el('b.dq-verdict', { text: nextPick != null ? (right ? `정답 (${ans})` : `오답 · 정답 ${ans}`) : `정답 ${ans}` }));
            if (item.why) feedback.append(md(item.why));
          }
          onRedraw({ oxPick: { uid: entry.uid, answered: nextPick != null, right } });
        },
      }));
      block.append(el('div.bk-ox-row', {}, btns), feedback);
      if (shown) {
        const right = picked === ans;
        if (picked != null || graded) {
          block.classList.toggle('is-right', right);
          block.classList.toggle('is-wrong', !right);
          setGrade(grade, right ? 'o' : 'x');
        }
        feedback.append(el('b.dq-verdict', { text: picked != null ? (right ? `정답 (${ans})` : `오답 · 정답 ${ans}`) : `정답 ${ans}` }));
        if (item.why) feedback.append(md(item.why));
      }
    } else if (kind === 'blank') {
      block.append(feedback);
      if (graded) {
        const v = state.selfMarks.get(entry.uid);
        block.classList.toggle('is-right', v === 'o');
        block.classList.toggle('is-wrong', v === 'x');
        setGrade(grade, v || null);
        feedback.append(el('b.dq-verdict', { text: '정답 확인 후 스스로 채점하세요' }), selfMarkRow());
      }
    } else {
      const renderQaFeedback = (open) => {
        feedback.replaceChildren();
        if (!open) return;
        const v = state.selfMarks.get(entry.uid);
        if (graded) {
          block.classList.toggle('is-right', v === 'o');
          block.classList.toggle('is-wrong', v === 'x');
          setGrade(grade, v || null);
        }
        feedback.append(el('b.dq-verdict', { text: '정답' }), md(item.a || ''));
        if (graded) feedback.append(selfMarkRow());
      };
      const open = reveal || state.open.has(entry.uid);
      if (!graded) {
        const btn = el('button.dq-btn', {
          type: 'button',
          text: open ? '정답 숨기기' : '정답 보기',
          onclick: () => {
            const nowOpen = !state.open.has(entry.uid);
            if (nowOpen) state.open.add(entry.uid);
            else state.open.delete(entry.uid);
            btn.textContent = nowOpen ? '정답 숨기기' : '정답 보기';
            renderQaFeedback(nowOpen);
          },
        });
        block.append(el('div.bk-qa-bar', {}, btn));
      }
      block.append(feedback);
      renderQaFeedback(open);
    }
    return block;
  }

  if (kind === 'choice') {
    const picked = state.picks.get(entry.uid);
    const ans = entry.answer;
    const items = (item.choices || []).map((c, i) => {
      const n = i + 1;
      const cls = [
        n === picked ? 'on' : '',
        reveal && n === ans ? 'answer' : '',
        reveal && n === picked && picked !== ans ? 'miss' : '',
      ].filter(Boolean).join('.');
      return el(`li${cls ? `.${cls}` : ''}`, {},
        el('button.p-pick', {
          type: 'button',
          disabled: graded,
          'aria-label': `${n}번 고르기`,
          onclick: () => {
            if (graded) return;
            const nextPick = state.picks.get(entry.uid) === n ? null : n;
            state.picks.set(entry.uid, nextPick);
            items.forEach((li, idx) => {
              const num = idx + 1;
              li.classList.toggle('on', num === nextPick);
              li.querySelector('.p-mark').textContent = num === nextPick ? String(num) : CIRCLED[idx];
            });
            onRedraw({ pickOnly: true, uid: entry.uid, answered: nextPick != null, qIndex: displayNo - 1 });
          },
        }, el('span.p-mark', { text: n === picked ? String(n) : CIRCLED[i] }), md(c))
      );
    });
    block.append(el('ol.p-choices.p-choose', {}, items), feedback);
    if (reveal) {
      const right = picked === ans;
      if (graded) {
        block.classList.toggle('is-right', right);
        block.classList.toggle('is-wrong', !right);
        setGrade(grade, right ? 'o' : 'x');
      }
      const verdict = picked == null
        ? `안 풂 · 정답 ${CIRCLED[(ans || 1) - 1]}`
        : right ? '정답' : `오답 · 정답 ${CIRCLED[(ans || 1) - 1]}`;
      feedback.append(
        el('b.dq-verdict', { text: verdict }),
        item.explanation ? md(item.explanation) : '',
        choiceNotes({ ...item, answer: ans }, picked)
      );
    }
  } else {
    const renderEssayFeedback = (open) => {
      feedback.replaceChildren();
      if (!open) return;
      const v = state.selfMarks.get(entry.uid);
      if (graded) {
        block.classList.toggle('is-right', v === 'o');
        block.classList.toggle('is-wrong', v === 'x');
        setGrade(grade, v || null);
      }
      feedback.append(el('b.dq-verdict', { text: '모범 답안' }), md(entry.model || ''));
      if (entry.keywords?.length) feedback.append(el('p.dq-keys', { text: `꼭 들어갈 말: ${entry.keywords.join(' · ')}` }));
      if (graded) feedback.append(selfMarkRow());
    };
    const open = reveal || state.open.has(entry.uid);
    const input = el('textarea.p-write', { rows: 3, placeholder: '여기에 답을 써 보세요.' });
    input.value = state.texts.get(entry.uid) || '';
    input.readOnly = graded;
    input.addEventListener('input', () => {
      const had = (state.texts.get(entry.uid) || '').trim().length > 0;
      state.texts.set(entry.uid, input.value);
      const has = input.value.trim().length > 0;
      onRedraw({ essayInput: { uid: entry.uid, had, has, qIndex: displayNo - 1 } });
    });
    block.append(input);
    if (!graded) {
      const btn = el('button.dq-btn', {
        type: 'button',
        text: open ? '모범 답안 숨기기' : '모범 답안 보기',
        onclick: () => {
          const nowOpen = !state.open.has(entry.uid);
          if (nowOpen) state.open.add(entry.uid);
          else state.open.delete(entry.uid);
          btn.textContent = nowOpen ? '모범 답안 숨기기' : '모범 답안 보기';
          renderEssayFeedback(nowOpen);
        },
      });
      block.append(el('div.bk-qa-bar', {}, btn));
    }
    block.append(feedback);
    renderEssayFeedback(open);
  }
  return block;
}

/** #/bank 또는 #/bank/<과목 코드> */
export async function renderBank(ctx, exam, rest, query) {
  const subjects = exam.subjects || [];
  if (!subjects.length) return ctx.renderMissing('과목 자료가 없습니다.');
  const code = rest[0] || subjects[0].code;
  const subject = subjects.find((s) => s.code === code);
  if (!subject) return ctx.renderMissing('그런 과목이 없습니다.');

  const initialType = SOURCE_META[query.get('type')] ? query.get('type') : 'all';
  document.title = `문제은행 · ${subject.subject} — ${exam.title}`;
  ctx.setNav(null);

  const allItems = await loadSubjectBank(ctx, subject);
  const metricItems = allItems.map((e) => ({ source: e.source, id: e.item.id }));
  let historyMaps = { q: new Map(), drill: new Map() };
  const pushHist = (map, key, ok) => {
    let arr = map.get(key);
    if (!arr) { arr = []; map.set(key, arr); }
    const now = new Date().toISOString();
    arr.push({ ok, at: now, day: dayKey(now) });
  };
  const applyRecords = (recs) => {
    const who = getCurrentLearner();
    historyMaps = buildItemHistories(recs, who, code);
    syncImportantFromRecords(recs, who);
  };
  const getHistory = (entry) =>
    entry.source === 'drill'
      ? (historyMaps.drill.get(entry.item.id) || [])
      : (historyMaps.q.get(normQ(entry.item.id)) || []);
  const evalEntry = (entry) => evaluateItem(getHistory(entry));
  const isAlreadyRight = (entry) => evalEntry(entry).solved;
  const perQ = allItems.length ? 100 / allItems.length : 0;
  const perQStr = fmtPct(perQ);

  const getCounts = () => ({
    all: allItems.length,
    important: allItems.filter((x) => isImportant(x.item.id)).length,
    wrong: allItems.filter((x) => evalEntry(x).needsRetry).length,
    tip: allItems.filter(isTeacherTip).length,
    drill: allItems.filter((x) => x.source === 'drill').length,
    units: allItems.filter((x) => x.source === 'units').length,
    docquiz: allItems.filter((x) => x.source === 'docquiz').length,
  });

  let activeType = initialType;
  let page = 0;
  const state = {
    picks: new Map(),
    texts: new Map(),
    selfMarks: new Map(),
    open: new Set(),
    submittedPages: new Set(), // `${activeType}:${page}`
    justEarned: new Map(),     // uid -> gainedXp
    justRecovered: new Map(),  // uid -> gainedXp (오답 극복 / 완전 정복)
    pageSummary: new Map(),    // pageKey -> { newlySolved, recoveredCnt, graduatedCnt, gainedXp, gainedBonus }
    frozenWrong: null,         // 오답 필터 채점 직후 목록이 사라지지 않게 임시 보존
    revealAll: false,
  };
  const learner = getCurrentLearner();
  let cheer = null;
  let cheerKey = null;
  const resetCheer = () => {
    cheer?.destroy();
    cheer = null;
    cheerKey = null;
  };

  const filterBar = el('div.bk-filters');
  const wrongPdfBar = el('div.bk-wrong-pdf', { hidden: true });
  const pagerTop = el('div.bk-pager');
  const pagerBot = el('div.bk-pager');
  const paperHost = el('div.dq-pages.exam-paper.bk-paper-host');

  const filtered = () => {
    if (activeType === 'all') return allItems;
    if (activeType === 'important') return allItems.filter((x) => isImportant(x.item.id));
    if (activeType === 'wrong') return state.frozenWrong || allItems.filter((x) => evalEntry(x).needsRetry);
    if (activeType === 'tip') return allItems.filter(isTeacherTip);
    return allItems.filter((x) => x.source === activeType);
  };
  const pageKey = () => `${activeType}:${page}`;

  /** 빈칸보기(·단답) / OX / 객관식 / 서술형을 서로 섞이지 않게 부로 나눈다 */
  const buildChunks = (items) => {
    const groups = [
      { bucket: 'blank', label: '빈칸보기', tone: 'green', size: PAGE_SIZE, list: items.filter((x) => x.source === 'drill' && x.kind !== 'ox') },
      { bucket: 'ox', label: 'OX 문제', tone: 'green', size: PAGE_SIZE, list: items.filter((x) => x.source === 'drill' && x.kind === 'ox') },
      { bucket: 'choice', label: '객관식', tone: 'blue', size: PAGE_SIZE, list: items.filter((x) => x.source !== 'drill' && x.kind !== 'essay') },
      { bucket: 'essay', label: '서술형', tone: 'orange', size: 5, list: items.filter((x) => x.source !== 'drill' && x.kind === 'essay') },
    ];
    const chunks = [];
    for (const g of groups) {
      for (let i = 0; i < g.list.length; i += g.size) {
        const slice = g.list.slice(i, i + g.size);
        chunks.push({ bucket: g.bucket, label: g.label, tone: g.tone, items: slice });
      }
    }
    return chunks;
  };

  const buildPager = (host, chunks) => {
    host.replaceChildren();
    if (chunks.length <= 1) { host.hidden = true; return; }
    host.hidden = false;
    const hasEssay = chunks.some((c) => c.bucket === 'essay');
    const legend = el('div.bk-pg-legend', {},
      el('span.bk-leg.green', { text: '● 빈칸보기 · OX 문제' }),
      el('span.bk-leg.blue', { text: '● 객관식 문제' }),
      hasEssay ? el('span.bk-leg.orange', { text: '● 서술형 문제' }) : null
    );
    const btns = chunks.map((ch, i) => {
      const done = state.submittedPages.has(`${activeType}:${i}`);
      return el(`button.bk-pg-btn.${ch.tone}${i === page ? '.on' : ''}`, {
        type: 'button',
        text: `${i + 1}부${done ? ' ✓' : ''}`,
        title: `${i + 1}부 · ${ch.label} (${ch.items.length}문항)`,
        onclick: () => { state.frozenWrong = null; page = i; paint(true); },
      });
    });
    host.append(legend, el('div.bk-pg-grid', {}, btns));
  };

  const field = (label, value) => el('div', {}, el('span', { text: label }), el('i', { text: value }));

  const onSubmitPage = async (slice) => {
    state.submittedPages.add(pageKey());
    // 서버에 풀이 기록 저장 (나의 진도 진도율에 즉시 반영)
    const records = [];
    const examEntries = slice.filter((e) => e.source !== 'drill');
    if (examEntries.length) {
      const session = newId('bks');
      records.push({ type: 'session', session, mode: 'assess', subject: code, round: BANK_ROUND, count: examEntries.length });
      for (const e of examEntries) {
        if (e.kind === 'choice') {
          const pick = state.picks.get(e.uid);
          const correct = pick === e.answer;
          records.push({
            type: 'attempt', id: newId('bka'), session, mode: 'assess',
            q: e.item.id, qtype: 'choice', subject: code,
            picked: pick ? [pick] : [], correct, points: 1, earned: correct ? 1 : 0,
          });
        } else {
          records.push({
            type: 'attempt', id: newId('bka'), session, mode: 'assess',
            q: e.item.id, qtype: 'essay', subject: code,
            picked: [], correct: null, points: 1, earned: 0,
            text: (state.texts.get(e.uid) || '').slice(0, 4000),
          });
        }
      }
    }
    for (const e of slice.filter((x) => x.source === 'drill')) {
      const right = isRightEntry(e, state);
      const mark = e.kind === 'ox' ? (right ? 'o' : 'x') : (state.selfMarks.get(e.uid) || 'o');
      records.push({ type: 'read', concept: `d:${e.item.id}:${mark}`, subject: code });
    }
    if (activeType === 'wrong' && !state.frozenWrong) {
      state.frozenWrong = allItems.filter((x) => evalEntry(x).needsRetry);
    }
    let newlySolved = 0;
    let recoveredCnt = 0;
    let graduatedCnt = 0;
    let gainedXp = 0;
    let gainedBonus = 0;
    for (const e of slice) {
      const right = isRightEntry(e, state);
      const before = evalEntry(e);
      if (e.source === 'drill') {
        const mark = e.kind === 'ox' ? (right ? 'o' : 'x') : (state.selfMarks.get(e.uid) || 'o');
        pushHist(historyMaps.drill, e.item.id, mark === 'o');
      } else if (e.kind === 'choice') {
        pushHist(historyMaps.q, normQ(e.item.id), right);
      } else {
        continue;
      }
      const after = evalEntry(e);
      const dXp = Math.max(0, after.xp - before.xp);
      const dBonus = Math.max(0, after.bonusXp - before.bonusXp);
      if (!before.solved && after.solved) newlySolved += 1;
      if (!before.recovered && after.recovered) recoveredCnt += 1;
      if (!before.graduated && after.graduated) graduatedCnt += 1;
      gainedXp += dXp;
      gainedBonus += dBonus;
      if (dBonus > 0) {
        state.justRecovered.set(e.uid, dXp || dBonus);
      } else if (dXp > 0) {
        state.justEarned.set(e.uid, dXp);
      }
    }
    state.pageSummary.set(pageKey(), { newlySolved, recoveredCnt, graduatedCnt, gainedXp, gainedBonus });
    if (records.length) void saveRecords(records);
    paint(true);
  };

  const onRetryPage = (slice) => {
    state.submittedPages.delete(pageKey());
    state.pageSummary.delete(pageKey());
    state.frozenWrong = null;
    for (const e of slice) {
      state.picks.delete(e.uid);
      state.texts.delete(e.uid);
      state.selfMarks.delete(e.uid);
      state.open.delete(e.uid);
      state.justEarned.delete(e.uid);
      state.justRecovered.delete(e.uid);
    }
    paint(true);
  };

  const paint = (scrollTop = false) => {
    const counts = getCounts();
    const items = filtered();
    const chunks = buildChunks(items);
    const totalPages = Math.max(1, chunks.length);
    if (page >= totalPages) page = totalPages - 1;
    const chunk = chunks[page] || { bucket: 'choice', label: '객관식', tone: 'blue', items: [] };
    const slice = chunk.items;
    const graded = state.submittedPages.has(pageKey());

    const filterKeys = ['all', 'important', 'wrong', ...(counts.tip > 0 || activeType === 'tip' ? ['tip'] : []), 'drill', 'units', 'docquiz'];
    filterBar.replaceChildren(
      ...filterKeys.map((key) =>
        el(`button.bk-filter${key === 'wrong' ? '.wrong' : ''}${key === 'important' ? '.imp' : ''}${key === 'tip' ? '.tip' : ''}${activeType === key ? '.on' : ''}`, {
          type: 'button',
          onclick: () => {
            activeType = key;
            state.frozenWrong = null;
            page = 0;
            paint();
          },
        }, SOURCE_META[key].label, el('small', { text: ` ${counts[key]}` }))
      ),
      el('button.bk-reveal-all', {
        type: 'button',
        text: state.revealAll ? '전체 정답 숨기기' : '전체 정답 보기',
        onclick: () => {
          state.revealAll = !state.revealAll;
          paint();
        },
      })
    );

    if (code === 'kor' && activeType === 'wrong') {
      wrongPdfBar.hidden = false;
      wrongPdfBar.replaceChildren(
        el('div.bk-wrong-pdf-info', {},
          el('b', { text: '🔥 국어 틀린 문제 모음 PDF (26문항 · A4 각 4쪽)' }),
          el('span', { text: '국어A 10문항 · 국어B 16문항 · 지문·빠른 정답표·선지별 상세 해설 포함' })
        ),
        el('div.bk-wrong-pdf-btns', {},
          el('a.pill.small', { href: versioned('books/kor-wrong-paper.pdf'), download: '국어_틀린문제_모음_문제지.pdf', target: '_blank', rel: 'noopener', text: '⬇ 문제지 PDF' }),
          el('a.pill.small.ghost', { href: versioned('books/kor-wrong-paper.pdf'), target: '_blank', rel: 'noopener', text: '👀 문제지 보기·인쇄' }),
          el('a.pill.small', { href: versioned('books/kor-wrong-answers.pdf'), download: '국어_틀린문제_모음_해답지.pdf', target: '_blank', rel: 'noopener', text: '⬇ 해답지 PDF' }),
          el('a.pill.small.ghost', { href: versioned('books/kor-wrong-answers.pdf'), target: '_blank', rel: 'noopener', text: '👀 해답지 보기·인쇄' })
        )
      );
    } else {
      wrongPdfBar.hidden = true;
    }

    buildPager(pagerTop, chunks);
    buildPager(pagerBot, chunks);

    if (!slice.length) {
      resetCheer();
      const emptyMsg = activeType === 'important'
        ? '☆ 표시할 중요 문제가 없습니다. 각 문제의 「중요」 체크박스를 선택해 보세요.'
        : activeType === 'tip'
          ? '⭐ 이 과목에는 등록된 선생님 출제 예고 문제가 없습니다.'
          : activeType === 'wrong'
            ? '🎉 틀린 문제가 없습니다! 모든 오답을 극복했어요.'
            : '이 유형의 문제가 없습니다.';
      paperHost.replaceChildren(el('p.db-muted', { text: emptyMsg }));
      return;
    }

    // 점수 계산 (빈칸·OX 부는 제출하기 버튼 없이 바로 확인)
    const isDrillOnly = chunk.bucket === 'blank' || chunk.bucket === 'ox';
    const nextCheerKey = graded ? null : `${pageKey()}:${chunk.bucket}:${slice.length}`;
    if (nextCheerKey !== cheerKey) {
      resetCheer();
      if (nextCheerKey) {
        const initAns = slice.filter((e) => (e.kind === 'essay'
          ? (state.texts.get(e.uid) || '').trim().length > 0
          : state.picks.get(e.uid) != null)).length;
        cheer = createCheer({
          mode: activeType === 'wrong' ? 'review' : 'bank',
          total: slice.length,
          initialAnswered: initAns,
          enableFast: !isDrillOnly,
          learner,
        });
        cheerKey = nextCheerKey;
      }
    }
    const rightCnt = slice.filter((e) => isRightEntry(e, state)).length;
    const scorePct = Math.round((rightCnt / slice.length) * 100);
    const autoCount = slice.filter((e) => e.kind === 'choice' || (e.source === 'drill' && e.kind === 'ox')).length;
    const pickedCnt = slice.filter((e) => state.picks.get(e.uid) != null).length;
    const hasNext = page + 1 < totalPages;

    const makeTools = (extraClass = '') => {
      if (isDrillOnly) {
        return el(`div.dq-tools${extraClass}`, {},
          el('p.sheet-note.dq-progress', { text: `${page + 1}부 · 확인문제 ${slice.length}문항 · 빈칸·O/X를 눌러 바로 정답을 확인하세요` }),
          hasNext ? el('button.dq-submit.dq-next-part', { type: 'button', text: `${page + 2}부 풀기 →`, onclick: () => { page += 1; paint(true); } }) : null
        );
      }
      const msg = graded
        ? `${page + 1}부 채점 결과 · 맞힘 ${rightCnt} / ${slice.length} (${scorePct}점)`
        : `${page + 1}부 · ${autoCount ? `${pickedCnt} / ${autoCount}문제 고름` : `${slice.length}문제`} · 다 푼 뒤 「제출하기」를 누르세요`;
      return el(`div.dq-tools${extraClass}`, {},
        el('p.sheet-note.dq-progress', { text: msg }),
        !graded ? el('button.dq-submit', { type: 'button', text: '제출하기', onclick: () => onSubmitPage(slice) }) : null,
        graded ? el('button.dq-submit.dq-retry', { type: 'button', text: '다시 풀기', onclick: () => onRetryPage(slice) }) : null,
        graded && hasNext ? el('button.dq-submit.dq-next-part', { type: 'button', text: `${page + 2}부 풀기 →`, onclick: () => { page += 1; paint(true); } }) : null
      );
    };

    const metrics = computeSubjectMetrics(metricItems, historyMaps);
    const sliceStats = slice.map((e) => evalEntry(e));
    const newAvail = sliceStats.filter((s) => !s.solved).length;
    const retryAvail = sliceStats.filter((s) => s.needsRetry).length;
    const maxBoost = fmtPct(newAvail * perQ);
    const potentialXp = sliceStats.reduce((a, s) => a + s.nextXp, 0);
    const summary = state.pageSummary.get(pageKey());
    const remainCnt = sliceStats.filter((s) => !s.solved).length;
    const remainPct = fmtPct(remainCnt * perQ);
    const gradeTag = `${subject.subject} ${metrics.grade.grade}등급(${metrics.compositeScore}점 · ${metrics.xp.toLocaleString()}pt)`;
    let boostText;
    if (graded && summary) {
      const parts = [];
      if (summary.newlySolved > 0) parts.push(`새로 ${summary.newlySolved}문제(+${fmtPct(summary.newlySolved * perQ)}%)`);
      if (summary.recoveredCnt > 0) parts.push(`🔥 오답 ${summary.recoveredCnt}문제 극복(+${summary.gainedBonus}pt 보너스)`);
      if (summary.graduatedCnt > 0) parts.push(`★ ${summary.graduatedCnt}문제 완전 정복`);
      if (summary.gainedXp > 0) parts.push(`총 +${summary.gainedXp}pt`);
      boostText = parts.length
        ? `🎉 ${page + 1}부 완료! ${parts.join(' · ')} → ${gradeTag}`
        : `📝 ${page + 1}부 채점 완료! (맞힘 ${rightCnt}/${slice.length})${remainCnt > 0 ? ` · 미반영 ${remainCnt}문제 더 맞히면 +${remainPct}%` : ''} · ${gradeTag}`;
    } else if (retryAvail > 0) {
      boostText = `🔥 이 부에 틀린 문제 ${retryAvail}개! 다시 맞히면 오답 극복 보너스(+${XP_RECOVERY}pt) · 최대 +${potentialXp}pt · ${gradeTag}`;
    } else if (newAvail === 0) {
      boostText = `✅ 이 부의 ${slice.length}문제는 모두 진도율에 반영되었어요! (오답 극복 문제는 다른 날 재복습 시 +${XP_GRADUATE}pt) · ${gradeTag}`;
    } else {
      boostText = `🎯 맞힌 문제만 진도율 반영 · 1문제당 +${perQStr}% (+${XP_BASE}pt) · 미반영 ${newAvail}문제 최대 +${maxBoost}% · ${gradeTag}`;
    }
    const boostBanner = el(`p.bk-boost${graded || newAvail === 0 ? '.done' : ''}${!graded && retryAvail > 0 ? '.retry' : ''}`, { text: boostText });

    const head = el('header.sheet-head', {},
      el('div.sheet-title', {},
        el('small', { text: `2026 2학기 2회고사 · 문제은행 · ${chunk.label}` }),
        el('h1', {}, subject.subject, el('span', { text: ` 문제은행 · ${page + 1}부 (${chunk.label})` }))
      ),
      boostBanner,
      el('p.sheet-note', { text: isDrillOnly
        ? `${chunk.label} 1~${slice.length}번 (${slice.length}문항) · 빈칸이나 O/X를 누르면 바로 정답을 확인할 수 있습니다.`
        : `${chunk.label} 1~${slice.length}번 (${slice.length}문항) · 문제를 푼 뒤 「제출하기」를 누르면 채점되고 점수가 나옵니다.` }),
      el('div.sheet-fields', {},
        field('과목', subject.subject),
        field('이름', learner),
        field('날짜', new Date().toLocaleDateString('ko-KR')),
        isDrillOnly ? field('유형', chunk.label) : field('점수', graded ? `${scorePct}점` : '제출 후')
      ),
      makeTools()
    );

    const prevScrollY = window.scrollY;
    const blocks = [];
    const inkList = [];
    let lastGroup = null;
    const onRedraw = (opts) => {
      if (opts?.impToggle) {
        if (activeType === 'important') {
          paint(false);
        } else {
          const impBtn = filterBar.querySelector('.bk-filter.imp small');
          if (impBtn) impBtn.textContent = ` ${allItems.filter((x) => isImportant(x.item.id)).length}`;
        }
        return;
      }
      if (opts?.oxPick) {
        if (cheer && opts.oxPick.answered) {
          cheer.onGraded(opts.oxPick.right);
          const oxDone = slice.filter((e) => state.picks.get(e.uid) != null).length;
          cheer.onAnswer({ qId: opts.oxPick.uid, qType: 'ox', answered: true, answeredCount: oxDone });
        }
        return;
      }
      if (opts?.essayInput) {
        if (cheer) {
          const { uid, had, has, qIndex } = opts.essayInput;
          if (had && has) cheer.touchActivity('essay');
          else {
            const essDone = slice.filter((e) => (state.texts.get(e.uid) || '').trim().length > 0).length;
            let skippedBefore = 0;
            for (let k = 0; k < qIndex; k++) {
              if (!(state.texts.get(slice[k].uid) || '').trim().length) skippedBefore += 1;
            }
            cheer.onAnswer({ qId: uid, qType: 'essay', answered: has, answeredCount: essDone, skippedBefore });
          }
        }
        return;
      }
      if (opts?.pickOnly) {
        const nowPicked = slice.filter((e) => state.picks.get(e.uid) != null).length;
        const msg = `${page + 1}부 · ${autoCount ? `${nowPicked} / ${autoCount}문제 고름` : `${slice.length}문제`} · 다 푼 뒤 「제출하기」를 누르세요`;
        for (const p of paperHost.querySelectorAll('.dq-progress')) p.textContent = msg;
        if (cheer && opts.uid != null) {
          let skippedBefore = 0;
          const qi = Number(opts.qIndex) || 0;
          for (let k = 0; k < qi; k++) {
            if (state.picks.get(slice[k].uid) == null) skippedBefore += 1;
          }
          cheer.onAnswer({ qId: opts.uid, qType: 'choice', answered: opts.answered, answeredCount: nowPicked, skippedBefore });
        }
        return;
      }
      paint(false);
    };
    slice.forEach((entry, idx) => {
      if (entry.groupTitle && entry.groupTitle !== lastGroup) {
        lastGroup = entry.groupTitle;
        blocks.push(el('h3.p-group', { text: entry.groupTitle }));
      }
      const hist = getHistory(entry);
      const b = buildQuestionBlock(entry, idx + 1, state, graded, onRedraw, {
        subjectCode: code,
        perQStr,
        status: evaluateItem(hist),
        justEarned: state.justEarned.has(entry.uid),
        justRecovered: state.justRecovered.has(entry.uid),
        justXp: state.justRecovered.get(entry.uid) || state.justEarned.get(entry.uid) || 0,
        history: hist,
      });
      blocks.push(b);
      inkList.push([b, entry.uid]);
    });

    const pages = a4Pages(head, blocks, 'sheet.exam-paper.dq-paper');
    paperHost.replaceChildren(pages.node, makeTools('.dq-foot-tools'));
    pages.layout();
    const pen = inkTools(paperHost, `bank.${subject.code}.${activeType}.${page}`);
    for (const [b, id] of inkList) pen.add(b, id);

    if (scrollTop) paperHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else if (prevScrollY > 0) window.scrollTo(0, prevScrollY);
  };

  const subjectTabs = el('nav.bk-subjects', { 'aria-label': '과목 선택' },
    subjects.map((s) => el(`a.bk-subj${s.code === subject.code ? '.on' : ''}`, {
      href: `#/bank/${s.code}`,
      text: s.subject,
    }))
  );

  ctx.show(
    el('div.wrap.bk-wrap.doc', {},
      subjectTabs,
      filterBar,
      wrongPdfBar,
      pagerTop,
      paperHost,
      pagerBot
    )
  );
  const syncHistory = () => {
    loadRecords({ fast: true }).then((recData) => {
      if (!paperHost.isConnected) return;
      if (recData?.records?.length) {
        applyRecords(recData.records);
        paint(false);
      }
    }).catch(() => {});
  };
  paint();
  syncHistory();
  const unsub = subscribeCloud((ev) => {
    if (!paperHost.isConnected) { unsub(); return; }
    if (ev?.source === 'ready' || ev?.source === 'records') syncHistory();
  });
  ctx.onLeave?.(() => {
    unsub();
    resetCheer();
  });
}
