/*
 * 시험 준비 웹앱 — 중간 응원 메시지 판정 엔진 (순수 로직 · DOM 독립)
 *
 * 시험 도중 집중력이 떨어지거나 대충 풀기 쉬운 순간을 감지해,
 * 부담 없이 흐름을 잡아 주는 짧은 응원 이벤트를 결정한다.
 *
 * 설계 원칙:
 *   - 쿨다운(65초)과 세션당 노출 상한(5회, 마무리 예외 +1)으로 방해 최소화
 *   - 감시·훈계 어조 금지, 짧은 공감 + 구체적 행동 1가지(검산·건너뛰고 돌아오기·호흡)
 *   - 같은 세션 안에서 동일 문구 반복 금지
 */

export const COOLDOWN_MS = 65_000;
export const PRIORITY_COOLDOWN_MS = 18_000;
export const MAX_PER_SESSION = 5;
export const MAX_WITH_PRIORITY = 6;
export const FAST_THRESHOLD_MS = 3_500;
export const FAST_STREAK_NEEDED = 3;
export const SKIP_STREAK_NEEDED = 2;
export const JUMP_UNANSWERED_NEEDED = 2;
export const IDLE_CHOICE_MS = 90_000;
export const IDLE_ESSAY_MS = 150_000;
export const AWAY_THRESHOLD_MS = 20_000;

export const MESSAGES = {
  warmup: [
    '좋은 출발이에요! 지금 리듬 그대로 가 볼까요?',
    '벌써 3문제 해결! 집중력이 붙기 시작했어요.',
    '첫 흐름이 아주 좋아요. 한 문제씩 차분히 풀어 봐요.',
  ],
  half: [
    '딱 절반 왔어요! 지금처럼만 차분히 풀면 충분해요.',
    '반환점 통과! 여기까지 정말 잘 집중하고 있어요.',
    '절반 넘겼어요! 잠깐 어깨만 펴고 후반전 가 볼까요?',
  ],
  spurt: [
    '거의 다 왔어요! 마지막 집중력 발휘해 볼까요?',
    '끝이 보여요! 남은 문제도 하나씩 꼼꼼하게 챙겨요.',
    '마지막 스퍼트 구간! 끝까지 완주해 봅시다.',
  ],
  complete: [
    '다 풀었어요! 제출 전 헷갈린 문제 하나만 더 보고 낼까요?',
    '완주 직전! 문제에서 묻는 말(‘옳지 않은 것’ 등)만 한 번 쓱 확인해요.',
    '모든 문제 선택 완료! 마지막 검산까지 하면 완벽해요.',
  ],
  timeLow: [
    '5분 남았어요. 빈칸이 없는지 답안부터 훑어보면 좋아요.',
    '마무리 5분! 서두르지 말고 확실한 문제부터 챙겨요.',
  ],
  fast: [
    '속도가 아주 빠르네요! ‘옳지 않은 것’ 함정만 한 번 더 체크해요.',
    '잠깐 숨 고르고, 보기 끝까지 읽었는지 한 번만 확인해 볼까요?',
    '아는 문제일수록 실수하기 쉬워요. 묻는 형태만 콕 짚고 넘어가요!',
  ],
  skip: [
    '어려운 건 일단 넘기고 풀 수 있는 문제부터 챙기는 것도 좋은 전략이에요!',
    '괜찮아요, 뒤에 쉬운 문제 먼저 풀고 다시 돌아오면 풀릴 때가 많아요.',
    '막히는 문제는 잠시 두고 흐름을 이어 가요. 나중에 다시 보면 보여요.',
  ],
  blankReturn: [
    '놓친 문제만 채우면 진짜 끝이에요! 차분히 골라 볼까요?',
    '빈칸 문제로 바로 왔어요. 마지막까지 차근차근 마무리해요!',
  ],
  idle: [
    '오래 고민 중인 문제네요. 확실히 아닌 보기부터 하나씩 지워 볼까요?',
    '막히면 표시해 두고 다음 문제로 넘어갔다 와도 괜찮아요.',
    '잠깐 숨 고르고 문제 첫 줄만 다시 읽어 보면 실마리가 보일 거예요.',
  ],
  wrongStreak: [
    '지금 틀려 두면 진짜 시험에선 안 틀려요. 해설 한 줄만 보고 넘어가요!',
    '괜찮아요, 어려운 구간을 지나고 있을 뿐이에요. 다음 문제는 맞힐 수 있어요.',
    '오답은 점수를 올릴 기회예요! 틀린 이유만 딱 하나 짚고 가요.',
  ],
  returnFocus: [
    '다시 돌아왔네요! 방금 풀던 문제부터 이어서 가 볼까요?',
    '잠깐 쉬고 돌아왔군요. 지금부터 다시 한 문제씩 집중해 봐요!',
  ],
};

/** characters.js 캐릭터별 맞춤 응원 (절반·스퍼트·완료 시 섞어 사용) */
export const CHARACTER_LINES = {
  c01: {
    half: '탐험의 절반을 넘었어요! 보물까지 얼마 안 남았어요.',
    spurt: '목적지가 코앞이에요! 끝까지 탐험을 마쳐 볼까요?',
  },
  c02: {
    half: '절반 통과! 차근차근 따져 보는 눈이 아주 정확해요.',
    fast: '잠깐, 조건 하나만 더 확인해 볼까요? 작은 단서가 숨어 있을지도요!',
  },
  c03: {
    half: '절반 읽고 풀었어요! 끝까지 한 줄 더 꼼꼼히 봐요.',
    fast: '문제 속 핵심 낱말 한 줄만 더 읽어 보면 실수가 확 줄어요!',
  },
  c04: {
    half: '절반 해결! 공식처럼 착착 풀려 나가고 있어요.',
    complete: '다 풀었어요! 계산 실수나 부호만 한 번 쓱 검산해 볼까요?',
  },
  c05: {
    half: '전반전 끝! 후반전도 이 페이스로 끝까지 달려요!',
    spurt: '추가 시간까지 집중! 마지막 몇 문제만 넣으면 완승이에요!',
  },
  c06: {
    half: '절반 완성! 차분하게 자기 속도대로 그려 나가면 돼요.',
    wrongStreak: '틀려도 다시 그리면 돼요! 지금 연습이 진짜 실력이 됩니다.',
  },
  c07: {
    half: '궤도 절반 진입! 지금 아주 안정적으로 비행 중이에요.',
    spurt: '착륙까지 얼마 안 남았어요! 마지막까지 차분히 조종해요.',
  },
  c08: {
    half: '절반 준비 완료! 재료처럼 보기도 꼼꼼히 확인하고 있어요.',
    fast: '서두르면 양념을 빼먹기 쉬워요! 보기 끝까지 천천히 확인해요.',
  },
  c09: {
    half: '절반을 지켜 냈어요! 끝까지 흔들리지 말고 나아가요.',
    spurt: '마지막 관문이에요! 지금 집중력이 진짜 실력을 만들어요.',
  },
  c10: {
    half: '진행률 50% 돌파! 최적의 페이스로 작동 중이에요.',
    complete: '100% 입력 완료! 제출 전 최종 점검만 한 번 돌려 볼까요?',
  },
};

const MILESTONE_KINDS = new Set(['warmup', 'half', 'spurt', 'complete', 'timeLow']);
const PRIORITY_KINDS = new Set(['timeLow', 'complete', 'blankReturn']);
const BEHAVIOR_MAX = 2; // 같은 행동 트리거(fast/skip/idle 등)는 세션당 최대 2회

/**
 * 순수 응원 판정 엔진을 만든다.
 * @param {object} opts
 * @param {'exam'|'practice'|'review'|'bank'|'docquiz'} [opts.mode='exam']
 * @param {number} [opts.total=0]
 * @param {number} [opts.initialAnswered=0]
 * @param {number} [opts.limitSeconds=0]
 * @param {boolean} [opts.enableFast=true]
 * @param {number} [opts.wrongThreshold=3]
 * @param {string|null} [opts.characterId=null]
 * @param {() => number} [opts.now=() => Date.now()]
 * @param {() => number} [opts.random=() => Math.random()]
 */
export function createCheerEngine(opts = {}) {
  const mode = opts.mode || 'exam';
  const total = Math.max(0, Number(opts.total) || 0);
  const limitSeconds = Math.max(0, Number(opts.limitSeconds) || 0);
  const enableFast = opts.enableFast !== false;
  const wrongThreshold = Math.max(2, Number(opts.wrongThreshold) || (mode === 'review' ? 2 : 3));
  const characterId = opts.characterId || null;
  const now = opts.now || (() => Date.now());
  const random = opts.random || (() => Math.random());

  const initialAnswered = Math.max(0, Number(opts.initialAnswered) || 0);
  const firedMilestones = new Set();
  // 이어서 풀기 등으로 이미 지나간 마일스톤은 재발동하지 않는다
  if (total >= 10 && initialAnswered >= 3) firedMilestones.add('warmup');
  if (total >= 6 && initialAnswered >= Math.ceil(total * 0.5)) firedMilestones.add('half');
  if (total >= 6 && (total - initialAnswered <= 3 || initialAnswered >= Math.ceil(total * 0.8))) firedMilestones.add('spurt');
  if (total >= 4 && initialAnswered >= total) firedMilestones.add('complete');

  const behaviorCounts = new Map();
  const usedTexts = new Set();

  let lastShownAt = 0;
  let shownCount = 0;
  let lastAnswerAt = 0;
  let lastAnswerQId = null;
  let fastStreak = 0;
  let skipStreak = 0;
  let wrongStreak = 0;
  let lastActivityAt = now();
  let lastQuestionType = 'choice';
  let idleFiredSinceActivity = false;
  let hiddenSince = null;

  const pickText = (kind, extra = {}) => {
    const pool = [...(MESSAGES[kind] || [])];
    const charLine = characterId && CHARACTER_LINES[characterId]?.[kind];
    if (charLine) pool.unshift(charLine);
    if (!pool.length) return '';

    // 남은 문항 수(1~3)를 스퍼트 문구에 자연스럽게 반영
    const remaining = extra.remaining;
    if (kind === 'spurt' && typeof remaining === 'number' && remaining >= 1 && remaining <= 3) {
      pool.unshift(`이제 ${remaining}문제만 남았어요. 끝까지 한 문제씩만!`);
    }

    const fresh = pool.filter((t) => !usedTexts.has(t));
    const list = fresh.length ? fresh : pool;
    const idx = charLine && fresh.includes(charLine) && random() < 0.65
      ? list.indexOf(charLine)
      : Math.floor(random() * list.length);
    const chosen = list[Math.max(0, idx)] || list[0];
    usedTexts.add(chosen);
    return chosen;
  };

  const canEmit = (kind, ts) => {
    const isPriority = PRIORITY_KINDS.has(kind);
    const cap = isPriority ? MAX_WITH_PRIORITY : MAX_PER_SESSION;
    if (shownCount >= cap) return false;
    if (MILESTONE_KINDS.has(kind) && firedMilestones.has(kind)) return false;
    if (!MILESTONE_KINDS.has(kind) && (behaviorCounts.get(kind) || 0) >= BEHAVIOR_MAX) return false;
    if (lastShownAt > 0) {
      const gap = ts - lastShownAt;
      const minGap = isPriority ? PRIORITY_COOLDOWN_MS : COOLDOWN_MS;
      if (gap < minGap) return false;
    }
    return true;
  };

  const emit = (kind, ts, extra = {}) => {
    if (!canEmit(kind, ts)) return null;
    const text = pickText(kind, extra);
    if (!text) return null;
    lastShownAt = ts;
    shownCount += 1;
    if (MILESTONE_KINDS.has(kind)) firedMilestones.add(kind);
    else behaviorCounts.set(kind, (behaviorCounts.get(kind) || 0) + 1);
    return { kind, text, priority: PRIORITY_KINDS.has(kind), at: ts };
  };

  const touchActivity = (qType) => {
    lastActivityAt = now();
    idleFiredSinceActivity = false;
    if (qType) lastQuestionType = qType;
  };

  /**
   * 사용자가 문제에 답을 선택·입력했을 때 호출.
   * @param {object} info
   * @param {string} info.qId 문항 ID
   * @param {string} [info.qType='choice'] 'choice' | 'essay' | 'ox' | 'blank' | 'qa'
   * @param {boolean} [info.answered=true] 선택 완료 여부 (false면 선택 해제)
   * @param {number} info.answeredCount 현재 전체 응답 완료 수
   * @param {number} [info.skippedBefore=0] 이 문항보다 앞 번호 중 비어 있는 문항 수
   */
  const onAnswer = (info = {}) => {
    const ts = now();
    const qType = info.qType || 'choice';
    touchActivity(qType);
    skipStreak = 0;

    if (info.answered === false) return null;

    const answeredCount = Math.max(0, Number(info.answeredCount) || 0);
    const remaining = Math.max(0, total - answeredCount);
    const sameQuestion = info.qId != null && info.qId === lastAnswerQId;

    // 1) 지나치게 빠른 연속 응답 감지 (서로 다른 객관식 문항 연속)
    let fastTriggered = false;
    if (enableFast && qType === 'choice' && !sameQuestion) {
      if (lastAnswerAt > 0 && ts - lastAnswerAt < FAST_THRESHOLD_MS) {
        fastStreak += 1;
      } else {
        fastStreak = 0;
      }
      lastAnswerAt = ts;
      lastAnswerQId = info.qId ?? null;
      if (fastStreak >= FAST_STREAK_NEEDED) {
        fastStreak = 0;
        fastTriggered = true;
      }
    } else if (!sameQuestion) {
      lastAnswerAt = ts;
      lastAnswerQId = info.qId ?? null;
      fastStreak = 0;
    }

    // 우선순위: 완료(100%) > 성급함 감지 > 번호 점프(건너뛰기) > 스퍼트 > 절반 > 첫 탄력
    if (total >= 4 && answeredCount >= total && !firedMilestones.has('complete')) {
      return emit('complete', ts);
    }
    if (fastTriggered) {
      const ev = emit('fast', ts);
      if (ev) return ev;
    }
    if (Number(info.skippedBefore) >= JUMP_UNANSWERED_NEEDED) {
      const ev = emit('skip', ts);
      if (ev) return ev;
    }
    if (total >= 6 && (remaining <= 3 || answeredCount >= Math.ceil(total * 0.8)) && remaining > 0 && !firedMilestones.has('spurt')) {
      return emit('spurt', ts, { remaining });
    }
    if (total >= 6 && answeredCount >= Math.ceil(total * 0.5) && !firedMilestones.has('half')) {
      return emit('half', ts);
    }
    if (total >= 10 && answeredCount >= 3 && fastStreak === 0 && !firedMilestones.has('warmup')) {
      return emit('warmup', ts);
    }
    return null;
  };

  /** 한 문제씩 연습/복습에서 '건너뛰기' 버튼을 눌렀을 때 */
  const onSkip = () => {
    const ts = now();
    touchActivity('choice');
    fastStreak = 0;
    skipStreak += 1;
    if (skipStreak >= SKIP_STREAK_NEEDED) {
      skipStreak = 0;
      return emit('skip', ts);
    }
    return null;
  };

  /** 즉시 채점 화면(연습·복습·OX)에서 채점 직후 */
  const onGraded = (isCorrect) => {
    const ts = now();
    touchActivity('choice');
    if (isCorrect) {
      wrongStreak = 0;
      return null;
    }
    wrongStreak += 1;
    if (wrongStreak >= wrongThreshold) {
      wrongStreak = 0;
      return emit('wrongStreak', ts);
    }
    return null;
  };

  /** 제한시간 시험(runExam)의 틱마다 남은 초 전달 */
  const onTimeLeft = (secondsLeft) => {
    if (limitSeconds < 600) return null; // 10분 미만 초단기 시험은 제외
    if (secondsLeft > 300 || secondsLeft <= 30) return null;
    return emit('timeLow', now());
  };

  /** 안 푼 문제 알림(showBlankAlert) 닫고 빈칸으로 복귀한 직후 */
  const onBlankReturn = () => {
    touchActivity('choice');
    return emit('blankReturn', now());
  };

  /** 주기적 무활동(한 문제 장시간 머무름) 체크 */
  const checkIdle = (optsCheck = {}) => {
    if (hiddenSince !== null) return null;
    if (idleFiredSinceActivity) return null;
    const ts = now();
    const qType = optsCheck.qType || lastQuestionType;
    const threshold = qType === 'essay' ? IDLE_ESSAY_MS : IDLE_CHOICE_MS;
    if (ts - lastActivityAt < threshold) return null;
    idleFiredSinceActivity = true;
    return emit('idle', ts);
  };

  /** 탭 숨김 / 복귀 감지 */
  const onVisibility = (hidden) => {
    const ts = now();
    if (hidden) {
      hiddenSince = ts;
      return null;
    }
    if (hiddenSince === null) return null;
    const awayMs = ts - hiddenSince;
    hiddenSince = null;
    // 비활성 동안의 시간은 정체 시간에서 제외한다
    lastActivityAt = ts;
    idleFiredSinceActivity = false;
    if (awayMs >= AWAY_THRESHOLD_MS) {
      return emit('returnFocus', ts);
    }
    return null;
  };

  return {
    onAnswer,
    onSkip,
    onGraded,
    onTimeLeft,
    onBlankReturn,
    checkIdle,
    onVisibility,
    touchActivity,
    getState: () => ({
      shownCount,
      lastShownAt,
      fastStreak,
      skipStreak,
      wrongStreak,
      firedMilestones: [...firedMilestones],
    }),
  };
}
