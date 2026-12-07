import { calculateEquity } from "../equity";
import { conditionRangeOnPostflop, inferRangeFromPreflop } from "../range-model";
import { rangesAndEquity } from "../self-play/model-advice";
import { BOARD_COUNT, postflopSetup, preflopState, type PostflopStreet, type SelfPlayHand } from "../self-play/hand-state";
import { SLOT_POSITIONS, SOLO_TABLE_SIZE } from "./session";

export type PublicStreet = "preflop" | PostflopStreet;
/** Sample sizes per opponent before the table-size budget below; about +-1.5%p with one opponent. */
const EQUITY_ITERATIONS: Record<PublicStreet, number> = { preflop: 2500, flop: 4000, turn: 4000, river: 4000 };
/** Total combos sampled per run is kept near this, so a 6-way hero turn does not freeze the table for long. */
const MIN_ITERATIONS = 1200;

/** Seats still in the hand at this point of the street: everyone dealt in, minus the folds. */
export function liveSeatsAt(hand: SelfPlayHand, street: PublicStreet): number[] {
  if (street === "preflop") {
    const state = preflopState(hand);
    return SLOT_POSITIONS.map((_, seat) => seat).filter(seat => !state.foldedSeats.has(seat));
  }
  const { activeSeats, contextAt } = postflopSetup(hand);
  const context = contextAt(street);
  return activeSeats.filter(seat => !context.foldedSeats.has(seat));
}

/**
 * The range a seat can hold from public information alone: its preflop actions, then its postflop actions weighted on
 * this board. It is the recorder's action baseline, not solver GTO data.
 */
export function publicRange(hand: SelfPlayHand, street: PublicStreet, seat: number): string {
  const preflop = inferRangeFromPreflop({ actions: hand.preflop, seat, position: SLOT_POSITIONS[seat], stack: hand.startStacks[seat], tableSize: SOLO_TABLE_SIZE }).text;
  if (street === "preflop") return preflop;
  const actions = hand.postflop.filter(action => action.seat === seat).map(action => action.type);
  return conditionRangeOnPostflop({ rangeText: preflop, boardCodes: hand.board.slice(0, BOARD_COUNT[street]), actions });
}

export interface EquityNow {
  /** Percent 0-100. */
  equity: number;
  marginOfError: number | null;
  opponents: number;
  /** "range": both sides were dealt from inferred ranges; "random": the ranges could not be dealt and plain random hands were used. */
  basis: "range" | "random";
  /** True when inferred ranges had to be widened so they could be dealt together. */
  widened: boolean;
}

/**
 * Equity of `hole` against every other live seat, each dealt from its public range. Only cards the seat could know
 * are an input: the hero's real cards are never used to value an opponent's decision.
 */
export function equityNow(hand: SelfPlayHand, street: PublicStreet, hole: readonly [string, string], actorSeat: number, iterations = EQUITY_ITERATIONS[street]): EquityNow {
  const opponents = liveSeatsAt(hand, street).filter(seat => seat !== actorSeat);
  const board = street === "preflop" ? [] : hand.board.slice(0, BOARD_COUNT[street]);
  if (!opponents.length) return { equity: 100, marginOfError: 0, opponents: 0, basis: "range", widened: false };
  const ranges = opponents.map(seat => publicRange(hand, street, seat));
  const samples = Math.max(MIN_ITERATIONS, Math.round(iterations / opponents.length));
  try {
    const { equity, widened } = rangesAndEquity([...hole], board, ranges, samples);
    return { equity, marginOfError: null, opponents: opponents.length, basis: "range", widened };
  } catch (error) {
    // Ranges that cannot be dealt (e.g. all opponents inferred on the same few combos) fall back to random hands.
    console.warn("Range equity failed; using random hands", error);
    const random = calculateEquity([...hole], board, opponents.length, Math.min(samples, 2500), hand.seed);
    return { equity: random.equity, marginOfError: random.marginOfError, opponents: opponents.length, basis: "random", widened: false };
  }
}
