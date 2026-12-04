import type { Metadata } from "next";
import SoloTable from "./solo-table";

export const metadata: Metadata = { title: "RangeLab · 솔로 연습" };

export default function SoloStudyPage() {
  return <SoloTable />;
}
