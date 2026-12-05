/*
 * 시험 준비 웹앱 — 문제은행 (#/bank · #/bank/<과목 코드>)
 *
 * 확인문제(drill) · 실전 연습(units) · 마무리 평가(docquiz) 세 가지 문제 데이터를
 * 과목별로 한데 모아 마무리 평가와 같은 A4 2단 시험지 양식으로 보고 바로 풀어 보는 화면.
 */

import { el, CIRCLED, a4Pages } from './dom.js?v=20261205-1254';
import { renderMarkdown } from './markdown.js?v=20261205-1254';
import { getCurrentLearner } from './store.js?v=20261205-1254';
import { choiceNotes } from './docquiz.js?v=20261205-1254';
import { passageBlock } from './solve.js?v=20261205-1254';
import { inkTools } from './ink.js?v=20261205-1254';

const PAGE_SIZE = 15;
const SOURCE_META = {
  all: { label: '전체' },
  drill: { label: '확인문제' },
  units: { label: '실전 연습' },
  docquiz: { label: '마무리 평가' },
};

const nfc = (s) => String(s || '').normalize('NFC');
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

/** 시험지 안의 문제 1개 (article.p-q — 마무리 평가와 같은 A4 2단 양식) */
function buildQuestionBlock(entry, displayNo, state, onRedraw) {
  const { source, kind, item } = entry;
  const label = kind === 'essay' ? `서술형 ${displayNo}.` : `${displayNo}.`;
  const stemNode = source === 'drill' ? renderDrillText(item.q, state.revealAll && kind === 'blank') : md(item.stem);
  const levelNode = item.level && item.level !== '서술형' ? el('span.p-points', { text: `[${item.level}]` }) : null;
  const passage = source !== 'drill' ? (passageBlock(item, true) || '') : '';
  const block = el(`article.p-q${kind === 'essay' ? '.essay' : ''}`, {},
    el('div.p-stem', {}, el('b.p-no', { text: label }), stemNode, levelNode),
    passage
  );
  const feedback = el('div.dq-exp');

  if (source === 'drill') {
    if (kind === 'ox') {
      const picked = state.picks.get(entry.uid);
      const shown = state.revealAll || picked != null;
      const ans = String(item.a || '').toUpperCase();
      const btns = ['O', 'X'].map((v) => el(`button.bk-ox-btn${picked === v ? '.on' : ''}${shown && ans === v ? '.ok' : ''}${shown && picked === v && picked !== ans ? '.ng' : ''}`, {
        type: 'button',
        text: v,
        onclick: () => {
          state.picks.set(entry.uid, picked === v ? null : v);
          onRedraw();
        },
      }));
      block.append(el('div.bk-ox-row', {}, btns), feedback);
      if (shown) {
        const right = picked === ans;
        block.classList.toggle('is-right', picked != null && right);
        block.classList.toggle('is-wrong', picked != null && !right);
        feedback.append(
          el('b.dq-verdict', { text: picked != null ? (right ? `정답 (${ans})` : `오답 · 정답 ${ans}`) : `정답 ${ans}` }),
          item.why ? md(item.why) : ''
        );
      }
    } else if (kind !== 'blank') {
      const open = state.revealAll || state.open.has(entry.uid);
      block.append(
        el('div.bk-qa-bar', {}, el('button.dq-btn', {
          type: 'button',
          text: open ? '정답 숨기기' : '정답 보기',
          onclick: () => {
            if (state.open.has(entry.uid)) state.open.delete(entry.uid);
            else state.open.add(entry.uid);
            onRedraw();
          },
        })),
        feedback
      );
      if (open) {
        feedback.append(el('b.dq-verdict', { text: '정답' }), md(item.a || ''));
      }
    }
    return block;
  }

  if (kind === 'choice') {
    const picked = state.picks.get(entry.uid);
    const graded = state.revealAll || picked != null;
    const ans = entry.answer;
    const items = (item.choices || []).map((c, i) => {
      const n = i + 1;
      const cls = [
        n === picked ? 'on' : '',
        graded && n === ans ? 'answer' : '',
        graded && n === picked && picked !== ans ? 'miss' : '',
      ].filter(Boolean).join('.');
      return el(`li${cls ? `.${cls}` : ''}`, {},
        el('button.p-pick', {
          type: 'button',
          'aria-label': `${n}번 고르기`,
          onclick: () => {
            state.picks.set(entry.uid, picked === n ? null : n);
            onRedraw();
          },
        }, el('span.p-mark', { text: n === picked ? String(n) : CIRCLED[i] }), md(c))
      );
    });
    block.append(el('ol.p-choices.p-choose', {}, items), feedback);
    if (graded) {
      const right = picked === ans;
      block.classList.toggle('is-right', picked != null && right);
      block.classList.toggle('is-wrong', picked != null && !right);
      const verdict = picked == null
        ? `정답 ${CIRCLED[(ans || 1) - 1]}`
        : right ? '정답' : `오답 · 정답 ${CIRCLED[(ans || 1) - 1]}`;
      feedback.append(
        el('b.dq-verdict', { text: verdict }),
        item.explanation ? md(item.explanation) : '',
        choiceNotes({ ...item, answer: ans }, picked)
      );
    }
  } else {
    const open = state.revealAll || state.open.has(entry.uid);
    const input = el('textarea.p-write', { rows: 3, placeholder: '여기에 답을 써 보세요.' });
    input.value = state.texts.get(entry.uid) || '';
    input.addEventListener('input', () => state.texts.set(entry.uid, input.value));
    block.append(
      input,
      el('div.bk-qa-bar', {}, el('button.dq-btn', {
        type: 'button',
        text: open ? '모범 답안 숨기기' : '모범 답안 보기',
        onclick: () => {
          if (state.open.has(entry.uid)) state.open.delete(entry.uid);
          else state.open.add(entry.uid);
          onRedraw();
        },
      })),
      feedback
    );
    if (open) {
      feedback.append(
        el('b.dq-verdict', { text: '모범 답안' }),
        md(entry.model || ''),
        entry.keywords?.length ? el('p.dq-keys', { text: `꼭 들어갈 말: ${entry.keywords.join(' · ')}` }) : null
      );
    }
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
  const counts = {
    all: allItems.length,
    drill: allItems.filter((x) => x.source === 'drill').length,
    units: allItems.filter((x) => x.source === 'units').length,
    docquiz: allItems.filter((x) => x.source === 'docquiz').length,
  };

  let activeType = initialType;
  let page = 0;
  const state = { picks: new Map(), texts: new Map(), open: new Set(), revealAll: false };
  const learner = getCurrentLearner();

  const filterBar = el('div.bk-filters');
  const pagerTop = el('div.bk-pager');
  const pagerBot = el('div.bk-pager');
  const paperHost = el('div.dq-pages.exam-paper.bk-paper-host');

  const filtered = () => (activeType === 'all' ? allItems : allItems.filter((x) => x.source === activeType));

  const buildPager = (host, items, totalPages) => {
    host.replaceChildren();
    if (totalPages <= 1) { host.hidden = true; return; }
    host.hidden = false;
    const legend = el('div.bk-pg-legend', {},
      el('span.bk-leg.green', { text: '● OX·빈칸(확인문제)' }),
      el('span.bk-leg.blue', { text: '● 객관식 문제' })
    );
    const btns = [];
    for (let i = 0; i < totalPages; i++) {
      const s = i * PAGE_SIZE;
      const chunk = items.slice(s, s + PAGE_SIZE);
      const drillCnt = chunk.filter((x) => x.source === 'drill').length;
      const tone = drillCnt >= chunk.length / 2 ? 'green' : 'blue';
      btns.push(el(`button.bk-pg-btn.${tone}${i === page ? '.on' : ''}`, {
        type: 'button',
        text: `${i + 1}부`,
        title: `${i + 1}부 (${s + 1}~${s + chunk.length}번)`,
        onclick: () => { page = i; paint(true); },
      }));
    }
    host.append(legend, el('div.bk-pg-grid', {}, btns));
  };

  const field = (label, value) => el('div', {}, el('span', { text: label }), el('i', { text: value }));

  const paint = (scrollTop = false) => {
    const items = filtered();
    const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    if (page >= totalPages) page = totalPages - 1;
    const start = page * PAGE_SIZE;
    const slice = items.slice(start, start + PAGE_SIZE);

    filterBar.replaceChildren(
      ...['all', 'drill', 'units', 'docquiz'].map((key) =>
        el(`button.bk-filter${activeType === key ? '.on' : ''}`, {
          type: 'button',
          onclick: () => {
            activeType = key;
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

    buildPager(pagerTop, items, totalPages);
    buildPager(pagerBot, items, totalPages);

    if (!slice.length) {
      paperHost.replaceChildren(el('p.db-muted', { text: '이 유형의 문제가 없습니다.' }));
      return;
    }

    const head = el('header.sheet-head', {},
      el('div.sheet-title', {},
        el('small', { text: `2026 2학기 2회고사 · 문제은행 · ${SOURCE_META[activeType].label}` }),
        el('h1', {}, subject.subject, el('span', { text: ` 문제은행 · ${page + 1}부` }))
      ),
      el('p.sheet-note', { text: `전체 ${items.length}문항 중 ${start + 1}~${start + slice.length}번 (${PAGE_SIZE}문제씩) · 보기를 고르거나 빈칸을 누르면 바로 정답과 해설을 확인할 수 있습니다.` }),
      el('div.sheet-fields', {},
        field('과목', subject.subject),
        field('이름', learner),
        field('날짜', new Date().toLocaleDateString('ko-KR')),
        field('유형', SOURCE_META[activeType].label)
      )
    );

    const blocks = [];
    const inkList = [];
    let lastGroup = null;
    slice.forEach((entry, idx) => {
      if (entry.groupTitle && entry.groupTitle !== lastGroup) {
        lastGroup = entry.groupTitle;
        blocks.push(el('h3.p-group', { text: entry.groupTitle }));
      }
      const b = buildQuestionBlock(entry, start + idx + 1, state, () => paint(false));
      blocks.push(b);
      inkList.push([b, entry.uid]);
    });

    const pages = a4Pages(head, blocks, 'sheet.exam-paper.dq-paper');
    paperHost.replaceChildren(pages.node);
    const pen = inkTools(paperHost, `bank.${subject.code}.${activeType}.${page}`);
    for (const [b, id] of inkList) pen.add(b, id);

    if (scrollTop) paperHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
      pagerTop,
      paperHost,
      pagerBot
    )
  );
  paint();
}
