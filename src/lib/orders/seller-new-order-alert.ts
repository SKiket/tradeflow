import type { SupabaseClient } from "@supabase/supabase-js";

import type { WhatsAppTemplateParam } from "@/lib/channels/send/twilio-whatsapp";
import { lookupApprovedTemplate } from "@/lib/channels/templates/lookup";
import { resolveLang, t } from "@/lib/i18n";
import { publicAppOrigin } from "@/lib/storefront/url";

type SellerAlertOrder = {
  orderId: string;
  orderRef: string;
  /** Goods + delivery, formatted. Used by the approved templates. */
  total: string;
  goodsPence: number;
  deliveryPence: number;
  deliveryMethod: string | null;
  lang: string | null;
};

function formatPence(pence: number): string {
  return `£${(Math.max(0, pence) / 100).toFixed(2)}`;
}

function sellerTotalLines(order: SellerAlertOrder): string[] {
  if (isCollect(order.deliveryMethod)) {
    return [t("seller.new_order_total_paid", order.lang, { total: order.total })];
  }
  const deliveryLine =
    order.deliveryPence === 0
      ? t("seller.new_order_free_delivery", order.lang)
      : t("seller.new_order_delivery_paid", order.lang, {
          amount: formatPence(order.deliveryPence),
        });
  return [
    t("seller.new_order_items", order.lang, {
      amount: formatPence(order.goodsPence),
    }),
    deliveryLine,
    t("seller.new_order_total_paid", order.lang, { total: order.total }),
  ];
}

export function sellerOrderUrl(orderId: string): string {
  return `${publicAppOrigin()}/dashboard/orders/${encodeURIComponent(orderId)}`;
}

function isCollect(deliveryMethod: string | null): boolean {
  return deliveryMethod?.trim() === "collect";
}

export function sellerNewOrderText(
  order: SellerAlertOrder,
  lines: string[],
): string {
  const kindKey = isCollect(order.deliveryMethod)
    ? "seller.new_order_collection"
    : "seller.new_order_delivery";
  return [
    `New paid order ${order.orderRef}!`,
    t(kindKey, order.lang),
    ...lines,
    "",
    ...sellerTotalLines(order),
    t("seller.new_order_open", order.lang, {
      url: sellerOrderUrl(order.orderId),
    }),
  ].join("\n");
}

/** Uses seller_new_order_alert only when approved in the seller's language. */
export async function sellerNewOrderTemplate(
  supabase: SupabaseClient,
  businessId: string,
  order: SellerAlertOrder,
  buyer: string,
): Promise<WhatsAppTemplateParam> {
  const fallback = {
    key: "seller_new_order",
    variables: { ref: order.orderRef, buyer, total: order.total },
  };
  const lang = resolveLang(order.lang);
  try {
    const approved = await lookupApprovedTemplate({
      supabase,
      key: "seller_new_order_alert",
      language: lang,
      businessId,
    });
    if (!approved?.twilio_content_sid || approved.language !== lang) {
      return fallback;
    }
  } catch {
    return fallback;
  }
  const kindKey = isCollect(order.deliveryMethod)
    ? "seller.new_order_kind_collection"
    : "seller.new_order_kind_delivery";
  return {
    key: "seller_new_order_alert",
    variables: {
      ref: order.orderRef,
      kind: t(kindKey, lang),
      total: order.total,
      url: sellerOrderUrl(order.orderId),
    },
  };
}
