import type { Metadata } from "next";

import { MonthEndContentV2 } from "@/components/v2/monthEnd/MonthEndContentV2";

export const metadata: Metadata = {
  title: "Month-End Adjustments — ScanTrix",
};

const isId = (v: string | string[] | undefined): v is string => typeof v === "string" && /^[a-f\d]{24}$/i.test(v);

// `prepayment` / `asset` (from an invoice's "View schedule" link) / `accrual` opens that schedule.
export default async function MonthEndPage({
  searchParams,
}: {
  searchParams: Promise<{ prepayment?: string | string[]; asset?: string | string[]; accrual?: string | string[] }>;
}) {
  const { prepayment, asset, accrual } = await searchParams;
  const open = isId(asset)
    ? { id: asset, kind: "fixed_asset" as const }
    : isId(prepayment)
      ? { id: prepayment, kind: "prepayment" as const }
      : isId(accrual)
        ? { id: accrual, kind: "accrual" as const }
        : null;
  return <MonthEndContentV2 openSchedule={open} />;
}
