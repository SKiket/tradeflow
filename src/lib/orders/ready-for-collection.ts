import type { DeliveryMethod } from "@/lib/orders/delivery-options";
import { ORDER_STATUS } from "@/lib/orders/status";

const COLLECT_METHOD: DeliveryMethod = "collect";

/** Dashboard: show Ready for collection only for PAID collect orders not yet notified. */
export function canShowReadyForCollectionButton(params: {
  status: string;
  deliveryMethod: string | null | undefined;
  readyForCollectionAt: string | null | undefined;
  columnAvailable: boolean;
}): boolean {
  return (
    params.columnAvailable &&
    params.status === ORDER_STATUS.PAID &&
    params.deliveryMethod === COLLECT_METHOD &&
    !params.readyForCollectionAt
  );
}
