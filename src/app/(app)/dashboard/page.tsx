import type { Metadata } from "next";

import { DashboardEntry } from "@/components/v2/dashboard/DashboardEntry";

export const metadata: Metadata = {
  title: "Dashboard — ScanTrix",
};

export default function DashboardV2Page() {
  return <DashboardEntry />;
}
