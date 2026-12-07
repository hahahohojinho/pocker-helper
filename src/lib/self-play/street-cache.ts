import type { WasmHistoryAction, WasmSolveRequest } from "../wasm-solver/request";
import type { PostflopStreet } from "./hand-state";

/**
 * Later nodes a solve also answers, by street. Each costs one EV pass over the node's subtree after the solve, and
 * flop subtrees hold the whole turn and river, so the flop exports the fewest.
 */
export const STREET_EXPORT_NODES: Record<PostflopStreet, number> = { flop: 4, turn: 12, river: 24 };
/** Solves kept per hand; a hand rarely needs more than one per street and backend. */
const MAX_SOLVES = 16;
/** Request fields that only pick the node, the combo answered or the machine's planning, not the solved game. */
const NODE_FIELDS = new Set(["hero", "history", "export", "iterationCostNs"]);

/**
 * What a cached solve must share with a new request for its answers to be the new request's answers: the board,
 * ranges, pot, stacks, bet tree and budget. An all-in in the history makes dcfr-core offer all-in at every node
 * (solve.rs bet_config), which is a different tree, so that is part of the key too.
 */
export function streetSolveKey(request: WasmSolveRequest): string {
  const game = Object.fromEntries(Object.entries(request).filter(([field]) => !NODE_FIELDS.has(field)));
  return JSON.stringify({ ...game, historyAllIn: request.history.some(step => step.action === "allin") });
}

/** dcfr-core reports every sized action as "bet"; the request says "raise" when facing a bet. */
const lineKey = (steps: readonly WasmHistoryAction[]) => JSON.stringify(steps.map(step => step.action === "raise" ? { action: "bet", size: step.size } : step));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStep = (value: unknown): value is WasmHistoryAction => isRecord(value) && typeof value.action === "string"
  && (value.size === undefined || (Array.isArray(value.size) && value.size.length === 2 && value.size.every(Number.isInteger)));

/** `streetNodes` of a normalized solver answer: [{steps, answers: {combo: normalized JSON}}]; anything else is ignored. */
function streetNodes(raw: string): { steps: WasmHistoryAction[]; answers: Record<string, string> }[] {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return []; }
  if (!isRecord(value) || !Array.isArray(value.streetNodes)) return [];
  return value.streetNodes.flatMap(node => {
    if (!isRecord(node) || !Array.isArray(node.steps) || !node.steps.every(isStep) || !isRecord(node.answers)) return [];
    const answers = Object.fromEntries(Object.entries(node.answers).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    return [{ steps: node.steps, answers }];
  });
}

/**
 * Answers for the later decisions of a street, from solves that exported them. A lookup only hits when the new
 * request would run the same solve (`streetSolveKey`) and reaches an exported node for its hero.
 */
export class StreetSolveCache {
  private readonly solves = new Map<string, Map<string, Record<string, string>>>();

  store(request: WasmSolveRequest, raw: string) {
    const nodes = streetNodes(raw);
    if (!nodes.length) return;
    const key = streetSolveKey(request);
    const lines = new Map(this.solves.get(key));
    for (const node of nodes) lines.set(lineKey([...request.history, ...node.steps]), node.answers);
    this.solves.delete(key);
    this.solves.set(key, lines);
    // Oldest first: Map keeps insertion order and a re-stored solve moved to the end above.
    while (this.solves.size > MAX_SOLVES) this.solves.delete(this.solves.keys().next().value!);
  }

  /** The normalized solver JSON for the request's hero at the request's node, or null. */
  lookup(request: WasmSolveRequest): string | null {
    const answers = this.solves.get(streetSolveKey(request))?.get(lineKey(request.history));
    // Own keys only: a combo string never names an inherited property, but this keeps the return type honest.
    return answers && Object.hasOwn(answers, request.hero) ? answers[request.hero] : null;
  }

  clear() { this.solves.clear(); }
}
