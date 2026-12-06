/*
 * 시험 준비 웹앱 — 중요 문제 표시(체크박스) · 저장 동기화
 *
 * 저장 방식:
 *   - 이 기기(localStorage 'examprep.2026-2-2.important')에 참여자별로 즉시 보관
 *   - 서버(store.js saveRecords)에도 type 'read', concept 'imp:<문항 id>:1|0' 으로 남겨
 *     새로고침·재접속·다른 기기에서도 동일하게 유지된다.
 */

import { el } from './dom.js?v=20261206-1513';
import { getCurrentLearner, loadRecords, saveRecords } from './store.js?v=20261206-1513';
import { extractImportantSet, importantConcept } from './important-store.mjs?v=20261206-1513';

const KEY = 'examprep.2026-2-2.important';

function readAllLocal() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function writeLocalFor(learner, mapObj) {
  try {
    const all = readAllLocal();
    all[learner] = mapObj;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch { /* 저장 공간 제한 시 서버 기록만 사용 */ }
}

/** 현재 참여자의 중요 문항 id Set (동기 조회) */
export function getImportantSet(learner = getCurrentLearner()) {
  const raw = readAllLocal()[learner];
  const out = new Set();
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) if (v) out.add(k);
  }
  return out;
}

export function isImportant(qId, learner = getCurrentLearner()) {
  if (!qId) return false;
  return Boolean(readAllLocal()[learner]?.[String(qId)]);
}

export function importantCount(learner = getCurrentLearner()) {
  return getImportantSet(learner).size;
}

/** 기록 목록으로부터 현재 참여자의 중요 문제 캐시를 최신화한다 */
export function syncImportantFromRecords(records, learner = getCurrentLearner()) {
  const fromRec = extractImportantSet(records, learner);
  const obj = {};
  for (const id of fromRec) obj[id] = 1;
  writeLocalFor(learner, obj);
  return fromRec;
}

/** 클라우드·로컬 기록을 읽어 중요 문제 캐시를 맞춘다 */
export async function syncImportant(opts = {}) {
  const loaded = await loadRecords(opts);
  return syncImportantFromRecords(loaded.records, getCurrentLearner());
}

/** 중요 표시 상태를 저장(로컬 즉시 + Firestore 비동기)하고 변경 이벤트를 발행한다 */
export function setImportant(qId, checked, subject = null) {
  const id = String(qId || '');
  if (!id) return;
  const learner = getCurrentLearner();
  const on = Boolean(checked);
  const cur = { ...(readAllLocal()[learner] || {}) };
  if (on) cur[id] = 1;
  else delete cur[id];
  writeLocalFor(learner, cur);
  void saveRecords([{ type: 'read', concept: importantConcept(id, on), subject: subject || null }]);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('important-change', { detail: { qId: id, checked: on, learner } }));
  }
}

/**
 * 각 문제 항목에 붙이는 중요 표시 체크박스.
 * @param {string} qId 문항 고유 id
 * @param {object} [opts] { subject, compact, onToggle }
 */
export function importantCheckbox(qId, opts = {}) {
  const id = String(qId || '');
  const checked = isImportant(id);
  const input = el('input.imp-input', {
    type: 'checkbox',
    'data-imp-id': id,
    'aria-label': '중요 문제로 표시',
  });
  input.checked = checked;

  const box = el('span.imp-box', { 'aria-hidden': 'true', text: checked ? '★' : '☆' });
  const lbl = el('span.imp-lbl', { text: '중요' });
  const label = el(`label.imp-check${opts.compact ? '.compact' : ''}${checked ? '.on' : ''}`, {
    title: checked ? '중요 문제 표시 해제' : '중요 문제로 표시',
  }, input, box, lbl);

  const paintState = (on) => {
    input.checked = on;
    label.classList.toggle('on', on);
    box.textContent = on ? '★' : '☆';
    label.title = on ? '중요 문제 표시 해제' : '중요 문제로 표시';
  };

  // details > summary 나 클릭 가능한 카드 안에서 열림/닫힘이 같이 일어나지 않게 막는다
  label.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('change', () => {
    const on = input.checked;
    paintState(on);
    setImportant(id, on, opts.subject || null);
    opts.onToggle?.(on, id);
  });

  // 같은 화면에 동일 문항 체크박스가 여러 곳에 있으면 상태 동기화
  const onSync = (ev) => {
    if (!label.isConnected) {
      window.removeEventListener('important-change', onSync);
      return;
    }
    if (ev.detail?.qId === id && ev.detail?.learner === getCurrentLearner()) {
      paintState(Boolean(ev.detail.checked));
    }
  };
  if (typeof window !== 'undefined') window.addEventListener('important-change', onSync);

  return label;
}
