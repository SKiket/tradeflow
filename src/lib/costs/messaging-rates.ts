/**
 * WhatsApp messaging cost rates in GBP.
 * Leave a rate null until it is copied from the live price lists.
 * Do not invent or guess a missing rate.
 */
export type MessagingRates = {
  twilioFeePerMessageGbp: number | null;
  metaUtilityTemplateRateGbp: number | null;
  metaServiceRateGbp: number | null;
  metaFreeServiceMessagesPerNumberPerMonth: number;
  numberRentalPerMonthGbp: number | null;
};

export const MESSAGING_RATES: MessagingRates = {
  // fill from Meta's GBP rate card and Twilio UK pricing
  twilioFeePerMessageGbp: null,
  // fill from Meta's GBP rate card and Twilio UK pricing
  metaUtilityTemplateRateGbp: null,
  // fill from Meta's GBP rate card and Twilio UK pricing
  metaServiceRateGbp: null,
  // Meta: each business phone number gets 1,000 free service messages a month,
  // no rollover; charged from the 1,001st, from 1 Oct 2026.
  metaFreeServiceMessagesPerNumberPerMonth: 1000,
  // Twilio UK mobile number monthly rental.
  numberRentalPerMonthGbp: 1.8895,
};
