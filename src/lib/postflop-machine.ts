import type { Position } from "./preflop";
import type { Street } from "./game-state";

export type PostflopActionType="fold"|"check"|"bet"|"call"|"raise";
export interface PostflopAction { id:string; street:Exclude<Street,"preflop">; seat:number; position:Position; type:PostflopActionType; amount:number; }

export function postflopOrder(positions:Position[],folded:Set<number>){
  const order:Position[]=["SB","BB","UTG","UTG+1","MP","HJ","CO","BTN"];
  return order.map(position=>positions.indexOf(position)).filter(seat=>seat>=0&&!folded.has(seat));
}

/** Heads-up the button posts the small blind and acts last after the flop, so the big blind acts first. */
export function headsUpPostflopOrder(positions:Position[],folded:Set<number>){
  // postflopOrder lists SB before BB; only the two blinds play a heads-up hand.
  return postflopOrder(positions,folded).filter(seat=>positions[seat]==="SB"||positions[seat]==="BB").reverse();
}
