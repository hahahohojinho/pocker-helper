import { describe, expect, it } from "vitest";
import type { PlayerActionType } from "../game-state";
import type { PostflopActionType } from "../postflop-machine";
import { applyAction, handTurn, type HandTurn, type SelfPlayHand } from "../self-play/hand-state";
import { finishHand } from "../self-play/settlement";
import { NO_RAKE } from "../table-config";
import { cpuAction, cpuRandom } from "./cpu";
import { createSoloHand, heroSeatOf, heroSlotFor, SLOT_POSITIONS } from "./session";

type ActiveTurn = Exclude<HandTurn, { kind: "over" }>;

const heroSlot = (players: number, position: Parameters<typeof heroSlotFor>[1]) => heroSlotFor(players, position);

/** Gives the CPU seat a chosen hand, so the frequency it samples does not depend on the seed's deal. */
function withHole(hand: SelfPlayHand, seat: number, hole: [string, string]): SelfPlayHand {
  return { ...hand, holeCards: hand.holeCards.map((cards, index) => index === seat ? hole : cards) };
}

function active(hand: SelfPlayHand): ActiveTurn {
  const turn = handTurn(hand);
  if (turn.kind === "over") throw new Error("hand is over");
  return turn;
}

function apply(hand: SelfPlayHand, type: PlayerActionType | PostflopActionType, amount: number) {
  const result = applyAction(hand, type, amount);
  if (!result.ok) throw new Error(`${type} ${amount}: ${result.message}`);
  return result.hand;
}

/** The hero's scripted line: check when free, call when it can, otherwise fold. */
function heroMove(turn: ActiveTurn): [PlayerActionType | PostflopActionType, number] {
  // The two streets' allowed lists have different element types; widen so one check covers both.
  const allowed: (PlayerActionType | PostflopActionType)[] = turn.allowed;
  if (allowed.includes("check")) return ["check", 0];
  if (allowed.includes("limp")) return ["limp", 1];
  if (allowed.includes("call")) return ["call", turn.kind === "preflop" ? Math.min(turn.amounts.currentBet, turn.amounts.committed + turn.amounts.remainingStack) : Math.min(turn.context.currentBet, turn.context.remainingAtStart[turn.seat] ?? 0)];
  return ["fold", 0];
}

/** Plays a whole hand with the CPU seats acting for themselves; the hero follows its script. */
function playOut(hand: SelfPlayHand, heroSeat: number, limit = 200) {
  let current = hand;
  let cpuActions = 0;
  for (let step = 0; step < limit; step++) {
    const turn = handTurn(current);
    if (turn.kind === "over") return { hand: current, turn, cpuActions };
    if (turn.seat === heroSeat) {
      const [type, amount] = heroMove(turn);
      current = apply(current, type, amount);
      continue;
    }
    const action = cpuAction(current, turn);
    // Every CPU decision has to be a legal action of the engine.
    current = apply(current, action.type, action.amount);
    cpuActions += 1;
  }
  throw new Error(`hand did not finish within ${limit} actions`);
}

describe("cpuRandom", () => {
  it("is derived from the hand and the action history, not from hidden state", () => {
    const hand = createSoloHand({ seed: 77, handNo: 3, stacks: Array(6).fill(100), heroSlot: heroSlot(6, "BB") });
    const first = cpuRandom(hand, 1);
    const again = cpuRandom(hand, 1);
    expect([first(), first(), first()]).toEqual([again(), again(), again()]);
    expect(cpuRandom(hand, 2)()).not.toBe(cpuRandom(hand, 1)());
  });
});

describe("preflop frequencies", () => {
  // The CPU plays unopened UTG with the hero in the big blind; the seat is the same for every sample.
  const table = () => createSoloHand({ seed: 1, handNo: 0, stacks: Array(6).fill(100), heroSlot: heroSlot(6, "BB") });
  const samples = (hole: [string, string], count = 120) => {
    const base = table();
    const cpuSeat = active(base).seat;
    expect(SLOT_POSITIONS[cpuSeat]).toBe("UTG");
    const counts = { fold: 0, aggressive: 0, passive: 0 };
    for (let seed = 0; seed < count; seed++) {
      const hand = withHole({ ...base, seed }, cpuSeat, hole);
      const action = cpuAction(hand, active(hand));
      if (action.type === "fold") counts.fold += 1;
      else if (action.type === "open" || action.type === "3bet" || action.type === "4bet" || action.type === "5bet") counts.aggressive += 1;
      else counts.passive += 1;
      expect(action.note).toMatch(/^CPU · (SOLVED PACK|DATASET|BASELINE) · /);
    }
    return counts;
  };
  it("opens aces and never folds them unopened", () => {
    const counts = samples(["As", "Ah"]);
    expect(counts.fold).toBe(0);
    expect(counts.aggressive / 120).toBeGreaterThan(0.7);
  });
  it("mostly folds the worst hand from under the gun", () => {
    const counts = samples(["7c", "2d"]);
    expect(counts.fold / 120).toBeGreaterThan(0.6);
  });
});

describe("postflop policy", () => {
  it("answers a bet with a legal fold, call or raise and quotes the price it used", () => {
    const heroSeat = heroSlot(2, "SB");
    const hand = createSoloHand({ seed: 21, handNo: 0, stacks: [100, 100], heroSlot: heroSeat });
    const limped = apply(hand, "limp", 1);
    const checked = apply(limped, "check", 0);
    const bet = apply(checked, "bet", 2);
    const action = cpuAction(bet, active(bet));
    expect(["fold", "call", "raise"]).toContain(action.type);
    expect(action.note).toContain("팟 오즈");
    expect(applyAction(bet, action.type, action.amount).ok).toBe(true);
  });
});

describe("whole hands", () => {
  it("acts legally and settles every hand, for 2 to 6 players", () => {
    let sawPostflop = 0;
    for (const players of [2, 3, 4, 5, 6]) {
      const position = players === 2 ? "BB" : players >= 4 ? "CO" : "BTN";
      for (const seed of [3, 8]) {
        const hand = createSoloHand({ seed, handNo: seed, stacks: Array(players).fill(100), heroSlot: heroSlot(players, position) });
        const heroSeat = heroSeatOf(hand);
        const played = playOut(hand, heroSeat);
        expect(played.cpuActions).toBeGreaterThan(0);
        if (played.hand.postflop.length > 0) sawPostflop += 1;
        expect(played.hand.postflop.length + played.hand.preflop.length).toBeLessThan(200);
        const settled = finishHand(played.hand, NO_RAKE);
        if (!settled.ok) throw new Error(settled.message);
        const seats = played.hand.seatPlayer.flatMap((player, seat) => player === null ? [] : [seat]);
        const before = seats.reduce((total, seat) => total + played.hand.startStacks[seat], 0);
        const after = seats.reduce((total, seat) => total + settled.stacks[seat], 0);
        expect(after).toBeCloseTo(before, 6);
        expect(settled.payouts.some(payout => payout > 0)).toBe(true);
      }
    }
    // The postflop policy is exercised, not only the preflop one.
    expect(sawPostflop).toBeGreaterThan(0);
  }, 120_000);
  it("replays the same hand identically", () => {
    const hand = createSoloHand({ seed: 31, handNo: 0, stacks: Array(6).fill(60), heroSlot: heroSlot(6, "BTN") });
    const heroSeat = heroSeatOf(hand);
    const first = playOut(hand, heroSeat);
    const second = playOut(hand, heroSeat);
    expect(second.hand.preflop).toEqual(first.hand.preflop);
    expect(second.hand.postflop).toEqual(first.hand.postflop);
  }, 60_000);
});

describe("labels", () => {
  it("keeps the seat positions the review and UI read", () => {
    const hand = createSoloHand({ seed: 4, handNo: 0, stacks: Array(4).fill(100), heroSlot: heroSlot(4, "SB") });
    expect(SLOT_POSITIONS[heroSeatOf(hand)]).toBe("SB");
  });
});
