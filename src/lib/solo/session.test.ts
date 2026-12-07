import { describe, expect, it } from "vitest";
import { applyAction, handTurn, visibleBoard } from "../self-play/hand-state";
import { createSoloHand, handSeed, heroSeatOf, heroSlotFor, rewindToHero, seatablePositions, SLOT_POSITIONS } from "./session";

describe("solo table layout", () => {
  it("offers only the positions a table size has, in preflop order", () => {
    expect(seatablePositions(2)).toEqual(["SB", "BB"]);
    expect(seatablePositions(3)).toEqual(["BTN", "SB", "BB"]);
    expect(seatablePositions(4)).toEqual(["CO", "BTN", "SB", "BB"]);
    expect(seatablePositions(6)).toEqual(["UTG", "HJ", "CO", "BTN", "SB", "BB"]);
  });
  it("maps a chosen position to its slot and rejects one the table does not seat", () => {
    expect(SLOT_POSITIONS[heroSlotFor(6, "BTN")]).toBe("BTN");
    expect(SLOT_POSITIONS[heroSlotFor(2, "BB")]).toBe("BB");
    expect(() => heroSlotFor(2, "BTN")).toThrow();
    expect(() => heroSlotFor(4, "UTG")).toThrow();
  });
});

describe("createSoloHand", () => {
  it("seats the hero at the chosen position and starts the action there", () => {
    const heroSlot = heroSlotFor(3, "BTN");
    const hand = createSoloHand({ seed: 5, handNo: 0, stacks: [100, 90, 80], heroSlot });
    expect(heroSeatOf(hand)).toBe(heroSlot);
    expect(hand.seatPlayer).toEqual([0, 1, 2, null, null, null]);
    expect(hand.startStacks[heroSlot]).toBe(100);
    // Empty early seats fold, so the button is first to act.
    expect(hand.preflop.map(action => action.position)).toEqual(["UTG", "HJ", "CO"]);
    expect(handTurn(hand)).toMatchObject({ kind: "preflop", seat: heroSlot, position: "BTN" });
  });
  it("keeps the hero's position every hand instead of moving the button", () => {
    const heroSlot = heroSlotFor(4, "CO");
    const first = createSoloHand({ seed: 1, handNo: 0, stacks: [100, 100, 100, 100], heroSlot });
    const second = createSoloHand({ seed: handSeed(1, 1), handNo: 1, stacks: [100, 100, 100, 100], heroSlot });
    expect(heroSeatOf(first)).toBe(heroSlot);
    expect(heroSeatOf(second)).toBe(heroSlot);
    expect(second.seatPlayer).toEqual(first.seatPlayer);
    expect(second.holeCards).not.toEqual(first.holeCards);
  });
  it("deals two cards to every seat and five board cards", () => {
    const hand = createSoloHand({ seed: 9, handNo: 0, stacks: Array(6).fill(100), heroSlot: heroSlotFor(6, "BB") });
    const dealt = [...hand.holeCards.flatMap(cards => cards ?? []), ...hand.board];
    expect(hand.holeCards.every(cards => cards === null || cards.length === 2)).toBe(true);
    expect(hand.board).toHaveLength(5);
    expect(new Set(dealt).size).toBe(dealt.length);
    expect(visibleBoard(hand)).toEqual([]);
  });
});

describe("rewindToHero", () => {
  it("removes the hero's last decision and everything the CPU did after it", () => {
    // Heads-up from the small blind (the button): the hero limps, the big blind checks preflop and again first on
    // the flop (heads-up order), then the hero bets.
    const heroSlot = heroSlotFor(2, "SB");
    const hand = createSoloHand({ seed: 12, handNo: 0, stacks: [100, 100], heroSlot });
    const limped = applyAction(hand, "limp", 1);
    if (!limped.ok) throw new Error(limped.message);
    const checked = applyAction(limped.hand, "check", 0);
    if (!checked.ok) throw new Error(checked.message);
    expect(handTurn(checked.hand)).toMatchObject({ kind: "postflop", street: "flop", seat: heroSlotFor(2, "BB") });
    const flopCheck = applyAction(checked.hand, "check", 0);
    if (!flopCheck.ok) throw new Error(flopCheck.message);
    expect(handTurn(flopCheck.hand)).toMatchObject({ kind: "postflop", street: "flop", seat: heroSlot });
    const bet = applyAction(flopCheck.hand, "bet", 2);
    if (!bet.ok) throw new Error(bet.message);
    const answered = applyAction(bet.hand, "call", 2);
    if (!answered.ok) throw new Error(answered.message);
    const rewound = rewindToHero(answered.hand, heroSlot);
    expect(rewound).not.toBeNull();
    expect(rewound!.postflop).toHaveLength(1);
    expect(handTurn(rewound!)).toMatchObject({ kind: "postflop", street: "flop", seat: heroSlot });
    expect(rewound!.preflop.filter(action => !action.implicit)).toHaveLength(2);
  });
  it("returns null when the hero has not acted yet", () => {
    const hand = createSoloHand({ seed: 2, handNo: 0, stacks: [100, 100], heroSlot: heroSlotFor(2, "SB") });
    expect(rewindToHero(hand, heroSeatOf(hand))).toBeNull();
  });
});
