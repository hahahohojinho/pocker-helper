"use client";

import type { CoachView } from "@/lib/solo/coach";

const STREET_LABELS = { preflop: "PREFLOP", flop: "FLOP", turn: "TURN", river: "RIVER" } as const;

/** The live study coach: recommendation, per-action frequencies or EVs, pot odds, equity and a one-line Korean read. */
export default function CoachPanel({ view, enabled, onToggle }: { view: CoachView | null; enabled: boolean; onToggle: (on: boolean) => void }) {
  return <section className="coach">
    <div className="coach-head">
      <b>실시간 스터디 코치</b>
      <label className="coach-toggle"><input type="checkbox" checked={enabled} onChange={event => onToggle(event.target.checked)} /> 코치 {enabled ? "ON" : "OFF"}</label>
    </div>
    {!enabled
      ? <p className="coach-note">코치를 꺼 두었습니다. 선택은 그대로 기록되고, 다시 켜면 이 스팟의 추천을 보여줍니다.</p>
      : !view
        ? <p className="coach-note">내 차례가 되면 추천 액션, 액션별 빈도·EV, 팟 오즈와 에퀴티를 여기에 보여줍니다.</p>
        : <>
          <p className="coach-meta"><span>{STREET_LABELS[view.street]} · {view.position}</span>{view.handClass && <span>{view.handClass}</span>}<span className="coach-source">{view.source}</span></p>
          <p className="coach-rec">{view.recommendation}</p>
          {view.rows.length > 0 && <ul className="coach-rows">{view.rows.map((row, index) => <li key={`${index}-${row.label}`} className={row.primary ? "primary" : ""}>
            <span>{row.label}</span>
            {row.frequency !== undefined && <b>{row.frequency}%</b>}
            {row.ev !== undefined && <em>EV {row.ev.toFixed(2)}</em>}
          </li>)}</ul>}
          <div className="coach-numbers">
            <span>팟<b>{view.pot.toFixed(2)}</b></span>
            <span>콜<b>{view.toCall.toFixed(2)}</b></span>
            <span>팟 오즈<b>{Math.round(view.potOdds * 1000) / 10}%</b></span>
            <span>에퀴티<b>{view.equity === null ? "-" : `${Math.round(view.equity)}%`}</b></span>
          </div>
          <p className="coach-equity-note">{view.equityNote}</p>
          {view.pending && <p className="coach-pending">솔버 계산 중… 아래 에퀴티·팟 오즈로 먼저 판단하고, 결과가 오면 추천이 갱신됩니다.</p>}
          <p className="coach-note">{view.note}</p>
          {view.sourceNote && <p className="coach-source">{view.sourceNote}</p>}
        </>}
  </section>;
}
