import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import type { CoachView } from "@/lib/solo/coach";
import type { HandReview } from "@/lib/solo/review";
import CoachPanel from "./coach-panel";
import ReviewList from "./review-list";
import SoloTable from "./solo-table";

describe("solo study page", () => {
  it("renders the setup screen with the positions of the chosen table size", () => {
    const html = renderToString(<SoloTable />);
    expect(html).toContain("Solo study");
    expect(html).toContain("연습 시작");
    expect(html).toContain("내 포지션");
    expect(html).toContain(">BTN<");
    expect(html).toContain(">BB<");
  });
});

describe("coach panel", () => {
  const view: CoachView = {
    street: "flop", position: "SB", handClass: null, stack: 98, pot: 4, toCall: 2, potOdds: 1 / 3,
    equity: 41.5, equityNote: "상대 1명 추정 레인지", source: "SOLVER", sourceNote: "HU DCFR NATIVE · EXPLOIT 0.31%",
    recommendation: "call · 62% · EV 1.42",
    rows: [{ label: "call", frequency: 62, ev: 1.42, primary: true }, { label: "raise", frequency: 18, ev: 1.1, primary: false }, { label: "fold", frequency: 20, ev: 0, primary: false }],
    note: "플랍 · 팟 4BB. 콜 2BB · 팟 오즈 33.3% · 추정 에퀴티 42% → 콜이 가격을 만족합니다. 코치 추천은 call (EV 1.42BB)입니다.",
    pending: false,
  };
  it("shows the recommendation, rows, price, equity and source", () => {
    const html = renderToString(<CoachPanel view={view} enabled onToggle={() => {}} />);
    expect(html).toContain("실시간 스터디 코치");
    expect(html).toContain("call · 62% · EV 1.42");
    expect(html).toContain("팟 오즈");
    expect(html).toContain("33.3%");
    expect(html).toContain("에퀴티");
    expect(html).toContain("42%");
    expect(html).toContain("SOLVER");
    expect(html).toContain("checkbox");
  });
  it("says when the coach is off or still waiting for the hero", () => {
    expect(renderToString(<CoachPanel view={null} enabled={false} onToggle={() => {}} />)).toContain("코치를 꺼 두었습니다");
    expect(renderToString(<CoachPanel view={null} enabled onToggle={() => {}} />)).toContain("내 차례가 되면");
  });
});

describe("review list", () => {
  it("lists each decision with its verdict and the hand summary", () => {
    const review: HandReview = {
      decisions: [
        { id: "a", label: "PREFLOP UTG Open 2.5", street: "preflop", verdict: "good", chosen: "3-bet 100%", recommended: "Open 100%", line: "내 선택 3-bet 100% · 코치 Open 100%" },
        { id: "b", label: "FLOP UTG Bet 4", street: "flop", verdict: "mistake", chosen: "bet 75%", recommended: "check · EV 2.00", line: "내 선택 bet 75% · 코치 check · EV 2.00", evLoss: 1.6 },
        { id: "c", label: "TURN UTG Check", street: "turn", verdict: "pending", chosen: null, recommended: null, line: "솔버 결과를 기다리는 중입니다." },
      ],
      counts: { good: 1, mixed: 0, mistake: 1 },
      pending: 1,
      evLoss: 1.6,
      summary: "내 결정 3개 · 좋음 1 · 애매 0 · 실수 1 · 포스트플랍 EV 손실 1.6BB · 1개 채점 대기",
    };
    const html = renderToString(<ReviewList review={review} />);
    expect(html).toContain("내 선택 vs 코치");
    expect(html).toContain("실수");
    expect(html).toContain("EV 손실 1.6BB");
    expect(html).toContain("채점 대기");
  });
});
