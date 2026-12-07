import { parseCard } from "../equity";
import { hasRake, type RakeSetting } from "../table-config";
import type { PostflopActionType } from "../postflop-machine";

/** The wasm solver works in integer chips; RangeLab amounts are BB, so 1 chip = 1/100 BB. */
export const CHIPS_PER_BB=100;
/** dcfr-solver's tree accepts at most four bets/raises per street. */
export const MAX_RAISES=4;
const MAX_SIZES_PER_DEPTH=6;
/**
 * River betting is added to a turn solve only while the turn has seen at most this many bets/raises. Native, 4.5 s,
 * SRP ranges (2026-11-26): no action 0.29-0.48%, after a bet 0.57%, after a bet and a raise 1.96% (checked down: 0.08%).
 */
export const MAX_TURN_AGGRESSIONS_WITH_RIVER=1;

type Role="oop"|"ip";
export type Fraction=[number,number];
/** Bet and raise sizes for one street, in percent of the pot. An empty raise list makes the street bet-only. */
export interface StreetSizes { betPercent:number[];raisePercent:number[]; }
/** Sizes for the streets after the solved one; a street left out is check-only (all-in at SPR <= 1). */
export type LaterStreetSizes=Partial<Record<"turn"|"river",StreetSizes>>;
/** dcfr-core's `betSizesByStreet`: per later street, `[depth][size]` fractions (depth 0 = bet, 1+ = raises). */
export type LaterBetSizes={turn?:Fraction[][];river?:Fraction[][]};

export interface WasmHistoryStep { role:Role;action:PostflopActionType;amount:number; }
export interface WasmSolveInput {
  board:string[];heroHole:string[];oopRange:string;ipRange:string;
  /** Pot and stacks at the start of the street, in BB. */
  pot:number;stacks:Record<Role,number>;
  /** Current-street actions; `amount` is the actor's street-total commitment in BB. */
  history:WasmHistoryStep[];
  iterations:number;betPercent:number[];raisePercent:number[];
  /** Wall-clock budget; `iterations` becomes a cap. wasm also needs `iterationCostNs` to plan within it. */
  timeBudgetMs?:number;iterationCostNs?:number;
  /** Sizes for the streets after the solved one; a street left out is checked down. */
  laterStreets?:LaterStreetSizes;
  /** All-in is offered when the remaining stack is at most this many pots (solver default 1; 0 = always). */
  allInPotRatio?:number;
  /** Cash-game rake: percent of each pot, capped in BB per pot. */
  rake?:RakeSetting;
  /** Also answer the street's later decisions for these hole cards (at most `maxNodes` nodes); see dcfr-core street.rs. */
  exportStreet?:{combos:string[][];maxNodes:number};
}

export type WasmHistoryAction={action:"check"|"call"|"fold"|"allin"}|{action:"bet"|"raise";size:Fraction};
export interface WasmSolveRequest { board:string;hero:string;oopRange:string;ipRange:string;pot:number;stacks:[number,number];iterations:number;betSizes:Fraction[][];maxRaises:number;history:WasmHistoryAction[];betSizesByStreet?:LaterBetSizes;allinPotRatio?:number;rake?:{percent:number;capChips:number};timeBudgetMs?:number;iterationCostNs?:number;export?:{combos:string[];maxNodes:number}; }

export const toChips=(bb:number)=>Math.round(bb*CHIPS_PER_BB);
const greatestCommonDivisor=(left:number,right:number):number=>right===0?left:greatestCommonDivisor(right,left%right);

/** Reduced fraction, so equal sizes have one representation; the solver matches actions by exact fraction. */
export function fraction(numerator:number,denominator:number):Fraction{
  const divisor=greatestCommonDivisor(numerator,denominator);
  return [numerator/divisor,denominator/divisor];
}

const sameFraction=(left:Fraction,right:Fraction)=>left[0]===right[0]&&left[1]===right[1];

export function cardCodes(codes:string[],expected:number[],label:string){
  const cards=codes.map(parseCard);
  if(!expected.includes(cards.length)||cards.some(card=>!card))throw new Error(`${label} cards are invalid.`);
  return (cards as NonNullable<ReturnType<typeof parseCard>>[]).map(card=>card.code).join("");
}

interface HistoryEncoding { history:WasmHistoryAction[];sizesByDepth:Fraction[][];aggressions:number; }

/** dcfr-solver's chip amount for a pot fraction: round half up (game.rs compute_bet_amount). */
const solverChips=(size:Fraction,basis:number)=>Math.floor((basis*size[0]+Math.floor(size[1]/2))/size[1]);

/**
 * Mirrors dcfr-solver's sizing: a bet is `fraction * (pot + street bets)`; a raise adds `fraction * potAfterCall`
 * on top of the bet faced. An observed amount the solver already reaches with a base size of that depth is that
 * node; any other is encoded as its exact fraction, which reproduces the node without rounding.
 */
function encodeHistory(input:WasmSolveInput,pot:number,baseSizes:(depth:number)=>Fraction[]):HistoryEncoding{
  const stacks={oop:toChips(input.stacks.oop),ip:toChips(input.stacks.ip)};
  const bets={oop:0,ip:0};
  const history:WasmHistoryAction[]=[];const sizesByDepth:Fraction[][]=[];let aggressions=0;
  for(const step of input.history){
    const opponent:Role=step.role==="oop"?"ip":"oop";
    const amount=toChips(step.amount);
    if(step.action==="check"||step.action==="fold"){history.push({action:step.action});continue;}
    if(step.action==="call"){
      history.push({action:bets[opponent]>=stacks[step.role]?"allin":"call"});
      bets[step.role]=Math.min(bets[opponent],stacks[step.role]);
      continue;
    }
    if(aggressions+1>=MAX_RAISES)throw new Error(`The in-browser solver supports at most ${MAX_RAISES-1} bets and raises before the decision.`);
    const depth=aggressions;aggressions++;
    if(amount>=stacks[step.role]){history.push({action:"allin"});bets[step.role]=stacks[step.role];continue;}
    const currentPot=pot+bets.oop+bets.ip;
    const toCall=bets[opponent]-bets[step.role];
    const basis=toCall>0?currentPot+toCall:currentPot;
    const increment=toCall>0?amount-bets[opponent]:amount;
    const size=baseSizes(depth).find(base=>solverChips(base,basis)===increment)??fraction(increment,basis);
    if(size[0]<=0)throw new Error(`Observed ${step.action} ${step.amount}BB does not exceed the current bet.`);
    // dcfr-solver drops raises whose increment is below the bet faced minus one chip (game.rs min_previous_bet).
    if(toCall>0&&amount-bets[opponent]<bets[opponent]-1)throw new Error(`${step.amount}BB 레이즈는 브라우저 Solver 트리의 최소 레이즈(증분 >= 직전 베팅 ${bets[opponent]/CHIPS_PER_BB}BB)보다 작아 풀 수 없습니다.`);
    history.push({action:toCall>0?"raise":"bet",size});
    sizesByDepth[depth]=[...(sizesByDepth[depth]??[]),size];
    bets[step.role]=amount;
  }
  return {history,sizesByDepth,aggressions};
}

export function mergeSizes(base:Fraction[],observed:Fraction[]=[]){
  const merged=[...base];
  for(const size of observed)if(!merged.some(existing=>sameFraction(existing,size)))merged.push(size);
  if(merged.length>MAX_SIZES_PER_DEPTH)throw new Error(`Too many bet sizes at one raise level (max ${MAX_SIZES_PER_DEPTH}).`);
  return merged;
}

const percentFractions=(percents:number[])=>mergeSizes(percents.map(percent=>fraction(Math.round(percent),100)));

const STREETS=["flop","turn","river"] as const;
/** Street indexes after the solved one, in the order dcfr-core expects the keys. */
const LATER_STREETS=["turn","river"] as const;
const streetIndex=(cards:number)=>cards-3;

/**
 * dcfr-core's `betSizesByStreet` for the input's later streets. Sizes for the solved or an earlier street are refused;
 * a turn solve's river is left checked down past the raise cap (the river tree grows with every turn raise).
 */
function laterBetSizes(later:LaterStreetSizes|undefined,boardCards:number,aggressions:number):LaterBetSizes|undefined{
  if(!later)return undefined;
  const solved=streetIndex(boardCards);
  const built:LaterBetSizes={};
  for(const street of LATER_STREETS){
    const sizes=later[street];
    if(!sizes)continue;
    if(STREETS.indexOf(street)<=solved)throw new Error(`${street} sizes apply only to a solve of an earlier street.`);
    if(STREETS[solved]==="turn"&&street==="river"&&aggressions>MAX_TURN_AGGRESSIONS_WITH_RIVER)continue;
    if(!sizes.betPercent.length)throw new Error(`${street} sizes need at least one bet size.`);
    const bet=percentFractions(sizes.betPercent);
    const raise=percentFractions(sizes.raisePercent);
    // dcfr-solver repeats a street's last depth for deeper raises, so a single depth still raises: the empty raise
    // depth is what makes a later street bet-only (dcfr-core accepts trailing empty depths).
    built[street]=raise.length?[bet,raise]:[bet,[]];
  }
  return Object.keys(built).length?built:undefined;
}

export function buildWasmSolveRequest(input:WasmSolveInput):WasmSolveRequest{
  const pot=toChips(input.pot);
  if(!(pot>0)||!(input.stacks.oop>0)||!(input.stacks.ip>0))throw new Error("Pot and stacks must be positive.");
  const baseBet=input.betPercent.map(percent=>fraction(Math.round(percent),100));
  const baseRaise=input.raisePercent.map(percent=>fraction(Math.round(percent),100));
  const {history,sizesByDepth,aggressions}=encodeHistory(input,pot,depth=>depth===0?baseBet:baseRaise);
  const depthCount=Math.max(2,sizesByDepth.length);
  const betSizes=Array.from({length:depthCount},(_,depth)=>mergeSizes(depth===0?baseBet:baseRaise,sizesByDepth[depth]));
  // maxRaises also bounds a later street, so a turn that already saw a bet and a raise grows the river tree past the
  // budget; the same cap is applied inside laterBetSizes.
  const byStreet=laterBetSizes(input.laterStreets,input.board.length,aggressions);
  return {
    board:cardCodes(input.board,[3,4,5],"Board"),
    hero:cardCodes(input.heroHole,[2],"Hero"),
    oopRange:input.oopRange,ipRange:input.ipRange,
    pot,stacks:[toChips(input.stacks.oop),toChips(input.stacks.ip)],
    iterations:input.iterations,
    betSizes,
    // One more bet level than observed so the acting player can still raise.
    maxRaises:Math.min(MAX_RAISES,Math.max(2,aggressions+1)),
    history,
    ...(byStreet?{betSizesByStreet:byStreet}:{}),
    ...(input.allInPotRatio===undefined?{}:{allinPotRatio:input.allInPotRatio}),
    ...(input.rake&&hasRake(input.rake)?{rake:{percent:input.rake.percent,capChips:Math.max(1,toChips(input.rake.capBb))}}:{}),
    ...(input.timeBudgetMs===undefined?{}:{timeBudgetMs:Math.round(input.timeBudgetMs)}),
    ...(input.iterationCostNs===undefined?{}:{iterationCostNs:input.iterationCostNs}),
    ...(input.exportStreet?{export:{combos:input.exportStreet.combos.map(cards=>cardCodes(cards,[2],"Export")),maxNodes:input.exportStreet.maxNodes}}:{}),
  };
}

/** One combo's answer at a node: what dcfr-core reports for the hero at the requested node. */
interface WasmNodeAnswer { best_action:string;heroUnreached?:boolean;strategy:{action:string;frequency:number;evChips:number}[];details?:{action:string;label:string;frequency:number;evChips:number}[]; }
/** A later decision of the solved street: `steps` continue the request's history; answers are keyed by combo ("AhKd"). */
export interface WasmStreetNode { steps:WasmHistoryAction[];player:Role;answers:Record<string,WasmNodeAnswer>; }
export type WasmSolveResponse={ok:true;result:WasmNodeAnswer&{source:string;player:Role;exploitability:number|null;iterations?:number;stoppedBy?:"deadline"|"iterations";elapsedMs?:number|null;workUnits?:number;streetNodes?:WasmStreetNode[]}}|{ok:false;error:string};
/** A street node in normalized form: each answer is normalized solver JSON (EV in BB), as for the requested node. */
export interface StreetNodeAnswers { steps:WasmHistoryAction[];answers:Record<string,string>; }

type SolveSummary=Extract<WasmSolveResponse,{ok:true}>["result"];
function normalizedAnswer(summary:SolveSummary,answer:WasmNodeAnswer){
  return {
    source:summary.source==="dcfr-native"?"dcfr-native":"dcfr-wasm",
    strategy:answer.strategy.map(item=>({action:item.action,frequency:item.frequency,ev:item.evChips/CHIPS_PER_BB})),
    // Per-size rows ("bet 33%", "allin"): unlike the grouped strategy, an unplayed size still carries its own EV.
    ...(answer.details?{details:answer.details.map(item=>({action:item.action,label:item.label,frequency:item.frequency,ev:item.evChips/CHIPS_PER_BB}))}:{}),
    best_action:answer.best_action,
    // Omitted when the solver skipped the extra traversal to stay within its time budget.
    ...(typeof summary.exploitability==="number"?{exploitability:summary.exploitability}:{}),
    iterations:summary.iterations,stoppedBy:summary.stoppedBy,workUnits:summary.workUnits,
    ...(answer.heroUnreached?{note:"균형 전략에서 Hero 핸드는 이 라인에 도달하지 않습니다. 빈도 대신 EV가 가장 높은 액션을 표시합니다."}:{}),
  };
}

/** Converts a dcfr-core envelope (wasm or native adapter) to RangeLab's normalized solver JSON with EV in BB. */
export function wasmResponseToSolverJson(response:WasmSolveResponse){
  if(!response.ok)throw new Error(`In-browser solver: ${response.error}`);
  const {result}=response;
  const streetNodes=result.streetNodes?.map((node):StreetNodeAnswers=>({
    steps:node.steps,
    answers:Object.fromEntries(Object.entries(node.answers).map(([combo,answer])=>[combo,JSON.stringify(normalizedAnswer(result,answer))])),
  }));
  return JSON.stringify({...normalizedAnswer(result,result),...(streetNodes?{streetNodes}:{})});
}
