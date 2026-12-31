import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";

import { LegalFooter } from "@/components/brand/legal-footer";
import { eventsCopy } from "@/lib/events/copy";
import { loadDoorEvent } from "@/lib/events/door";
import { formatEventDateTime } from "@/lib/events/format";
import { limitDoorCheckIn } from "@/lib/rate-limit";

import { DoorClient } from "./door-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Door check-in",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function DoorPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<{ t?: string }>;
}) {
  await connection();
  const { eventId } = await params;
  const query = await searchParams;
  const token = typeof query.t === "string" ? query.t : "";
  const headerList = await headers();
  const limited = await limitDoorCheckIn({ headers: headerList }, eventId, "page");
  if (limited) {
    return (
      <div className="mx-auto min-h-full max-w-md px-4 py-8">
        <p className="text-base">{await limited.text()}</p>
      </div>
    );
  }

  const door = await loadDoorEvent(eventId, token);
  const copy = eventsCopy(door?.lang ?? "en");
  if (!door) {
    return (
      <div className="mx-auto min-h-full max-w-md px-4 py-8">
        <p data-door-inactive className="text-lg font-medium">
          {copy.doorInactive}
        </p>
        <LegalFooter lang="en" className="mt-10 px-0" />
      </div>
    );
  }

  return (
    <div className="mx-auto min-h-full max-w-md px-4 py-8">
      <h1 className="tf-page-heading">{door.title}</h1>
      <p className="mt-2 text-sm text-[var(--tf-text-secondary)]">
        {formatEventDateTime(door.startsAt, door.lang)}
      </p>
      <div className="mt-6">
        <DoorClient
          lang={door.lang}
          eventId={door.id}
          token={token}
          initialCheckedIn={door.checkedIn}
          initialTotal={door.total}
        />
      </div>
      <LegalFooter lang={door.lang} className="mt-10 px-0" />
    </div>
  );
}
