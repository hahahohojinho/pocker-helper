import { bestHandScore, Card, EquityResult, parseCard, seededRandom } from "./equity";

export interface WeightedCombo { cards:[string,string];weight:number; }
export interface RangeEquityResult extends EquityResult { mode:"weighted-range";availableCombos:number[]; }
const ranks="23456789TJQKA";
const suits="cdhs";

function canonicalCombo(first:string,second:string){return [first,second].sort().join("");}

export function parseWeightedRange(text:string):WeightedCombo[]{
  const merged=new Map<string,WeightedCombo>();
  for(const rawToken of text.split(",")){
    const token=rawToken.trim();if(!token)continue;
    const separator=token.lastIndexOf(":");
    const notation=(separator>=0?token.slice(0,separator):token).trim();
    const weight=separator>=0?Number(token.slice(separator+1)):1;
    if(!Number.isFinite(weight)||weight<=0||weight>1)throw new Error(`${token}: 가중치는 0 초과 1 이하여야 합니다.`);
    const exact=notation.match(/^([2-9TJQKA][cdhs])([2-9TJQKA][cdhs])$/i);
    const generated:[string,string][]=[];
    if(exact){
      const first=parseCard(exact[1]);const second=parseCard(exact[2]);
      if(!first||!second||first.code===second.code)throw new Error(`${token}: 유효하지 않은 카드 콤보입니다.`);
      generated.push([first.code,second.code]);
    }else{
      const generic=notation.match(/^([2-9TJQKA])([2-9TJQKA])([so]?)$/i);
      if(!generic)throw new Error(`${token}: 지원하지 않는 레인지 표기입니다.`);
      const first=generic[1].toUpperCase(),second=generic[2].toUpperCase(),kind=generic[3].toLowerCase();
      if(first===second&&kind)throw new Error(`${token}: 페어에는 s/o를 붙일 수 없습니다.`);
      if(first===second){for(let i=0;i<suits.length;i++)for(let j=i+1;j<suits.length;j++)generated.push([`${first}${suits[i]}`,`${second}${suits[j]}`]);}
      else if(kind==="s"){for(const suit of suits)generated.push([`${first}${suit}`,`${second}${suit}`]);}
      else if(kind==="o"){for(const firstSuit of suits)for(const secondSuit of suits)if(firstSuit!==secondSuit)generated.push([`${first}${firstSuit}`,`${second}${secondSuit}`]);}
      else{for(const firstSuit of suits)for(const secondSuit of suits)generated.push([`${first}${firstSuit}`,`${second}${secondSuit}`]);}
    }
    for(const cards of generated){const key=canonicalCombo(...cards);const previous=merged.get(key);merged.set(key,{cards,weight:(previous?.weight??0)+weight});}
  }
  if(!merged.size)throw new Error("상대 레인지가 비어 있습니다.");
  return [...merged.values()];
}

interface PreparedCombo { codes:[string,string];cards:[Card,Card];weight:number; }
interface PreparedRange { combos:PreparedCombo[];cumulative:number[];total:number; }
const MAX_REJECTIONS=32;

function prepareRange(range:WeightedCombo[],known:Set<string>):PreparedRange{
  const combos=range.filter(combo=>combo.cards.every(card=>!known.has(card))).map(combo=>({codes:combo.cards,cards:[parseCard(combo.cards[0])!,parseCard(combo.cards[1])!] as [Card,Card],weight:combo.weight}));
  let total=0;const cumulative=combos.map(combo=>(total+=combo.weight));
  return {combos,cumulative,total};
}

function pickByWeight(range:PreparedRange,target:number){
  let low=0,high=range.cumulative.length-1;
  while(low<high){const middle=(low+high)>>1;if(range.cumulative[middle]<target)low=middle+1;else high=middle;}
  return range.combos[low];
}

/** Samples a combo avoiding blocked cards; rejection sampling keeps the exact conditional distribution. */
function sampleCombo(range:PreparedRange,blocked:Set<string>,random:()=>number){
  if(range.total<=0)return null;
  for(let attempt=0;attempt<MAX_REJECTIONS;attempt++){
    const combo=pickByWeight(range,random()*range.total);
    if(!blocked.has(combo.codes[0])&&!blocked.has(combo.codes[1]))return combo;
  }
  const available=range.combos.filter(combo=>!blocked.has(combo.codes[0])&&!blocked.has(combo.codes[1]));
  const total=available.reduce((sum,combo)=>sum+combo.weight,0);
  if(total<=0)return null;
  let target=random()*total;
  for(const combo of available){target-=combo.weight;if(target<=0)return combo;}
  return available.at(-1)??null;
}

export function calculateRangeEquity(heroCodes:string[],boardCodes:string[],rangeTexts:string[],iterations=5000,seed=20260826):RangeEquityResult{
  const known=[...heroCodes,...boardCodes].map(parseCard);
  if(heroCodes.length!==2||known.some(card=>!card))throw new Error("Hero 카드와 보드 카드 형식을 확인하세요.");
  const cards=known as Card[];const knownCodes=new Set(cards.map(card=>card.code));
  if(knownCodes.size!==cards.length)throw new Error("같은 카드를 두 번 사용할 수 없습니다.");
  if(rangeTexts.length<1)throw new Error("상대 레인지가 하나 이상 필요합니다.");
  const ranges=rangeTexts.map(parseWeightedRange);
  const prepared=ranges.map(range=>prepareRange(range,knownCodes));
  const filteredCounts=prepared.map(range=>range.combos.length);
  if(filteredCounts.some(count=>count===0))throw new Error("공개 카드와 충돌하지 않는 상대 콤보가 없습니다.");
  const unknownDeck:Card[]=[];for(const rank of ranks)for(const suit of suits){const card=parseCard(`${rank}${suit}`)!;if(!knownCodes.has(card.code))unknownDeck.push(card);}
  // A tie splits the pot among everyone holding the best hand, so each sample is worth 1/(tied players).
  const missingBoard=5-boardCodes.length;let wins=0,ties=0,losses=0,completed=0,equityUnits=0,squaredUnits=0;const random=seededRandom(seed);
  for(let run=0;run<iterations;run++){
    const blocked=new Set(knownCodes);const opponents:Card[][]=[];let valid=true;
    for(const range of prepared){const combo=sampleCombo(range,blocked,random);if(!combo){valid=false;break;}blocked.add(combo.codes[0]);blocked.add(combo.codes[1]);opponents.push(combo.cards);}
    if(!valid)continue;
    const deck=unknownDeck.filter(card=>!blocked.has(card.code));
    for(let i=0;i<missingBoard;i++){const j=i+Math.floor(random()*(deck.length-i));[deck[i],deck[j]]=[deck[j],deck[i]];}
    const board=[...cards.slice(2),...deck.slice(0,missingBoard)];const heroScore=bestHandScore([...cards.slice(0,2),...board]);const opponentScores=opponents.map(hand=>bestHandScore([...hand,...board]));const bestOpponent=Math.max(...opponentScores);
    if(heroScore>bestOpponent){wins++;equityUnits++;squaredUnits++;}
    else if(heroScore===bestOpponent){ties++;const share=1/(1+opponentScores.filter(score=>score===heroScore).length);equityUnits+=share;squaredUnits+=share*share;}
    else losses++;
    completed++;
  }
  if(!completed)throw new Error("서로 충돌하지 않는 상대 콤보를 샘플링할 수 없습니다.");
  const percent=(value:number)=>Math.round(value/completed*1000)/10;
  const mean=equityUnits/completed;const marginOfError=Math.round(1.96*Math.sqrt(Math.max(0,squaredUnits/completed-mean*mean)/completed)*1000)/10;
  return {win:percent(wins),tie:percent(ties),loss:percent(losses),equity:percent(equityUnits),iterations:completed,marginOfError,seed,mode:"weighted-range",availableCombos:filteredCounts};
}

export interface ComboEquity { cards:[string,string];weight:number;equity:number; }
/** Deals per combo bounds: fewer is noise, more is wasted once the total budget is spread over a wide range. */
const MIN_COMBO_SAMPLES=4;
const MAX_COMBO_SAMPLES=64;

/**
 * Each combo of `rangeText` with its equity (0-1) against `opponentRangeText` on this board: an opponent combo and
 * the rest of the board are dealt about `budget / combos` times per combo. Combos that touch the board or
 * `deadCodes` (cards known not to be in this range) are left out; the opponent's range only avoids the board and
 * the combo itself, since a player deciding with this combo cannot see `deadCodes`.
 */
export function comboEquitiesVsRange(rangeText:string,opponentRangeText:string,boardCodes:string[],deadCodes:string[]=[],budget=24_000,seed=20261207):ComboEquity[]{
  const board=boardCodes.map(parseCard);
  if(board.some(card=>!card))throw new Error("보드 카드 형식을 확인하세요.");
  const boardCards=board as Card[];const boardSet=new Set(boardCards.map(card=>card.code));
  const excluded=new Set([...boardSet,...deadCodes.map(code=>parseCard(code)?.code).filter((code):code is string=>Boolean(code))]);
  const combos=prepareRange(parseWeightedRange(rangeText),excluded).combos;
  const opponent=prepareRange(parseWeightedRange(opponentRangeText),boardSet);
  if(!combos.length||!opponent.combos.length)return [];
  const samples=Math.max(MIN_COMBO_SAMPLES,Math.min(MAX_COMBO_SAMPLES,Math.floor(budget/combos.length)));
  const missingBoard=5-boardCards.length;const random=seededRandom(seed);
  const deckAll:Card[]=[];for(const rank of ranks)for(const suit of suits){const card=parseCard(`${rank}${suit}`)!;if(!boardSet.has(card.code))deckAll.push(card);}
  return combos.flatMap(combo=>{
    let units=0,completed=0;
    for(let run=0;run<samples;run++){
      const blocked=new Set([...boardSet,...combo.codes]);
      const rival=sampleCombo(opponent,blocked,random);if(!rival)break;
      blocked.add(rival.codes[0]);blocked.add(rival.codes[1]);
      const deck=deckAll.filter(card=>!blocked.has(card.code));
      for(let i=0;i<missingBoard;i++){const j=i+Math.floor(random()*(deck.length-i));[deck[i],deck[j]]=[deck[j],deck[i]];}
      const runout=[...boardCards,...deck.slice(0,missingBoard)];
      const mine=bestHandScore([...combo.cards,...runout]);const theirs=bestHandScore([...rival.cards,...runout]);
      units+=mine>theirs?1:mine===theirs?0.5:0;completed++;
    }
    // A combo every opponent combo collides with cannot be valued; it is left out rather than guessed.
    return completed?[{cards:combo.codes,weight:combo.weight,equity:units/completed}]:[];
  });
}
