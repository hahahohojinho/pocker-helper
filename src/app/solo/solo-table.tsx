"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { PlayerActionType } from "@/lib/game-state";
import type { Position } from "@/lib/preflop";
import type { PostflopActionType } from "@/lib/postflop-machine";
import { bucketOrder, loadPreflopPack } from "@/lib/preflop-packs";
import { createSeed } from "@/lib/self-play/deck";
import { applyAction, canUndo, committedBySeat, handTurn, MIN_PLAYERS, visibleBoard, type HandTurn, type SelfPlayHand } from "@/lib/self-play/hand-state";
import { preflopAdvice } from "@/lib/self-play/preflop-advice";
import { carryStacks, finishHand } from "@/lib/self-play/settlement";
import { NO_RAKE } from "@/lib/table-config";
import { cpuAction } from "@/lib/solo/cpu";
import { equityNow } from "@/lib/solo/ranges";
import { postflopCoachView, potOddsOf, preflopCoachView, type CoachView, type PostflopAdviceState } from "@/lib/solo/coach";
import { handReview, type HeroDecisionRecord } from "@/lib/solo/review";
import { createSoloHand, handSeed, heroSeatOf, heroSlotFor, rewindToHero, seatablePositions, SLOT_POSITIONS, SOLO_MAX_PLAYERS } from "@/lib/solo/session";
import { seatCoordinates } from "../table-ui";
import PlayingCard from "../playing-card";
import PlayDock, { ACTION_LABELS, type ActionType } from "../play-dock";
import { spotFor, type SolveSpot } from "../self-play/advice-runner";
import { useSolverAdvice } from "../self-play/use-solver-advice";
import CoachPanel from "./coach-panel";
import ReviewList from "./review-list";

const MAX_START_STACK = 1000;
/** A beat between a CPU action and the next one, so the hand can be followed; a fold ends the hero's part anyway. */
const CPU_THINK_MS = 650;
const STREET_LABELS = { preflop: "PREFLOP", flop: "FLOP", turn: "TURN", river: "RIVER" } as const;

type ActiveTurn = Exclude<HandTurn, { kind: "over" }>;
interface Session { baseSeed: number; startStack: number; handNo: number; heroSlot: number; stacks: number[]; hand: SelfPlayHand; }

function SetupScreen({ onStart }: { onStart: (players: number, position: Position, stack: number, seed: number) => void }) {
  const [players, setPlayers] = useState(6);
  const [position, setPosition] = useState<Position>("BTN");
  const [stack, setStack] = useState("100");
  const [seed, setSeed] = useState("");
  const [message, setMessage] = useState("");
  // Positions this table size has, in preflop order; a smaller table has no UTG/HJ/CO to choose.
  const positions = seatablePositions(players);
  const chosen = positions.includes(position) ? position : positions[0];
  function start() {
    const stackValue = Number(stack);
    if (!Number.isFinite(stackValue) || stackValue < 2 || stackValue > MAX_START_STACK) { setMessage(`시작 스택은 2-${MAX_START_STACK}BB입니다.`); return; }
    const seedValue = seed.trim() === "" ? createSeed() : /^\d{1,10}$/.test(seed.trim()) ? Number(seed.trim()) : Number.NaN;
    if (!Number.isInteger(seedValue) || seedValue < 0 || seedValue > 0xffffffff) { setMessage("시드는 0 이상의 32비트 정수입니다."); return; }
    onStart(players, chosen, Math.round(stackValue * 100) / 100, seedValue);
  }
  return <main className="lobby-shell"><div className="lobby-brand">RANGE<span>LAB</span></div><section className="lobby-card">
    <p className="eyebrow">Solo study</p><h1>내 자리에서<br/>한 핸드씩.</h1>
    <p className="lobby-description">히어로 자리를 고르면 나머지는 CPU가 채웁니다. 내 차례마다 추천 액션·빈도·EV와 팟 오즈·에퀴티를 보여주고, 내 선택을 코치와 비교해 기록합니다.</p>
    <div className="sp-setup">
      <label>인원<select value={players} onChange={event => { const next = Number(event.target.value); setPlayers(next); const allowed = seatablePositions(next); if (!allowed.includes(chosen)) setPosition(allowed[0]); }}>{Array.from({ length: SOLO_MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, index) => index + MIN_PLAYERS).map(count => <option key={count} value={count}>{count}명</option>)}</select></label>
      <label>내 포지션<select value={chosen} onChange={event => setPosition(event.target.value as Position)}>{positions.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <label>시작 스택 BB<input type="number" min="2" max={MAX_START_STACK} value={stack} onChange={event => setStack(event.target.value)} /></label>
      <label>시드 (비우면 무작위)<input inputMode="numeric" value={seed} onChange={event => setSeed(event.target.value)} /></label>
      <button type="button" onClick={start}>연습 시작</button>
    </div>
    {message && <p className="validation-message">{message}</p>}
    <p className="lobby-description">모든 좌석을 직접 플레이하려면 <Link href="/self-play">셀프 플레이</Link>, 액션을 입력해 분석하려면 <Link href="/">액션 빌더</Link>.</p>
  </section></main>;
}

export default function SoloTable() {
  const [session, setSession] = useState<Session | null>(null);
  const [coachOn, setCoachOn] = useState(true);
  const [decisions, setDecisions] = useState<HeroDecisionRecord[]>([]);
  const [lastCpu, setLastCpu] = useState("");
  const [message, setMessage] = useState("");
  const [packRevision, setPackRevision] = useState(0);

  const hand = session?.hand ?? null;
  const turn = useMemo(() => hand ? handTurn(hand) : null, [hand]);
  const heroSeat = hand ? heroSeatOf(hand) : -1;
  const activeTurn: ActiveTurn | null = turn && turn.kind !== "over" ? turn : null;
  const heroTurn: ActiveTurn | null = activeTurn && activeTurn.seat === heroSeat ? activeTurn : null;
  const cpuTurn: ActiveTurn | null = activeTurn && activeTurn.seat !== heroSeat ? activeTurn : null;

  // The hero's own cards are the only hole cards the coach uses.
  const heroHole = hand && heroSeat >= 0 ? hand.holeCards[heroSeat] : null;
  const advice = useMemo(() => hand && heroTurn?.kind === "preflop" && heroHole ? preflopAdvice(hand, heroTurn.seat, heroHole) : null, [hand, heroTurn, heroHole, packRevision]); // eslint-disable-line react-hooks/exhaustive-deps
  const equity = useMemo(() => {
    if (!hand || !heroTurn || !heroHole) return null;
    try {
      return equityNow(hand, heroTurn.kind === "preflop" ? "preflop" : heroTurn.street, heroHole, heroTurn.seat);
    } catch (error) {
      console.warn("Solo coach equity failed", error);
      return null;
    }
  }, [hand, heroTurn, heroHole]);

  // Postflop advice comes from the same runner as self-play: DCFR when the spot is heads-up, 3-way CFR or the model.
  // The key is the whole action history, so an undo followed by a different action is a different spot.
  const postflop = useMemo((): { spot: SolveSpot | null } => {
    if (!hand || !heroTurn || heroTurn.kind !== "postflop" || !heroHole) return { spot: null };
    const key = JSON.stringify([hand.seed, hand.handNo, hand.preflop.map(action => [action.type, action.amount]), hand.postflop.map(action => [action.seat, action.type, action.amount])]);
    return { spot: spotFor(hand, heroTurn, heroHole, key) };
  }, [hand, heroTurn, heroHole]);
  const solver = useSolverAdvice(postflop.spot);

  const postflopState: PostflopAdviceState = useMemo(() => {
    if (!postflop.spot) return null;
    const entry = solver.entries[postflop.spot.key];
    if (!entry) return null;
    return entry.status === "done" ? { status: "done", advice: entry.advice, method: entry.method, notes: entry.notes } : { status: "error", message: entry.message };
  }, [postflop.spot, solver.entries]);

  const coachView: CoachView | null = useMemo(() => {
    if (!heroTurn) return null;
    if (heroTurn.kind === "preflop") return advice ? preflopCoachView({ turn: heroTurn, advice, equity }) : null;
    return postflopCoachView({ turn: heroTurn, equity, state: postflopState });
  }, [heroTurn, advice, equity, postflopState]);

  const result = useMemo(() => hand && turn?.kind === "over" ? finishHand(hand, NO_RAKE) : null, [hand, turn]);
  const review = useMemo(() => handReview(decisions, solver.entries), [decisions, solver.entries]);
  const stackBucket = advice ? bucketOrder(advice.effectiveStack)[0] : null;
  // Load the solved pack for the table's stack as soon as the hand starts, so the CPU's first opens use it too.
  const sessionBucket = session ? bucketOrder(session.startStack)[0] : null;
  useEffect(() => {
    if (sessionBucket === null) return;
    let active = true;
    loadPreflopPack(6, sessionBucket).then(pack => { if (active && pack) setPackRevision(value => value + 1); }).catch(() => {});
    return () => { active = false; };
  }, [sessionBucket]);

  useEffect(() => {
    if (stackBucket === null) return;
    let active = true;
    loadPreflopPack(6, stackBucket).then(pack => { if (active && pack) setPackRevision(value => value + 1); })
      .catch(error => { if (active) setMessage(error instanceof Error ? `프리플랍 솔브 데이터를 불러오지 못했습니다: ${error.message}` : "프리플랍 솔브 데이터를 불러오지 못했습니다."); });
    return () => { active = false; };
  }, [stackBucket]);

  // CPU seats act by themselves, one action per beat, until it is the hero's turn or the hand ends.
  useEffect(() => {
    if (!session || !cpuTurn) return;
    const timer = window.setTimeout(() => {
      const current = handTurn(session.hand);
      if (current.kind === "over" || current.seat === heroSeat) return;
      const action = cpuAction(session.hand, current);
      const applied = applyAction(session.hand, action.type, action.amount);
      if (!applied.ok) { setMessage(`CPU(${SLOT_POSITIONS[current.seat]}) 액션 오류: ${applied.message}`); return; }
      setLastCpu(`P${session.hand.seatPlayer[current.seat]! + 1} · ${SLOT_POSITIONS[current.seat]} ${ACTION_LABELS[action.type]}${action.amount > 0 ? ` ${action.amount}` : ""} — ${action.note}`);
      setSession({ ...session, hand: applied.hand });
    }, CPU_THINK_MS);
    return () => window.clearTimeout(timer);
  }, [session, cpuTurn, heroSeat]);

  if (!session || !hand || !turn) {
    return <SetupScreen onStart={(players, position, stack, seed) => {
      const heroSlot = heroSlotFor(players, position);
      const stacks = Array<number>(players).fill(stack);
      setSession({ baseSeed: seed, startStack: stack, handNo: 0, heroSlot, stacks, hand: createSoloHand({ seed: handSeed(seed, 0), handNo: 0, stacks, heroSlot }) });
      setDecisions([]); setMessage(""); setLastCpu(""); solver.reset();
    }} />;
  }

  const committed = committedBySeat(hand);
  const pot = Math.round(committed.reduce((sum, amount) => sum + amount, 0) * 100) / 100;
  const board = visibleBoard(hand, turn);
  const heroFolded = [...hand.preflop, ...hand.postflop].some(action => action.seat === heroSeat && action.type === "fold");
  const heroDelta = result?.ok ? Math.round((result.stacks[heroSeat] - hand.startStacks[heroSeat]) * 100) / 100 : null;

  function act(type: ActionType, amount: number) {
    if (!session || !hand || !heroTurn) return;
    const applied = applyAction(hand, type, amount);
    if (!applied.ok) { setMessage(applied.message); return; }
    const street = heroTurn.kind === "preflop" ? "preflop" : heroTurn.street;
    const toCall = heroTurn.kind === "preflop" ? heroTurn.amounts.toCall
      : Math.min(Math.max(0, heroTurn.context.currentBet - (heroTurn.context.contributions.get(heroTurn.seat) ?? 0)), heroTurn.context.remainingAtStart[heroTurn.seat] ?? 0);
    const record: HeroDecisionRecord = {
      id: `${session.handNo}-${hand.preflop.length}-${hand.postflop.length}`,
      street,
      label: `${STREET_LABELS[street]} ${heroTurn.position} ${ACTION_LABELS[type]}${amount > 0 ? ` ${amount}` : ""}`,
      potOdds: potOddsOf(toCall, heroTurn.kind === "preflop" ? heroTurn.amounts.pot : heroTurn.context.pot),
      equity: equity?.equity ?? null,
      preflop: heroTurn.kind === "preflop" && advice ? { advice, type: type as PlayerActionType } : null,
      solve: heroTurn.kind === "postflop" && postflop.spot ? { key: postflop.spot.key, type: type as PostflopActionType, amount, context: heroTurn.context, seat: heroTurn.seat } : null,
    };
    // A spot whose decision was already made is kept so it is graded once its answer lands.
    if (heroTurn.kind === "postflop" && postflop.spot) solver.enqueue(postflop.spot);
    setDecisions(current => [...current, record]);
    setSession({ ...session, hand: applied.hand });
    setMessage("");
  }

  function undo() {
    if (!session) return;
    const rewound = rewindToHero(session.hand, heroSeat);
    if (!rewound) return;
    setSession({ ...session, hand: rewound });
    setDecisions(current => current.slice(0, -1));
    setMessage(""); setLastCpu("");
  }

  function nextHand() {
    if (!session || !result?.ok) return;
    const stacks = carryStacks(session.hand, result.stacks, session.startStack);
    const handNo = session.handNo + 1;
    setSession({ ...session, handNo, stacks, hand: createSoloHand({ seed: handSeed(session.baseSeed, handNo), handNo, stacks, heroSlot: session.heroSlot }) });
    setDecisions([]); setMessage(""); setLastCpu(""); solver.reset();
  }

  return <main className="game-shell">
    <header className="game-header"><div className="brand">RANGE<span>LAB</span></div>
      <div className="game-title"><b>SOLO STUDY · HAND {session.handNo + 1}</b><span>HERO {SLOT_POSITIONS[session.heroSlot]} · {session.stacks.length}인 · {session.startStack}BB · SEED {handSeed(session.baseSeed, session.handNo)}</span></div>
      <button className="leave-button" onClick={() => { setSession(null); solver.reset(); }}>설정으로</button>
    </header>
    <div className="game-layout v2-layout">
      <section className="table-zone">
        <div className="sp-toggles">
          <span>히어로 {SLOT_POSITIONS[session.heroSlot]} · 상대는 프리플랍 팩 빈도와 에퀴티 기준으로 플레이합니다 (CPU BASELINE · NOT GTO).</span>
        </div>
        <div className="poker-scene">
          <div className="poker-table"><div className="sp-board">{board.map(card => <PlayingCard key={card} code={card} />)}</div><div className="pot-chip">POT<br /><b>{pot.toFixed(2)} BB</b></div></div>
          {seatCoordinates[6].map((point, seat) => {
            const player = hand.seatPlayer[seat];
            if (player === null) return null;
            const cards = hand.holeCards[seat]!;
            const folded = [...hand.preflop, ...hand.postflop].some(action => action.seat === seat && action.type === "fold");
            const winner = result?.ok && result.winners.includes(seat);
            const isHero = seat === heroSeat;
            return <div key={seat} className={`seat sp-seat ${seat === activeTurn?.seat ? "current-turn" : ""} ${isHero ? "hero" : ""} ${folded ? "fold" : ""} ${winner ? "sp-winner" : ""}`} style={{ left: `${point.left}%`, top: `${point.top}%` }}>
              <span className="seat-info"><b>{isHero ? "HERO" : `P${player + 1}`} · {SLOT_POSITIONS[seat]}</b><small>{(hand.startStacks[seat] - committed[seat]).toFixed(2)}BB{committed[seat] > 0 ? ` · 투입 ${committed[seat]}` : ""}</small>
                <span className="sp-hole">{cards.map(card => <PlayingCard key={card} code={card} hidden={!isHero && turn.kind !== "over"} />)}</span></span>
              {SLOT_POSITIONS[seat] === "BTN" && <i className="dealer">D</i>}
            </div>;
          })}
        </div>
      </section>
      <aside className="action-dock action-builder">
        <div className="selected-player">
          <small>{turn.kind === "over" ? "HAND OVER" : `${STREET_LABELS[turn.kind === "preflop" ? "preflop" : turn.street]} · ${heroTurn ? "내 차례" : "상대 차례"}`}</small>
          <b>{turn.kind === "over" ? (turn.showdown ? "쇼다운" : "폴드로 종료") : `${heroTurn ? "HERO" : `P${hand.seatPlayer[turn.seat]! + 1}`} · ${turn.position}`}</b>
        </div>
        <CoachPanel view={coachView} enabled={coachOn} onToggle={setCoachOn} />
        {heroTurn && <PlayDock key={`${hand.preflop.length}-${hand.postflop.length}`} hand={hand} turn={heroTurn} onAct={act} />}
        {cpuTurn && <p className="solo-wait">{heroFolded ? "히어로는 폴드했습니다. 남은 좌석은 끝까지 진행합니다. " : ""}{lastCpu || "CPU가 생각 중입니다…"}</p>}
        {turn.kind === "over" && result && (result.ok
          ? <div className="sp-result">
            {result.winners.map(seat => <p key={seat}>P{hand.seatPlayer[seat]! + 1} ({SLOT_POSITIONS[seat]}) +{result.payouts[seat]}BB</p>)}
            {heroDelta !== null && <p className={`solo-delta ${heroDelta >= 0 ? "up" : "down"}`}>이번 핸드 히어로 {heroDelta >= 0 ? "+" : ""}{heroDelta.toFixed(2)}BB</p>}
            <p className="coach-note">{review.summary || "이번 핸드에 내 결정이 없습니다."}</p>
            <button type="button" onClick={nextHand}>다음 핸드</button>
          </div>
          : <p className="validation-message">{result.message}</p>)}
        {message && <p className="validation-message">{message}</p>}
        <button type="button" className="sp-undo" onClick={undo} disabled={!canUndo(hand) || !decisions.length}>↶ 방금 결정 무르기</button>
        <ReviewList review={review} />
      </aside>
    </div>
  </main>;
}
