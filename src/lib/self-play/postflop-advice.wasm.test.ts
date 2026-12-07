import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WasmSolverEngine } from "../wasm-solver/engine";
import { applyAction, createHand, handTurn, type SelfPlayHand } from "./hand-state";
import { gradePostflop, headsUpRequest, parsePostflopAdvice } from "./postflop-advice";
import { StreetSolveCache } from "./street-cache";
import type { PlayerActionType } from "../game-state";
import type { PostflopActionType } from "../postflop-machine";

const wasmPath = join(process.cwd(), "public", "solver", "rangelab_dcfr_wasm.wasm");
const play = (hand: SelfPlayHand, steps: [PlayerActionType | PostflopActionType, number][]) => steps.reduce((current, [type, amount]) => {
  const result = applyAction(current, type, amount);
  if (!result.ok) throw new Error(`${type} ${amount}: ${result.message}`);
  return result.hand;
}, hand);

describe.skipIf(!existsSync(wasmPath))("self-play river advice (real wasm)", () => {
  it("solves the acting seat's river decision with per-size EVs and grades a choice", async () => {
    const engine = await WasmSolverEngine.load(readFileSync(wasmPath));
    // BTN opens, BB calls, both check flop and turn: the BB acts first on the river.
    const hand = play(createHand({ seed: 21, handNo: 0, stacks: Array(6).fill(100) }), [
      ["fold", 0], ["fold", 0], ["fold", 0], ["open", 2.5], ["fold", 0], ["call", 2.5],
      ["check", 0], ["check", 0], ["check", 0], ["check", 0],
    ]);
    const turn = handTurn(hand);
    if (turn.kind !== "postflop") throw new Error("expected a river decision");
    expect(turn.street).toBe("river");
    const request = headsUpRequest(hand, turn, hand.holeCards[turn.seat]!, "wasm")!;
    const advice = parsePostflopAdvice(engine.solve({ ...request, timeBudgetMs: undefined, iterations: 200 }));
    expect(advice.result.actions.map(action => action.action).sort()).toEqual(["bet", "check"]);
    expect(advice.details.length).toBeGreaterThanOrEqual(2);
    const grade = gradePostflop(advice, "check", 0, turn.context, turn.seat);
    expect(grade).not.toBeNull();
    expect(grade!.evLoss).toBeGreaterThanOrEqual(0);
  }, 60_000);
  it("answers the next seat's river decision from the first solve, as a fresh solve would", async () => {
    const engine = await WasmSolverEngine.load(readFileSync(wasmPath));
    const river = play(createHand({ seed: 21, handNo: 0, stacks: Array(6).fill(100) }), [
      ["fold", 0], ["fold", 0], ["fold", 0], ["open", 2.5], ["fold", 0], ["call", 2.5],
      ["check", 0], ["check", 0], ["check", 0], ["check", 0],
    ]);
    const fixed = { timeBudgetMs: undefined, iterations: 200 };
    const first = handTurn(river);
    if (first.kind !== "postflop") throw new Error("expected a river decision");
    const combos = [river.holeCards[5]!, river.holeCards[0]!];
    const request = { ...headsUpRequest(river, first, river.holeCards[first.seat]!, "wasm", undefined, combos)!, ...fixed };
    const cache = new StreetSolveCache();
    cache.store(request, engine.solve(request));
    // The BB checks; the BTN acts next on the same street.
    const afterCheck = play(river, [["check", 0]]);
    const next = handTurn(afterCheck);
    if (next.kind !== "postflop") throw new Error("expected the BTN's river decision");
    const nextRequest = { ...headsUpRequest(afterCheck, next, afterCheck.holeCards[next.seat]!, "wasm")!, ...fixed };
    const cached = cache.lookup(nextRequest);
    expect(cached).not.toBeNull();
    const fresh = parsePostflopAdvice(engine.solve(nextRequest));
    const reused = parsePostflopAdvice(cached!);
    expect(reused.details.map(row => row.label)).toEqual(fresh.details.map(row => row.label));
    reused.details.forEach((row, index) => {
      expect(row.frequency).toBeCloseTo(fresh.details[index].frequency, 3);
      expect(row.ev).toBeCloseTo(fresh.details[index].ev, 3);
    });
  }, 60_000);
});
