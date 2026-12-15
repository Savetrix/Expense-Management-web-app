"use client";

import { Spinner } from "@/components/ui/Spinner";

import { DashboardContentV2 } from "./DashboardContentV2";
import { DashboardHome } from "./DashboardHome";
import { useNewDashboard } from "./useNewDashboard";

/** The new Dashboard for companies with the switch on (30 Nov); today's Dashboard for everyone else. */
export function DashboardEntry() {
  const newDashboard = useNewDashboard();
  if (newDashboard === null) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center" role="status" aria-label="Loading the dashboard">
        <Spinner size="md" />
      </div>
    );
  }
  return newDashboard ? <DashboardHome /> : <DashboardContentV2 />;
}
