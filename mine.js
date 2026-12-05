/*
 * 시험 준비 웹앱 — 나의 진도 (#/mine) · 첫 화면의 진도 상자
 *
 * 문현 · 문종배 두 사람(지금 참여자가 다른 사람이면 그 사람도)의 진도를 한 장에 나란히 보여 준다.
 * 공부하기(개념 읽기)는 제외하고, 실제로 문제를 푼 기록(확인문제 · 실전 연습 · 마무리 평가)만으로
 * 과목 진도율(푼 문제 수 / 전체 문제 수)을 계산한다.
 *
 * 기록은 새로 만들지 않고 읽기만 한다.
 */

import { el } from './dom.js?v=20261205-1637';
import { dday } from './progress.mjs?v=20261205-1637';
import { loadSubjectSteps, pickNextStep } from './steps.js?v=20261205-1637';
import { drillMarks, drillMarksFor, syncDrillMarks } from './drill.js?v=20261205-1637';
import { getCurrentLearner, loadRecords } from './store.js?v=20261205-1637';
import { avatar } from './characters.js?v=20261205-1637';
import { importantCount } from './important.js?v=20261205-1637';
import { buildItemHistories, computeSubjectMetrics, computeOverallMetrics, normQ } from './scoring.mjs?v=20261205-1637';

export const WEIGHTS = { s1: 0.5, s2: 0.3, s3: 0.2 };
export const PEOPLE = ['문현', '문종배'];
const ASSESS_ROUND_2 = 2; // assess.js ROUNDS d2
const WEAK = 60;

const ratio = (a, b) => (b ? Math.min(1, a / b) : null);
const mean = (list) => {
  const v = list.filter((x) => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const pct = (x) => Math.round((x || 0) * 100);

/** 보여 줄 사람들 — 문현·문종배, 지금 참여자가 둘 중 아니면 맨 앞에 */
export function peopleToShow() {
  const me = getCurrentLearner();
  return PEOPLE.includes(me) ? [...PEOPLE] : [me, ...PEOPLE];
}

/** 과목 하나의 문제 풀이 진도 + 통합 학습 지표 (공부하기 제외) */
async function subjectRow(ctx, h, study, s, marks, historyMaps, opts = {}) {
  const info = study.bySubject.get(s.code);
  const docs = h.docsOf(s);
  const usedMarks = marks || (opts.fast ? drillMarks() : await syncDrillMarks().catch(() => drillMarks()));
  const [steps, drillData, unitsData, docquizData] = await Promise.all([
    loadSubjectSteps(ctx, s, docs, study.merged, info, { marks: usedMarks }),
    ctx.getJson(`data/drill/${s.code}.json`).catch(() => ({ docs: {} })),
    ctx.getJson(`data/units/${s.code}.json`).catch(() => ({ units: [] })),
    ctx.getJson(`data/docquiz/${s.code}.json`).catch(() => ({ docs: {} })),
  ]);
  const stateOf = new Map(info.states.map((st) => [st.id, st]));
  const concepts = h.conceptsOf(s);
  const isRead = (c) => (stateOf.get(c.id)?.state || 'unseen') !== 'unseen';
  const docRows = h.readingDocs(s).map((d) => {
    const list = concepts.filter((c) => c.doc === d.file);
    const st = steps.byDoc.get(d.file) || { drill: { done: 0, total: 0 }, quiz: null };
    return { doc: d, index: docs.indexOf(d), concepts: { read: list.filter(isRead).length, total: list.length }, drill: st.drill, quiz: st.quiz };
  });

  // 실제로 맞힌 문항 id 집합 (correct === true 만 진도율에 반영)
  const solvedIds = new Set();
  for (const a of study.merged?.attempts || []) {
    if (a.subject && a.subject !== s.code) continue;
    if (a.correct === true) solvedIds.add(normQ(a.q));
  }

  /* 1) 확인문제 (drill — 'o'로 맞힌 문항만 반영) */
  let drillDone = 0;
  let drillTotal = 0;
  const metricItems = [];
  const drillMapForSubj = new Map(historyMaps.drill);
  for (const sets of Object.values(drillData.docs || {})) {
    for (const set of sets || []) {
      for (const it of set.items || []) {
        drillTotal += 1;
        metricItems.push({ source: 'drill', id: it.id });
        const hasRec = drillMapForSubj.has(it.id);
        if (!hasRec && (usedMarks[it.id] === 'o' || usedMarks[it.id] === 'x')) {
          drillMapForSubj.set(it.id, [{ ok: usedMarks[it.id] === 'o', at: '', day: '' }]);
        }
        if (usedMarks[it.id] === 'o' || (drillMapForSubj.get(it.id) || []).some((e) => e.ok)) drillDone += 1;
      }
    }
  }
  const d1 = { done: drillDone, total: drillTotal };

  /* 2) 실전 연습 (units + 예상 문제) */
  const unitQIds = new Set();
  for (const u of unitsData.units || []) for (const q of u.questions || []) unitQIds.add(q.id);
  for (const q of info.questions || []) unitQIds.add(q.id);
  let unitDone = 0;
  for (const id of unitQIds) {
    metricItems.push({ source: 'units', id });
    if (solvedIds.has(normQ(id))) unitDone += 1;
  }
  const u1 = { done: unitDone, total: unitQIds.size };

  /* 3) 마무리 평가 (docquiz) */
  const dqIds = new Set();
  for (const qz of Object.values(docquizData.docs || {})) for (const q of qz.questions || []) dqIds.add(q.id);
  let dqDone = 0;
  for (const id of dqIds) {
    metricItems.push({ source: 'docquiz', id });
    if (solvedIds.has(normQ(id))) dqDone += 1;
  }
  const q1 = { done: dqDone, total: dqIds.size };

  const solvedTotal = d1.done + u1.done + q1.done;
  const allTotal = d1.total + u1.total + q1.total;
  const total = allTotal ? solvedTotal / allTotal : 0;

  const metrics = computeSubjectMetrics(metricItems, { q: historyMaps.q, drill: drillMapForSubj });

  const due = info.due.length;
  const quizzes = docRows.filter((r) => r.quiz);

  /* 점수 — 단원평가 최고점 평균, 없으면 마무리 평가 최고점 평균 */
  const mockBest = steps.mocks.filter((m) => m.score).map((m) => m.score.best);
  const quizBest = quizzes.filter((r) => r.quiz.score).map((r) => r.quiz.score.best);
  const score = mockBest.length
    ? { value: Math.round(mean(mockBest)), label: '단원평가' }
    : quizBest.length ? { value: Math.round(mean(quizBest)), label: '마무리 평가' } : null;

  /* 약점 — 60점 아래 */
  const weak = [
    ...quizzes.filter((r) => r.quiz.score && r.quiz.score.best < WEAK)
      .map((r) => ({ text: `「${r.doc.title}」 마무리 평가`, best: r.quiz.score.best, href: `#/s/${s.code}/${r.index}` })),
    ...steps.mocks.filter((m) => m.score && m.score.best < WEAK)
      .map((m) => ({ text: m.short, best: m.score.best, href: `#/units/${s.code}/${m.id}` })),
  ];

  return {
    s, total, score, weak, due, metrics,
    counts: { drill: d1, units: u1, docquiz: q1, solved: solvedTotal, total: allTotal },
    next: pickNextStep(s.code, docRows, steps, due),
    cells: [
      { value: ratio(d1.done, d1.total), href: `#/bank/${s.code}?type=drill`, detail: d1.total ? `${d1.done}/${d1.total}문제` : '없음' },
      { value: ratio(u1.done, u1.total), href: `#/bank/${s.code}?type=units`, detail: u1.total ? `${u1.done}/${u1.total}문제` : '없음' },
      { value: ratio(q1.done, q1.total), href: `#/bank/${s.code}?type=docquiz`, detail: q1.total ? `${q1.done}/${q1.total}문제` : '없음' },
    ],
  };
}

/** 한 사람의 전 과목 진도 + 통합 지표 */
export async function computeLearner(ctx, exam, data, h, learner, opts = {}) {
  const me = getCurrentLearner();
  const [study, marks, recData] = await Promise.all([
    h.loadStudy(ctx, exam.subjects, data.concepts, learner, opts),
    learner === me ? Promise.resolve(null) : drillMarksFor(learner, opts).catch(() => ({})),
    loadRecords(opts).catch(() => ({ records: [] })),
  ]);
  const historyMaps = buildItemHistories(recData.records || [], learner);
  const rows = await Promise.all(exam.subjects.map((s) => subjectRow(ctx, h, study, s, marks, historyMaps, opts)));
  const summary = computeOverallMetrics(rows.map((r) => r.metrics));
  return {
    learner, study, rows,
    byCode: new Map(rows.map((r) => [r.s.code, r])),
    overall: pct(mean(rows.map((r) => r.total))),
    summary,
  };
}

function meter(value, side = '') {
  const v = pct(value);
  return el(`div.my-meter${side ? `.${side}` : ''}${v >= 100 ? '.done' : ''}`, { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(v) },
    el('i', { style: `width:${v}%` }));
}

const sideOf = (i) => `p${i}`;

/** 표의 한 칸 — 사람마다 한 줄 */
function cell(list, k, href) {
  if (list.every((x) => x.row.cells[k].value == null)) return el('td.my-cell.none', {}, el('span.my-na', { text: '해당 없음' }));
  return el('td.my-cell', {},
    el('a', { href },
      list.map((x, i) => {
        const c = x.row.cells[k];
        const v = pct(c.value);
        return el(`div.my-line.${sideOf(i)}`, { title: `${x.name} · ${c.detail}` },
          el(`i.my-dot.${sideOf(i)}`),
          meter(c.value, sideOf(i)),
          el('b', { text: v >= 100 ? '✓' : `${v}%` })
        );
      }),
      el('small', { text: list.find((x) => x.isMe)?.row.cells[k].detail || list[0].row.cells[k].detail })
    )
  );
}

function legend(people, me) {
  return el('div.my-legend', {}, people.map((p, i) => el('span', {}, el(`i.my-dot.${sideOf(i)}`), p.learner === me ? `${p.learner}(나)` : p.learner)));
}

/* ── #/mine ─────────────────────────── */
/**
 * @param h  app.js 의 도움 함수들 { docsOf, readingDocs, conceptsOf, loadStudy, renderNavLearner, setNav, show, subjectIcon }
 */
export async function renderMine(ctx, exam, data, h) {
  document.title = `나의 진도 — ${exam.title}`;
  const me = getCurrentLearner();
  const names = peopleToShow();
  const people = await Promise.all(names.map((n) => computeLearner(ctx, exam, data, h, n, { fast: true })));
  const mine = people.find((p) => p.learner === me) || people[0];
  h.renderNavLearner(mine.study.learners.map((l) => l.name));
  h.setNav(null);
  const left = dday(mine.study.examDate, mine.study.today);
  const slowest = [...mine.rows].sort((a, b) => a.total - b.total).find((r) => r.next);
  const weak = mine.rows.flatMap((r) => r.weak.map((w) => ({ ...w, subject: r.s.subject }))).sort((a, b) => a.best - b.best);
  const dueRows = mine.rows.filter((r) => r.due > 0 || (r.metrics?.pendingWrongCount || 0) > 0);
  const subjects = [...mine.rows].sort((a, b) => a.metrics.compositeScore - b.metrics.compositeScore).map((r) => r.s);

  const gradeBadge = (g, score) => el(`span.my-grade.${g.cls}`, {
    title: `종합 ${score}점 · ${g.label}`,
    text: `${g.grade}`,
  });

  h.show(
    el('section.hero.my-hero', {},
      el('p.eyebrow', { text: left ? `시험까지 ${left.label}` : '시험일은 첫 화면에서 정할 수 있습니다' }),
      el('h1', { text: '나의 진도' }),
      el('div.my-people', {}, people.map((p, i) => {
        const sm = p.summary;
        const accStr = sm.accuracy != null ? `${Math.round(sm.accuracy)}%` : '—';
        const recStr = sm.recoveryRate != null ? `${Math.round(sm.recoveryRate)}%` : '—';
        return el(`div.my-person.${sideOf(i)}${p.learner === me ? '.me' : ''}`, {},
          avatar(p.learner, 'sm'),
          el('span.my-person-name', { text: p.learner === me ? `${p.learner}(나)` : p.learner }),
          el('div.my-grade-row', {},
            gradeBadge(sm.grade, sm.compositeScore),
            el('b.my-comp-score', { text: `${Math.round(sm.compositeScore)}점` }),
            el('span.my-grade-lbl', { text: sm.grade.label })
          ),
          el('div.my-big', {}, el('b', { text: String(p.overall) }), el('span', { text: '%' })),
          meter(p.overall / 100, sideOf(i)),
          el('div.my-metrics-mini', {},
            el('span', { text: `진도 ${p.overall}%` }),
            el('span', { text: `정답률 ${accStr}` }),
            el('span', { text: `오답극복 ${recStr}` })
          ),
          el('div.my-xp-pill', { title: `기본 정답 + 오답 극복 보너스 누적 포인트` },
            el('b', { text: `🏆 ${sm.xp.toLocaleString()}pt` }),
            sm.bonusXp > 0 ? el('span.my-xp-bonus', { text: `🔥 +${sm.bonusXp.toLocaleString()}pt` }) : null
          )
        );
      })),
      el('p.sub', { text: '종합 점수 = 진도율 50% + 정답률 30% + 오답극복률 20% · 오답 재도전 극복 시 +3pt(다른 날 완전 정복 +5pt)' }),
      !mine.study.ok ? el('p.save-warn', { text: '서버에서 기록을 읽지 못했습니다. 이 브라우저에 보관된 것만 보입니다.' }) : null
    ),
    el('div.wrap', {},
      slowest
        ? el('a.next-step', { href: slowest.next.href },
            el('span.next-label', { text: `${me} 지금 할 일` }),
            el('b', { text: `${slowest.s.subject} · ${slowest.next.step} ${slowest.next.text}` }),
            el('span.more', { text: '바로 가기 →' })
          )
        : null,

      el('section.section', {},
        el('div.section-head', {},
          el('h2', { text: '과목별 문제 풀이 진도' }),
          el('p', { text: `칸을 누르면 문제은행의 해당 유형으로 갑니다. 아래 작은 글씨는 ${mine.learner}의 푼 문제 수이며, 진도가 낮은 과목이 위에 옵니다.` }),
          legend(people, me)
        ),
        el('div.my-table-wrap', {},
          el('table.my-table', {},
            el('thead', {}, el('tr', {},
              el('th', { text: '과목' }), el('th', { text: '확인문제' }), el('th', { text: '실전 연습' }), el('th', { text: '마무리 평가' }), el('th', { text: '종합 · 등급' })
            )),
            el('tbody', {}, subjects.map((s) => {
              const list = people.map((p) => ({ name: p.learner, isMe: p.learner === me, row: p.byCode.get(s.code) }));
              const myRow = list.find((x) => x.isMe)?.row || list[0].row;
              const mm = myRow.metrics;
              return el('tr', {},
                el('th.my-subj', { scope: 'row' },
                  el('a', { href: `#/s/${s.code}` }, h.subjectIcon(s, 'my-subj-icon'),
                    el('span', {}, el('b', { text: s.subject }),
                      list.map((x, i) => el(`small.my-subj-pct.${sideOf(i)}`, { text: `${x.name} ${pct(x.row.total)}%` }))))
                ),
                [0, 1, 2].map((k) => cell(list, k, list[0].row.cells[k].href)),
                el('td.my-score', {},
                  list.map((x, i) => {
                    const m = x.row.metrics;
                    const tip = `${x.name} · 진도 ${Math.round(m.progress)}% · 정답률 ${m.accuracy != null ? `${Math.round(m.accuracy)}%` : '—'} · 오답극복 ${m.wrongTotal ? `${m.recoveredCount}/${m.wrongTotal}` : '오답 없음'} · ${m.xp}pt`;
                    return el(`div.my-score-line.${sideOf(i)}`, { title: tip },
                      el(`i.my-dot.${sideOf(i)}`),
                      el(`span.my-grade.sm.${m.grade.cls}`, { text: m.grade.grade }),
                      el('b', { text: `${Math.round(m.compositeScore)}점` })
                    );
                  }),
                  el('div.my-score-sub', {},
                    mm.accuracy != null ? el('small', { text: `정답률 ${Math.round(mm.accuracy)}%` }) : null,
                    mm.pendingWrongCount > 0
                      ? el('a.my-retry-link', { href: `#/bank/${s.code}?type=wrong`, text: `🔥 오답 ${mm.pendingWrongCount}` })
                      : (mm.wrongTotal > 0 ? el('small.my-all-clear', { text: '✓ 오답극복' }) : null)
                  )
                )
              );
            }))
          )
        )
      ),

      el('section.section', {},
        el('div.section-head', {}, el('h2', { text: `${me} 다시 볼 곳` }), el('p', { text: `${WEAK}점 아래로 나온 평가와 오늘 복습할 오답입니다.` })),
        el('div.grid.my-weak-grid', {},
          el('div.card', {},
            el('div.role', { text: `${WEAK}점 아래` }),
            weak.length
              ? el('ul.my-list', {}, weak.map((w) => el('li', {}, el('a', { href: w.href }, el('span', { text: `${w.subject} · ${w.text}` }), el('b.my-low', { text: `${w.best}점` })))))
              : el('p.db-muted', { text: '없습니다 ✓' })
          ),
          el('div.card', {},
            el('div.role', { text: '🔥 다시 풀 오답 (극복 시 +3pt 보너스)' }),
            dueRows.length
              ? el('ul.my-list', {}, dueRows.map((r) => {
                  const cnt = r.metrics?.pendingWrongCount || r.due;
                  const href = r.metrics?.pendingWrongCount > 0 ? `#/bank/${r.s.code}?type=wrong` : `#/s/${r.s.code}/review`;
                  return el('li', {}, el('a', { href }, el('span', { text: r.s.subject }), el('b.my-low', { text: `${cnt}문제 →` })));
                }))
              : el('p.db-muted', { text: '남은 오답이 없습니다 ✓' })
          )
        )
      ),

      el('p.my-foot', {}, '점수·틀린 문제까지 자세히 비교하려면 ', el('a', { href: '#/dashboard', text: '⚔️ 함께 비교' }), ' · ', el('a', { href: '#/versus', text: '대결' }))
    )
  );
}

/* ── 첫 화면 학습 대시보드 + 진도 비교 ─────────────────────────── */

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}, ...children) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
  for (const c of children.flat()) if (c != null) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}

/** 직관적인 원형 진도율 게이지 (SVG 도넛 링) */
function circularGauge(percent, { size = 128, stroke = 11, label = '전체 진도' } = {}) {
  const p = Math.max(0, Math.min(100, Math.round(percent || 0)));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - p / 100);
  const gradId = `hd-gauge-${Math.random().toString(36).slice(2, 7)}`;
  const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: 'hd-gauge-svg', 'aria-hidden': 'true' },
    svgEl('defs', {},
      svgEl('linearGradient', { id: gradId, x1: '0%', y1: '0%', x2: '100%', y2: '100%' },
        svgEl('stop', { offset: '0%', 'stop-color': '#2563eb' }),
        svgEl('stop', { offset: '100%', 'stop-color': '#06b6d4' })
      )
    ),
    svgEl('circle', { class: 'hd-gauge-track', cx: size / 2, cy: size / 2, r, 'stroke-width': stroke, fill: 'none' }),
    svgEl('circle', {
      class: 'hd-gauge-fill',
      cx: size / 2,
      cy: size / 2,
      r,
      'stroke-width': stroke,
      fill: 'none',
      stroke: `url(#${gradId})`,
      'stroke-dasharray': c.toFixed(2),
      'stroke-dashoffset': offset.toFixed(2),
      transform: `rotate(-90 ${size / 2} ${size / 2})`,
    })
  );
  return el('div.hd-gauge', { role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(p) },
    svg,
    el('div.hd-gauge-center', {},
      el('b.hd-gauge-val', {}, String(p), el('span', { text: '%' })),
      el('small', { text: label })
    )
  );
}

/** 세련된 가로 프로그레스 바 */
function dashBar(percent, tone = 'blue') {
  const p = Math.max(0, Math.min(100, Math.round(percent || 0)));
  return el(`div.hd-bar.${tone}`, { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(p) },
    el('i', { style: `width:${p}%` })
  );
}

function nextGradeHint(score) {
  const s = Math.round(score || 0);
  if (s <= 0) return '문제를 풀기 시작하면 종합점수와 등급이 바로 올라가요.';
  if (s >= 90) return '최고 등급 S를 달성했어요! 지금 페이스를 유지해 보세요.';
  if (s >= 80) return `최고 등급 S까지 ${90 - s}점 남았어요.`;
  if (s >= 70) return `A등급까지 ${80 - s}점 남았어요.`;
  if (s >= 60) return `B등급까지 ${70 - s}점 남았어요.`;
  return `C등급까지 ${60 - s}점 남았어요.`;
}

/**
 * 첫 화면 핵심 대시보드(종합점수 중심 벤토 카드 + 가족 진도 비교)를 생성한다.
 * 자리부터 즉시 그려 레이아웃 흔들림을 막고, 계산 완료 시 데이터를 채운다.
 */
export function homeDashboard(ctx, exam, data, study, h) {
  const me = getCurrentLearner();

  // 핵심 대시보드 4개 카드 슬롯
  const scoreCard = el('article.hd-card.hd-score-card', { 'aria-label': '종합점수' },
    el('div.hd-score-top', {},
      el('span.hd-score-kicker', { text: `${me} · 종합 학습 점수` }),
      el('span.hd-grade-chip.g-d', { text: '계산 중' })
    ),
    el('div.hd-score-main', {},
      el('strong.hd-score-num', { text: '—' }),
      el('span.hd-score-unit', { text: '/ 100점' })
    ),
    el('p.hd-score-hint', { text: '학습 기록을 불러와 종합점수를 계산하고 있습니다…' })
  );

  const progressCard = el('article.hd-card.hd-progress-card', { 'aria-label': '학습 진도율' },
    el('div.hd-card-head', {},
      el('h2', { text: '학습 진도율' }),
      el('a.hd-card-link', { href: '#/mine', text: '상세 보기' })
    ),
    el('div.hd-progress-body', {},
      circularGauge(study?.overall || 0),
      el('div.hd-progress-bars', {}, el('p.db-muted', { text: '영역별 진도 계산 중…' }))
    )
  );

  const accuracyCard = el('article.hd-card.hd-metric-card', { 'aria-label': '정답률과 오답 극복' },
    el('div.hd-card-head', {},
      el('h2', { text: '정확도 · 오답 극복' }),
      el('span.hd-chip-subtle', { text: '누적 분석' })
    ),
    el('div.hd-metric-body', {}, el('p.db-muted', { text: '지표 계산 중…' }))
  );

  const focusCard = el('article.hd-card.hd-focus-card', { 'aria-label': '오늘 집중할 학습' },
    el('div.hd-card-head', {},
      el('h2', { text: '집중 복습 · 다음 할 일' }),
      el('a.hd-card-link', { href: '#/important', text: '중요 문제' })
    ),
    el('div.hd-focus-body', {}, el('p.db-muted', { text: '추천 학습 찾는 중…' }))
  );

  const compareBody = el('div.my-home-body', {}, el('p.db-muted', { text: '함께 공부하는 참여자 진도를 불러오는 중…' }));
  const compareSection = el('section.my-home', {},
    el('div.wrap', {},
      el('a.my-home-card', { href: '#/mine' },
        el('div.my-home-head', {}, el('h2', { text: '함께 보는 과목별 진도' }), el('span.more', { text: '나의 진도 자세히 보기' })),
        compareBody
      )
    )
  );

  const grid = el('section.hd-section', {},
    el('div.wrap', {},
      el('div.hd-bento', {},
        scoreCard,
        el('div.hd-right', {},
          progressCard,
          el('div.hd-subgrid', {}, accuracyCard, focusCard)
        )
      )
    )
  );

  const root = el('div.hd-root', {}, grid);

  Promise.all(peopleToShow().map((n) => computeLearner(ctx, exam, data, h, n, { fast: true }))).then((people) => {
    if (!root.isConnected) return;
    const mine = people.find((p) => p.learner === me) || people[0];
    const sm = mine.summary;
    const compScore = Math.round(sm.compositeScore);
    const progPct = Math.round(sm.progress);
    const accVal = sm.accuracy != null ? Math.round(sm.accuracy) : null;
    const recVal = sm.recoveryRate != null ? Math.round(sm.recoveryRate) : null;

    // 전 과목 영역별 합산
    const agg = { drillDone: 0, drillTotal: 0, unitDone: 0, unitTotal: 0, dqDone: 0, dqTotal: 0, solved: 0, total: 0, pendingWrong: 0 };
    for (const r of mine.rows) {
      if (r.counts) {
        agg.drillDone += r.counts.drill.done;
        agg.drillTotal += r.counts.drill.total;
        agg.unitDone += r.counts.units.done;
        agg.unitTotal += r.counts.units.total;
        agg.dqDone += r.counts.docquiz.done;
        agg.dqTotal += r.counts.docquiz.total;
        agg.solved += r.counts.solved;
        agg.total += r.counts.total;
      }
      agg.pendingWrong += r.metrics?.pendingWrongCount || 0;
    }

    // 1) 핵심 종합점수 카드
    scoreCard.replaceChildren(
      el('div.hd-score-top', {},
        el('div.hd-score-who', {},
          avatar(mine.learner, 'xs'),
          el('span.hd-score-kicker', { text: `${mine.learner} · 종합 학습 점수` })
        ),
        el(`span.hd-grade-chip.${sm.grade.cls}`, { text: `${sm.grade.grade}등급 · ${sm.grade.label}` })
      ),
      el('div.hd-score-main', {},
        el('strong.hd-score-num', { text: String(compScore) }),
        el('div.hd-score-side', {},
          el('span.hd-score-unit', { text: '/ 100점' }),
          el('span.hd-score-xp', { text: `누적 ${sm.xp.toLocaleString()}pt` })
        )
      ),
      el('p.hd-score-hint', { text: nextGradeHint(sm.compositeScore) }),
      el('div.hd-score-breakdown', {},
        el('div.hd-bd-item', {},
          el('div.hd-bd-head', {}, el('span', { text: '진도율 (50%)' }), el('b', { text: `${progPct}%` })),
          dashBar(progPct, 'sky')
        ),
        el('div.hd-bd-item', {},
          el('div.hd-bd-head', {}, el('span', { text: '정답률 (30%)' }), el('b', { text: accVal != null ? `${accVal}%` : '—' })),
          dashBar(accVal || 0, 'emerald')
        ),
        el('div.hd-bd-item', {},
          el('div.hd-bd-head', {}, el('span', { text: '오답극복 (20%)' }), el('b', { text: recVal != null ? `${recVal}%` : '—' })),
          dashBar(recVal || 0, 'amber')
        )
      ),
      el('div.hd-score-foot', {},
        el('a.hd-score-cta', { href: '#/mine', text: '상세 성적·진도 분석' }),
        sm.bonusXp > 0
          ? el('span.hd-bonus-tag', { text: `오답 극복 보너스 +${sm.bonusXp.toLocaleString()}pt` })
          : el('span.hd-score-rule', { text: '진도 50 · 정답 30 · 극복 20' })
      )
    );

    // 2) 학습 진도율 카드 (원형 게이지 + 3개 영역 프로그레스 바)
    const drillPct = agg.drillTotal ? Math.round((agg.drillDone / agg.drillTotal) * 100) : 0;
    const unitPct = agg.unitTotal ? Math.round((agg.unitDone / agg.unitTotal) * 100) : 0;
    const dqPct = agg.dqTotal ? Math.round((agg.dqDone / agg.dqTotal) * 100) : 0;

    progressCard.replaceChildren(
      el('div.hd-card-head', {},
        el('div', {},
          el('h2', { text: '학습 진도율' }),
          el('p.hd-card-sub', { text: `전체 ${agg.total.toLocaleString()}문제 중 ${agg.solved.toLocaleString()}문제 맞힘` })
        ),
        el('a.hd-card-link', { href: '#/bank', text: '문제은행' })
      ),
      el('div.hd-progress-body', {},
        circularGauge(mine.overall, { size: 132, stroke: 12, label: '전체 진도' }),
        el('div.hd-progress-bars', {},
          el('div.hd-pb-row', {},
            el('div.hd-pb-meta', {}, el('span', { text: '확인문제' }), el('b', { text: `${drillPct}%` }), el('small', { text: `${agg.drillDone}/${agg.drillTotal}` })),
            dashBar(drillPct, 'teal')
          ),
          el('div.hd-pb-row', {},
            el('div.hd-pb-meta', {}, el('span', { text: '실전 연습' }), el('b', { text: `${unitPct}%` }), el('small', { text: `${agg.unitDone}/${agg.unitTotal}` })),
            dashBar(unitPct, 'blue')
          ),
          el('div.hd-pb-row', {},
            el('div.hd-pb-meta', {}, el('span', { text: '마무리 평가' }), el('b', { text: `${dqPct}%` }), el('small', { text: `${agg.dqDone}/${agg.dqTotal}` })),
            dashBar(dqPct, 'indigo')
          )
        )
      )
    );

    // 3) 정확도 · 오답 극복 카드
    const wrongSubj = [...mine.rows].sort((a, b) => (b.metrics?.pendingWrongCount || 0) - (a.metrics?.pendingWrongCount || 0))[0];
    const wrongHref = wrongSubj && (wrongSubj.metrics?.pendingWrongCount || 0) > 0
      ? `#/bank/${wrongSubj.s.code}?type=wrong`
      : '#/notes';

    accuracyCard.replaceChildren(
      el('div.hd-card-head', {},
        el('h2', { text: '정확도 · 오답 극복' }),
        el('span.hd-xp-badge', { text: `${sm.xp.toLocaleString()}pt` })
      ),
      el('div.hd-kpi-pair', {},
        el('div.hd-kpi', {},
          el('span.hd-kpi-label', { text: '정답률' }),
          el('strong.hd-kpi-val', { text: accVal != null ? `${accVal}%` : '—' }),
          dashBar(accVal || 0, 'emerald')
        ),
        el('div.hd-kpi', {},
          el('span.hd-kpi-label', { text: '오답극복률' }),
          el('strong.hd-kpi-val', { text: recVal != null ? `${recVal}%` : '—' }),
          dashBar(recVal || 0, 'amber')
        )
      ),
      el('p.hd-card-foot', {},
        sm.wrongTotal > 0
          ? `틀린 ${sm.wrongTotal}문제 중 ${sm.recoveredCount}문제 극복`
          : '틀린 문제를 다시 맞히면 극복 보너스(+3pt)가 쌓여요.'
      )
    );

    // 4) 집중 복습 · 다음 할 일 카드
    const impCnt = importantCount(mine.learner);
    const slowest = [...mine.rows].sort((a, b) => a.total - b.total).find((r) => r.next);
    const dueTotal = mine.study?.dueTotal || 0;
    const totalWrongToSolve = agg.pendingWrong || dueTotal;

    focusCard.replaceChildren(
      el('div.hd-card-head', {},
        el('h2', { text: '집중 복습 · 추천 학습' }),
        el('a.hd-card-link', { href: '#/notes', text: '오답 노트' })
      ),
      el('div.hd-quick-stats', {},
        el('a.hd-qstat.warn', { href: wrongHref },
          el('span.hd-qstat-label', { text: '다시 풀 오답' }),
          el('strong', { text: `${totalWrongToSolve}문제` })
        ),
        el('a.hd-qstat.star', { href: '#/important' },
          el('span.hd-qstat-label', { text: '중요 표시' }),
          el('strong', { text: `${impCnt}문제` })
        )
      ),
      slowest
        ? el('a.hd-next-cta', { href: slowest.next.href },
            el('div', {},
              el('small', { text: '지금 추천 학습' }),
              el('b', { text: `${slowest.s.subject} · ${slowest.next.text}` })
            ),
            el('span.hd-next-arrow', { 'aria-hidden': 'true', text: '›' })
          )
        : el('p.hd-card-foot', { text: '모든 과목의 기본 단계를 고르게 진행하고 있어요!' })
    );

    // 5) 하단 함께 보는 과목별 진도 비교 카드
    compareBody.replaceChildren(
      el('div.my-home-people', {}, people.map((p, i) =>
        el(`div.my-home-person.${sideOf(i)}${p.learner === me ? '.me' : ''}`, {},
          el('div.my-home-top', {},
            avatar(p.learner, 'sm'),
            el('span.my-person-name', { text: p.learner === me ? `${p.learner}(나)` : p.learner }),
            el(`span.my-grade.sm.${p.summary.grade.cls}`, { text: p.summary.grade.grade, title: `종합 ${p.summary.compositeScore}점` }),
            el('span.my-home-comp', { text: `${Math.round(p.summary.compositeScore)}점` }),
            el('b.my-home-num', { text: `${p.overall}%` })
          ),
          meter(p.overall / 100, sideOf(i)),
          el('ul.my-home-subjects', {}, p.rows.map((r) =>
            el('li', { title: `${r.s.subject} · 진도 ${pct(r.total)}% · 종합 ${Math.round(r.metrics.compositeScore)}점(${r.metrics.grade.grade})` },
              el('span', { text: r.s.subject }),
              meter(r.total, sideOf(i)),
              el('b', { text: `${pct(r.total)}` })
            )))
        )
      )),
      el('p.my-home-note', { text: '종합 등급 = 진도율 50% + 정답률 30% + 오답극복률 20% · 오답 극복 시 보너스 포인트(+3pt~+8pt)' })
    );
  }).catch(() => {
    compareBody.replaceChildren(el('p.db-muted', { text: '진도를 세지 못했습니다. 새로 고쳐 주세요.' }));
  });

  return { dashboard: root, compare: compareSection };
}

/** 하위 호환용 래퍼 */
export function homeProgress(ctx, exam, data, h) {
  return homeDashboard(ctx, exam, data, null, h).compare;
}
