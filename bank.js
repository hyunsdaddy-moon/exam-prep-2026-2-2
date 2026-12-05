/*
 * 시험 준비 웹앱 — 문제은행 (#/bank · #/bank/<과목 코드>)
 *
 * 확인문제(drill) · 실전 연습(units) · 마무리 평가(docquiz) 세 가지 문제 데이터를
 * 과목별로 한데 모아 보고 바로 풀어 볼 수 있는 화면.
 */

import { el, CIRCLED } from './dom.js?v=20261205-1220';
import { renderMarkdown } from './markdown.js?v=20261205-1220';
import { choiceNotes } from './docquiz.js?v=20261205-1220';
import { passageBlock } from './solve.js?v=20261205-1220';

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
  const wrap = el('span.bk-drill-q');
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
      const where = [docTitle, set.title || set.label].filter(Boolean).join(' · ');
      for (const it of set.items || []) {
        items.push({
          uid: `drill:${it.id}`,
          source: 'drill',
          kind: it.k || 'qa', // blank | ox | qa
          where,
          item: it,
        });
      }
    }
  }

  // 2) 실전 연습 (units)
  for (const u of unitsData.units || []) {
    const where = u.short || u.title || u.id;
    for (const q of u.questions || []) {
      items.push({
        uid: `units:${q.id}`,
        source: 'units',
        kind: q.type === 'choice' ? 'choice' : 'essay',
        where,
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
      const where = [docTitle, q.section].filter(Boolean).join(' · ');
      items.push({
        uid: `docquiz:${q.id}`,
        source: 'docquiz',
        kind: q.type === 'choice' ? 'choice' : 'essay',
        where,
        answer: q.type === 'choice' ? (Array.isArray(q.answer) ? q.answer[0] : q.answer) : null,
        model: q.model || q.modelAnswer || '',
        keywords: q.keywords || [],
        item: q,
      });
    }
  }

  return items;
}

/** 문제 카드 1개 렌더링 */
function renderCard(entry, displayNo, state, onChange) {
  const { source, kind, where, item } = entry;
  const badge = el(`span.bk-badge.${source}`, { text: SOURCE_META[source].label });
  const head = el('div.bk-card-head', {},
    el('b.bk-no', { text: `${displayNo}번` }),
    badge,
    el('span.bk-where', { text: where }),
    item.level && item.level !== '서술형' ? el('span.bk-level', { text: item.level }) : null
  );

  const card = el('article.bk-card', {}, head);

  if (source === 'drill') {
    if (kind === 'blank') {
      card.append(el('div.bk-stem', {}, renderDrillText(item.q, state.revealAll)));
    } else if (kind === 'ox') {
      const picked = state.picks.get(entry.uid);
      const shown = state.revealAll || picked != null;
      const ans = String(item.a || '').toUpperCase();
      card.append(el('div.bk-stem', {}, renderDrillText(item.q, false)));
      const btns = ['O', 'X'].map((v) => el(`button.bk-ox-btn${picked === v ? '.on' : ''}${shown && ans === v ? '.ok' : ''}${shown && picked === v && picked !== ans ? '.ng' : ''}`, {
        type: 'button',
        text: v,
        onclick: () => {
          state.picks.set(entry.uid, picked === v ? null : v);
          onChange();
        },
      }));
      card.append(el('div.bk-ox-row', {}, btns));
      if (shown) {
        const right = picked === ans;
        card.append(el(`div.bk-exp${picked != null ? (right ? '.ok' : '.ng') : ''}`, {},
          el('b', { text: picked != null ? (right ? `정답 (${ans})` : `오답 · 정답 ${ans}`) : `정답 ${ans}` }),
          item.why ? md(item.why) : null
        ));
      }
    } else {
      const open = state.revealAll || state.open.has(entry.uid);
      card.append(el('div.bk-stem', {}, renderDrillText(item.q, false)));
      card.append(el('button.bk-toggle', {
        type: 'button',
        text: open ? '정답 숨기기' : '정답 보기',
        onclick: () => {
          if (state.open.has(entry.uid)) state.open.delete(entry.uid);
          else state.open.add(entry.uid);
          onChange();
        },
      }));
      if (open) {
        card.append(el('div.bk-exp', {}, el('b', { text: '정답' }), md(item.a || '')));
      }
    }
    return card;
  }

  // 실전 연습 / 마무리 평가 — 선택형 또는 서술형
  const passage = passageBlock(item, true);
  card.append(el('div.bk-stem', {}, md(item.stem)));
  if (passage) card.append(passage);

  if (kind === 'choice') {
    const picked = state.picks.get(entry.uid);
    const graded = state.revealAll || picked != null;
    const ans = entry.answer;
    const list = el('ol.p-choices.p-choose.bk-choices', {}, (item.choices || []).map((c, i) => {
      const n = i + 1;
      const cls = [
        n === picked ? 'on' : '',
        graded && n === ans ? 'answer' : '',
        graded && n === picked && picked !== ans ? 'miss' : '',
      ].filter(Boolean).join('.');
      return el(`li${cls ? `.${cls}` : ''}`, {},
        el('button.p-pick', {
          type: 'button',
          onclick: () => {
            state.picks.set(entry.uid, picked === n ? null : n);
            onChange();
          },
        }, el('span.p-mark', { text: n === picked ? String(n) : CIRCLED[i] }), md(c))
      );
    }));
    card.append(list);
    if (graded) {
      const right = picked === ans;
      const verdict = picked == null
        ? `정답 ${CIRCLED[(ans || 1) - 1]}`
        : right ? '정답' : `오답 · 정답 ${CIRCLED[(ans || 1) - 1]}`;
      card.append(el(`div.bk-exp${picked != null ? (right ? '.ok' : '.ng') : ''}`, {},
        el('b', { text: verdict }),
        item.explanation ? md(item.explanation) : null,
        choiceNotes({ ...item, answer: ans }, picked)
      ));
    }
  } else {
    const open = state.revealAll || state.open.has(entry.uid);
    const area = el('textarea.p-write', { rows: 3, placeholder: '여기에 답을 써 보고 모범 답안과 비교해 보세요.' });
    area.value = state.texts.get(entry.uid) || '';
    area.addEventListener('input', () => state.texts.set(entry.uid, area.value));
    card.append(area, el('button.bk-toggle', {
      type: 'button',
      text: open ? '모범 답안 숨기기' : '모범 답안 보기',
      onclick: () => {
        if (state.open.has(entry.uid)) state.open.delete(entry.uid);
        else state.open.add(entry.uid);
        onChange();
      },
    }));
    if (open) {
      card.append(el('div.bk-exp', {},
        el('b', { text: '모범 답안' }),
        md(entry.model || ''),
        entry.keywords?.length ? el('p.dq-keys', { text: `꼭 들어갈 말: ${entry.keywords.join(' · ')}` }) : null
      ));
    }
  }
  return card;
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

  const filterBar = el('div.bk-filters');
  const pagerTop = el('div.bk-pager');
  const pagerBot = el('div.bk-pager');
  const listHost = el('div.bk-list');
  const summaryEl = el('p.bk-summary');

  const filtered = () => (activeType === 'all' ? allItems : allItems.filter((x) => x.source === activeType));

  const buildPager = (host, total, totalPages) => {
    host.replaceChildren();
    if (totalPages <= 1) { host.hidden = true; return; }
    host.hidden = false;
    host.append(
      el('button.bk-pg-btn', {
        type: 'button',
        text: '← 이전',
        disabled: page <= 0,
        onclick: () => { page -= 1; paint(true); },
      }),
      el('span.bk-pg-info', { text: `${page + 1} / ${totalPages}쪽 (총 ${total}문제 · ${PAGE_SIZE}문제씩)` }),
      el('button.bk-pg-btn', {
        type: 'button',
        text: '다음 →',
        disabled: page + 1 >= totalPages,
        onclick: () => { page += 1; paint(true); },
      })
    );
  };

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

    summaryEl.textContent = `${subject.subject} · ${SOURCE_META[activeType].label} ${items.length}문제 중 ${items.length ? `${start + 1}~${start + slice.length}번` : '0문제'}`;
    buildPager(pagerTop, items.length, totalPages);
    buildPager(pagerBot, items.length, totalPages);

    if (!slice.length) {
      listHost.replaceChildren(el('p.db-muted', { text: '이 유형의 문제가 없습니다.' }));
    } else {
      listHost.replaceChildren(...slice.map((entry, idx) => renderCard(entry, start + idx + 1, state, () => paint())));
    }
    if (scrollTop) listHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const subjectTabs = el('nav.bk-subjects', { 'aria-label': '과목 선택' },
    subjects.map((s) => el(`a.bk-subj${s.code === subject.code ? '.on' : ''}`, {
      href: `#/bank/${s.code}`,
      text: s.subject,
    }))
  );

  ctx.show(
    el('section.hero.bk-hero', {},
      el('p.eyebrow', { text: '확인문제 · 실전 연습 · 마무리 평가 통합' }),
      el('h1', { text: '문제은행' }),
      el('p.sub', { text: '과목별 모든 문제를 한곳에서 유형별로 모아 바로 풀어 볼 수 있습니다.' })
    ),
    el('div.wrap.bk-wrap', {},
      subjectTabs,
      filterBar,
      summaryEl,
      pagerTop,
      listHost,
      pagerBot
    )
  );
  paint();
}
