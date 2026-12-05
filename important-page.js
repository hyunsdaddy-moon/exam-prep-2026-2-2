/*
 * 시험 준비 웹앱 — 중요 문제 모아보기 화면 (#/important)
 *
 * 전 과목의 예상 문제 · 실전 연습(단원 평가) · 수준 평가 · 마무리 평가 · 확인문제 중
 * 사용자가 「중요」 체크박스로 표시한 문항만 필터링해 보여 준다.
 * 목록 화면에서 체크를 해제하면 즉시 목록에서 제거되고, 0개가 되면 빈 상태 안내를 띄운다.
 */

import { el, CIRCLED } from './dom.js?v=20261205-1645';
import { getCurrentLearner, subscribeCloud } from './store.js?v=20261205-1645';
import { loadPaper } from './study.js?v=20261205-1645';
import { md, contextBlock, passageBlock, answerText } from './solve.js?v=20261205-1645';
import { choiceNotes } from './docquiz.js?v=20261205-1645';
import { syncImportant, importantCheckbox } from './important.js?v=20261205-1645';

const nfc = (s) => String(s || '').normalize('NFC');

const SOURCE_FILTERS = [
  ['all', '전체'],
  ['choice', '객관식'],
  ['essay', '서술형'],
  ['drill', '확인문제'],
];

async function loadSubjectCatalog(ctx, subject) {
  const code = subject.code;
  const docTitleByFile = new Map((subject.docs || []).map((d) => [nfc(d.file), d.title]));
  const [paper, assessData, unitsData, docquizData, drillData] = await Promise.all([
    loadPaper(ctx, subject).catch(() => ({ questions: [], groups: new Map() })),
    ctx.getJson(`data/assess/${code}.json`).catch(() => ({ rounds: {} })),
    ctx.getJson(`data/units/${code}.json`).catch(() => ({ units: [] })),
    ctx.getJson(`data/docquiz/${code}.json`).catch(() => ({ docs: {} })),
    ctx.getJson(`data/drill/${code}.json`).catch(() => ({ docs: {} })),
  ]);

  const out = [];
  const seen = new Set();
  const push = (entry) => {
    if (!entry.id || seen.has(entry.id)) return;
    seen.add(entry.id);
    out.push(entry);
  };

  // 1) 실전 연습 · 단원 평가 (units)
  for (const u of unitsData.units || []) {
    const groupsMap = new Map((u.groups || []).map((g) => [g.id, g]));
    const label = u.short || u.title || u.id;
    let cNo = 0;
    let eNo = 0;
    for (const q of u.questions || []) {
      const no = q.no || (q.type === 'choice' ? ++cNo : ++eNo);
      push({
        id: q.id,
        subject,
        source: 'units',
        sourceLabel: `실전 연습 · ${label}`,
        noLabel: q.type === 'essay' ? `서술형 ${no}번` : `${no}번`,
        kind: q.type === 'choice' ? 'choice' : 'essay',
        group: groupsMap.get(q.group) || null,
        q,
      });
    }
  }

  // 2) 마무리 평가 (docquiz)
  for (const [file, quiz] of Object.entries(docquizData.docs || {})) {
    const docTitle = docTitleByFile.get(nfc(file)) || quiz.title || file;
    let cNo = 0;
    let eNo = 0;
    for (const q of quiz.questions || []) {
      const no = q.type === 'choice' ? ++cNo : ++eNo;
      push({
        id: q.id,
        subject,
        source: 'docquiz',
        sourceLabel: `마무리 평가 · ${docTitle}`,
        noLabel: q.type === 'essay' ? `서술형 ${no}번` : `${no}번`,
        kind: q.type === 'choice' ? 'choice' : 'essay',
        group: null,
        q: {
          ...q,
          subject: subject.subject,
          answer: q.type === 'choice' ? (Array.isArray(q.answer) ? q.answer : [q.answer]) : null,
          modelAnswer: q.modelAnswer || q.model || '',
        },
      });
    }
  }

  // 3) 수준 평가 (assess)
  const roundLabel = { d1: '1차 진단평가', d2: '2차 성취평가' };
  for (const [rid, r] of Object.entries(assessData.rounds || {})) {
    const groupsMap = new Map((r.groups || []).map((g) => [g.id, g]));
    let cNo = 0;
    let eNo = 0;
    for (const q of r.questions || []) {
      const no = q.no || (q.type === 'choice' ? ++cNo : ++eNo);
      push({
        id: q.id,
        subject,
        source: 'assess',
        sourceLabel: `수준 평가 · ${roundLabel[rid] || rid}`,
        noLabel: q.type === 'essay' ? `서술형 ${no}번` : `${no}번`,
        kind: q.type === 'choice' ? 'choice' : 'essay',
        group: groupsMap.get(q.group) || null,
        q,
      });
    }
  }

  // 4) 예상 문제 (paper)
  for (const q of paper.questions || []) {
    push({
      id: q.id,
      subject,
      source: 'paper',
      sourceLabel: '예상 문제',
      noLabel: q.type === 'essay' ? `서술형 ${q.no}번` : `${q.no}번`,
      kind: q.type === 'choice' ? 'choice' : 'essay',
      group: paper.groups.get(q.group) || null,
      q,
    });
  }

  // 5) 확인 문제 (drill)
  for (const [file, sets] of Object.entries(drillData.docs || {})) {
    const docTitle = docTitleByFile.get(nfc(file)) || file;
    for (const set of sets || []) {
      const title = [docTitle, set.title || set.label].filter(Boolean).join(' · ');
      (set.items || []).forEach((it, idx) => {
        push({
          id: it.id,
          subject,
          source: 'drill',
          sourceLabel: `확인문제 · ${title}`,
          noLabel: `${idx + 1}번`,
          kind: 'drill',
          drillKind: it.k || 'qa',
          group: null,
          q: it,
        });
      });
    }
  }

  return out;
}

/** 확인문제 문장 안의 **굵게** · [[빈칸]] 렌더링 */
function renderDrillBody(it) {
  const wrap = el('div.md.imp-stem');
  const parts = String(it.q || '').split(/(\[\[[^\]]+\]\]|\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('[[') && part.endsWith(']]')) {
      const ans = part.slice(2, -2);
      const btn = el('button.bk-blank', {
        type: 'button',
        text: '빈칸 보기',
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

/** 중요 문제 카드 1개 */
function buildImportantCard(entry, onUncheck) {
  const { id, subject, sourceLabel, noLabel, kind, drillKind, group, q } = entry;
  const check = importantCheckbox(id, {
    subject: subject.code,
    compact: true,
    onToggle: (on) => {
      if (!on) onUncheck(id);
    },
  });

  const head = el('div.imp-card-head', {},
    el('span.imp-badge', { text: sourceLabel }),
    el('span.imp-no', { text: noLabel }),
    q.level && q.level !== '서술형' ? el('span.imp-level', { text: `[${q.level}]` }) : null,
    el('span.imp-head-right', {}, check)
  );

  const body = el('div.imp-card-body');
  if (kind === 'drill') {
    body.append(renderDrillBody(q));
    if (drillKind === 'ox') {
      const ans = String(q.a || '').toUpperCase();
      const result = el('p.imp-ox-result');
      const btns = ['O', 'X'].map((v) => el('button.bk-ox-btn', {
        type: 'button',
        text: v,
        onclick: () => {
          const right = v === ans;
          btns.forEach((b, i) => {
            const val = i === 0 ? 'O' : 'X';
            b.classList.toggle('on', v === val);
            b.classList.toggle('ok', ans === val);
            b.classList.toggle('ng', v === val && !right);
          });
          result.textContent = right ? `정답 (${ans})` : `오답 · 정답 ${ans}`;
          result.className = `imp-ox-result ${right ? 'ok' : 'ng'}`;
        },
      }));
      body.append(el('div.bk-ox-row', {}, btns), result);
      if (q.why) {
        body.append(el('details.imp-ans', {}, el('summary', { text: '정답 및 해설 보기' }), el('p', { text: `정답: ${ans}` }), md(q.why, 'md explain')));
      }
    } else if (drillKind !== 'blank') {
      body.append(el('details.imp-ans', {}, el('summary', { text: '정답 보기' }), md(q.a || '', 'md explain')));
    }
  } else if (kind === 'choice') {
    const ansList = Array.isArray(q.answer) ? q.answer : (q.answer != null ? [q.answer] : []);
    body.append(contextBlock(group, false) || '', passageBlock(q, false) || '', md(q.stem, 'md q-stem'));

    let picked = null;
    const verdict = el('p.imp-pick-verdict');
    const ansDetails = el('details.imp-ans', {},
      el('summary', { text: '정답 및 해설 보기' }),
      el('p.verdict-line', { text: `정답 ${answerText(ansList)}` }),
      q.explanation ? md(q.explanation, 'md explain') : '',
      q.choiceNotes || q.bogiNotes ? choiceNotes({ ...q, answer: ansList[0] }, null) : ''
    );
    const items = (q.choices || []).map((c, i) => {
      const n = i + 1;
      return el('li', {},
        el('button.p-pick', {
          type: 'button',
          'aria-label': `${n}번 고르기`,
          onclick: () => {
            picked = picked === n ? null : n;
            const right = picked != null && ansList.includes(picked);
            items.forEach((li, idx) => {
              const num = idx + 1;
              li.classList.toggle('on', num === picked);
              li.classList.toggle('answer', picked != null && ansList.includes(num));
              li.classList.toggle('miss', picked != null && num === picked && !ansList.includes(num));
              li.querySelector('.p-mark').textContent = num === picked ? String(num) : CIRCLED[idx];
            });
            if (picked == null) {
              verdict.textContent = '';
              verdict.className = 'imp-pick-verdict';
            } else {
              verdict.textContent = right ? `정답입니다! (${answerText(ansList)})` : `아쉬워요 · 정답 ${answerText(ansList)}`;
              verdict.className = `imp-pick-verdict ${right ? 'ok' : 'ng'}`;
              ansDetails.open = true;
            }
          },
        }, el('span.p-mark', { text: CIRCLED[i] }), md(c, 'md p-text'))
      );
    });
    body.append(el('ol.p-choices.p-choose', {}, items), verdict, ansDetails);
  } else {
    body.append(contextBlock(group, false) || '', passageBlock(q, false) || '', md(q.stem, 'md q-stem'));
    const modelText = q.modelAnswer || q.model || '';
    body.append(
      el('details.imp-ans', {},
        el('summary', { text: '모범 답안 보기' }),
        modelText ? md(modelText, 'md explain') : el('p.meta', { text: '모범 답안이 없습니다.' }),
        q.keywords?.length ? el('p.dq-keys', { text: `꼭 들어갈 말: ${q.keywords.join(' · ')}` }) : null
      )
    );
  }

  return el('article.imp-card', { 'data-q-id': id }, head, body);
}

export async function renderImportant(ctx, exam, query) {
  document.title = `중요 문제 — ${exam.title}`;
  ctx.setNav('important');
  const learner = getCurrentLearner();
  const subjects = exam.subjects || [];

  let selSub = subjects.some((s) => s.code === query.get('s')) ? query.get('s') : 'all';
  let selKind = SOURCE_FILTERS.some(([k]) => k === query.get('k')) ? query.get('k') : 'all';

  const heroTitle = el('h1');
  const heroSub = el('p.sub');
  const filterHost = el('div.filter-bar');
  const listHost = el('div.imp-list-host', {}, el('p.loading', { text: '중요 문제를 불러오는 중…' }));

  ctx.show(
    el('section.hero', {},
      el('p.eyebrow', { text: `${learner} · 중요 문제` }),
      heroTitle,
      heroSub,
      el('div.hero-actions', {},
        el('a.pill', { href: '#/bank', text: '문제은행' }),
        el('a.pill.ghost', { href: '#/units', text: '실전 연습' }),
        el('a.pill.ghost', { href: '#/notes', text: '오답 노트' })
      )
    ),
    el('div.wrap', {}, filterHost, listHost)
  );

  const [importantSet, catalogs] = await Promise.all([
    syncImportant({ fast: true }),
    Promise.all(subjects.map((s) => loadSubjectCatalog(ctx, s))),
  ]);
  if (!listHost.isConnected) return;
  const allEntries = catalogs.flat();

  let activeIds = new Set(importantSet);

  const paint = () => {
    const starred = allEntries.filter((e) => activeIds.has(e.id));
    const total = starred.length;

    heroTitle.textContent = total ? `중요 문제 ${total}개` : '표시할 중요 문제가 없습니다';
    heroSub.textContent = total
      ? '중요 표시한 문제만 모아 복습할 수 있습니다. 체크를 해제하면 목록에서 바로 빠집니다.'
      : '각 문제의 ☆ 중요 체크박스를 누르면 여기에 따로 모아 볼 수 있습니다.';

    const bySubCount = new Map(subjects.map((s) => [s.code, 0]));
    const byKindCount = { all: total, choice: 0, essay: 0, drill: 0 };
    for (const e of starred) {
      bySubCount.set(e.subject.code, (bySubCount.get(e.subject.code) || 0) + 1);
      if (byKindCount[e.kind] != null) byKindCount[e.kind] += 1;
    }

    if (selSub !== 'all' && (bySubCount.get(selSub) || 0) === 0) selSub = 'all';

    filterHost.hidden = total === 0;
    filterHost.replaceChildren(
      el('div.chips', {},
        el('button.chip.pick', {
          type: 'button',
          'aria-pressed': String(selSub === 'all'),
          text: `모든 과목 ${total}`,
          onclick: () => { selSub = 'all'; paint(); },
        }),
        ...subjects.map((s) => {
          const cnt = bySubCount.get(s.code) || 0;
          return el('button.chip.pick', {
            type: 'button',
            'aria-pressed': String(selSub === s.code),
            text: `${s.subject} ${cnt}`,
            disabled: cnt === 0 && selSub !== s.code,
            onclick: () => { selSub = s.code; paint(); },
          });
        })
      ),
      el('div.segment', { role: 'group', 'aria-label': '유형으로 거르기' },
        SOURCE_FILTERS.map(([k, label]) => el('button', {
          type: 'button',
          text: `${label} ${byKindCount[k]}`,
          'aria-pressed': String(selKind === k),
          onclick: () => { selKind = k; paint(); },
        }))
      )
    );

    if (total === 0) {
      listHost.replaceChildren(
        el('section.section.imp-empty', {},
          el('p.imp-empty-icon', { 'aria-hidden': 'true', text: '☆' }),
          el('h2', { text: '표시할 중요 문제가 없습니다' }),
          el('p.note', { text: '실전 연습, 문제은행, 마무리 평가, 확인문제, 오답 노트에서 다시 보고 싶은 문제의 「중요」 체크박스를 선택해 보세요.' }),
          el('div.hero-actions', {},
            el('a.pill', { href: '#/bank', text: '문제은행에서 문제 고르기' }),
            el('a.pill.ghost', { href: '#/units', text: '실전 연습으로 가기' })
          )
        )
      );
      return;
    }

    const visible = starred.filter((e) => (selSub === 'all' || e.subject.code === selSub) && (selKind === 'all' || e.kind === selKind));
    if (!visible.length) {
      listHost.replaceChildren(
        el('section.section.imp-empty', {},
          el('p.note', { text: '선택한 과목·유형에 해당하는 중요 문제가 없습니다.' }),
          el('button.pill.ghost.small', { type: 'button', text: '전체 중요 문제 보기', onclick: () => { selSub = 'all'; selKind = 'all'; paint(); } })
        )
      );
      return;
    }

    const onUncheck = (removedId) => {
      activeIds.delete(removedId);
      paint();
    };

    const grouped = subjects
      .map((s) => ({ subject: s, items: visible.filter((e) => e.subject.code === s.code) }))
      .filter((g) => g.items.length > 0);

    listHost.replaceChildren(
      ...grouped.map((g) =>
        el('section.section', {},
          el('div.section-head.row', {},
            el('h2', { text: `${g.subject.subject} · ${g.items.length}문제` }),
            el('a.pill.ghost.small', { href: `#/bank/${g.subject.code}?type=important`, text: '문제은행에서 시험지로 풀기' })
          ),
          el('div.imp-cards', {}, g.items.map((entry) => buildImportantCard(entry, onUncheck)))
        )
      )
    );
  };

  paint();

  const unsub = subscribeCloud((ev) => {
    if (!listHost.isConnected) { unsub(); return; }
    if (ev?.source === 'ready' || ev?.source === 'records') {
      void syncImportant({ fast: true }).then((nextSet) => {
        if (!listHost.isConnected) return;
        activeIds = new Set(nextSet);
        paint();
      });
    }
  });
  ctx.onLeave?.(() => unsub());
}
