import { estimateSubsetEquities } from "../called-equity";
import { aggressionSizing, defaultFoldEquity, estimateActionEvs } from "../decision-ev";
import { defaultMultiwayFolds } from "../multiway-ev";
import { postflopOrder, type PostflopActionType } from "../postflop-machine";
import { calculateRangeEquity } from "../range-equity";
import { needsCalledEquity, opponentComboEquities, rangeFoldsAt, RERAISE_EQUITY, reraiseBranch, reraiseEquities } from "../range-folds";
import { conditionRangeOnPostflop, inferRangeFromPreflop } from "../range-model";
import { buildMultiwaySolveRequest, MULTIWAY_MAX_PLAYERS, streetStartPotLayers, type MultiwaySolveRequest } from "../wasm-solver/multiway-request";
import { getSolverPreset } from "../solver-presets";
import { allStartingHands } from "../strategy-data";
import { BOARD_COUNT, positionsOf, postflopSetup, preflopState, type HandTurn, type SelfPlayHand } from "./hand-state";
import { streetStartRange, streetStartSeats, type PostflopAdvice, type SizeDetail } from "./postflop-advice";
import { postflopPresets } from "./sizing";

type PostflopTurn = Extract<HandTurn, { kind: "postflop" }>;
/** Same sample sizes as the postflop panel: about +-0.65%p equity error, ~0.2 s for a 6-way spot. */
const EQUITY_ITERATIONS = 20_000;
const HEADS_UP_CALLED_ITERATIONS = 10_000;
const MULTIWAY_SUBSET_ITERATIONS = 5000;
/** Weight given to hands added when inferred ranges are too narrow to deal together. */
const WIDEN_WEIGHT = 0.05;
/** calculateRangeEquity's messages for ranges that cannot be dealt together (src/lib/range-equity.ts). */
const DEAL_FAILURE = /상대 콤보/;

/** The range plus every other starting hand at a small weight, so several narrow ranges can always be dealt. */
export function widenRange(rangeText: string) {
  const present = new Set(rangeText.split(",").map(entry => entry.split(":")[0].trim()));
  return [rangeText, ...allStartingHands.filter(hand => !present.has(hand)).map(hand => `${hand}:${WIDEN_WEIGHT}`)].filter(Boolean).join(",");
}

/**
 * Equity against the opponents' ranges. Off-model actions can collapse inferred ranges to a few hands (several seats
 * all "holding" the same pair), which cannot be dealt together; the ranges are then widened and the answer says so.
 */
export function rangesAndEquity(hole: string[], board: string[], ranges: string[], iterations = EQUITY_ITERATIONS) {
  try {
    return { ranges, equity: calculateRangeEquity(hole, board, ranges, iterations).equity, widened: false };
  } catch (error) {
    // Only a deal failure (opponent combos that collide) is fixed by widening; bad input is a real error.
    if (!(error instanceof Error) || !DEAL_FAILURE.test(error.message)) throw error;
    const widened = ranges.map(widenRange);
    return { ranges: widened, equity: calculateRangeEquity(hole, board, widened, iterations).equity, widened: true };
  }
}

/**
 * A seat's bets and raises on this street. The model counts them twice: the one-pass conditioning keeps a bettor's
 * range close to its whole range, and the measured 3-way spots matched the solver better with the extra pass.
 */
const streetAggression = (turn: PostflopTurn, seat: number) =>
  turn.context.actions.filter(action => action.seat === seat && (action.type === "bet" || action.type === "raise")).map(action => action.type);

/**
 * A seat's range now: preflop inference conditioned on all of its postflop actions so far (public only), plus
 * `next` (the action being valued, so the opponents see the bettor's range after the bet).
 */
function currentRange(hand: SelfPlayHand, turn: PostflopTurn, seat: number, next: PostflopActionType[] = []) {
  const preflop = inferRangeFromPreflop({ actions: hand.preflop, seat, position: positionsOf(hand)[seat], stack: hand.startStacks[seat], tableSize: hand.tableSize }).text;
  const actions = [...hand.postflop.filter(action => action.seat === seat).map(action => action.type), ...next];
  return conditionRangeOnPostflop({ rangeText: preflop, boardCodes: hand.board.slice(0, BOARD_COUNT[turn.street]), actions });
}

/**
 * Equity against each likely set of callers. Calling ranges are tighter than the inferred ones and can again be
 * impossible to deal together; the bet is then valued against the whole ranges (optimistic, as the panel labels it).
 */
function calledEquitiesOrNone(...args: Parameters<typeof estimateSubsetEquities>) {
  try { return estimateSubsetEquities(...args) ?? undefined; }
  catch (error) { console.warn("Called-range equity failed; valuing the bet against whole ranges", error); return undefined; }
}

/**
 * One-street model EV for the acting seat against every live opponent's range: check/call/fold plus each bet or raise
 * size the dock offers. Each opponent calls with the combos whose equity against the bettor's range (after the bet)
 * pays for the call and folds the rest; when a range cannot be valued they fold at the size's break-even rate. An
 * approximation for spots the solvers
 * do not cover (3-way flops, 4+ players); it ignores later streets.
 */
export function modelAdvice(hand: SelfPlayHand, turn: PostflopTurn, actorHole: readonly [string, string]): PostflopAdvice {
  const { context, seat } = turn;
  const board = hand.board.slice(0, BOARD_COUNT[turn.street]);
  const hole = [...actorHole];
  const opponents = postflopSetup(hand).activeSeats.filter(other => other !== seat && !context.foldedSeats.has(other));
  const { ranges, equity, widened } = rangesAndEquity(hole, board, opponents.map(other => currentRange(hand, turn, other, streetAggression(turn, other))));
  const heroCommitted = context.contributions.get(seat) ?? 0;
  const toCall = Math.max(0, context.currentBet - heroCommitted);
  const stack = context.remainingAtStart[seat] ?? 0;
  const maxCommitment = Math.min(stack, Math.max(0, ...opponents.map(other => context.remainingAtStart[other] ?? 0)));
  const foldable = opponents.map(other => !context.allInSeats.has(other));
  const callCaps = opponents.map(other => Math.max(0, (context.remainingAtStart[other] ?? 0) - context.currentBet));
  const owed = opponents.map(other => Math.max(0, Math.min(context.currentBet, context.remainingAtStart[other] ?? 0) - (context.contributions.get(other) ?? 0)));
  const base = { equity, pot: context.pot, toCall, heroCommitted, maxCommitment, opponents: opponents.length, foldable, callCaps, owed };
  const passive = estimateActionEvs({ ...base, betSize: 0 }).filter(row => row.action !== "bet" && row.action !== "raise");
  const aggressive: PostflopActionType = toCall > 0 ? "raise" : "bet";
  const canRaise = turn.allowed.includes(aggressive);
  // Opponents' equities do not depend on the size, only the price of the call does: computed once for every preset.
  const comboEquities = canRaise ? opponentComboEquities(ranges, currentRange(hand, turn, seat, [aggressive]), board, hole) : null;
  const sized = canRaise ? postflopPresets(aggressive, context, seat).flatMap(preset => {
    const sizing = { ...base, betSize: preset.amount };
    const chips = aggressionSizing(sizing);
    const fit = chips && comboEquities ? rangeFoldsAt(comboEquities, ranges, { pot: context.pot, ...chips, foldable, callCaps, owed, reraiseAt: RERAISE_EQUITY, maxCommitment, currentBet: context.currentBet }) : null;
    // The bet is valued as "nobody re-raises" (folds and callers from the rest of each range) plus the re-raise branch.
    const folds = fit ? fit.foldsIfNoReraise : defaultMultiwayFolds(defaultFoldEquity(sizing), foldable);
    const branch = fit && chips ? reraiseBranch({ pot: context.pot, heroRisk: chips.heroRisk, heroCommitted, currentBet: context.currentBet, maxCommitment, owed, callCaps,
      reraises: fit.reraises, reraiseEquities: reraiseEquities(hole, board, fit.reraiseRanges) }) : { none: 1, ev: 0 };
    const iterations = opponents.length > 1 ? MULTIWAY_SUBSET_ITERATIONS : HEADS_UP_CALLED_ITERATIONS;
    // Equity when called: callers keep their stronger hands, so betting is not valued against the whole range.
    const calledEquities = needsCalledEquity(folds) ? calledEquitiesOrNone(hole, board, ranges, folds, iterations, undefined, fit?.calling) : undefined;
    const rangeFolds = fit ? { foldEquities: folds, foldSource: "레인지 기준" } : {};
    const row = estimateActionEvs({ ...sizing, ...rangeFolds, ...(calledEquities ? { calledEquities } : {}) }).find(item => item.action === aggressive);
    return row ? [{ action: aggressive, label: `${aggressive} ${preset.label}`, amount: preset.amount, frequency: 0, ev: Math.round((branch.none * row.ev + branch.ev) * 100) / 100 }] : [];
  }) : [];
  const allowedPassive = passive.filter(row => turn.allowed.includes(row.action as PostflopActionType));
  const details: SizeDetail[] = [...allowedPassive.map(row => ({ action: row.action as PostflopActionType, label: row.action, frequency: 0, ev: row.ev })), ...sized];
  const best = details.reduce((top, row) => row.ev > top.ev ? row : top);
  const categories = [...new Set(details.map(row => row.action))].map(action => ({
    action, frequency: action === best.action ? 100 : 0, ev: Math.max(...details.filter(row => row.action === action).map(row => row.ev)),
  }));
  return {
    kind: "model", details,
    result: { source: "imported", actions: categories, bestAction: best.action, evSource: "solver" },
    note: `MODEL EV 근사: equity ${equity.toFixed(1)}% vs ${opponents.length}명 레인지, ${foldNote(canRaise, comboEquities !== null)}, 이후 스트리트 무시.${widened ? " 추정 레인지가 서로 겹쳐 모든 핸드를 낮은 비중으로 넣어 넓혔습니다." : ""}`,
  };
}

function foldNote(canRaise: boolean, rangeBased: boolean) {
  if (!canRaise) return "베팅 불가";
  return rangeBased ? "상대는 베팅 후 레인지 대비 equity가 콜 가격에 못 미치는 핸드를 폴드, 강한 핸드는 올인 리레이즈" : "상대는 사이즈별 break-even 비율로 폴드(레인지 계산 불가)";
}

/** 3-way turn or river request for the native multiway solver; null when the street did not start 3-handed. */
export function multiwayRequest(hand: SelfPlayHand, turn: PostflopTurn, actorHole: readonly [string, string]): MultiwaySolveRequest | null {
  if (turn.street === "flop") return null;
  const startSeats = streetStartSeats(hand, turn.street);
  if (startSeats.length !== MULTIWAY_MAX_PLAYERS) return null;
  // Every seat still in the hand, in postflop order (all-in seats included with a zero stack), as in the panel.
  const ordered = postflopOrder(positionsOf(hand), preflopState(hand).foldedSeats).filter(slot => startSeats.includes(slot));
  if (ordered.filter(slot => (turn.context.remainingAtStart[slot] ?? 0) > 0).length < 2) return null;
  const actor = { seat: turn.seat, hole: actorHole };
  const preset = getSolverPreset("multiway", turn.street);
  const committed = new Map(positionsOf(hand).map((_, slot) => [slot, Math.max(0, hand.startStacks[slot] - (turn.context.remainingAtStart[slot] ?? 0))]));
  return buildMultiwaySolveRequest({
    board: hand.board.slice(0, BOARD_COUNT[turn.street]), heroHole: [...actorHole], heroIndex: ordered.indexOf(turn.seat),
    players: ordered.map(slot => ({ range: streetStartRange(hand, turn.street, slot, actor), stack: turn.context.remainingAtStart[slot] ?? 0 })),
    pot: turn.context.potBefore, potLayers: streetStartPotLayers({ committed, players: ordered, pot: turn.context.potBefore }),
    history: turn.context.actions.map(action => ({ player: ordered.indexOf(action.seat), action: action.type, amount: action.amount })),
    iterations: preset.iterations, betPercent: preset.tree.betPercent, raisePercent: preset.tree.raisePercent, timeBudgetMs: preset.timeBudgetMs,
  });
}
