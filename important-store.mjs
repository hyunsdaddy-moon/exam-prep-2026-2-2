/*
 * 시험 준비 웹앱 — 중요 문제 기록 파싱 · 상태 계산 (순수 로직 · DOM 독립)
 *
 * Firestore records(append-only) 규칙을 그대로 따르기 위해
 * type: 'read', concept: 'imp:<문항 id>:1' (표시) / 'imp:<문항 id>:0' (해제) 형태로 저장한다.
 * 같은 문항은 시간순(at)으로 가장 나중 기록이 최종 상태가 된다.
 */

import { recordLearner } from './grade.mjs?v=20261205-1548';

export const IMP_PREFIX = 'imp:';
const IMP_RE = /^imp:([^:]+):([01])$/;

/** 저장용 concept 문자열을 만든다 */
export function importantConcept(qId, checked) {
  return `${IMP_PREFIX}${String(qId)}:${checked ? '1' : '0'}`;
}

/** concept 문자열에서 { id, on } 추출. 중요 기록이 아니면 null */
export function parseImportantConcept(concept) {
  if (typeof concept !== 'string' || !concept.startsWith(IMP_PREFIX)) return null;
  const m = IMP_RE.exec(concept);
  if (!m) return null;
  return { id: m[1], on: m[2] === '1' };
}

/** 기록 목록에서 특정 참여자의 현재 중요 표시 문항 id 집합을 계산한다 */
export function extractImportantSet(records, learner) {
  const mine = (records || [])
    .filter((r) => r && r.type === 'read' && typeof r.concept === 'string' && r.concept.startsWith(IMP_PREFIX) && recordLearner(r) === learner)
    .map((r, i) => ({ r, i }))
    .sort((a, b) => String(a.r.at || '').localeCompare(String(b.r.at || '')) || a.i - b.i);

  const set = new Set();
  for (const { r } of mine) {
    const parsed = parseImportantConcept(r.concept);
    if (!parsed) continue;
    if (parsed.on) set.add(parsed.id);
    else set.delete(parsed.id);
  }
  return set;
}
