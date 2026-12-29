import { daysBetween } from "@/lib/early-discount/rules";
import type { OfferView } from "@/lib/services/discounts";

const LABELS: Record<OfferView["state"], [string, string]> = {
  open: ["Open", "bg-accent-tint text-accent"],
  ending: ["Ending", "bg-warn-tint text-warn"],
  grace: ["Bank grace", "bg-warn-tint text-warn"],
  claimed: ["Money in", "bg-accent-tint text-accent"],
  late: ["Paid late", "bg-danger-tint text-danger"],
  taken: ["Taken", "bg-accent-tint text-accent"],
  lapsed: ["Lapsed", "bg-alt text-fg-muted"],
  withdrawn: ["Withdrawn", "bg-alt text-fg-muted"],
};

/** The offer's state, with the days left while it can still be taken. */
export function OfferBadge({ offer, today }: { offer: OfferView; today: string }) {
  const [label, tone] = LABELS[offer.state];
  const left = daysBetween(today, offer.ends_on);
  const days =
    offer.state === "open" || offer.state === "ending"
      ? left === 0
        ? " · ends today"
        : ` · ${left} ${left === 1 ? "day" : "days"} left`
      : "";
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${tone}`}>
      {label}
      {days}
    </span>
  );
}
