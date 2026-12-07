"use client";

import type { HandReview } from "@/lib/solo/review";

const VERDICT_LABELS = { good: "좋음", mixed: "애매", mistake: "실수", pending: "채점 대기", ungraded: "채점 없음" } as const;

/** "내 선택 vs 코치": one line per hero decision, updated as soon as the answer for that spot exists. */
export default function ReviewList({ review }: { review: HandReview }) {
  if (!review.decisions.length) return null;
  return <section className="solo-review">
    <p className="review-head"><b>내 선택 vs 코치</b><span>{review.summary}</span></p>
    <ol className="sp-decisions">
      {review.decisions.map(decision => <li key={decision.id} className={decision.verdict}>
        <span>{decision.label}</span>
        <small><b>{VERDICT_LABELS[decision.verdict]}</b> · {decision.line}</small>
      </li>)}
    </ol>
  </section>;
}
