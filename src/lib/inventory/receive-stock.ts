import type { SupabaseClient } from "@supabase/supabase-js";

export type ReceiveStockErrorCode =
  | "not_found"
  | "invalid_input"
  | "not_allowed"
  | "error";

export class ReceiveStockError extends Error {
  constructor(
    readonly code: ReceiveStockErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ReceiveStockError";
  }
}

export type ReceiveStockInput = {
  variantId: string;
  quantity: number;
  unitCostPence: number;
  supplier?: string | null;
  reference?: string | null;
};

export type ReceiveStockResult = {
  stockAfter: number;
  avgCostPence: number;
};

function mapRpcError(message: string): ReceiveStockError {
  if (/variant_not_found/i.test(message)) {
    return new ReceiveStockError("not_found", "Variant not found.");
  }
  if (/not_allowed/i.test(message)) {
    return new ReceiveStockError("not_allowed", "Not allowed.");
  }
  if (/invalid_input/i.test(message)) {
    return new ReceiveStockError("invalid_input", "Invalid quantity or cost.");
  }
  if (/cost_already_set/i.test(message)) {
    return new ReceiveStockError("invalid_input", "Cost is already set.");
  }
  return new ReceiveStockError("error", message || "Stock update failed.");
}

export async function receiveStock(
  supabase: SupabaseClient,
  input: ReceiveStockInput,
): Promise<ReceiveStockResult> {
  const { data, error } = await supabase.rpc("receive_stock", {
    p_variant_id: input.variantId,
    p_quantity: input.quantity,
    p_unit_cost_pence: input.unitCostPence,
    p_supplier: input.supplier ?? null,
    p_reference: input.reference ?? null,
  });
  if (error) throw mapRpcError(error.message);
  const row = data as { stock_after?: unknown; avg_cost_pence?: unknown } | null;
  if (
    typeof row?.stock_after !== "number" ||
    typeof row?.avg_cost_pence !== "number"
  ) {
    throw new ReceiveStockError("error", "Stock update returned no result.");
  }
  return { stockAfter: row.stock_after, avgCostPence: row.avg_cost_pence };
}

export async function setOpeningCost(
  supabase: SupabaseClient,
  variantId: string,
  unitCostPence: number,
): Promise<void> {
  const { error } = await supabase.rpc("set_opening_cost", {
    p_variant_id: variantId,
    p_unit_cost_pence: unitCostPence,
  });
  if (error) throw mapRpcError(error.message);
}
