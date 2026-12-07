import { calculateRangeEquity, comboEquitiesVsRange, type ComboEquity } from "./range-equity";

/** Sampling budget split over the opponents: about 0.3 s in total, as the equity sample of a 6-way spot. */
const TOTAL_BUDGET=60_000;
const MIN_TOTAL_BUDGET=12_000;
const SEED=20261207;
/**
 * Equity against the bettor's range from which a player re-raises all in instead of calling. Picked on 120 3-way
 * turn/river spots against the native 3-way solver (0.55-0.6 best; 0.7+ lost most of the gain) and confirmed on 76
 * other spots: the EV given up by the model's choice fell from 24.6 to 8.8 bb in total.
 */
export const RERAISE_EQUITY=0.6;
const RERAISE_EQUITY_ITERATIONS=4000;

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

/** The combos that call (equity at least `required`, below `below`) as range text, or "" when nothing calls. */
export function callingRangeAt(combos:readonly ComboEquity[],required:number,below=Number.POSITIVE_INFINITY){
  const calling=combos.filter(combo=>combo.equity>=required&&combo.equity<below);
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
  /** Equity against the bettor's range from which a player re-raises (all in) rather than calls; off when absent. */
  reraiseAt?:number;
  /** The hero's street total after the bet can reach at most this; a bet that reaches it cannot be re-raised. */
  maxCommitment?:number;currentBet?:number;
}

/**
 * Fold probability and calling range per opponent for one bet size. An all-in opponent cannot fold and keeps its
 * whole range. A caller pays what it still owes plus the raise, capped by its stack.
 */
export function rangeFoldsAt(combos:readonly (readonly ComboEquity[])[],ranges:readonly string[],sizing:RangeFoldSizing){
  const folds:number[]=[],calling:string[]=[],reraises:number[]=[],reraiseRanges:string[]=[],foldsIfNoReraise:number[]=[];
  const heroAllIn=sizing.maxCommitment!==undefined&&(sizing.currentBet??0)+sizing.villainCall>=sizing.maxCommitment;
  combos.forEach((range,index)=>{
    if(!sizing.foldable[index]){folds.push(0);calling.push(ranges[index]);reraises.push(0);reraiseRanges.push("");foldsIfNoReraise.push(0);return;}
    const cap=sizing.callCaps?.[index]??Number.POSITIVE_INFINITY;
    const capped=Math.min(sizing.villainCall,cap);
    // A short caller only wins the part of the bet it can match; the excess goes back to the hero (as in multiwayBetEv).
    const required=requiredCallEquity(sizing.pot,sizing.heroRisk-(sizing.villainCall-capped),(sizing.owed?.[index]??0)+capped);
    // Re-raising needs chips beyond the call and a hero who is not all in already.
    const canReraise=sizing.reraiseAt!==undefined&&cap>sizing.villainCall&&!heroAllIn;
    const reraiseFrom=canReraise?Math.max(sizing.reraiseAt!,required):Number.POSITIVE_INFINITY;
    const fold=foldShareAt(range,required);
    const reraise=canReraise?1-foldShareAt(range,reraiseFrom):0;
    folds.push(fold);reraises.push(reraise);
    const callers=callingRangeAt(range,required,reraiseFrom);
    calling.push(callers);
    reraiseRanges.push(reraise>0?callingRangeAt(range,reraiseFrom):"");
    // Fold chance given that this player did not re-raise, from the combos below the re-raise line (not 1 - shares,
    // which rounding can leave a hair under 1 while nobody calls).
    foldsIfNoReraise.push(callers?foldShareAt(range.filter(combo=>combo.equity<reraiseFrom),required):1);
  });
  return {folds,calling,reraises,reraiseRanges,foldsIfNoReraise};
}

/**
 * The hero's equity (0-1) against each opponent's re-raising combos; null where nothing re-raises. A range that cannot
 * be dealt leaves that opponent's re-raise out (null) instead of failing the whole bet's value.
 */
export function reraiseEquities(heroCards:string[],boardCodes:string[],reraiseRanges:readonly string[]){
  return reraiseRanges.map(range=>{
    if(!range)return null;
    try{return calculateRangeEquity(heroCards,boardCodes,[range],RERAISE_EQUITY_ITERATIONS).equity/100;}
    catch(error){console.warn("Re-raise equity unavailable; leaving that re-raise out",error);return null;}
  });
}

export interface ReraiseSpot {
  pot:number;heroRisk:number;heroCommitted:number;currentBet:number;maxCommitment:number;
  owed:readonly number[];callCaps:readonly number[];
  /** Per opponent: share of its range that re-raises, and the hero's equity (0-1) against that part; null when none. */
  reraises:readonly number[];reraiseEquities:readonly (number|null)[];
}

/**
 * Splits a bet's value into "nobody re-raises" and "someone re-raises all in". At most one re-raiser is modelled
 * (the others fold to it); the hero then calls when its equity against the re-raising combos pays for the call, and
 * folds its bet otherwise. Returns the chance nobody re-raises and the re-raise branch's EV (already weighted).
 */
export function reraiseBranch(spot:ReraiseSpot){
  // A re-raise whose equity is unknown cannot be valued, so it is left out (that opponent calls or folds as before).
  const reraises=spot.reraises.map((share,index)=>spot.reraiseEquities[index]===null?0:share);
  if(reraises.every(share=>share<=0))return {none:1,ev:0};
  return weighReraises({...spot,reraises});
}

function weighReraises(spot:ReraiseSpot){
  const none=spot.reraises.reduce((product,share)=>product*(1-share),1);
  const total=spot.reraises.reduce((sum,share)=>sum+share,0);
  const ev=spot.reraises.reduce((sum,share,index)=>{
    if(share<=0)return sum;
    const equity=spot.reraiseEquities[index]!;
    // Both end all in for the smaller of the two stacks (as a street total).
    const allIn=Math.min(spot.maxCommitment,spot.currentBet+(spot.callCaps[index]??0));
    const heroAdds=Math.max(spot.heroRisk,allIn-spot.heroCommitted);
    const villainAdds=Math.max(0,allIn-(spot.currentBet-(spot.owed[index]??0)));
    const call=equity*(spot.pot+heroAdds+villainAdds)-heroAdds;
    return sum+share/total*(1-none)*Math.max(-spot.heroRisk,call);
  },0);
  return {none,ev};
}
