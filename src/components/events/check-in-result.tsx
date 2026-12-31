import {
  checkInResultMessage,
  checkInResultTone,
  eventsCopy,
} from "@/lib/events/copy";

export function CheckInResultCard({
  lang,
  result,
  holderName,
  typeName,
}: {
  lang: "en" | "fr";
  result: string;
  holderName: string | null;
  typeName: string | null;
}) {
  const copy = eventsCopy(lang);
  const tone = checkInResultTone(result);
  return (
    <p
      data-checkin-result={tone}
      className={
        tone === "ok"
          ? "rounded-xl bg-tradeflow-status-success px-4 py-4 text-lg text-tradeflow-status-success-text"
          : tone === "already"
            ? "rounded-xl bg-tradeflow-status-warning px-4 py-4 text-lg text-tradeflow-status-warning-text"
            : "rounded-xl bg-tradeflow-status-danger px-4 py-4 text-lg text-tradeflow-status-danger-text"
      }
    >
      {checkInResultMessage(copy, result, holderName, typeName)}
    </p>
  );
}
