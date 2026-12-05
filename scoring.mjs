/*
 * 시험 준비 웹앱 — 오답 극복 보상 · 다중 학습 지표 · 종합 점수/등급 (순수 함수)
 *
 * Firestore records(append-only)의 attempts 와 reads(d:<id>:o|x) 만으로
 * 과거 기록까지 소급해 다음을 계산한다:
 *   1) 문항별 오답 극복 상태 및 보상 포인트 (원샷 +10pt / 오답 극복 +13pt / 다른 날 완전 정복 +18pt)
 *      - 문항당 최고 달성 단계 1회만 인정해 '일부러 틀리기' 파밍을 차단한다.
 *   2) 과목별 3대 지표: 진도율(P) · 정답률(A) · 오답 극복률(R)
 *   3) 종합 점수(0~100) 및 등급(S/A/B/C/D):
 *      - 오답 이력 있음: 0.50*P + 0.30*A + 0.20*R
 *      - 오답 이력 없음: 0.625*P + 0.375*A (가중치 자동 재정규화)
 */

import { recordLearner } from './grade.mjs?v=20261205-1531';

export const XP_BASE = 10;      // 최초(원샷) 정답 기본 점수
export const XP_RECOVERY = 3;   // 오답 극복 보너스 (총 13pt)
export const XP_GRADUATE = 5;   // 다른 날 재복습 완전 정복 추가 보너스 (총 18pt)

export const METRIC_WEIGHTS = { progress: 0.50, accuracy: 0.30, recovery: 0.20 };

export const GRADES = [
  { grade: 'S', min: 90, label: '마스터', cls: 'g-s' },
  { grade: 'A', min: 80, label: '우수', cls: 'g-a' },
  { grade: 'B', min: 70, label: '양호', cls: 'g-b' },
  { grade: 'C', min: 60, label: '노력', cls: 'g-c' },
  { grade: 'D', min: 0,  label: '시작', cls: 'g-d' },
];

export const normQ = (q) => String(q || '').replace(/^([a-z]+)-d(\d+)-(\d+)$/, '$1-q$2-$3');

export function dayKey(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 종합 점수(0~100) → 등급 메타 */
export function gradeOf(score) {
  const s = Number.isFinite(score) ? score : 0;
  for (const g of GRADES) {
    if (s >= g.min) return g;
  }
  return GRADES[GRADES.length - 1];
}

/**
 * 참여자 한 명의 기록을 문항별 시간순 이력으로 묶는다.
 * @returns {{ q: Map<string, Array<{ok:boolean, at:string, day:string}>>, drill: Map<string, Array<{ok:boolean, at:string, day:string}>> }}
 */
export function buildItemHistories(records, learner, subjectCode = null, dayOf = dayKey) {
  const qMap = new Map();
  const drillMap = new Map();
  const push = (map, key, ev) => {
    let arr = map.get(key);
    if (!arr) { arr = []; map.set(key, arr); }
    arr.push(ev);
  };

  const filtered = (records || [])
    .filter((r) => {
      if (!r || typeof r !== 'object') return false;
      if (r.type !== 'attempt' && r.type !== 'read') return false;
      if (learner && recordLearner(r) !== learner) return false;
      if (subjectCode && r.subject && r.subject !== subjectCode) return false;
      return true;
    })
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));

  for (const r of filtered) {
    const at = String(r.at || '');
    const day = dayOf(at);
    if (r.type === 'attempt') {
      if (typeof r.correct !== 'boolean') continue;
      const id = normQ(r.q);
      if (id) push(qMap, id, { ok: r.correct, at, day });
    } else if (r.type === 'read') {
      const m = /^d:(.+):([ox])$/.exec(String(r.concept || ''));
      if (m) push(drillMap, m[1], { ok: m[2] === 'o', at, day });
    }
  }

  return { q: qMap, drill: drillMap };
}

/**
 * 문항 1개의 시간순 이력에서 오답 극복 상태와 획득 포인트를 계산한다.
 * @param {Array<{ok:boolean, at?:string, day?:string}>} history
 */
export function evaluateItem(history) {
  const list = history || [];
  const tries = list.length;
  if (!tries) {
    return {
      tries: 0, rightCount: 0, wrongCount: 0,
      solved: false, lastRight: false, hadWrong: false,
      needsRetry: false, recovered: false, graduated: false,
      xp: 0, bonusXp: 0, nextXp: XP_BASE, nextBonus: 0,
    };
  }

  let rightCount = 0;
  let wrongCount = 0;
  let lastWrongIdx = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].ok) rightCount += 1;
    else { wrongCount += 1; lastWrongIdx = i; }
  }

  const solved = rightCount > 0;
  const lastRight = list[tries - 1].ok === true;
  const hadWrong = wrongCount > 0;
  const needsRetry = hadWrong && !lastRight;
  const recovered = hadWrong && lastRight;

  // 마지막 오답 이후 서로 다른 날에 연속 2회 이상 정답 → 완전 정복(졸업)
  let graduated = false;
  if (recovered && lastWrongIdx >= 0) {
    const after = list.slice(lastWrongIdx + 1);
    const days = new Set(after.map((e) => e.day).filter(Boolean));
    if (after.length >= 2 && days.size >= 2) graduated = true;
  }

  // 문항당 최고 달성 단계 1회만 인정 (중복 파밍 방지)
  let xp = 0;
  let bonusXp = 0;
  if (graduated) {
    xp = XP_BASE + XP_RECOVERY + XP_GRADUATE; // 18pt
    bonusXp = XP_RECOVERY + XP_GRADUATE;      // +8pt
  } else if (recovered) {
    xp = XP_BASE + XP_RECOVERY;               // 13pt
    bonusXp = XP_RECOVERY;                    // +3pt
  } else if (solved) {
    xp = XP_BASE;                             // 10pt
    bonusXp = 0;
  }

  // 지금 다시 풀어 맞혔을 때 새로 얻을 수 있는 포인트 (UI 동기부여 표시용)
  let nextXp = 0;
  let nextBonus = 0;
  if (!solved && !hadWrong) {
    nextXp = XP_BASE;
    nextBonus = 0;
  } else if (needsRetry) {
    // 아직 미극복 오답: 맞히면 극복 완료(13pt) 도달
    nextXp = Math.max(0, (XP_BASE + XP_RECOVERY) - xp);
    nextBonus = XP_RECOVERY;
  } else if (recovered && !graduated) {
    // 다른 날 한 번 더 맞히면 완전 정복(+5pt)
    nextXp = XP_GRADUATE;
    nextBonus = XP_GRADUATE;
  }

  return {
    tries, rightCount, wrongCount,
    solved, lastRight, hadWrong,
    needsRetry, recovered, graduated,
    xp, bonusXp, nextXp, nextBonus,
  };
}

/**
 * 과목 1개의 다중 학습 지표 + 종합 점수·등급·XP 계산
 * @param {Array<{source:'drill'|'units'|'docquiz', id:string}>} items
 * @param {{ q: Map, drill: Map }} historyMaps
 */
export function computeSubjectMetrics(items, historyMaps) {
  const list = items || [];
  const total = list.length;

  let solved = 0;
  let tried = 0;
  let lastRightCount = 0;
  let totalAttempts = 0;
  let totalRightAttempts = 0;
  let wrongTotal = 0;
  let recoveredCount = 0;
  let graduatedCount = 0;
  let pendingWrongCount = 0;
  let xp = 0;
  let bonusXp = 0;

  for (const it of list) {
    const hist = it.source === 'drill'
      ? historyMaps.drill.get(it.id)
      : historyMaps.q.get(normQ(it.id));
    const st = evaluateItem(hist);
    if (st.solved) solved += 1;
    if (st.tries > 0) {
      tried += 1;
      if (st.lastRight) lastRightCount += 1;
      totalAttempts += st.tries;
      totalRightAttempts += st.rightCount;
    }
    if (st.hadWrong) {
      wrongTotal += 1;
      if (st.recovered) recoveredCount += 1;
      else pendingWrongCount += 1;
      if (st.graduated) graduatedCount += 1;
    }
    xp += st.xp;
    bonusXp += st.bonusXp;
  }

  const progress = total ? (solved / total) * 100 : 0;

  // 정답률: 최근 정답(숙련도) + 0.5*누적 시도 정답률, 초반 5문항 미만은 완충 계수 적용
  let accuracy = null;
  let rawAccuracy = null;
  if (tried > 0) {
    rawAccuracy = ((lastRightCount + 0.5 * totalRightAttempts) / (tried + 0.5 * totalAttempts)) * 100;
    const damp = tried < 5 ? tried / 5 : 1;
    accuracy = rawAccuracy * damp;
  }

  const recoveryRate = wrongTotal > 0 ? (recoveredCount / wrongTotal) * 100 : null;

  // 종합 점수 (0~100): 오답 이력이 없으면 진도:정답률 = 62.5:37.5 로 자동 재정규화
  let compositeScore;
  if (wrongTotal > 0) {
    compositeScore =
      METRIC_WEIGHTS.progress * progress +
      METRIC_WEIGHTS.accuracy * (accuracy ?? 0) +
      METRIC_WEIGHTS.recovery * recoveryRate;
  } else {
    const wSum = METRIC_WEIGHTS.progress + METRIC_WEIGHTS.accuracy;
    compositeScore =
      (METRIC_WEIGHTS.progress / wSum) * progress +
      (METRIC_WEIGHTS.accuracy / wSum) * (accuracy ?? 0);
  }
  compositeScore = Math.max(0, Math.min(100, Math.round(compositeScore * 10) / 10));

  return {
    total,
    solved,
    tried,
    progress: Math.round(progress * 10) / 10,
    accuracy: rawAccuracy != null ? Math.round(rawAccuracy * 10) / 10 : null,
    effectiveAccuracy: accuracy != null ? Math.round(accuracy * 10) / 10 : null,
    wrongTotal,
    recoveredCount,
    graduatedCount,
    pendingWrongCount,
    recoveryRate: recoveryRate != null ? Math.round(recoveryRate * 10) / 10 : null,
    compositeScore,
    grade: gradeOf(compositeScore),
    xp,
    bonusXp,
  };
}

/** 전 과목 지표 배열 → 전체 통합 지표 */
export function computeOverallMetrics(subjectMetrics) {
  const list = (subjectMetrics || []).filter((m) => m && m.total > 0);
  if (!list.length) {
    return {
      progress: 0, accuracy: null, recoveryRate: null,
      compositeScore: 0, grade: gradeOf(0),
      xp: 0, bonusXp: 0, wrongTotal: 0, recoveredCount: 0, pendingWrongCount: 0,
    };
  }
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const progress = Math.round(avg(list.map((m) => m.progress)) * 10) / 10;
  const accVals = list.map((m) => m.accuracy).filter((v) => v != null);
  const accuracy = accVals.length ? Math.round(avg(accVals) * 10) / 10 : null;
  const wrongTotal = list.reduce((a, m) => a + m.wrongTotal, 0);
  const recoveredCount = list.reduce((a, m) => a + m.recoveredCount, 0);
  const pendingWrongCount = list.reduce((a, m) => a + m.pendingWrongCount, 0);
  const recoveryRate = wrongTotal > 0 ? Math.round((recoveredCount / wrongTotal) * 1000) / 10 : null;
  const compositeScore = Math.round(avg(list.map((m) => m.compositeScore)) * 10) / 10;
  const xp = list.reduce((a, m) => a + m.xp, 0);
  const bonusXp = list.reduce((a, m) => a + m.bonusXp, 0);

  return {
    progress,
    accuracy,
    recoveryRate,
    compositeScore,
    grade: gradeOf(compositeScore),
    xp,
    bonusXp,
    wrongTotal,
    recoveredCount,
    pendingWrongCount,
  };
}
