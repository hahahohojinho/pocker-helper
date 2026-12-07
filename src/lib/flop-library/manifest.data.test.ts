import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { installPreflopPack, parsePreflopPack } from "../preflop-packs";
import { buildManifest, buildScenarioSpec, SCENARIO_DEFS } from "./manifest";

// The library generator (scripts/build-flop-library.mjs) cannot import TypeScript, so it reads this committed
// manifest. Ranges come from the committed preflop packs; regenerate with UPDATE_FLOP_MANIFEST=1 after they change,
// then rebuild the library (old solutions stop matching the new ranges and are simply not used).
const manifestPath = path.join(process.cwd(), "src", "data", "flop-library-manifest.json");
const packPath = path.join(process.cwd(), "public", "data", "preflop", "6max-100bb.json");

describe.skipIf(!existsSync(packPath))("flop library manifest", () => {
  it("matches the ranges and spots the app derives today", () => {
    installPreflopPack(parsePreflopPack(readFileSync(packPath, "utf8")));
    const committed = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : null;
    const current = buildManifest(committed?.scenarios?.[0]?.generatedAt ?? new Date().toISOString().slice(0, 10));
    if (process.env.UPDATE_FLOP_MANIFEST === "1") writeFileSync(manifestPath, `${JSON.stringify(current, null, 1)}\n`);
    else expect(current).toEqual(committed);
    const btn = current.scenarios.find(scenario => scenario.id === "6max-100bb-srp-btn-bb")!;
    expect(btn).toMatchObject({ oop: "BB", ip: "BTN", pot: 550, stacks: [9750, 9750] });
    expect(current.scenarios.find(scenario => scenario.id === "6max-100bb-srp-sb-bb")).toMatchObject({ oop: "SB", ip: "BB", pot: 700 });
    expect(current.flops).toHaveLength(1755);
  });
  it("turns on later-street betting only for a scenario that asks for it", () => {
    installPreflopPack(parsePreflopPack(readFileSync(packPath, "utf8")));
    // The checked-down library on disk must keep matching: no committed scenario carries later-street sizes until a
    // rebuild has produced files for them (a new hash means the old files are simply not listed).
    expect(SCENARIO_DEFS.every(def => def.laterStreets === undefined)).toBe(true);
    const sizes = { betPercent: [50], raisePercent: [] };
    const later = buildScenarioSpec({ ...SCENARIO_DEFS[0], id: "6max-100bb-srp-btn-bb-p04", laterStreets: { turn: sizes, river: sizes } }, "2026-12-07");
    // Bet 50% with no sized raise, written the way dcfr-core needs it for a bet-only street.
    expect(later.betSizesByStreet).toEqual({ turn: [[[1, 2]], []], river: [[[1, 2]], []] });
    // The flop tree itself is unchanged; only the later streets differ.
    const plain = buildScenarioSpec(SCENARIO_DEFS[0], "2026-12-07");
    expect(later.betSizes).toEqual(plain.betSizes);
    expect(plain).not.toHaveProperty("betSizesByStreet");
  });
});
