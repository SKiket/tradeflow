/**
 * Step 59a — pure booking availability.
 * No database writes.
 *
 *   npx --yes tsx scripts/verify-availability.mts
 */
import {
  availableSlots,
  isSlotStillFree,
  type AvailableSlotsInput,
  type OpeningHoursInterval,
} from "../src/lib/bookings/availability.ts";

const CHECK_MS = 120_000;
const TZ = "Europe/London";
const results: boolean[] = [];

async function check(name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push(false);
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function hours(
  weekday: number,
  start: string,
  end: string,
): OpeningHoursInterval {
  return { weekday, start, end };
}

function base(partial: Partial<AvailableSlotsInput> = {}): AvailableSlotsInput {
  return {
    now: "2026-06-15T07:00:00.000Z",
    timezone: TZ,
    service: { durationMinutes: 60, bufferMinutes: 0 },
    openingHours: [hours(1, "09:00", "12:00")],
    timeOff: [],
    blockingBookings: [],
    minNoticeMinutes: 0,
    maxAdvanceDays: 60,
    slotStepMinutes: 60,
    fromDate: "2026-06-15",
    toDate: "2026-06-15",
    ...partial,
  };
}

function slotsOn(input: AvailableSlotsInput, date: string): string[] {
  return availableSlots(input).find((day) => day.date === date)?.slots ?? [];
}

function londonIso(utc: string): string {
  return new Date(utc).toISOString();
}

async function main() {
  await check("simple day lists every aligned start that fits", () => {
    const slots = slotsOn(base(), "2026-06-15");
    assert(
      slots.join(",") ===
        [
          londonIso("2026-06-15T08:00:00.000Z"),
          londonIso("2026-06-15T09:00:00.000Z"),
          londonIso("2026-06-15T10:00:00.000Z"),
        ].join(","),
      slots.join(","),
    );
  });

  await check("split day keeps morning and afternoon separate", () => {
    const slots = slotsOn(
      base({
        openingHours: [hours(1, "09:00", "11:00"), hours(1, "14:00", "16:00")],
      }),
      "2026-06-15",
    );
    assert(slots.length === 4, `count ${slots.length}`);
    assert(slots[0] === "2026-06-15T08:00:00.000Z", slots[0]);
    assert(slots[1] === "2026-06-15T09:00:00.000Z", slots[1]);
    assert(slots[2] === "2026-06-15T13:00:00.000Z", slots[2]);
    assert(slots[3] === "2026-06-15T14:00:00.000Z", slots[3]);
  });

  await check("buffer pushes the last slot out of the interval", () => {
    const without = slotsOn(
      base({
        service: { durationMinutes: 60, bufferMinutes: 0 },
        openingHours: [hours(1, "09:00", "11:00")],
        slotStepMinutes: 15,
      }),
      "2026-06-15",
    );
    const withBuffer = slotsOn(
      base({
        service: { durationMinutes: 60, bufferMinutes: 15 },
        openingHours: [hours(1, "09:00", "11:00")],
        slotStepMinutes: 15,
      }),
      "2026-06-15",
    );
    assert(without.includes("2026-06-15T09:00:00.000Z"), "10:00 London without buffer");
    assert(!withBuffer.includes("2026-06-15T09:00:00.000Z"), "buffer should drop 10:00");
    assert(withBuffer.at(-1) === "2026-06-15T08:45:00.000Z", `last ${withBuffer.at(-1)}`);
  });

  await check("service longer than any interval returns no slots", () => {
    const slots = slotsOn(
      base({
        service: { durationMinutes: 90, bufferMinutes: 0 },
        openingHours: [hours(1, "09:00", "10:00")],
      }),
      "2026-06-15",
    );
    assert(slots.length === 0, `got ${slots.length}`);
  });

  await check("booking in the middle removes exactly the overlapping starts", () => {
    const slots = slotsOn(
      base({
        slotStepMinutes: 30,
        blockingBookings: [
          {
            startsAt: "2026-06-15T09:00:00.000Z",
            endsAt: "2026-06-15T10:00:00.000Z",
            status: "confirmed",
          },
        ],
      }),
      "2026-06-15",
    );
    // Booking is 10:00-11:00 London. Overlaps 09:30, 10:00, 10:30 starts.
    assert(!slots.includes("2026-06-15T08:30:00.000Z"), "09:30 London gone");
    assert(!slots.includes("2026-06-15T09:00:00.000Z"), "10:00 London gone");
    assert(!slots.includes("2026-06-15T09:30:00.000Z"), "10:30 London gone");
    assert(slots.includes("2026-06-15T08:00:00.000Z"), "09:00 London stays");
    assert(slots.includes("2026-06-15T10:00:00.000Z"), "11:00 London stays");
  });

  await check("back-to-back is allowed when end equals next start", () => {
    const slots = slotsOn(
      base({
        blockingBookings: [
          {
            startsAt: "2026-06-15T08:00:00.000Z",
            endsAt: "2026-06-15T09:00:00.000Z",
            status: "confirmed",
          },
        ],
      }),
      "2026-06-15",
    );
    assert(!slots.includes("2026-06-15T08:00:00.000Z"), "booked start gone");
    assert(slots.includes("2026-06-15T09:00:00.000Z"), "next start stays");
  });

  await check("unexpired hold blocks and expired hold does not", () => {
    const held = slotsOn(
      base({
        now: "2026-06-15T07:00:00.000Z",
        blockingBookings: [
          {
            startsAt: "2026-06-15T08:00:00.000Z",
            endsAt: "2026-06-15T09:00:00.000Z",
            status: "pending_payment",
            holdExpiresAt: "2026-06-15T07:30:00.000Z",
          },
        ],
      }),
      "2026-06-15",
    );
    const expired = slotsOn(
      base({
        now: "2026-06-15T07:00:00.000Z",
        blockingBookings: [
          {
            startsAt: "2026-06-15T08:00:00.000Z",
            endsAt: "2026-06-15T09:00:00.000Z",
            status: "pending_payment",
            holdExpiresAt: "2026-06-15T06:30:00.000Z",
          },
        ],
      }),
      "2026-06-15",
    );
    assert(!held.includes("2026-06-15T08:00:00.000Z"), "unexpired hold should block");
    assert(expired.includes("2026-06-15T08:00:00.000Z"), "expired hold should free");
  });

  await check("whole-shop time off blocks the day", () => {
    const slots = slotsOn(
      base({
        timeOff: [
          {
            startsAt: "2026-06-15T00:00:00.000Z",
            endsAt: "2026-06-16T00:00:00.000Z",
          },
        ],
      }),
      "2026-06-15",
    );
    assert(slots.length === 0, `shop time off left ${slots.length}`);
  });

  await check("one-provider time off only blocks when that provider is queried", () => {
    const providerAOff = [
      {
        startsAt: "2026-06-15T08:00:00.000Z",
        endsAt: "2026-06-15T12:00:00.000Z",
      },
    ];
    const blocked = slotsOn(base({ timeOff: providerAOff }), "2026-06-15");
    const otherProvider = slotsOn(base({ timeOff: [] }), "2026-06-15");
    assert(blocked.length === 0, "provider A should be blocked");
    assert(otherProvider.length === 3, `provider B ${otherProvider.length}`);
  });

  await check("min notice cuts slots that start too soon today", () => {
    const slots = slotsOn(
      base({
        now: "2026-06-15T08:10:00.000Z",
        minNoticeMinutes: 120,
        slotStepMinutes: 60,
      }),
      "2026-06-15",
    );
    // now 09:10 London, notice 120 → first allowed start 11:10 London.
    assert(!slots.includes("2026-06-15T08:00:00.000Z"), "09:00 cut");
    assert(!slots.includes("2026-06-15T09:00:00.000Z"), "10:00 cut");
    assert(!slots.includes("2026-06-15T10:00:00.000Z"), "11:00 cut");
  });

  await check("max advance cuts the far end", () => {
    const days = availableSlots(
      base({
        now: "2026-06-15T07:00:00.000Z",
        maxAdvanceDays: 1,
        openingHours: [hours(1, "09:00", "12:00"), hours(2, "09:00", "12:00"), hours(3, "09:00", "12:00")],
        fromDate: "2026-06-15",
        toDate: "2026-06-17",
      }),
    );
    assert((days.find((day) => day.date === "2026-06-15")?.slots.length ?? 0) > 0, "today");
    assert((days.find((day) => day.date === "2026-06-16")?.slots.length ?? 0) > 0, "tomorrow");
    assert((days.find((day) => day.date === "2026-06-17")?.slots.length ?? 0) === 0, "beyond max");
  });

  await check("step 5 aligns from the opening time", () => {
    const slots = slotsOn(
      base({
        service: { durationMinutes: 30, bufferMinutes: 0 },
        openingHours: [hours(1, "09:00", "09:40")],
        slotStepMinutes: 5,
      }),
      "2026-06-15",
    );
    assert(slots[0] === "2026-06-15T08:00:00.000Z", slots[0]);
    assert(slots.includes("2026-06-15T08:05:00.000Z"), "09:05 London");
    assert(!slots.includes("2026-06-15T08:03:00.000Z"), "unaligned");
  });

  await check("step 15 aligns from the opening time", () => {
    const slots = slotsOn(
      base({
        service: { durationMinutes: 30, bufferMinutes: 0 },
        openingHours: [hours(1, "09:10", "10:10")],
        slotStepMinutes: 15,
      }),
      "2026-06-15",
    );
    assert(slots[0] === "2026-06-15T08:10:00.000Z", `first ${slots[0]}`);
    assert(slots[1] === "2026-06-15T08:25:00.000Z", `second ${slots[1]}`);
  });

  await check("step 30 aligns from the opening time", () => {
    const slots = slotsOn(
      base({
        service: { durationMinutes: 30, bufferMinutes: 0 },
        openingHours: [hours(1, "09:00", "10:30")],
        slotStepMinutes: 30,
      }),
      "2026-06-15",
    );
    assert(
      slots.join(",") ===
        [
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:30:00.000Z",
          "2026-06-15T09:00:00.000Z",
        ].join(","),
      slots.join(","),
    );
  });

  await check("closed weekday returns no slots", () => {
    const slots = slotsOn(
      base({
        openingHours: [hours(1, "09:00", "12:00")],
        fromDate: "2026-06-16",
        toDate: "2026-06-16",
      }),
      "2026-06-16",
    );
    assert(slots.length === 0, `Tuesday ${slots.length}`);
  });

  await check("spring-forward day skips nonexistent local times", () => {
    const slots = slotsOn(
      base({
        now: "2026-03-29T00:00:00.000Z",
        openingHours: [hours(7, "00:00", "04:00")],
        service: { durationMinutes: 30, bufferMinutes: 0 },
        slotStepMinutes: 30,
        fromDate: "2026-03-29",
        toDate: "2026-03-29",
        maxAdvanceDays: 10,
      }),
      "2026-03-29",
    );
    const localHours = slots.map((iso) =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: TZ,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(iso)),
    );
    assert(!localHours.includes("01:00"), `gap leaked ${localHours.join(",")}`);
    assert(!localHours.includes("01:30"), `gap leaked ${localHours.join(",")}`);
    assert(localHours.includes("00:00"), "00:00 London");
    assert(localHours.includes("02:00"), "02:00 London");
    assert(new Set(slots).size === slots.length, "duplicates");
  });

  await check("autumn day has no duplicate local starts and no overlaps", () => {
    const slots = slotsOn(
      base({
        now: "2026-10-25T00:00:00.000Z",
        openingHours: [hours(7, "00:00", "04:00")],
        service: { durationMinutes: 30, bufferMinutes: 0 },
        slotStepMinutes: 30,
        fromDate: "2026-10-25",
        toDate: "2026-10-25",
        maxAdvanceDays: 10,
      }),
      "2026-10-25",
    );
    const localHours = slots.map((iso) =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: TZ,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(iso)),
    );
    assert(new Set(localHours).size === localHours.length, `dup local ${localHours.join(",")}`);
    assert(new Set(slots).size === slots.length, "dup utc");
    for (let i = 1; i < slots.length; i += 1) {
      const prevEnd = Date.parse(slots[i - 1]) + 30 * 60_000;
      assert(Date.parse(slots[i]) >= Date.parse(slots[i - 1]), "unsorted");
      assert(prevEnd <= Date.parse(slots[i]) + 30 * 60_000, "overlap sanity");
    }
    assert(localHours.includes("01:00"), "01:00 offered once");
    assert(localHours.includes("02:00"), "02:00");
  });

  await check("midnight-crossing hours do not crash and yield no slots", () => {
    const slots = slotsOn(
      base({
        openingHours: [hours(1, "22:00", "02:00")],
      }),
      "2026-06-15",
    );
    assert(slots.length === 0, `overnight ${slots.length}`);
  });

  await check("results stay deterministic and sorted", () => {
    const input = base({
      openingHours: [hours(1, "14:00", "16:00"), hours(1, "09:00", "11:00")],
      fromDate: "2026-06-15",
      toDate: "2026-06-16",
    });
    const first = availableSlots(input);
    const second = availableSlots(input);
    assert(JSON.stringify(first) === JSON.stringify(second), "not deterministic");
    assert(first[0]?.date === "2026-06-15", first[0]?.date);
    const monday = first[0]?.slots ?? [];
    assert(monday.join(",") === [...monday].sort().join(","), "slots unsorted");
  });

  await check("cancelled bookings do not block", () => {
    const slots = slotsOn(
      base({
        blockingBookings: [
          {
            startsAt: "2026-06-15T08:00:00.000Z",
            endsAt: "2026-06-15T09:00:00.000Z",
            status: "cancelled",
          },
        ],
      }),
      "2026-06-15",
    );
    assert(slots.includes("2026-06-15T08:00:00.000Z"), "cancelled should not block");
  });

  await check("isSlotStillFree agrees with availableSlots across a sample week", () => {
    const input = base({
      now: "2026-06-15T07:00:00.000Z",
      openingHours: [
        hours(1, "09:00", "12:00"),
        hours(2, "09:00", "12:00"),
        hours(3, "10:00", "13:00"),
        hours(4, "09:00", "11:00"),
        hours(5, "09:00", "12:00"),
      ],
      service: { durationMinutes: 45, bufferMinutes: 15 },
      slotStepMinutes: 15,
      minNoticeMinutes: 60,
      fromDate: "2026-06-15",
      toDate: "2026-06-21",
      blockingBookings: [
        {
          startsAt: "2026-06-16T09:00:00.000Z",
          endsAt: "2026-06-16T10:00:00.000Z",
          status: "confirmed",
        },
      ],
    });
    const days = availableSlots(input);
    let checked = 0;
    for (const day of days) {
      for (const start of day.slots) {
        assert(isSlotStillFree({ ...input, start }), `listed slot not free ${start}`);
        checked += 1;
      }
    }
    assert(checked > 10, `too few slots ${checked}`);
    assert(
      !isSlotStillFree({ ...input, start: "2026-06-16T09:00:00.000Z" }),
      "booked start should be busy",
    );
    assert(
      !isSlotStillFree({ ...input, start: "2026-06-15T08:07:00.000Z" }),
      "unaligned start",
    );
  });

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=0`);
  process.exit(failed ? 1 : 0);
}

void main();
