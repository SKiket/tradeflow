/**
 * Unit tests for Shippo tracking order matching rules.
 *   npx --yes tsx --test src/lib/webhooks/handlers/shippo-match.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ORDER_STATUS } from "@/lib/orders/status";
import {
  canWriteShippoTrackingStatus,
  pickShippoTrackingMatch,
  selectShippoCandidatePool,
} from "@/lib/webhooks/handlers/shippo";

describe("pickShippoTrackingMatch", () => {
  it("prefers DISPATCHED over DELIVERED when tracking numbers collide", () => {
    const chosen = pickShippoTrackingMatch([
      {
        id: "delivered-old",
        status: ORDER_STATUS.DELIVERED,
        dispatchedAtMs: 1_000,
        hasDispatchHistory: true,
      },
      {
        id: "dispatched-open",
        status: ORDER_STATUS.DISPATCHED,
        dispatchedAtMs: 500,
        hasDispatchHistory: true,
      },
    ]);
    assert.equal(chosen?.id, "dispatched-open");
  });

  it("among DISPATCHED matches picks the most recently dispatched", () => {
    const chosen = pickShippoTrackingMatch([
      {
        id: "older",
        status: ORDER_STATUS.DISPATCHED,
        dispatchedAtMs: 100,
        hasDispatchHistory: true,
      },
      {
        id: "newer",
        status: ORDER_STATUS.DISPATCHED,
        dispatchedAtMs: 200,
        hasDispatchHistory: true,
      },
    ]);
    assert.equal(chosen?.id, "newer");
  });

  it("falls back to most recently dispatched when none are open", () => {
    const chosen = pickShippoTrackingMatch([
      {
        id: "older-delivered",
        status: ORDER_STATUS.DELIVERED,
        dispatchedAtMs: 100,
        hasDispatchHistory: true,
      },
      {
        id: "newer-delivered",
        status: ORDER_STATUS.DELIVERED,
        dispatchedAtMs: 300,
        hasDispatchHistory: true,
      },
    ]);
    assert.equal(chosen?.id, "newer-delivered");
  });

  it("ranks a real dispatch history above no-history even if created_at is older", () => {
    const chosen = pickShippoTrackingMatch([
      {
        id: "no-history-bumped",
        status: ORDER_STATUS.DISPATCHED,
        // Simulates a bumped updated_at/created_at that is "newer"
        dispatchedAtMs: 9_000,
        hasDispatchHistory: false,
      },
      {
        id: "real-dispatch",
        status: ORDER_STATUS.DISPATCHED,
        dispatchedAtMs: 1_000,
        hasDispatchHistory: true,
      },
    ]);
    assert.equal(chosen?.id, "real-dispatch");
  });
});

describe("selectShippoCandidatePool", () => {
  it("uses the open DISPATCHED pool even when many older rows exist in fallback", () => {
    const open = [{ id: "open-new" }];
    const fallback = Array.from({ length: 25 }, (_, i) => ({
      id: `old-${i}`,
    }));
    const pool = selectShippoCandidatePool(open, fallback);
    assert.deepEqual(pool, open);
  });

  it("falls back when no open matches", () => {
    const fallback = [{ id: "delivered" }];
    assert.deepEqual(selectShippoCandidatePool([], fallback), fallback);
  });
});

describe("canWriteShippoTrackingStatus", () => {
  it("allows writes on DISPATCHED for any tracking event", () => {
    assert.equal(canWriteShippoTrackingStatus(ORDER_STATUS.DISPATCHED, "TRANSIT"), true);
    assert.equal(canWriteShippoTrackingStatus(ORDER_STATUS.DISPATCHED, "FAILURE"), true);
    assert.equal(canWriteShippoTrackingStatus(ORDER_STATUS.DISPATCHED, "DELIVERED"), true);
  });

  it("allows DELIVERED→DELIVERED refresh only; blocks TRANSIT on DELIVERED", () => {
    assert.equal(canWriteShippoTrackingStatus(ORDER_STATUS.DELIVERED, "DELIVERED"), true);
    assert.equal(canWriteShippoTrackingStatus(ORDER_STATUS.DELIVERED, "TRANSIT"), false);
    assert.equal(canWriteShippoTrackingStatus(ORDER_STATUS.DELIVERED, "FAILURE"), false);
  });

  it("blocks writes on return/refund statuses", () => {
    assert.equal(
      canWriteShippoTrackingStatus(ORDER_STATUS.RETURN_REQUESTED, "TRANSIT"),
      false,
    );
    assert.equal(
      canWriteShippoTrackingStatus(ORDER_STATUS.REFUNDED, "DELIVERED"),
      false,
    );
  });
});
