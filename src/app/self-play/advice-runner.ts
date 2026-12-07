import { timed } from "@/lib/timing";
import { queryFlopLibrary, stackApproxNote } from "@/lib/flop-library/query";
import { runWasmSolve } from "@/lib/wasm-solver/client";
import { isTransientNativeFailure, runNativeMultiwaySolve, runNativeSolve } from "@/lib/wasm-solver/native-client";
import { loadIterationCost, recordIterationCost } from "@/lib/wasm-solver/cost-model";
import type { HandTurn, PostflopStreet, SelfPlayHand } from "@/lib/self-play/hand-state";
import { checkedDown, headsUpRequest, parsePostflopAdvice, streetStartSeats, type PostflopAdvice } from "@/lib/self-play/postflop-advice";
import { multiwayRequest } from "@/lib/self-play/model-advice";
import { runModelAdvice } from "@/lib/self-play/model-client";
import type { StreetSolveCache } from "@/lib/self-play/street-cache";
import type { WasmSolveRequest } from "@/lib/wasm-solver/request";

type PostflopTurn = Extract<HandTurn, { kind: "postflop" }>;
/** Same limit as the postflop panel: a single-threaded browser flop solve can take over a minute. */
const WASM_SOLVE_TIMEOUT_MS = 240_000;
const MIN_COST_SAMPLE_ITERATIONS = 3;
function browserStorage() { try { return window.localStorage; } catch { return undefined; } }

/** What the page can use right now; `native` is false while the server solver is cooling down after a failure. */
export interface SolveEnv { native: boolean; multiwayStreets: readonly string[]; wasmSupported: boolean; signal: AbortSignal; streetCache: StreetSolveCache; }
/** `retryable`: a stand-in answer (the model) given only because a solver was unavailable; worth solving again later. */
export interface SolvedAdvice { advice: PostflopAdvice; method: string; notes: string[]; nativeFailed: boolean; retryable?: boolean; }
export interface SolveSpot { key: string; street: PostflopStreet; run: (env: SolveEnv) => Promise<SolvedAdvice>; }

const nativeFallbackNote = "네이티브 솔버가 응답하지 않아 대체 방법으로 계산했습니다.";

/**
 * Heads-up flops the precomputed library holds (same request the native solver would get) answer instantly and
 * better converged than a 9 s live solve; any miss or load failure falls through to the live solver.
 */
async function fromLibrary(hand: SelfPlayHand, turn: PostflopTurn, hole: readonly [string, string]): Promise<SolvedAdvice | null> {
  if (turn.street !== "flop") return null;
  try {
    // Building the request can throw (e.g. a size below the tree's minimum); the live path reports that error itself.
    const request = headsUpRequest(hand, turn, hole, "native");
    if (!request) return null;
    const answer = await queryFlopLibrary(request);
    if (!("raw" in answer)) return null;
    const advice = parsePostflopAdvice(answer.raw);
    // Only an answer whose own tree checked the later streets down gets the approximation note.
    const notes = [`사전 계산: ${answer.scenarioLabel} · ${answer.generatedAt}`, ...(answer.stackApprox ? [stackApproxNote(answer.stackApprox)] : []), ...(advice.checkdown === false ? [] : [CHECKDOWN_NOTE])];
    return { advice, method: "FLOP LIBRARY", notes, nativeFailed: false };
  } catch (error) {
    console.warn("Flop library lookup failed; solving live", error);
    return null;
  }
}

const CACHE_NOTE = "같은 스트리트의 앞선 솔브가 이 노드도 계산해 두어 그대로 사용했습니다 (같은 레인지, 트리, 예산).";

/** Hole cards of the seats that started the street: the solve also answers their later decisions on it. */
const streetCombos = (hand: SelfPlayHand, turn: PostflopTurn) => streetStartSeats(hand, turn.street).flatMap(seat => hand.holeCards[seat] ? [hand.holeCards[seat]!] : []);

/** An answer an earlier solve of this street already holds for this node, by backend; building a request can throw. */
function cachedHeadsUp(hand: SelfPlayHand, turn: PostflopTurn, hole: readonly [string, string], env: SolveEnv): SolvedAdvice | null {
  for (const backend of ["native", "wasm"] as const) {
    let request: WasmSolveRequest | null;
    try { request = headsUpRequest(hand, turn, hole, backend); } catch { continue; }
    const raw = request && env.streetCache.lookup(request);
    if (raw) return { advice: parsePostflopAdvice(raw), method: backend === "native" ? "HU DCFR NATIVE" : "HU DCFR WASM", notes: [...(checkedDown(backend, turn) ? [CHECKDOWN_NOTE] : []), CACHE_NOTE], nativeFailed: false };
  }
  return null;
}

async function headsUp(hand: SelfPlayHand, turn: PostflopTurn, hole: readonly [string, string], env: SolveEnv): Promise<SolvedAdvice> {
  const cached = cachedHeadsUp(hand, turn, hole, env);
  if (cached) return cached;
  const combos = streetCombos(hand, turn);
  let nativeFailed = false;
  if (env.native) {
    const request = headsUpRequest(hand, turn, hole, "native", undefined, combos);
    if (!request) throw new Error("이 스팟은 헤즈업 솔버로 풀 수 없습니다.");
    try {
      const raw = await runNativeSolve(request, { signal: env.signal });
      const advice = parsePostflopAdvice(raw);
      env.streetCache.store(request, raw);
      return { advice, method: "HU DCFR NATIVE", notes: checkedDown("native", turn) ? [CHECKDOWN_NOTE] : [], nativeFailed };
    } catch (error) {
      if (env.signal.aborted) throw error;
      console.warn("Native solve failed; using a fallback", error);
      // Only server trouble pauses the native path; a rejected request says nothing about the next spot.
      nativeFailed = isTransientNativeFailure(error);
      // Busy, unavailable or failed natively: the browser solver answers, or the model when there is none.
      if (!env.wasmSupported) return { ...(await model(hand, turn, hole, env, [nativeFallbackNote], nativeFailed)), retryable: nativeFailed };
    }
  }
  if (!env.wasmSupported) throw new Error("이 브라우저는 WebAssembly 솔버를 지원하지 않습니다.");
  const request = headsUpRequest(hand, turn, hole, "wasm", loadIterationCost(browserStorage(), turn.street), combos);
  if (!request) throw new Error("이 스팟은 헤즈업 솔버로 풀 수 없습니다.");
  const { value: raw, elapsedMs } = await timed(() => runWasmSolve(request, { timeoutMs: WASM_SOLVE_TIMEOUT_MS, signal: env.signal }));
  try {
    // Budget-limited solves teach the cost model this machine's speed, as in the postflop panel.
    const { workUnits, iterations, stoppedBy } = JSON.parse(raw) as { workUnits?: number; iterations?: number; stoppedBy?: string };
    if (workUnits && iterations && iterations > MIN_COST_SAMPLE_ITERATIONS && stoppedBy === "deadline") recordIterationCost(browserStorage(), turn.street, { elapsedMs, workUnits, iterations });
  } catch { /* Cost learning is best effort; a malformed answer is reported when it is parsed as advice. */ }
  const notes = [...(checkedDown("wasm", turn) ? [CHECKDOWN_NOTE] : []), ...(nativeFailed ? [nativeFallbackNote] : [])];
  const advice = parsePostflopAdvice(raw);
  env.streetCache.store(request, raw);
  return { advice, method: "HU DCFR WASM", notes, nativeFailed };
}

const CHECKDOWN_NOTE = "이후 스트리트 체크다운 근사: 다음 스트리트 베팅 없이 계산된 트리입니다.";
async function model(hand: SelfPlayHand, turn: PostflopTurn, hole: readonly [string, string], env: SolveEnv, notes: string[], nativeFailed: boolean): Promise<SolvedAdvice> {
  return { advice: await runModelAdvice(hand, turn, hole, env.signal), method: "MODEL EV", notes, nativeFailed };
}

async function threeWay(hand: SelfPlayHand, turn: PostflopTurn, hole: readonly [string, string], env: SolveEnv): Promise<SolvedAdvice> {
  try {
    // Building the request can throw too (e.g. a raise below the solver tree's minimum); the model still answers.
    const request = multiwayRequest(hand, turn, hole);
    if (!request) return model(hand, turn, hole, env, ["3인이지만 베팅할 수 있는 좌석이 하나뿐이라 솔버 대신 모델로 계산했습니다."], false);
    const advice = parsePostflopAdvice(await runNativeMultiwaySolve(request, { signal: env.signal }));
    const notes = advice.result.riverModel === "checkdown" ? ["리버 체크다운 근사: 3인 턴은 리버 베팅 없이 계산합니다."] : [];
    return { advice, method: "3-WAY CFR", notes: [...notes, "3인 CFR은 내쉬 균형을 보장하지 않습니다 (최대 BR gain으로 수렴 표시)."], nativeFailed: false };
  } catch (error) {
    if (env.signal.aborted) throw error;
    console.warn("3-way solve failed; using the model", error);
    // Only a failure that may pass (busy or down server) is worth re-solving; a rejected request fails the same way.
    const transient = isTransientNativeFailure(error);
    return { ...(await model(hand, turn, hole, env, [nativeFallbackNote], transient)), retryable: transient };
  }
}

/**
 * The advice job for the acting seat: heads-up spots use DCFR, 3-way turns and rivers the native 3-way solver when the
 * server offers it, everything else the one-street model. Only the acting seat's cards are an input.
 */
export function spotFor(hand: SelfPlayHand, turn: PostflopTurn, hole: readonly [string, string], key: string): SolveSpot {
  const players = streetStartSeats(hand, turn.street).length;
  const run = async (env: SolveEnv): Promise<SolvedAdvice> => {
    env.signal.throwIfAborted();
    const stored = players === 2 ? await fromLibrary(hand, turn, hole) : null;
    env.signal.throwIfAborted();
    if (stored) return stored;
    // Heads-up without any DCFR backend (no native, no WebAssembly) falls back to the model too.
    if (players === 2 && (env.native || env.wasmSupported)) return headsUp(hand, turn, hole, env);
    const threeWaySpot = players === 3 && env.multiwayStreets.includes(turn.street);
    if (threeWaySpot && env.native) return threeWay(hand, turn, hole, env);
    // A 3-way spot the server solves, skipped only while the native solver cools down: say so and allow a re-solve.
    if (threeWaySpot) return { ...(await model(hand, turn, hole, env, ["네이티브 솔버가 잠시 쉬는 중이라 모델로 계산했습니다."], false)), retryable: true };
    return model(hand, turn, hole, env, [], false);
  };
  return { key, street: turn.street, run };
}
