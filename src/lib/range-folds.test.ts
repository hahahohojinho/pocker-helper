import { describe, expect, it } from "vitest";
import { aggressionSizing, defaultFoldEquity, estimateActionEvs } from "./decision-ev";
import { comboEquitiesVsRange, parseWeightedRange, type ComboEquity } from "./range-equity";
import { callingRangeAt, foldShareAt, needsCalledEquity, opponentComboEquities, reraiseBranch, rangeFoldsAt, requiredCallEquity } from "./range-folds";

const combo = (cards: [string, string], equity: number, weight = 1): ComboEquity => ({ cards, weight, equity });

describe("range fold helpers", () => {
  it("prices a call as its share of the final pot", () => {
    expect(requiredCallEquity(10, 10, 10)).toBeCloseTo(1 / 3);
    expect(requiredCallEquity(10, 5, 0)).toBe(0);
  });

  it("folds the weight below the price and returns the rest as a parsable range", () => {
    const combos = [combo(["As", "Ah"], 0.9), combo(["7c", "2d"], 0.1, 0.5), combo(["Kd", "Kc"], 0.4, 0.5)];
    expect(foldShareAt(combos, 0.3)).toBeCloseTo(0.25);
    expect(foldShareAt(combos, 0.95)).toBe(1);
    const calling = callingRangeAt(combos, 0.3);
    expect(parseWeightedRange(calling).map(item => item.cards.join(""))).toEqual(["AsAh", "KdKc"]);
    expect(callingRangeAt(combos, 0.95)).toBe("");
  });

  it("values each combo against the bettor's range without the board or dead cards", () => {
    const board = ["2c", "3d", "8h"];
    const combos = comboEquitiesVsRange("AA,54s", "KK", board, ["Ah"], 8000, 7);
    expect(combos.every(item => !item.cards.includes("Ah") && item.cards.every(card => !board.includes(card)))).toBe(true);
    const aces = combos.filter(item => item.cards[0][0] === "A");
    const wheel = combos.filter(item => item.cards[0][0] === "5");
    expect(aces).toHaveLength(3);
    expect(Math.min(...aces.map(item => item.equity))).toBeGreaterThan(0.75);
    expect(Math.max(...wheel.map(item => item.equity))).toBeLessThan(0.6);
  });

  it("folds more against bigger bets and never folds an all-in opponent", () => {
    const combos = opponentComboEquities(["AA,KK,QQ,T9s,76s,32o"], "AA,KK,QQ,JJ,AK", ["Kh", "8d", "4c"], ["Js", "Jc"])!;
    expect(combos).not.toBeNull();
    const ranges = ["AA,KK,QQ,T9s,76s,32o"];
    const small = rangeFoldsAt(combos, ranges, { pot: 10, heroRisk: 3, villainCall: 3, foldable: [true] });
    const big = rangeFoldsAt(combos, ranges, { pot: 10, heroRisk: 20, villainCall: 20, foldable: [true] });
    expect(big.folds[0]).toBeGreaterThan(small.folds[0]);
    expect(rangeFoldsAt(combos, ranges, { pot: 10, heroRisk: 20, villainCall: 20, foldable: [false] })).toMatchObject({ folds: [0], calling: ranges, reraises: [0] });
  });

  it("needs caller-specific equity whenever someone calls and someone folds", () => {
    expect(needsCalledEquity([1, 0])).toBe(true);
    expect(needsCalledEquity([0.4])).toBe(true);
    expect(needsCalledEquity([0, 0])).toBe(false);
    expect(needsCalledEquity([1, 1])).toBe(false);
  });

  it("prices a short caller's call on the part of the bet it can match", () => {
    const combos = [[combo(["As", "Ah"], 0.3)]];
    // Pot 10, bet 30, caller has 5 behind: it risks 5 to win 10 + 5, needing 25%; the full bet would need 30/70.
    expect(rangeFoldsAt(combos, ["AA"], { pot: 10, heroRisk: 30, villainCall: 30, foldable: [true], callCaps: [5] }).folds).toEqual([0]);
    expect(rangeFoldsAt(combos, ["AA"], { pot: 10, heroRisk: 30, villainCall: 30, foldable: [true] }).folds).toEqual([1]);
  });

  it("splits continuing combos into callers and all-in re-raisers", () => {
    const combos = [[combo(["As", "Ah"], 0.9), combo(["Kd", "Kc"], 0.5), combo(["7c", "2d"], 0.1, 2)]];
    const fit = rangeFoldsAt(combos, ["AA,KK,72o"], { pot: 10, heroRisk: 5, villainCall: 5, foldable: [true], callCaps: [50], reraiseAt: 0.6 });
    expect(fit.folds[0]).toBeCloseTo(0.5);
    expect(fit.reraises[0]).toBeCloseTo(0.25);
    expect(fit.calling[0]).toBe("KdKc:1");
    expect(fit.reraiseRanges[0]).toBe("AsAh:1");
    expect(fit.foldsIfNoReraise[0]).toBeCloseTo(2 / 3);
    // An all-in bet cannot be re-raised: the strong combos just call.
    const allIn = rangeFoldsAt(combos, ["AA,KK,72o"], { pot: 10, heroRisk: 50, villainCall: 50, foldable: [true], callCaps: [50], reraiseAt: 0.6 });
    expect(allIn.reraises[0]).toBe(0);
    // Nor can a short hero's all-in bet, even when the opponent has chips left behind.
    const shortHero = rangeFoldsAt(combos, ["AA,KK,72o"], { pot: 10, heroRisk: 20, villainCall: 20, foldable: [true], callCaps: [80], reraiseAt: 0.6, maxCommitment: 20, currentBet: 0 });
    expect(shortHero.reraises[0]).toBe(0);
  });

  it("folds exactly when nothing is left between the call price and the re-raise line", () => {
    // 0.3 folds, 0.7 re-raises, nobody just calls: 1 - 0.7 rounds to 0.30000000000000004.
    const combos = [[combo(["7c", "2d"], 0.1, 0.3), combo(["As", "Ah"], 0.9, 0.7)]];
    const fit = rangeFoldsAt(combos, ["72o,AA"], { pot: 10, heroRisk: 5, villainCall: 5, foldable: [true], callCaps: [50], reraiseAt: 0.6 });
    expect(fit.calling[0]).toBe("");
    expect(fit.foldsIfNoReraise[0]).toBe(1);
  });

  it("folds to a re-raise it cannot call and calls one it beats", () => {
    const spot = { pot: 10, heroRisk: 5, heroCommitted: 0, currentBet: 0, maxCommitment: 100, owed: [0], callCaps: [100], reraises: [0.2] };
    const weak = reraiseBranch({ ...spot, reraiseEquities: [0.1] });
    expect(weak.none).toBeCloseTo(0.8);
    expect(weak.ev).toBeCloseTo(0.2 * -5);
    // 60% against the shove: 0.6 * (10 + 100 + 100) - 100 = 26 per re-raise.
    expect(reraiseBranch({ ...spot, reraiseEquities: [0.6] }).ev).toBeCloseTo(0.2 * 26);
    expect(reraiseBranch({ ...spot, reraises: [0], reraiseEquities: [null] })).toEqual({ none: 1, ev: 0 });
  });

  it("returns null when a range cannot be valued", () => {
    expect(opponentComboEquities([""], "AA", ["Kh", "8d", "4c"], [])).toBeNull();
  });

  it("stops a weak hand from profiting off break-even folds when the caller's range is strong", () => {
    // Hero holds 7-2 on K-8-4; the caller's range is all made hands that beat a bluff: none of it folds to a pot bet.
    const board = ["Kh", "8d", "4c"], hero = ["7s", "2d"], ranges = ["KK,88,AK"];
    const combos = opponentComboEquities(ranges, "AA,KK,QQ,72o", board, hero)!;
    const sizing = { equity: 5, pot: 10, toCall: 0, betSize: 10 };
    const chips = aggressionSizing(sizing)!;
    const fit = rangeFoldsAt(combos, ranges, { pot: 10, ...chips, foldable: [true] });
    expect(fit.folds[0]).toBeLessThan(defaultFoldEquity(sizing));
    const bet = (extra: object) => estimateActionEvs({ ...sizing, ...extra }).find(row => row.action === "bet")!;
    const rangeBet = bet({ foldEquities: fit.folds, foldSource: "레인지 기준" });
    expect(rangeBet.ev).toBeLessThan(bet({}).ev);
    expect(rangeBet.assumption).toContain("레인지 기준");
  });
});
