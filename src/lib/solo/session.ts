import type { PlayerAction, PlayerActionType } from "../game-state";
import type { Position } from "../preflop";
import { positionOrder } from "../preflop-machine";
import { dealHand } from "../self-play/deck";
import { MIN_PLAYERS, occupiedSlots, slotPositions, undoAction, type SelfPlayHand } from "../self-play/hand-state";

/** Solo study seats 2-6 players on the 6-max slots (self play also offers 7-8 on the 8-max table). */
export const SOLO_TABLE_SIZE = 6;
export const SOLO_MAX_PLAYERS = 6;
export const SLOT_POSITIONS = slotPositions(SOLO_TABLE_SIZE);

/** The hero is always player 0, so stacks and settlement stay indexed by player the same way every hand. */
export const HERO_PLAYER = 0;
/** Empty slots never act; they still need a legal record stack. */
const EMPTY_SLOT_STACK = 100;

/** The positions a table of `players` has, in preflop order: the seats the hero may study from. */
export function seatablePositions(players: number): Position[] {
  return positionOrder(occupiedSlots(players).map(slot => SLOT_POSITIONS[slot]));
}

/** Table slot of a position the hero chose; throws for a position this table size does not have. */
export function heroSlotFor(players: number, position: Position): number {
  const slot = SLOT_POSITIONS.indexOf(position);
  if (!occupiedSlots(players).includes(slot)) throw new Error(`${players}인 테이블에 ${position} 자리는 없습니다.`);
  return slot;
}

/** The hero's slot in a hand of this solo table. */
export function heroSeatOf(hand: SelfPlayHand): number {
  return hand.seatPlayer.indexOf(HERO_PLAYER);
}

/** Each hand of a session gets its own seed, derived from the session seed so a session replays exactly. */
export const handSeed = (baseSeed: number, handNo: number) => (baseSeed + handNo) >>> 0;

/**
 * Removes the hero's most recent action and everything that followed it, leaving the hero to act in that same spot
 * again: CPU actions after the hero's decision are replayed from there.
 */
export function rewindToHero(hand: SelfPlayHand, heroSeat: number, limit = 200): SelfPlayHand | null {
  let current = hand;
  for (let step = 0; step < limit; step++) {
    const lastPostflop = current.postflop.at(-1);
    const lastPreflop = [...current.preflop].reverse().find(action => !action.implicit);
    const last = lastPostflop?.seat ?? lastPreflop?.seat;
    if (last === undefined) return null;
    const next = undoAction(current);
    if (next === current) return null;
    current = next;
    if (last === heroSeat) return current;
  }
  return null;
}

/**
 * Deals a solo-study hand: the hero keeps the seat it chose and the other players take the remaining seats of a
 * `players`-handed table clockwise from it. Unlike self-play the button does not move: the hero studies one position.
 */
export function createSoloHand(input: { seed: number; handNo: number; stacks: readonly number[]; heroSlot: number }): SelfPlayHand {
  const players = input.stacks.length;
  if (!Number.isInteger(players) || players < MIN_PLAYERS || players > SOLO_MAX_PLAYERS) throw new Error(`인원은 ${MIN_PLAYERS}-${SOLO_MAX_PLAYERS}명입니다.`);
  const occupied = occupiedSlots(players);
  if (!occupied.includes(input.heroSlot)) throw new Error(`${players}인 테이블에 ${SLOT_POSITIONS[input.heroSlot]} 자리는 없습니다.`);
  // Hero at its own seat, the rest clockwise (slot 0 = BTN) from there, so seat order stays the engine's action order.
  const ring = occupied.indexOf(input.heroSlot);
  const seatPlayer = SLOT_POSITIONS.map((): number | null => null);
  [...occupied.slice(ring), ...occupied.slice(0, ring)].forEach((slot, player) => { seatPlayer[slot] = player; });
  if (seatPlayer[input.heroSlot] !== HERO_PLAYER) throw new Error("히어로 자리를 배정하지 못했습니다.");
  const startStacks = seatPlayer.map(player => player === null ? EMPTY_SLOT_STACK : input.stacks[player]);
  const deal = dealHand(input.seed, seatPlayer.map(player => player !== null));
  // Empty slots fold first, in preflop order, so the engine starts at the first seated player.
  const preflop: PlayerAction[] = positionOrder(SLOT_POSITIONS).map(position => SLOT_POSITIONS.indexOf(position))
    .filter(slot => seatPlayer[slot] === null)
    .map((slot, index) => ({ id: `empty-${index}`, street: "preflop", seat: slot, position: SLOT_POSITIONS[slot], type: "fold" as PlayerActionType, amount: 0, implicit: true }));
  return { tableSize: SOLO_TABLE_SIZE, seed: input.seed, handNo: input.handNo, seatPlayer, startStacks, holeCards: deal.holeCards, board: deal.board, preflop, postflop: [] };
}
