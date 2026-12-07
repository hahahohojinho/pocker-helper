import { describe, expect, it } from "vitest";
import type { WasmSolveRequest } from "../wasm-solver/request";
import { applyAction, createHand, handTurn, type SelfPlayHand } from "./hand-state";
import { adviceKey, headsUpRequest } from "./postflop-advice";
import { StreetSolveCache, streetSolveKey } from "./street-cache";
import type { PlayerActionType } from "../game-state";
import type { PostflopActionType } from "../postflop-machine";

const base: WasmSolveRequest = { board: "KsTd7c4h2s", hero: "AsAd", oopRange: "AA,KQs", ipRange: "KK,QJs", pot: 1000, stacks: [5000, 5000], iterations: 100, betSizes: [[[1, 2]], [[1, 1]]], maxRaises: 2, history: [] };
const answer = (best: string) => JSON.stringify({ source: "dcfr-native", strategy: [{ action: best, frequency: 1, ev: 1 }], best_action: best });
const solved = (nodes: unknown) => JSON.stringify({ ...JSON.parse(answer("check")), streetNodes: nodes });

const play = (hand: SelfPlayHand, steps: [PlayerActionType | PostflopActionType, number][]) => steps.reduce((current, [type, amount]) => {
  const result = applyAction(current, type, amount);
  if (!result.ok) throw new Error(`${type} ${amount}: ${result.message}`);
  return result.hand;
}, hand);

describe("streetSolveKey", () => {
  it("ignores the node, hero, export and iteration planning but not the game", () => {
    const key = streetSolveKey(base);
    expect(streetSolveKey({ ...base, hero: "KhKd", history: [{ action: "check" }], export: { combos: ["AsAd"], maxNodes: 4 }, iterationCostNs: 50 })).toBe(key);
    expect(streetSolveKey({ ...base, oopRange: "AA" })).not.toBe(key);
    expect(streetSolveKey({ ...base, betSizes: [[[1, 2], [3, 4]], [[1, 1]]] })).not.toBe(key);
    // An all-in in the history changes dcfr-core's tree (all-in offered everywhere).
    expect(streetSolveKey({ ...base, history: [{ action: "allin" }] })).not.toBe(key);
  });
});

describe("StreetSolveCache", () => {
  it("answers a later node of the same solve for the combo it was exported for", () => {
    const cache = new StreetSolveCache();
    cache.store(base, solved([
      { steps: [{ action: "check" }], player: "ip", answers: { KhKd: answer("bet") } },
      { steps: [{ action: "bet", size: [1, 2] }], player: "ip", answers: { KhKd: answer("call") } },
      { steps: [{ action: "check" }, { action: "bet", size: [1, 2] }, { action: "bet", size: [1, 1] }], player: "ip", answers: { KhKd: answer("fold") } },
    ]));
    expect(cache.lookup({ ...base, hero: "KhKd", history: [{ action: "check" }] })).toBe(answer("bet"));
    // The request says "raise" when facing a bet; the solver reports every sized action as "bet".
    expect(cache.lookup({ ...base, hero: "KhKd", history: [{ action: "check" }, { action: "bet", size: [1, 2] }, { action: "raise", size: [1, 1] }] })).toBe(answer("fold"));
    expect(cache.lookup({ ...base, hero: "QhJh", history: [{ action: "check" }] })).toBeNull();
    expect(cache.lookup({ ...base, hero: "KhKd", history: [{ action: "bet", size: [3, 4] }] })).toBeNull();
    expect(cache.lookup({ ...base, ipRange: "KK", hero: "KhKd", history: [{ action: "check" }] })).toBeNull();
    cache.clear();
    expect(cache.lookup({ ...base, hero: "KhKd", history: [{ action: "check" }] })).toBeNull();
  });
  it("keys later nodes after the solved request's own history and ignores malformed exports", () => {
    const cache = new StreetSolveCache();
    const atCheck = { ...base, history: [{ action: "check" as const }] };
    cache.store(atCheck, solved([{ steps: [{ action: "bet", size: [1, 2] }], player: "oop", answers: { AsAd: answer("call") } }]));
    expect(cache.lookup({ ...base, history: [{ action: "check" }, { action: "bet", size: [1, 2] }] })).toBe(answer("call"));
    cache.store(base, solved([{ steps: "x", answers: {} }, { steps: [{ action: "bet", size: [1.5, 2] }], answers: { AsAd: answer("x") } }]));
    cache.store(base, "not json");
    expect(cache.lookup({ ...base, history: [{ action: "bet", size: [1, 2] }] })).toBeNull();
  });
});

describe("headsUpRequest export", () => {
  it("asks for both seats' later answers without changing the solved spot", () => {
    const hand = play(createHand({ seed: 21, handNo: 0, stacks: Array(6).fill(100) }), [["fold", 0], ["fold", 0], ["fold", 0], ["open", 2.5], ["fold", 0], ["call", 2.5]]);
    const turn = handTurn(hand);
    if (turn.kind !== "postflop") throw new Error("expected a postflop turn");
    const hole = hand.holeCards[turn.seat]!;
    const combos = [hand.holeCards[0]!, hand.holeCards[5]!];
    const plain = headsUpRequest(hand, turn, hole, "native")!;
    const exported = headsUpRequest(hand, turn, hole, "native", undefined, combos)!;
    expect(exported.export).toEqual({ combos: combos.map(cards => cards.join("")), maxNodes: 4 });
    expect(adviceKey(exported)).toBe(adviceKey(plain));
    expect(streetSolveKey(exported)).toBe(streetSolveKey(plain));
  });
});
