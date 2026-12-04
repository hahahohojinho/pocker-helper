import type { PlayerActionType } from "../game-state";
import type { PostflopActionType } from "../postflop-machine";
import type { PostflopContext } from "../postflop-hand-state";
import type { PostflopAdvice } from "../self-play/postflop-advice";
import type { PreflopAdvice } from "../self-play/preflop-advice";
import { gradePostflopChoice, gradePreflopChoice, type ChoiceGrade, type CoachStreet } from "./coach";

/** One hero action, kept so it can be graded now (preflop) or when its solve lands (postflop). */
export interface HeroDecisionRecord {
  id: string;
  street: CoachStreet;
  /** "PREFLOP BTN Open 2.5" */
  label: string;
  potOdds: number;
  equity: number | null;
  preflop: { advice: PreflopAdvice; type: PlayerActionType } | null;
  solve: { key: string; type: PostflopActionType; amount: number; context: PostflopContext; seat: number } | null;
}

/** What the review needs from a solved spot. */
export interface ReviewEntry { status: "done" | "error"; advice?: PostflopAdvice; }

export type ReviewVerdict = ChoiceGrade["verdict"] | "pending" | "ungraded";

export interface ReviewedDecision {
  id: string;
  label: string;
  street: CoachStreet;
  verdict: ReviewVerdict;
  chosen: string | null;
  recommended: string | null;
  line: string;
  evLoss?: number;
}

/** The grade for one hero decision, or why there is none yet. */
export function reviewDecision(record: HeroDecisionRecord, entries: Readonly<Record<string, ReviewEntry>>): ReviewedDecision {
  const base = { id: record.id, label: record.label, street: record.street };
  const ungraded = (line: string): ReviewedDecision => ({ ...base, verdict: "ungraded", chosen: null, recommended: null, line });
  const graded = (grade: ChoiceGrade): ReviewedDecision => ({
    ...base, verdict: grade.verdict, chosen: grade.chosen, recommended: grade.recommended,
    line: `내 선택 ${grade.chosen} · 코치 ${grade.recommended} · ${grade.note}`,
    ...(grade.evLoss === undefined ? {} : { evLoss: grade.evLoss }),
  });
  if (record.preflop) return graded(gradePreflopChoice(record.preflop.advice, record.preflop.type));
  if (!record.solve) return ungraded("채울 조언이 없어 채점하지 못했습니다.");
  const entry = entries[record.solve.key];
  if (!entry) return { ...base, verdict: "pending", chosen: null, recommended: null, line: "솔버 결과를 기다리는 중입니다." };
  if (entry.status === "error" || !entry.advice) return ungraded("솔버 실패로 채점하지 못했습니다.");
  const grade = gradePostflopChoice(entry.advice, record.solve.type, record.solve.amount, record.solve.context, record.solve.seat);
  return grade ? graded(grade) : ungraded("노드에 맞는 솔버 액션이 없어 채점하지 못했습니다.");
}

export interface HandReview {
  decisions: ReviewedDecision[];
  counts: Record<ChoiceGrade["verdict"], number>;
  pending: number;
  /** Sum of postflop EV losses (preflop packs have no EV, so preflop choices add nothing). */
  evLoss: number;
  summary: string;
}

/** The whole hand's choices against the coach, for the end-of-hand review card. */
export function handReview(records: readonly HeroDecisionRecord[], entries: Readonly<Record<string, ReviewEntry>>): HandReview {
  const decisions = records.map(record => reviewDecision(record, entries));
  const counts = { good: 0, mixed: 0, mistake: 0 };
  let pending = 0;
  let evLoss = 0;
  for (const decision of decisions) {
    if (decision.verdict === "pending") pending += 1;
    else if (decision.verdict !== "ungraded") counts[decision.verdict] += 1;
    evLoss += decision.evLoss ?? 0;
  }
  const graded = counts.good + counts.mixed + counts.mistake;
  const parts = [
    `내 결정 ${records.length}개`,
    graded ? `좋음 ${counts.good} · 애매 ${counts.mixed} · 실수 ${counts.mistake}` : null,
    evLoss > 0 ? `포스트플랍 EV 손실 ${Math.round(evLoss * 100) / 100}BB` : null,
    pending ? `${pending}개 채점 대기` : null,
  ].filter(Boolean);
  return { decisions, counts, pending, evLoss, summary: parts.join(" · ") };
}
