import { describe, expect, it } from "vitest";
import type { HandTurn, SelfPlayHand } from "../self-play/hand-state";
import { applyAction, handTurn } from "../self-play/hand-state";
import { parsePostflopAdvice } from "../self-play/postflop-advice";
import { preflopAdvice } from "../self-play/preflop-advice";
import type { PlayerActionType } from "../game-state";
import type { PostflopActionType } from "../postflop-machine";
import { gradePostflopChoice, gradePreflopChoice, postflopCoachView, potOddsOf, preflopCoachView } from "./coach";
import { handReview, type HeroDecisionRecord } from "./review";
import type { EquityNow } from "./ranges";
import { createSoloHand, heroSlotFor } from "./session";

type ActiveTurn = Exclude<HandTurn, { kind: "over" }>;
const equityOf = (value: number): EquityNow => ({ equity: value, marginOfError: null, opponents: 1, basis: "range", widened: false });

function apply(hand: SelfPlayHand, type: PlayerActionType | PostflopActionType, amount: number) {
  const result = applyAction(hand, type, amount);
  if (!result.ok) throw new Error(`${type} ${amount}: ${result.message}`);
  return result.hand;
}
function active(hand: SelfPlayHand): ActiveTurn {
  const turn = handTurn(hand);
  if (turn.kind === "over") throw new Error("hand is over");
  return turn;
}

// Heads-up from the small blind: the hero limps and the big blind checks, so the hero is first on the flop.
function headsUpFlop() {
  const hand = createSoloHand({ seed: 21, handNo: 0, stacks: [100, 100], heroSlot: heroSlotFor(2, "SB") });
  return apply(apply(hand, "limp", 1), "check", 0);
}

const SOLVER_RAW = JSON.stringify({
  source: "dcfr-native", best_action: "check",
  strategy: [{ action: "check", frequency: 0.7, ev: 2 }, { action: "bet", frequency: 0.3, ev: 2 }],
  details: [
    { action: "check", label: "check", frequency: 0.7, ev: 2 },
    { action: "bet", label: "bet 33%", frequency: 0.3, ev: 2 },
    { action: "bet", label: "bet 75%", frequency: 0, ev: 1.4 },
  ],
});

describe("potOddsOf", () => {
  it("prices a call against the pot it would win", () => {
    expect(potOddsOf(2, 6)).toBeCloseTo(0.25, 10);
    expect(potOddsOf(0, 6)).toBe(0);
    expect(potOddsOf(50, 100)).toBeCloseTo(1 / 3, 10);
  });
});

describe("preflop coach", () => {
  const table = () => createSoloHand({ seed: 3, handNo: 0, stacks: Array(6).fill(100), heroSlot: heroSlotFor(6, "UTG") });
  const adviceFor = (hole: [string, string]) => {
    const hand = table();
    const turn = active(hand);
    if (turn.kind !== "preflop") throw new Error("expected preflop");
    const advice = preflopAdvice(hand, turn.seat, hole);
    if (!advice) throw new Error("no advice");
    return { hand, turn, advice };
  };

  it("shows the recommendation, the rows, and where the numbers come from", () => {
    const { turn, advice } = adviceFor(["As", "Kd"]);
    const view = preflopCoachView({ turn, advice, equity: equityOf(64.2) });
    expect(view.street).toBe("preflop");
    expect(view.position).toBe("UTG");
    expect(view.handClass).toBe("AKo");
    expect(["SOLVED PACK", "LICENSED DATASET", "ACTION BASELINE · NOT GTO"]).toContain(view.source);
    expect(view.rows.map(row => row.label)).toContain("Fold");
    expect(view.rows.filter(row => row.primary)).toHaveLength(1);
    expect(view.recommendation).toContain("%");
    expect(view.equity).toBe(64.2);
    expect(view.equityNote).toContain("상대 1명");
    // Unopened, UTG owes the big blind to limp.
    expect(view.toCall).toBe(1);
    expect(view.note).toContain("팟 오즈");
    expect(view.pending).toBe(false);
  });

  it("compares equity with the price when facing a raise", () => {
    const hand = createSoloHand({ seed: 8, handNo: 0, stacks: Array(6).fill(100), heroSlot: heroSlotFor(6, "BB") });
    // UTG opens, everyone folds to the hero's big blind.
    let current = hand;
    for (let step = 0; step < 5; step++) {
      const turn = active(current);
      if (turn.seat === 0) break;
      current = apply(current, "fold", 0);
    }
    const turn = active(current);
    if (turn.kind !== "preflop") throw new Error("expected preflop");
    const advice = preflopAdvice(current, turn.seat, ["As", "Kd"]);
    if (!advice) throw new Error("no advice");
    const view = preflopCoachView({ turn, advice, equity: equityOf(20) });
    expect(view.toCall).toBeGreaterThan(0);
    expect(view.potOdds).toBeGreaterThan(0);
    expect(view.note).toContain("콜은 가격에 못 미칩니다");
  });

  it("grades by how often the strategy takes the chosen line", () => {
    const { advice } = adviceFor(["As", "Ah"]);
    expect(gradePreflopChoice(advice, "open")).toMatchObject({ verdict: "good", chosen: "Open 100%", recommended: "Open 100%" });
    const fold = gradePreflopChoice(advice, "fold");
    expect(fold.verdict).toBe("mistake");
    expect(fold.note).toContain("기준선은");
    expect(fold.evLoss).toBeUndefined();
  });
});

describe("postflop coach", () => {
  it("waits for the solve with the price already on screen", () => {
    const hand = headsUpFlop();
    const turn = active(hand);
    if (turn.kind !== "postflop") throw new Error("expected postflop");
    const view = postflopCoachView({ turn, equity: equityOf(45), state: null });
    expect(view.pending).toBe(true);
    expect(view.rows).toHaveLength(0);
    expect(view.note).toContain("에퀴티와 팟 오즈로 먼저 판단");
    expect(view.equityNote).toContain("상대 1명");
  });

  it("renders the solver answer with per-action frequencies and EVs", () => {
    const hand = headsUpFlop();
    const turn = active(hand);
    if (turn.kind !== "postflop") throw new Error("expected postflop");
    const view = postflopCoachView({ turn, equity: equityOf(45), state: { status: "done", advice: parsePostflopAdvice(SOLVER_RAW), method: "HU DCFR NATIVE", notes: [] } });
    expect(view.source).toBe("SOLVER");
    expect(view.sourceNote).toContain("HU DCFR NATIVE");
    expect(view.pending).toBe(false);
    expect(view.recommendation).toContain("check");
    expect(view.rows.map(row => row.label)).toContain("bet 75%");
    expect(view.rows.find(row => row.primary)?.label).toBe("check");
    expect(view.note).toContain("코치 추천");
  });

  it("grades by EV loss against the best option", () => {
    const hand = headsUpFlop();
    const turn = active(hand);
    if (turn.kind !== "postflop") throw new Error("expected postflop");
    const advice = parsePostflopAdvice(SOLVER_RAW);
    const check = gradePostflopChoice(advice, "check", 0, turn.context, turn.seat);
    expect(check).toMatchObject({ verdict: "good", evLoss: 0 });
    const bigBet = gradePostflopChoice(advice, "bet", 4, turn.context, turn.seat);
    expect(bigBet?.verdict).toBe("mixed");
    expect(bigBet?.evLoss).toBeCloseTo(0.6, 10);
    expect(bigBet?.note).toContain("EV 손실 0.60BB");
    expect(gradePostflopChoice(advice, "fold", 0, turn.context, turn.seat)).toBeNull();
  });
});

describe("hand review", () => {
  const preflopRecord = (type: PlayerActionType): HeroDecisionRecord => {
    const hand = createSoloHand({ seed: 3, handNo: 0, stacks: Array(6).fill(100), heroSlot: heroSlotFor(6, "UTG") });
    const turn = active(hand);
    if (turn.kind !== "preflop") throw new Error("expected preflop");
    const advice = preflopAdvice(hand, turn.seat, ["As", "Ah"]);
    if (!advice) throw new Error("no advice");
    return { id: "0-0-0", street: "preflop", label: "PREFLOP UTG Open 2.5", potOdds: 0, equity: null, preflop: { advice, type }, solve: null };
  };
  it("marks a decision whose solve has not landed as pending", () => {
    const hand = headsUpFlop();
    const turn = active(hand);
    if (turn.kind !== "postflop") throw new Error("expected postflop");
    const bet = apply(hand, "bet", 1.65);
    const record: HeroDecisionRecord = {
      id: "0-2-1", street: "flop", label: "FLOP SB Bet 1.65", potOdds: 0, equity: 40,
      preflop: null, solve: { key: "spot-1", type: "bet", amount: 1.65, context: turn.context, seat: turn.seat },
    };
    const pending = handReview([preflopRecord("open"), record], {});
    expect(pending.pending).toBe(1);
    expect(pending.counts.good).toBe(1);
    expect(pending.summary).toContain("내 결정 2개");
    expect(pending.summary).toContain("1개 채점 대기");
    expect(bet).toBeDefined();
    const graded = handReview([record], { "spot-1": { status: "done", advice: parsePostflopAdvice(SOLVER_RAW) } });
    expect(graded.counts.mixed).toBe(1);
    expect(graded.evLoss).toBeCloseTo(0.6, 10);
    expect(graded.summary).toContain("포스트플랍 EV 손실 0.6BB");
  });
  it("counts a preflop mistake without inventing an EV loss", () => {
    const review = handReview([preflopRecord("fold")], {});
    expect(review.counts.mistake).toBe(1);
    expect(review.evLoss).toBe(0);
    expect(review.summary).not.toContain("EV 손실");
  });
});
