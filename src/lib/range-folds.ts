import { comboEquitiesVsRange, type ComboEquity } from "./range-equity";

/** Sampling budget split over the opponents: about 0.3 s in total, as the equity sample of a 6-way spot. */
const TOTAL_BUDGET=60_000;
const MIN_TOTAL_BUDGET=12_000;
const SEED=20261207;

/**
 * Range-based folding for the one-street model: a player facing a bet continues with the combos whose equity against
 * the bettor's (bet-conditioned) range pays for the call, and folds the rest. Unlike the bluff break-even rate this
 * depends on what the player holds, so a big bet into a strong range is not assumed to win the pot most of the time.
 * Simplifications: other callers, later streets and implied odds are ignored.
 */

/**
 * Whether the callers differ from "everyone": someone calls and someone folds. With per-opponent folds one opponent
 * can always fold (1) while another cannot (0), and the bet must then be valued against the caller alone.
 */
export function needsCalledEquity(folds:readonly number[]){
  return folds.some(fold=>fold<1)&&folds.some(fold=>fold>0);
}

/** Equity (0-1) a call needs: what it costs against everything it can win (the pot after the bet plus the call). */
export function requiredCallEquity(pot:number,heroRisk:number,villainCall:number){
  const total=pot+heroRisk+villainCall;
  return villainCall>0&&Number.isFinite(total)&&total>0?villainCall/total:0;
}

/** Share of the range's weight that folds when a call needs `required` equity; 0 for an empty range. */
export function foldShareAt(combos:readonly ComboEquity[],required:number){
  let total=0,folded=0;
  for(const combo of combos){total+=combo.weight;if(combo.equity<required)folded+=combo.weight;}
  return total>0?folded/total:0;
}

/** The combos that call (equity at least `required`) as range text, or "" when nothing calls. */
export function callingRangeAt(combos:readonly ComboEquity[],required:number){
  const calling=combos.filter(combo=>combo.equity>=required);
  if(!calling.length)return "";
  const maximum=Math.max(...calling.map(combo=>combo.weight));
  return calling.map(combo=>`${combo.cards.join("")}:${Math.max(0.0001,Math.round(combo.weight/maximum*10000)/10000)}`).join(",");
}

/**
 * Per-combo equities of each opponent against the bettor's range; null when any range cannot be valued (empty,
 * unparsable, or every combo blocked), so the caller can fall back to the break-even model for the whole spot.
 * `heroCards` are left out of the opponents' combos only: the opponents cannot see them.
 */
export function opponentComboEquities(opponentRanges:readonly string[],bettorRange:string,boardCodes:string[],heroCards:string[]):ComboEquity[][]|null{
  try{
    const budget=Math.max(MIN_TOTAL_BUDGET,Math.floor(TOTAL_BUDGET/Math.max(1,opponentRanges.length)));
    const result=opponentRanges.map((range,index)=>comboEquitiesVsRange(range,bettorRange,boardCodes,heroCards,budget,SEED+index));
    return result.every(combos=>combos.length)?result:null;
  }catch(error){console.warn("Range-based folds unavailable; using break-even folds",error);return null;}
}

export interface RangeFoldSizing {
  pot:number;heroRisk:number;villainCall:number;foldable:readonly boolean[];
  callCaps?:readonly number[];owed?:readonly number[];
}

/**
 * Fold probability and calling range per opponent for one bet size. An all-in opponent cannot fold and keeps its
 * whole range. A caller pays what it still owes plus the raise, capped by its stack.
 */
export function rangeFoldsAt(combos:readonly (readonly ComboEquity[])[],ranges:readonly string[],sizing:RangeFoldSizing){
  const folds:number[]=[],calling:string[]=[];
  combos.forEach((range,index)=>{
    if(!sizing.foldable[index]){folds.push(0);calling.push(ranges[index]);return;}
    const capped=Math.min(sizing.villainCall,sizing.callCaps?.[index]??Number.POSITIVE_INFINITY);
    // A short caller only wins the part of the bet it can match; the excess goes back to the hero (as in multiwayBetEv).
    const required=requiredCallEquity(sizing.pot,sizing.heroRisk-(sizing.villainCall-capped),(sizing.owed?.[index]??0)+capped);
    const fold=foldShareAt(range,required);
    folds.push(fold);calling.push(fold>=1?"":callingRangeAt(range,required));
  });
  return {folds,calling};
}
