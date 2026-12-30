import type { BookingStatus } from "@/lib/bookings/types";

const OPEN: BookingStatus[] = ["pending_payment", "confirmed"];
const FINAL: BookingStatus[] = ["completed", "cancelled", "no_show", "expired"];

export function isOpenBookingStatus(status: string): boolean {
  return OPEN.includes(status as BookingStatus);
}

export function isFinalBookingStatus(status: string): boolean {
  return FINAL.includes(status as BookingStatus);
}

export function canTransitionBooking(
  from: string,
  to: string,
): boolean {
  if (!isOpenBookingStatus(from)) return false;
  return to === "completed" || to === "no_show" || to === "cancelled";
}

export function bookingStatusLabel(
  status: string,
  lang: "en" | "fr" = "en",
): string {
  const en: Record<string, string> = {
    pending_payment: "Awaiting payment",
    confirmed: "Confirmed",
    completed: "Completed",
    cancelled: "Cancelled",
    no_show: "No-show",
    expired: "Expired",
  };
  const fr: Record<string, string> = {
    pending_payment: "En attente de paiement",
    confirmed: "Confirmé",
    completed: "Terminé",
    cancelled: "Annulé",
    no_show: "Absent",
    expired: "Expiré",
  };
  return (lang === "fr" ? fr : en)[status] ?? status;
}

export function bookingStatusTone(status: string): string {
  if (status === "pending_payment") {
    return "border border-tradeflow-status-warning-border bg-tradeflow-status-warning text-tradeflow-status-warning-text";
  }
  if (status === "confirmed") {
    return "border border-tradeflow-status-info-border bg-tradeflow-status-info text-tradeflow-status-info-text";
  }
  if (status === "completed") {
    return "border border-tradeflow-status-success-border bg-tradeflow-status-success text-tradeflow-status-success-text";
  }
  if (status === "no_show") {
    return "border border-tradeflow-status-attention-border bg-tradeflow-status-attention text-tradeflow-status-attention-text";
  }
  return "border border-tradeflow-status-neutral-border bg-tradeflow-status-neutral text-tradeflow-status-neutral-text";
}
