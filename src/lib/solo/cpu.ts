import { seededRandom } from "../equity";
import type { PlayerActionType } from "../game-state";
import type { PostflopActionType } from "../postflop-machine";
import { postflopCallAmount, postflopPresets, preflopRaisePresets, type SizePreset } from "../self-play/sizing";
import type { HandTurn, SelfPlayHand } from "../self-play/hand-state";
import { applyAction } from "../self-play/hand-state";
import { preflopAdvice, type PreflopBucket } from "../self-play/preflop-advice";
import { equityNow } from "./ranges";

export interface CpuAction { type: PlayerActionType | PostflopActionType; amount: number; note: string; }
type ActiveTurn = Exclude<HandTurn, { kind: "over" }>;
type PostflopTurn = Extract<HandTurn, { kind: "postflop" }>;

const RAISE_ORDER: readonly PlayerActionType[] = ["open", "3bet", "4bet", "5bet"];
const BLINDS = new Set(["SB", "BB"]);
/** Equity the CPU wants above the pot odds before putting more chips in. */
const CALL_MARGIN = 0.02;
/** Strong enough to raise for value, and how often it does instead of only calling. */
const RAISE_STRENGTH = 0.65;
const RAISE_FREQUENCY = 0.4;
/** Value-bet and bluff thresholds with their frequencies. */
const VALUE_STRENGTH = 0.6;
const VALUE_FREQUENCY = 0.7;
const BLUFF_STRENGTH = 0.3;
const BLUFF_FREQUENCY = 0.15;
const BET_POT_FRACTION = 0.66;
/** Sample size for a CPU equity check; the CPU only needs a rough read, and this runs at every CPU decision. */
const CPU_EQUITY_ITERATIONS = 2500;

/**
 * A seed for this decision derived from the hand and how far the action has gone, so a hand replays exactly (undo,
 * re-running a hand from the same seed) without holding random state.
 */
export function cpuRandom(hand: SelfPlayHand, seat: number): () => number {
  const seed = (hand.seed ^ Math.imul(hand.handNo, 0x9e3779b1) ^ Math.imul(seat + 1, 0x85ebca6b)
    ^ Math.imul(hand.preflop.filter(action => !action.implicit).length, 0xc2b2ae35) ^ Math.imul(hand.postflop.length, 0x27d4eb2f)) >>> 0;
  return seededRandom(seed);
}

function nearest(presets: SizePreset[], target: number): SizePreset {
  return presets.reduce((best, preset) => Math.abs(preset.amount - target) < Math.abs(best.amount - target) ? preset : best);
}

/** The first candidate the engine accepts; a CPU decision must always be a legal action. */
function legalise(hand: SelfPlayHand, preferred: CpuAction, fallbacks: CpuAction[], note: string): CpuAction {
  for (const candidate of [preferred, ...fallbacks]) {
    if (applyAction(hand, candidate.type, candidate.amount).ok) return { ...candidate, note };
  }
  return { type: "fold", amount: 0, note };
}

function passiveFallbacks(turn: ActiveTurn): CpuAction[] {
  const fallbacks: CpuAction[] = [];
  if (turn.kind === "preflop") {
    if (turn.allowed.includes("check")) fallbacks.push({ type: "check", amount: 0, note: "" });
    if (turn.allowed.includes("limp")) fallbacks.push({ type: "limp", amount: 1, note: "" });
    if (turn.allowed.includes("call")) fallbacks.push({ type: "call", amount: Math.min(turn.amounts.currentBet, turn.amounts.committed + turn.amounts.remainingStack), note: "" });
  } else {
    if (turn.allowed.includes("check")) fallbacks.push({ type: "check", amount: 0, note: "" });
    if (turn.allowed.includes("call")) fallbacks.push({ type: "call", amount: postflopCallAmount(turn.context, turn.seat), note: "" });
  }
  fallbacks.push({ type: "fold", amount: 0, note: "" });
  return fallbacks;
}

/**
 * Preflop the CPU samples the solved pack's (or, without one, the baseline's) fold / passive / aggressive frequencies,
 * exactly the numbers the coach shows, and sizes the raise like the dock's "기본" preset.
 */
function preflopAction(hand: SelfPlayHand, turn: Extract<HandTurn, { kind: "preflop" }>, random: () => number): CpuAction {
  const advice = preflopAdvice(hand, turn.seat, hand.holeCards[turn.seat]!);
  const frequencies = advice?.frequencies ?? { Fold: 0, Call: 100, "3-bet": 0 };
  const roll = random() * 100;
  const bucket: PreflopBucket = roll < frequencies.Fold ? "Fold" : roll < frequencies.Fold + frequencies.Call ? "Call" : "3-bet";
  // Say where the frequencies sampled here came from: a solved pack, the licensed RFI dataset, or the baseline.
  const source = advice?.strategySource.startsWith("pack:") ? "CPU · SOLVED PACK"
    : advice?.strategySource.startsWith("dataset:") ? "CPU · DATASET" : "CPU · BASELINE";
  const note = `${source} · ${advice?.hand ?? "?"} ${bucket} ${Math.round(frequencies[bucket])}%`;
  const fallbacks = passiveFallbacks(turn);
  if (bucket === "Fold") return legalise(hand, { type: "fold", amount: 0, note }, fallbacks, note);
  if (bucket === "Call") return legalise(hand, fallbacks[0], fallbacks.slice(1), note);
  const raiseType = RAISE_ORDER.find(type => turn.allowed.includes(type));
  if (!raiseType) return legalise(hand, fallbacks[0], fallbacks.slice(1), note);
  const presets = preflopRaisePresets(raiseType, hand.preflop, turn.amounts, BLINDS.has(turn.position));
  const usual = presets.find(preset => preset.label === "기본") ?? presets[0];
  return legalise(hand, { type: raiseType, amount: usual.amount, note }, fallbacks, note);
}

/**
 * Postflop the CPU plays one street off its equity against the other seats' public ranges and the pot odds: call when
 * the price is beaten, raise strong hands sometimes, value-bet and occasionally bluff. A one-street heuristic, not a
 * solver — the UI labels it CPU BASELINE.
 */
function postflopAction(hand: SelfPlayHand, turn: PostflopTurn, random: () => number): CpuAction {
  const { context, seat } = turn;
  const stack = context.remainingAtStart[seat] ?? 0;
  const committed = context.contributions.get(seat) ?? 0;
  const toCall = Math.min(Math.max(0, context.currentBet - committed), stack);
  const potOdds = toCall > 0 ? toCall / (context.pot + toCall) : 0;
  const { equity, basis } = equityNow(hand, turn.street, hand.holeCards[seat]!, seat, CPU_EQUITY_ITERATIONS);
  const strength = equity / 100;
  const note = `CPU BASELINE · 에퀴티 ${Math.round(equity)}%${basis === "random" ? " (랜덤 상대)" : ""} vs 팟 오즈 ${Math.round(potOdds * 100)}%`;
  const fallbacks = passiveFallbacks(turn);
  if (toCall > 0) {
    if (strength < potOdds + CALL_MARGIN) return legalise(hand, { type: "fold", amount: 0, note }, fallbacks, note);
    const raise = postflopPresets("raise", context, seat);
    if (turn.allowed.includes("raise") && strength >= RAISE_STRENGTH && random() < RAISE_FREQUENCY) {
      const target = nearest(raise, Math.max(context.currentBet * 3, context.currentBet + context.lastFullRaiseSize));
      return legalise(hand, { type: "raise", amount: target.amount, note }, fallbacks, note);
    }
    return legalise(hand, { type: "call", amount: postflopCallAmount(context, seat), note }, fallbacks, note);
  }
  const bets = turn.allowed.includes("bet") ? postflopPresets("bet", context, seat) : [];
  const betting = strength >= VALUE_STRENGTH ? random() < VALUE_FREQUENCY : strength <= BLUFF_STRENGTH ? random() < BLUFF_FREQUENCY : false;
  if (betting && bets.length) return legalise(hand, { type: "bet", amount: nearest(bets, context.pot * BET_POT_FRACTION).amount, note }, fallbacks, note);
  return legalise(hand, { type: "check", amount: 0, note }, fallbacks, note);
}

/** The CPU's action for the seat to act, deterministic for a given hand and action history. */
export function cpuAction(hand: SelfPlayHand, turn: ActiveTurn, random = cpuRandom(hand, turn.seat)): CpuAction {
  if (!hand.holeCards[turn.seat]) return { type: "fold", amount: 0, note: "CPU BASELINE · 카드 없음" };
  return turn.kind === "preflop" ? preflopAction(hand, turn, random) : postflopAction(hand, turn, random);
}
