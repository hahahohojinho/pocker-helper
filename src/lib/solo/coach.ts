import type { PlayerActionType } from "../game-state";
import type { PostflopActionType } from "../postflop-machine";
import type { PostflopContext } from "../postflop-hand-state";
import type { Position } from "../preflop";
import { gradePostflop, type PostflopAdvice } from "../self-play/postflop-advice";
import { gradePreflop, type PreflopAdvice, type PreflopGrade } from "../self-play/preflop-advice";
import type { HandTurn } from "../self-play/hand-state";
import type { EquityNow } from "./ranges";

export type CoachStreet = "preflop" | "flop" | "turn" | "river";
type PreflopTurn = Extract<HandTurn, { kind: "preflop" }>;
type PostflopTurn = Extract<HandTurn, { kind: "postflop" }>;

/** One row of the coach's action table. */
export interface CoachRow { label: string; frequency?: number; ev?: number; primary: boolean; }

/** Everything the coach card shows for the current decision. */
export interface CoachView {
  street: CoachStreet;
  position: Position;
  handClass: string | null;
  stack: number;
  pot: number;
  toCall: number;
  /** 0-1 */
  potOdds: number;
  /** Percent 0-100. */
  equity: number | null;
  equityNote: string;
  /** "SOLVED PACK" / "ACTION BASELINE · NOT GTO" / "SOLVER" / "MODEL EV · 근사" */
  source: string;
  sourceNote: string | null;
  recommendation: string;
  rows: CoachRow[];
  /** Short Korean coaching summary, plain enough to read at the table. */
  note: string;
  /** A postflop spot whose solver answer has not arrived yet. */
  pending: boolean;
}

/** The street's price: what the call costs against the pot it would win. */
export function potOddsOf(toCall: number, pot: number): number {
  return toCall > 0 ? toCall / (pot + toCall) : 0;
}

const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;
const bb = (value: number) => `${Math.round(value * 100) / 100}BB`;
const STREET_KO: Record<CoachStreet, string> = { preflop: "프리플랍", flop: "플랍", turn: "턴", river: "리버" };

/** Where a preflop number comes from, worded like the rest of the app (pack → solved, baseline → not GTO). */
export function preflopSourceLabel(advice: PreflopAdvice): string {
  if (advice.strategySource.startsWith("pack:")) return "SOLVED PACK";
  if (advice.strategySource.startsWith("dataset:")) return "LICENSED DATASET";
  return "ACTION BASELINE · NOT GTO";
}

/** The two lines of a preflop recommendation, biggest first: "Open 72% · Fold 20%". */
export function recommendationText(advice: PreflopAdvice): string {
  return [...advice.displayFrequencies].sort((left, right) => right.frequency - left.frequency).slice(0, 2)
    .map(row => `${row.action} ${row.frequency}%`).join(" · ");
}

function equityNote(equity: EquityNow | null): string {
  if (!equity) return "에퀴티 계산 불가";
  if (!equity.opponents) return "상대 없음";
  return `상대 ${equity.opponents}명 추정 레인지${equity.basis === "random" ? " · 랜덤 카드 대체" : ""}${equity.marginOfError !== null ? ` · ±${equity.marginOfError}%p` : ""}`;
}

/** Whether the price is beaten, in words, for the coaching summary. */
function priceSentence(toCall: number, odds: number, equityPercent: number | null): string {
  if (toCall <= 0) return "아직 콜할 금액은 없습니다.";
  if (equityPercent === null) return `콜 ${bb(toCall)} · 팟 오즈 ${percent(odds)}.`;
  const beaten = equityPercent / 100 > odds;
  return `콜 ${bb(toCall)} · 팟 오즈 ${percent(odds)} · 추정 에퀴티 ${Math.round(equityPercent)}% → ${beaten ? "콜이 가격을 만족합니다" : "콜은 가격에 못 미칩니다"}.`;
}

/** The preflop coach card: pack (or baseline) frequencies plus the price and equity the decision is really about. */
export function preflopCoachView(input: { turn: PreflopTurn; advice: PreflopAdvice; equity: EquityNow | null }): CoachView {
  const { turn, advice, equity } = input;
  const odds = potOddsOf(turn.amounts.toCall, turn.amounts.pot);
  const best = [...advice.displayFrequencies].sort((left, right) => right.frequency - left.frequency);
  const runnerUp = best[1];
  const note = [
    `${turn.position} ${advice.scenarioLabel} · ${advice.hand} · 유효 ${bb(advice.effectiveStack)}. 기준선은 ${recommendationText(advice)}입니다.`,
    runnerUp && runnerUp.frequency >= 10 ? `두 번째 라인은 ${runnerUp.action} ${runnerUp.frequency}%로 섞어 씁니다.` : "사실상 한 가지 라인으로 정리됩니다.",
    priceSentence(turn.amounts.toCall, odds, equity?.equity ?? null),
  ].join(" ");
  return {
    street: "preflop", position: turn.position, handClass: advice.hand, stack: advice.effectiveStack,
    pot: turn.amounts.pot, toCall: turn.amounts.toCall, potOdds: odds,
    equity: equity?.equity ?? null, equityNote: equityNote(equity),
    source: preflopSourceLabel(advice),
    sourceNote: advice.strategyApproximation ? `APPROX STACK ${advice.strategyApproximation.packStack}BB` : null,
    recommendation: recommendationText(advice),
    rows: advice.displayFrequencies.map(row => ({ label: row.action, frequency: row.frequency, primary: row.action === advice.primaryDisplay })),
    note,
    pending: false,
  };
}

/** What the page knows about the acting seat's postflop solve at this moment. */
export type PostflopAdviceState =
  | { status: "done"; advice: PostflopAdvice; method: string; notes: string[] }
  | { status: "error"; message: string }
  | null;

/** Best row of a postflop answer: the highest EV action, and its size when the solve priced one. */
function bestPostflopRow(advice: PostflopAdvice) {
  const rows = advice.details.length
    ? advice.details.map(row => ({ label: row.label, frequency: Math.round(row.frequency * 100), ev: row.ev }))
    : advice.result.actions.map(action => ({ label: action.action, frequency: Math.round(action.frequency), ev: action.ev ?? 0 }));
  return rows.reduce((top, row) => row.ev > top.ev ? row : top, rows[0]);
}

/** The postflop coach card: equity and price at once, the solver (or model) answer as soon as it lands. */
export function postflopCoachView(input: { turn: PostflopTurn; equity: EquityNow | null; state: PostflopAdviceState }): CoachView {
  const { turn, equity, state } = input;
  const { context } = turn;
  const committed = context.contributions.get(turn.seat) ?? 0;
  const toCall = Math.min(Math.max(0, context.currentBet - committed), context.remainingAtStart[turn.seat] ?? 0);
  const odds = potOddsOf(toCall, context.pot);
  const price = priceSentence(toCall, odds, equity?.equity ?? null);
  const base = {
    street: turn.street, position: turn.position, handClass: null as string | null, stack: context.remainingAtStart[turn.seat] ?? 0,
    pot: context.pot, toCall, potOdds: odds, equity: equity?.equity ?? null, equityNote: equityNote(equity),
  };
  if (!state || state.status === "error") {
    return {
      ...base, source: state ? "MODEL EV · 근사" : "SOLVER · 계산 중", sourceNote: state?.status === "error" ? state.message : null,
      recommendation: "계산 중", rows: [], pending: state === null,
      note: [`${STREET_KO[turn.street]} · 팟 ${bb(context.pot)}.`, price, "솔버가 아직 답하지 않아 액션별 EV는 준비 중입니다. 에퀴티와 팟 오즈로 먼저 판단하세요."].join(" "),
    };
  }
  const { advice, method, notes } = state;
  const best = bestPostflopRow(advice);
  const model = advice.kind === "model";
  const convergence = advice.result.maxBrGain !== undefined ? `MAX BR GAIN ${advice.result.maxBrGain.toFixed(2)}%`
    : advice.result.exploitability !== undefined ? `EXPLOIT ${advice.result.exploitability.toFixed(2)}%` : null;
  const rows: CoachRow[] = advice.details.length
    ? advice.details.map(row => ({ label: row.amount === undefined ? row.label : `${row.label} (${row.amount})`, frequency: model ? undefined : Math.round(row.frequency * 100), ev: row.ev, primary: row.label === best.label }))
    : advice.result.actions.map(action => ({ label: action.action, frequency: model ? undefined : Math.round(action.frequency), ev: action.ev, primary: action.action === best.label }));
  return {
    ...base, source: model ? "MODEL EV · 근사" : "SOLVER", sourceNote: [method, convergence, ...notes].filter(Boolean).join(" · ") || null,
    recommendation: model ? `${best.label} · EV ${best.ev.toFixed(2)}` : `${best.label} · ${best.frequency}% · EV ${best.ev.toFixed(2)}`,
    rows,
    note: [`${STREET_KO[turn.street]} · 팟 ${bb(context.pot)}.`, price, `코치 추천은 ${best.label} (EV ${best.ev.toFixed(2)}BB)${model ? ", MODEL EV 한 스트리트 근사" : ""}입니다.`].join(" "),
    pending: false,
  };
}

/** A graded hero choice, worded for the review list. */
export interface ChoiceGrade {
  verdict: "good" | "mixed" | "mistake";
  chosen: string;
  recommended: string;
  /** Percent of the strategy that plays the chosen line, when the source has frequencies. */
  frequency?: number;
  evLoss?: number;
  note: string;
}

const PREFLOP_VERDICT_KO: Record<PreflopGrade["verdict"], string> = {
  good: "기준선 라인입니다", mixed: "가끔 쓰는 라인입니다", mistake: "거의 쓰지 않는 라인입니다",
};

/** Preflop packs carry frequencies, not EVs, so a preflop choice is graded by how often the strategy takes it. */
export function gradePreflopChoice(advice: PreflopAdvice, type: PlayerActionType): ChoiceGrade {
  const grade: PreflopGrade = gradePreflop(advice, type);
  const chosenFrequency = Math.round(grade.frequency * 100);
  const best = `${advice.primaryDisplay} ${Math.round(grade.bestFrequency * 100)}%`;
  return {
    verdict: grade.verdict,
    chosen: `${grade.bucket} ${chosenFrequency}%`,
    recommended: best,
    frequency: chosenFrequency,
    note: `${PREFLOP_VERDICT_KO[grade.verdict]} (선택 ${chosenFrequency}%). 기준선은 ${best}입니다. 프리플랍 팩은 빈도만 제공하므로 EV 손실은 표시하지 않습니다.`,
  };
}

/** EV loss under which a postflop choice counts as fine, and above which it is a clear mistake. */
export const SMALL_LOSS_BB = 0.1;
export const BIG_LOSS_BB = 1;

export function postflopVerdict(evLoss: number): ChoiceGrade["verdict"] {
  return evLoss <= SMALL_LOSS_BB ? "good" : evLoss <= BIG_LOSS_BB ? "mixed" : "mistake";
}

/** Postflop grading by EV loss against the solver's best option at the node. */
export function gradePostflopChoice(advice: PostflopAdvice, type: PostflopActionType, amount: number, context: PostflopContext, seat: number): ChoiceGrade | null {
  const grade = gradePostflop(advice, type, amount, context, seat);
  if (!grade) return null;
  const model = advice.kind === "model";
  const verdict = postflopVerdict(grade.evLoss);
  const chosenFrequency = Math.round(grade.chosenFrequency * 100);
  return {
    verdict,
    chosen: model ? grade.chosenLabel : `${grade.chosenLabel} ${chosenFrequency}%`,
    recommended: `${grade.bestLabel} · EV ${grade.bestEv.toFixed(2)}`,
    ...(model ? {} : { frequency: chosenFrequency }),
    evLoss: grade.evLoss,
    note: `최선 ${grade.bestLabel} (EV ${grade.bestEv.toFixed(2)}BB) 대비 EV 손실 ${grade.evLoss.toFixed(2)}BB${model ? " · MODEL EV 한 스트리트 근사" : ""}${grade.sizeApprox ? " · 사이즈는 카테고리로 채점" : ""}`,
  };
}
