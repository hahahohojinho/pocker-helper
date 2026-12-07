import { describe, expect, it } from "vitest";
import { MAX_INDEX_CHARS, MAX_SOLUTION_CHARS, parseFlopIndex, parseFlopSolution } from "./format";
import { enumerateCanonicalFlops } from "./canonical";
import { FIXTURE_BOARD, fixtureIndex, fixtureLaterIndex, fixtureLaterScenario, fixtureScenario, fixtureSolution } from "./fixture";

const parse = (overrides: Record<string, unknown> = {}) => parseFlopSolution(fixtureSolution(overrides), fixtureScenario.id, FIXTURE_BOARD);
const rootNode = () => JSON.parse(fixtureSolution()).nodes[""];
const withRoot = (patch: Record<string, unknown>) => ({ "": { ...rootNode(), ...patch } });

describe("parseFlopIndex", () => {
  it("accepts a valid index", () => {
    expect(parseFlopIndex(fixtureIndex()).scenarios[0]).toMatchObject({ id: fixtureScenario.id, stacks: [9750, 9750] });
  });
  it("rejects a wrong contract, a path-like id, a bad flop, and a zero pot", () => {
    expect(() => parseFlopIndex(JSON.stringify({ contract: "x", scenarios: [] }))).toThrow();
    const index = (patch: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(fixtureIndex()), scenarios: [{ ...fixtureScenario, ...patch }] });
    expect(() => parseFlopIndex(index({ id: "../etc" }))).toThrow();
    expect(() => parseFlopIndex(index({ flops: ["Ks7d"] }))).toThrow();
    expect(() => parseFlopIndex(index({ pot: 0 }))).toThrow();
    expect(() => parseFlopIndex(index({ specHash: "x" }))).toThrow();
    expect(() => parseFlopIndex(index({ oopRange: "A".repeat(16_001) }))).toThrow(/oopRange/);
    expect(() => parseFlopIndex(index({ label: "x".repeat(201) }))).toThrow(/label/);
  });
  it("keeps only the known scenario fields", () => {
    const text = JSON.stringify({ ...JSON.parse(fixtureIndex()), scenarios: [{ ...fixtureScenario, extra: "x".repeat(1000) }] });
    expect(parseFlopIndex(text).scenarios[0]).toEqual(fixtureScenario);
  });
  it("keeps a later-street tree, including empty raise depths", () => {
    expect(parseFlopIndex(fixtureLaterIndex()).scenarios[0]).toEqual(fixtureLaterScenario);
    const later = (betSizesByStreet: unknown) => JSON.stringify({ ...JSON.parse(fixtureIndex()), scenarios: [{ ...fixtureScenario, betSizesByStreet }] });
    // Only the bet depth must name a size; trailing raise depths may be empty (a bet-only street, dcfr-core rule).
    expect(parseFlopIndex(later({ river: [[[1, 2]], [], []] })).scenarios[0].betSizesByStreet).toEqual({ river: [[[1, 2]], [], []] });
    for (const invalid of [{ turn: [] }, { turn: [[]] }, { turn: [[], [[1, 2]]] }, { turn: [[[1, 2]], [], [[3, 5]]] }, { turn: [[[0, 1]]] }, { turn: [[[1, 2], [1, 2], [1, 2], [1, 2], [1, 2], [1, 2], [1, 2]]] }, { turn: [[[1, 2]]], flop: [[[1, 2]]] }, {}, "x", []]) {
      expect(() => parseFlopIndex(later(invalid))).toThrow(/betSizesByStreet/);
    }
  });
  it("accepts the largest index the format allows", () => {
    const flops = enumerateCanonicalFlops().map(flop => flop.board);
    const range = "AsKs:0.123,".repeat(1454);
    const scenarios = Array.from({ length: 64 }, (_, index) => ({ ...fixtureScenario, id: `scenario-${index}`, label: "x".repeat(200), oopRange: range, ipRange: range, flops }));
    const text = JSON.stringify({ ...JSON.parse(fixtureIndex()), scenarios });
    expect(text.length).toBeLessThanOrEqual(MAX_INDEX_CHARS);
    expect(parseFlopIndex(text).scenarios).toHaveLength(64);
  });
});

describe("parseFlopSolution", () => {
  it("accepts a valid solution", () => {
    const solution = parse();
    expect(solution.combos.oop).toEqual(["AhAs", "7h2d"]);
    expect(solution.nodes["b1/2"]?.unreached).toEqual([1]);
  });
  it("rejects a file for another board or scenario", () => {
    expect(() => parseFlopSolution(fixtureSolution(), fixtureScenario.id, "Ks7d3c")).toThrow();
    expect(() => parseFlopSolution(fixtureSolution(), "other", FIXTURE_BOARD)).toThrow();
  });
  it("rejects frequencies that do not sum to 1000, wrong lengths, and non-integer values", () => {
    expect(() => parse({ nodes: withRoot({ freq: [600, 399, 0, 1000] }) })).toThrow(/freq total/);
    expect(() => parse({ nodes: withRoot({ freq: [600, 400] }) })).toThrow(/freq/);
    expect(() => parse({ nodes: withRoot({ ev: [500, 520, 100, 1.5] }) })).toThrow(/ev/);
    expect(() => parse({ build: { iterations: 1, exploitability: null, elapsedMs: 1 } })).toThrow();
  });
  it("rejects combos that touch the board, repeat, or are malformed", () => {
    expect(() => parse({ combos: { oop: "Kc7h2s3s", ip: "KhKdQhQs" } })).toThrow();
    expect(() => parse({ combos: { oop: "AhAsAhAs", ip: "KhKdQhQs" } })).toThrow();
    expect(() => parse({ combos: { oop: "AhA", ip: "KhKdQhQs" } })).toThrow();
  });
  it("rejects unknown node keys and oversized files", () => {
    expect(() => parse({ nodes: { "x,x,x": rootNode() } })).toThrow();
    expect(() => parseFlopSolution(" ".repeat(MAX_SOLUTION_CHARS + 1), fixtureScenario.id, FIXTURE_BOARD)).toThrow(/too large/);
  });
});
