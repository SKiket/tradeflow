/**
 * Thin Shippo REST client (API version 2018-02-08).
 *
 * Parcel assumption: one 20×15×10 cm box (small padded mailer / shoe-box
 * scale). That size covers typical Jelillow SKUs (mug, soap, tote,
 * sneakers). Weight is the real sum of variant weight_grams × quantity;
 * we do not shop box sizes or split multi-parcel shipments.
 */

const SHIPPO_BASE = "https://api.goshippo.com";
const SHIPPO_API_VERSION = "2018-02-08";

export const DEFAULT_WEIGHT_GRAMS = 200;

export const DEFAULT_PARCEL_CM = {
  length: "20",
  width: "15",
  height: "10",
} as const;

export class ShippoClientError extends Error {
  readonly status: number;
  readonly payload: unknown;
  readonly parcelSize?: string;
  readonly weightGrams?: number;
  readonly shippoMessages?: string[];

  constructor(
    message: string,
    status = 400,
    payload?: unknown,
    context?: {
      parcelSize?: string;
      weightGrams?: number;
      shippoMessages?: string[];
    },
  ) {
    super(message);
    this.name = "ShippoClientError";
    this.status = status;
    this.payload = payload;
    this.parcelSize = context?.parcelSize;
    this.weightGrams = context?.weightGrams;
    this.shippoMessages = context?.shippoMessages;
  }
}

export interface ShippoAddress {
  name: string;
  street1: string;
  street2?: string;
  city: string;
  zip: string;
  country: string;
  state?: string;
  phone?: string;
  email?: string;
  validate?: boolean;
}

export interface ShippoAddressValidation {
  is_valid?: boolean;
  messages?: Array<{ text?: string }>;
}

export interface ShippoRate {
  object_id: string;
  amount: string;
  currency: string;
  provider: string;
  servicelevel?: { name?: string; token?: string } | null;
  estimated_days?: number | null;
  duration_terms?: string | null;
  shipment?: string;
  messages?: Array<{ text?: string; source?: string }>;
}

export interface ShippoShipment {
  object_id: string;
  status?: string;
  metadata?: string | null;
  parcels?: Array<{
    length?: string;
    width?: string;
    height?: string;
    weight?: string;
  }>;
  rates?: ShippoRate[];
  messages?: Array<{ text?: string; source?: string }>;
  address_to?: {
    is_complete?: boolean;
    validation_results?: ShippoAddressValidation;
  };
  address_from?: {
    is_complete?: boolean;
    validation_results?: ShippoAddressValidation;
  };
}

export interface ShippoTransaction {
  object_id: string;
  status?: string;
  tracking_number?: string | null;
  tracking_url_provider?: string | null;
  label_url?: string | null;
  rate?: string | ShippoRate;
  messages?: Array<{ text?: string }>;
  test?: boolean;
  qr_code_url?: string | null;
}

function apiKey(): string {
  const key = process.env.SHIPPO_API_KEY?.trim();
  if (!key) {
    throw new ShippoClientError("Shipping is not configured (missing SHIPPO_API_KEY).");
  }
  return key;
}

function messageFromPayload(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== "object") return fallback;
  const record = payload as Record<string, unknown>;
  if (typeof record.detail === "string" && record.detail.trim()) {
    return record.detail.trim();
  }
  const messages = record.messages;
  if (Array.isArray(messages)) {
    const texts = messages
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object" && "text" in entry) {
          const text = (entry as { text?: unknown }).text;
          return typeof text === "string" ? text : "";
        }
        return "";
      })
      .filter(Boolean);
    if (texts.length) return texts.join(" ");
  }
  return fallback;
}

async function shippoFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${SHIPPO_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `ShippoToken ${apiKey()}`,
      "Content-Type": "application/json",
      "Shippo-API-Version": SHIPPO_API_VERSION,
      ...(init?.headers ?? {}),
    },
  });
  const payload: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ShippoClientError(
      messageFromPayload(payload, `Shippo request failed (${response.status})`),
      response.status,
      payload,
    );
  }
  return payload as T;
}

export async function createShipment(params: {
  addressFrom: ShippoAddress;
  addressTo: ShippoAddress;
  weightGrams: number;
  dimensions?: { length: string; width: string; height: string };
  metadata?: string;
}): Promise<ShippoShipment> {
  const weight = Math.max(1, Math.round(params.weightGrams));
  const size = params.dimensions ?? DEFAULT_PARCEL_CM;
  return shippoFetch<ShippoShipment>("/shipments/", {
    method: "POST",
    body: JSON.stringify({
      address_from: params.addressFrom,
      address_to: params.addressTo,
      parcels: [
        {
          length: size.length,
          width: size.width,
          height: size.height,
          distance_unit: "cm",
          weight: String(weight),
          mass_unit: "g",
        },
      ],
      ...(params.metadata ? { metadata: params.metadata } : {}),
      async: false,
    }),
  });
}

export async function retrieveRate(rateObjectId: string): Promise<ShippoRate> {
  return shippoFetch<ShippoRate>(`/rates/${encodeURIComponent(rateObjectId)}`);
}

export async function retrieveShipment(shipmentId: string): Promise<ShippoShipment> {
  return shippoFetch<ShippoShipment>(
    `/shipments/${encodeURIComponent(shipmentId)}`,
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function purchaseLabel(
  rateObjectId: string,
  options?: { qrCodeRequested?: boolean },
): Promise<ShippoTransaction> {
  let transaction = await shippoFetch<ShippoTransaction>("/transactions/", {
    method: "POST",
    body: JSON.stringify({
      rate: rateObjectId,
      label_file_type: "PDF",
      async: false,
      ...(options?.qrCodeRequested ? { qr_code_requested: true } : {}),
    }),
  });

  for (
    let attempt = 0;
    attempt < 10 &&
    (transaction.status === "QUEUED" || transaction.status === "WAITING") &&
    !transaction.tracking_number;
    attempt += 1
  ) {
    await sleep(700);
    transaction = await retrieveTransaction(transaction.object_id);
  }

  return transaction;
}

export async function retrieveTransaction(
  transactionId: string,
): Promise<ShippoTransaction> {
  return shippoFetch<ShippoTransaction>(`/transactions/${transactionId}`);
}

export type ShippoTrackingLookup = {
  status: string;
  statusDate: string | null;
};

/**
 * Current carrier tracking status from Shippo Track API.
 * GET /tracks/{carrier}/{tracking_number}
 */
export async function getTrackingStatus(
  carrier: string,
  trackingNumber: string,
): Promise<ShippoTrackingLookup> {
  const carrierTok = carrier.trim();
  const number = trackingNumber.trim();
  if (!carrierTok || !number) {
    throw new ShippoClientError("carrier and trackingNumber are required");
  }
  const path = `/tracks/${encodeURIComponent(carrierTok)}/${encodeURIComponent(number)}`;
  const payload = await shippoFetch<{
    tracking_status?: {
      status?: string;
      status_date?: string;
    } | null;
  }>(path);

  const status = payload.tracking_status?.status;
  if (!status || typeof status !== "string" || !status.trim()) {
    throw new ShippoClientError(
      "Shippo tracking response missing tracking_status.status",
    );
  }
  const statusDateRaw = payload.tracking_status?.status_date;
  const statusDate =
    typeof statusDateRaw === "string" && statusDateRaw.trim()
      ? statusDateRaw.trim()
      : null;
  return { status: status.trim(), statusDate };
}
