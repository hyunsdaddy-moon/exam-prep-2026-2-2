/*
 * 시험 준비 웹앱 — 시험 중 응원 메시지 UI · 타이머 · 집중 보호 가드
 *
 *   const cheer = createCheer({ mode, total, initialAnswered, limitSeconds, learner });
 *   cheer.onAnswer({ qId, qType, answered, answeredCount, skippedBefore });
 *   cheer.onSkip();
 *   cheer.onGraded(isCorrect);
 *   cheer.onTimeLeft(secondsLeft);
 *   cheer.onBlankReturn();
 *   cheer.destroy();   // 화면 이탈·부 전환 시 반드시 정리
 *
 * 설계 포인트:
 *   - A4 시험지(.a4-pages) 바깥 독립 레이어에 표시해 쪽 나눔 재배치(CLS) 0
 *   - 데스크톱 좌하단 / 모바일 상단 바 아래 배치로 우하단 .ink-bar · .va-pill 과 충돌 방지
 *   - popover="manual" + ariaNotify() 우선 사용, 미지원 브라우저는 fixed 클래스 + live region 폴백
 *   - 모달(dialog[open]) · 필기(body.ink-on) · 서술형 타이핑 중에는 노출을 보류해 집중 보호
 */

import { el } from './dom.js?v=20261205-1645';
import { characterOf, charPicture } from './characters.js?v=20261205-1645';
import { getCurrentLearner } from './store.js?v=20261205-1645';
import { createCheerEngine } from './cheer-engine.mjs?v=20261205-1645';

const MUTE_KEY = 'examprep.2026-2-2.cheer.muted';
const AUTO_HIDE_MS = 4800;
const RESUME_HIDE_MS = 2200;
const DEFER_EXPIRE_MS = 20_000;
const IDLE_CHECK_MS = 5000;

const SUPPORTS_POPOVER = typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

const isMuted = () => {
  try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; }
};
const setMuted = (v) => {
  try {
    if (v) localStorage.setItem(MUTE_KEY, '1');
    else localStorage.removeItem(MUTE_KEY);
  } catch { /* 저장 못 해도 현재 화면에서는 동작 */ }
};

/* ── 전역 토스트 호스트 (문서에 1개만 유지) ── */
let host = null;
let hideTimer = null;
let currentOwner = null;
let priorFocus = null;
let hovering = false;
let focusedInside = false;
let activeCount = 0;

function ensureHost() {
  if (host && host.region.isConnected) return host;
  const live = el('div.sr-only.cheer-live', { 'aria-live': 'polite', 'aria-atomic': 'true' });
  const picSlot = el('span.cheer-pic');
  const nameEl = el('span.cheer-name');
  const textEl = el('p.cheer-text');
  const muteBtn = el('button.cheer-act.cheer-mute', {
    type: 'button',
    title: '응원 메시지 끄기',
    'aria-label': '응원 메시지 끄기',
    text: '🔕',
  });
  const closeAttrs = {
    type: 'button',
    title: '닫기',
    'aria-label': '응원 메시지 닫기',
    text: '✕',
  };
  if (SUPPORTS_POPOVER) {
    closeAttrs.popovertarget = 'cheer-pill';
    closeAttrs.popovertargetaction = 'hide';
  }
  const closeBtn = el('button.cheer-act.cheer-close', closeAttrs);

  const pillAttrs = { id: 'cheer-pill', role: 'status' };
  if (SUPPORTS_POPOVER) pillAttrs.popover = 'manual';
  const pill = el('aside.cheer-pill', pillAttrs,
    picSlot,
    el('div.cheer-body', {}, nameEl, textEl),
    el('div.cheer-actions', {}, muteBtn, closeBtn)
  );

  const reviveBtn = el('button.cheer-revive', {
    type: 'button',
    title: '응원 메시지 다시 켜기',
    'aria-label': '응원 메시지 다시 켜기',
    text: '🔔',
    hidden: true,
  });

  const region = el('div.cheer-region', { role: 'region', 'aria-label': '학습 응원' }, live, pill, reviveBtn);
  document.body.append(region);

  const clearHide = () => {
    clearTimeout(hideTimer);
    hideTimer = null;
  };

  const restoreFocusIfNeeded = () => {
    if (pill.contains(document.activeElement) && priorFocus && priorFocus.isConnected && typeof priorFocus.focus === 'function') {
      try { priorFocus.focus({ preventScroll: true }); } catch { /* 무시 */ }
    }
    priorFocus = null;
  };

  const hideNow = () => {
    clearHide();
    hovering = false;
    focusedInside = false;
    restoreFocusIfNeeded();
    pill.classList.remove('is-open');
    if (SUPPORTS_POPOVER) {
      try {
        if (pill.matches(':popover-open')) pill.hidePopover();
      } catch { /* 이미 닫힘 */ }
    }
  };

  const scheduleHide = (ms = AUTO_HIDE_MS) => {
    clearHide();
    if (hovering || focusedInside) return;
    hideTimer = setTimeout(() => {
      if (hovering || focusedInside) return;
      hideNow();
    }, ms);
  };

  pill.addEventListener('pointerenter', () => {
    hovering = true;
    clearHide();
  });
  pill.addEventListener('pointerleave', () => {
    hovering = false;
    if (!focusedInside) scheduleHide(RESUME_HIDE_MS);
  });
  pill.addEventListener('focusin', () => {
    focusedInside = true;
    clearHide();
  });
  pill.addEventListener('focusout', (e) => {
    if (!pill.contains(e.relatedTarget)) {
      focusedInside = false;
      if (!hovering) scheduleHide(RESUME_HIDE_MS);
    }
  });
  closeBtn.addEventListener('click', () => hideNow());
  muteBtn.addEventListener('click', () => {
    setMuted(true);
    hideNow();
    syncRevive();
  });
  reviveBtn.addEventListener('click', () => {
    setMuted(false);
    syncRevive();
    showToast({ text: '응원 메시지를 다시 켰어요! 끝까지 함께해요.', learner: getCurrentLearner(), owner: currentOwner });
  });

  host = { region, live, pill, picSlot, nameEl, textEl, reviveBtn, hideNow, scheduleHide };
  return host;
}

function syncRevive() {
  if (!host) return;
  host.reviveBtn.hidden = !(activeCount > 0 && isMuted());
}

function announce(text) {
  if (!text) return;
  if (typeof document.ariaNotify === 'function') {
    try {
      document.ariaNotify(text);
      return;
    } catch { /* 폴백 */ }
  }
  const h = ensureHost();
  h.live.textContent = '';
  requestAnimationFrame(() => { h.live.textContent = text; });
}

function shouldDefer() {
  if (document.hidden) return true;
  if (document.querySelector('dialog[open]')) return true;
  if (document.body.classList.contains('ink-on')) return true;
  const ae = document.activeElement;
  if (ae && ae.matches && ae.matches('textarea, input[type="text"], input[type="number"], [contenteditable="true"]')) return true;
  return false;
}

function showToast({ text, learner, owner }) {
  if (!text || isMuted()) return;
  const h = ensureHost();
  currentOwner = owner || null;
  priorFocus = document.activeElement instanceof HTMLElement && !h.pill.contains(document.activeElement)
    ? document.activeElement
    : priorFocus;

  const ch = characterOf(learner || getCurrentLearner());
  h.pill.style.setProperty('--cheer-accent', ch ? ch.color : '#0071e3');
  h.picSlot.replaceChildren(charPicture(ch, 'xs'));
  h.nameEl.textContent = ch ? ch.name : '학습 응원';
  h.textEl.textContent = text;

  if (SUPPORTS_POPOVER) {
    try {
      if (!h.pill.matches(':popover-open')) h.pill.showPopover();
    } catch { /* 폴백 */ }
  }
  h.pill.classList.add('is-open');
  announce(text);
  h.scheduleHide(AUTO_HIDE_MS);
}

/**
 * 풀이 화면 하나에 붙는 응원 컨트롤러를 만든다.
 * @param {object} opts
 * @param {'exam'|'practice'|'review'|'bank'|'docquiz'} [opts.mode='exam']
 * @param {number} [opts.total=0]
 * @param {number} [opts.initialAnswered=0]
 * @param {number} [opts.limitSeconds=0]
 * @param {boolean} [opts.enableFast=true]
 * @param {string} [opts.learner]
 */
export function createCheer(opts = {}) {
  const learner = opts.learner || getCurrentLearner();
  const ch = characterOf(learner);
  const engine = createCheerEngine({
    mode: opts.mode || 'exam',
    total: opts.total || 0,
    initialAnswered: opts.initialAnswered || 0,
    limitSeconds: opts.limitSeconds || 0,
    enableFast: opts.enableFast !== false,
    wrongThreshold: opts.wrongThreshold,
    characterId: ch?.id || null,
  });

  const owner = Symbol('cheer');
  let destroyed = false;
  let pending = null; // { text, at }

  ensureHost();
  activeCount += 1;
  syncRevive();

  const present = (ev) => {
    if (destroyed || !ev || isMuted()) return;
    if (shouldDefer()) {
      pending = { text: ev.text, at: Date.now() };
      return;
    }
    pending = null;
    showToast({ text: ev.text, learner, owner });
  };

  const flushPending = () => {
    if (destroyed || !pending) return;
    if (Date.now() - pending.at > DEFER_EXPIRE_MS) {
      pending = null;
      return;
    }
    if (shouldDefer()) return;
    const text = pending.text;
    pending = null;
    showToast({ text, learner, owner });
  };

  // 모달 열림 시 현재 떠 있는 토스트 숨김 + 조건 해제 시 보류 메시지 표시
  const onInteractionCheck = () => {
    if (destroyed) return;
    if (document.querySelector('dialog[open]') && currentOwner === owner) {
      host?.hideNow();
      return;
    }
    if (pending) setTimeout(flushPending, 350);
  };

  const onVis = () => {
    if (destroyed) return;
    const ev = engine.onVisibility(document.hidden);
    if (ev) present(ev);
  };

  const onFocusOut = () => onInteractionCheck();
  const onPointerUp = () => onInteractionCheck();

  const idleTimer = setInterval(() => {
    if (destroyed) return;
    flushPending();
    if (shouldDefer()) return;
    const ae = document.activeElement;
    const isEssay = !!(ae && ae.tagName === 'TEXTAREA');
    const ev = engine.checkIdle({ qType: isEssay ? 'essay' : undefined });
    if (ev) present(ev);
  }, IDLE_CHECK_MS);

  document.addEventListener('visibilitychange', onVis);
  document.addEventListener('focusout', onFocusOut);
  document.addEventListener('pointerup', onPointerUp, { passive: true });

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    pending = null;
    clearInterval(idleTimer);
    document.removeEventListener('visibilitychange', onVis);
    document.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('pointerup', onPointerUp);
    activeCount = Math.max(0, activeCount - 1);
    if (currentOwner === owner) {
      host?.hideNow();
      currentOwner = null;
    }
    syncRevive();
  };

  return {
    onAnswer(info) {
      if (destroyed) return;
      present(engine.onAnswer(info));
    },
    onSkip() {
      if (destroyed) return;
      present(engine.onSkip());
    },
    onGraded(isCorrect) {
      if (destroyed) return;
      present(engine.onGraded(isCorrect));
    },
    onTimeLeft(secondsLeft) {
      if (destroyed) return;
      present(engine.onTimeLeft(secondsLeft));
    },
    onBlankReturn() {
      if (destroyed) return;
      setTimeout(() => {
        if (!destroyed) present(engine.onBlankReturn());
      }, 450);
    },
    touchActivity(qType) {
      if (!destroyed) engine.touchActivity(qType);
    },
    destroy,
  };
}
