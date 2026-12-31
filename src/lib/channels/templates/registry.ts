/**
 * Code-side WhatsApp utility template definitions.
 * Bodies use Meta numbered variables {{1}}, {{2}}, … — never first/last token,
 * never adjacent. Values must not contain newlines or tabs at send time.
 * Wording mirrors lib/i18n/messages.ts free-form copy where applicable.
 */

export type TemplateLanguage = "en" | "fr";

export type TemplateKey =
  | "order_dispatched"
  | "order_delivered"
  | "refund_processed"
  | "payment_reminder"
  | "order_auto_cancelled"
  | "return_approved"
  | "return_declined"
  | "order_confirmation_needed"
  | "order_delayed"
  | "seller_new_order"
  | "seller_refund_failed"
  | "seller_low_stock"
  | "seller_needs_attention"
  | "seller_labels_bought"
  | "seller_labels_attention"
  | "seller_pack_reminder"
  | "seller_pack_overdue"
  | "seller_delivery_issue"
  | "seller_dispute_opened"
  | "seller_dispute_closed"
  | "seller_dispute_reminder"
  | "seller_dispute_charge"
  | "seller_fraud_warning"
  | "seller_order_cancelled"
  | "seller_autocancel_warning"
  | "order_late_auto_cancelled"
  | "order_ready_for_collection"
  | "seller_new_order_alert"
  | "order_collection_reminder"
  | "seller_collection_overdue"
  | "order_ready_for_collection_link"
  | "order_collection_reminder_link"
  | "booking_confirmed"
  | "booking_reminder"
  | "booking_cancelled"
  | "seller_new_booking"
  | "seller_booking_cancelled"
  | "quote_sent"
  | "ticket_confirmed"
  | "ticket_transferred"
  | "event_cancelled";

export interface TemplateVariableDef {
  /** Logical name used by callers (mapped to {{n}} by position). */
  name: string;
  /** Sample for Twilio Content Template Builder / Meta review. */
  sample: string;
}

export interface TemplateDefinition {
  key: TemplateKey;
  category: "utility";
  variables: TemplateVariableDef[];
  bodies: Record<TemplateLanguage, string>;
}

export const TEMPLATE_REGISTRY: readonly TemplateDefinition[] = [
  {
    key: "order_dispatched",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "carrier", sample: "Royal Mail" },
      { name: "trackingNumber", sample: "AB123456789GB" },
      {
        name: "url",
        sample: "https://jelillow.com/t/TF-ABC123",
      },
    ],
    bodies: {
      en: "Your order {{1}} has been dispatched via {{2}}. Tracking number: {{3}}. You can follow it at {{4}}. It is on its way.",
      fr: "Votre commande {{1}} a été expédiée via {{2}}. Numéro de suivi : {{3}}. Vous pouvez la suivre sur {{4}}. Elle est en route.",
    },
  },
  {
    key: "order_delivered",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      {
        name: "url",
        sample: "https://jelillow.com/t/TF-ABC123",
      },
    ],
    bodies: {
      en: "Your order {{1}} has been delivered. Tracking details are available at {{2}}. Thank you for your order.",
      fr: "Votre commande {{1}} a été livrée. Le suivi est disponible sur {{2}}. Merci pour votre commande.",
    },
  },
  {
    key: "refund_processed",
    category: "utility",
    variables: [
      { name: "amount", sample: "£24.99" },
      { name: "orderRef", sample: "TF-ABC123" },
    ],
    bodies: {
      en: "A refund of {{1}} has been processed for order {{2}}. The refund should appear in your account within a few business days.",
      fr: "Un remboursement de {{1}} a été effectué pour la commande {{2}}. Il devrait apparaître sur votre compte dans quelques jours ouvrés.",
    },
  },
  {
    key: "payment_reminder",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "url", sample: "https://pay.stripe.com/example" },
    ],
    bodies: {
      en: "Reminder — payment for order {{1}} is still outstanding. Your secure payment link {{2}} is still valid.",
      fr: "Rappel — le paiement pour la commande {{1}} est encore en attente. Votre lien de paiement sécurisé {{2}} est toujours valable.",
    },
  },
  {
    key: "order_auto_cancelled",
    category: "utility",
    variables: [{ name: "orderRef", sample: "TF-ABC123" }],
    bodies: {
      en: "Your order {{1}} has been cancelled because payment was not received in time, and its payment link is no longer valid. Reply here if you would like to place a new order.",
      fr: "Votre commande {{1}} a été annulée car le paiement n'a pas été reçu à temps, et son lien de paiement n'est plus valable. Répondez ici si vous souhaitez passer une nouvelle commande.",
    },
  },
  {
    key: "return_approved",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      {
        name: "url",
        sample:
          "https://jelillow.com/t/TF-ABC123/return-slip",
      },
    ],
    bodies: {
      en: "Your return request for order {{1}} has been approved. You can find your return instructions at {{2}}. Reply here if you need help.",
      fr: "Votre demande de retour pour la commande {{1}} a été approuvée. Vous trouverez les instructions de retour sur {{2}}. Répondez ici si vous avez besoin d'aide.",
    },
  },
  {
    key: "return_declined",
    category: "utility",
    variables: [{ name: "orderRef", sample: "TF-ABC123" }],
    bodies: {
      en: "Your return request for order {{1}} could not be approved. Reply here and the seller will explain and help with next steps.",
      fr: "Votre demande de retour pour la commande {{1}} n'a pas pu être approuvée. Répondez ici et le vendeur vous expliquera la suite.",
    },
  },
  {
    key: "order_confirmation_needed",
    category: "utility",
    variables: [
      { name: "items", sample: "2× Blue Mug, 1× Red Hat" },
      { name: "total", sample: "£34.50" },
    ],
    bodies: {
      en: "Here is your draft order: {{1}}. Total: {{2}}. Reply YES to confirm and pay, or tell us what to change.",
      fr: "Voici le brouillon de votre commande : {{1}}. Total : {{2}}. Répondez OUI pour confirmer et payer, ou dites-nous ce qu'il faut modifier.",
    },
  },
  {
    key: "order_delayed",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "shopName", sample: "Example Shop" },
      { name: "window", sample: "Wed 23 – Thu 24 Dec" },
      {
        name: "url",
        sample: "https://jelillow.com/t/TF-ABC123",
      },
    ],
    bodies: {
      en: "Sorry, your order {{1}} from {{2}} has not been sent yet. It is now expected to arrive {{3}}. You can follow it at {{4}}. Thank you.",
      fr: "Désolé, votre commande {{1}} de {{2}} n'a pas encore été envoyée. Elle devrait maintenant arriver {{3}}. Vous pouvez la suivre sur {{4}}. Merci.",
    },
  },
  {
    key: "seller_new_order",
    category: "utility",
    variables: [
      { name: "ref", sample: "TF-ABC123" },
      { name: "buyer", sample: "+447700900123" },
      { name: "total", sample: "£34.50" },
    ],
    bodies: {
      en: "New order {{1}} from {{2}} for {{3}}. Open your Jelillow dashboard to review it.",
      fr: "Nouvelle commande {{1}} de {{2}} pour {{3}}. Ouvrez votre tableau de bord Jelillow pour la consulter.",
    },
  },
  {
    key: "seller_refund_failed",
    category: "utility",
    variables: [{ name: "ref", sample: "TF-ABC123" }],
    bodies: {
      en: "A refund for order {{1}} could not be completed. Please check the order in your Jelillow dashboard.",
      fr: "Un remboursement pour la commande {{1}} n'a pas pu être effectué. Veuillez vérifier la commande dans votre tableau de bord Jelillow.",
    },
  },
  {
    key: "seller_low_stock",
    category: "utility",
    variables: [
      { name: "product", sample: "Classic Blue Mug (Standard)" },
      { name: "count", sample: "2" },
    ],
    bodies: {
      en: "Stock is low for {{1}}: {{2}} left. Update your inventory in your Jelillow dashboard.",
      fr: "Le stock est bas pour {{1}} : il reste {{2}}. Mettez à jour votre inventaire dans votre tableau de bord Jelillow.",
    },
  },
  {
    key: "seller_needs_attention",
    category: "utility",
    variables: [
      { name: "buyer", sample: "+447700900123" },
      { name: "ref", sample: "TF-ABC123" },
    ],
    bodies: {
      en: "A buyer ({{1}}) needs your attention on order {{2}}. Open your Jelillow inbox to reply.",
      fr: "Un acheteur ({{1}}) a besoin de votre attention concernant la commande {{2}}. Ouvrez votre boîte de réception Jelillow pour répondre.",
    },
  },
  {
    key: "seller_labels_bought",
    category: "utility",
    variables: [
      { name: "orderCount", sample: "2" },
      { name: "parcelCount", sample: "3" },
      {
        name: "url",
        sample: "https://jelillow.com/dashboard/orders?status=to_pack",
      },
    ],
    bodies: {
      en: "Shipping labels were bought for {{1}} orders covering {{2}} parcels. Print them from your Jelillow dashboard at {{3}}. Thank you.",
      fr: "Les étiquettes d'expédition ont été achetées pour {{1}} commandes couvrant {{2}} colis. Imprimez-les depuis votre tableau de bord Jelillow sur {{3}}. Merci.",
    },
  },
  {
    key: "seller_labels_attention",
    category: "utility",
    variables: [
      { name: "orderCount", sample: "1" },
      {
        name: "url",
        sample: "https://jelillow.com/dashboard/orders?status=to_pack",
      },
    ],
    bodies: {
      en: "Automatic label buying needs your attention on {{1}} orders. Open your Jelillow dashboard at {{2}} to review them.",
      fr: "L'achat automatique d'étiquettes demande votre attention pour {{1}} commandes. Ouvrez votre tableau de bord Jelillow sur {{2}} pour les vérifier.",
    },
  },
  {
    key: "seller_pack_reminder",
    category: "utility",
    variables: [
      { name: "orderCount", sample: "3" },
      { name: "cutoff", sample: "15:00" },
      {
        name: "url",
        sample: "https://jelillow.com/dashboard/orders?status=to_pack",
      },
    ],
    bodies: {
      en: "Please pack {{1}} orders before your {{2}} cut-off. The To pack list is at {{3}}. Thank you.",
      fr: "Veuillez emballer {{1}} commandes avant votre heure limite de {{2}}. La liste À emballer est sur {{3}}. Merci.",
    },
  },
  {
    key: "seller_pack_overdue",
    category: "utility",
    variables: [
      { name: "orderCount", sample: "2" },
      { name: "cutoff", sample: "15:00" },
      {
        name: "url",
        sample: "https://jelillow.com/dashboard/orders?status=to_pack",
      },
    ],
    bodies: {
      en: "Please pack {{1}} late orders today before the {{2}} cut-off. Open your dashboard at {{3}} to pack them.",
      fr: "Veuillez emballer {{1}} commandes en retard aujourd'hui avant l'heure limite de {{2}}. Ouvrez votre tableau de bord sur {{3}} pour les emballer.",
    },
  },
  {
    key: "seller_delivery_issue",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      {
        name: "issue",
        sample: "returned to sender",
      },
    ],
    bodies: {
      en: "There is a delivery problem with order {{1}}: the carrier reports {{2}}. Open your Jelillow dashboard for details.",
      fr: "Il y a un problème de livraison pour la commande {{1}} : le transporteur signale {{2}}. Ouvrez votre tableau de bord Jelillow pour plus de détails.",
    },
  },
  {
    key: "seller_dispute_opened",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "deadlineDate", sample: "30 Nov 2026" },
    ],
    bodies: {
      en: "A customer has disputed the payment for order {{1}}. The response deadline is {{2}}. Open your Jelillow dashboard to review and add details.",
      fr: "Un client a contesté le paiement de la commande {{1}}. La date limite de réponse est le {{2}}. Ouvrez votre tableau de bord Jelillow pour vérifier et ajouter des détails.",
    },
  },
  {
    key: "seller_dispute_closed",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "outcome", sample: "won" },
    ],
    bodies: {
      en: "The payment dispute for order {{1}} has closed: you {{2}}. Open your Jelillow dashboard for details.",
      fr: "Le litige de paiement pour la commande {{1}} est clos : {{2}}. Ouvrez votre tableau de bord Jelillow pour plus de détails.",
    },
  },
  {
    key: "seller_dispute_reminder",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "deadlineDate", sample: "30 Nov 2026" },
    ],
    bodies: {
      en: "Reminder: your response to the payment dispute for order {{1}} is due by {{2}}. Contesting adds a £20 counter fee. Open your Jelillow dashboard to confirm your evidence.",
      fr: "Rappel : votre réponse au litige de paiement pour la commande {{1}} est due pour le {{2}}. Contester ajoute des frais de contre-argument de 20 £. Ouvrez votre tableau de bord Jelillow pour confirmer vos preuves.",
    },
  },
  {
    key: "seller_dispute_charge",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "amount", sample: "£45.00" },
      { name: "method", sample: "transfer, card" },
      { name: "owed", sample: "£0.00" },
    ],
    bodies: {
      en: "For the lost payment dispute on order {{1}}, we recovered {{2}} via {{3}} covering dispute fees and any unrecovered chargeback. Remaining owed: {{4}}. Open your Jelillow dashboard for details.",
      fr: "Pour le litige de paiement perdu sur la commande {{1}}, nous avons récupéré {{2}} via {{3}} pour les frais de litige et tout rétrofacturation non récupérée. Reste dû : {{4}}. Ouvrez votre tableau de bord Jelillow pour plus de détails.",
    },
  },
  {
    key: "seller_fraud_warning",
    category: "utility",
    variables: [{ name: "orderRef", sample: "TF-ABC123" }],
    bodies: {
      en: "A card network early fraud warning was raised for order {{1}}. Refunding now usually avoids a dispute fee. Open the order in your Jelillow dashboard to decide.",
      fr: "Une alerte fraude précoce du réseau de cartes a été émise pour la commande {{1}}. Un remboursement maintenant évite souvent des frais de litige. Ouvrez la commande dans votre tableau de bord Jelillow pour décider.",
    },
  },
  {
    key: "seller_order_cancelled",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "amount", sample: "£19.49" },
      {
        name: "url",
        sample: "https://jelillow.com/dashboard/orders",
      },
    ],
    bodies: {
      en: "The buyer cancelled late order {{1}} for a full refund of {{2}}. Open {{3}} for details. Thank you.",
      fr: "L'acheteur a annulé la commande en retard {{1}} avec un remboursement intégral de {{2}}. Ouvrez {{3}} pour les détails. Merci.",
    },
  },
  {
    key: "seller_autocancel_warning",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "packByDate", sample: "Tue 21 Jul" },
    ],
    bodies: {
      en: "Order {{1}} has not been packed. If it is not packed by {{2}} it will be cancelled and refunded in full.",
      fr: "La commande {{1}} n'a pas été emballée. Si elle n'est pas emballée d'ici {{2}} elle sera annulée et remboursée intégralement.",
    },
  },
  {
    key: "order_late_auto_cancelled",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "amount", sample: "£19.49" },
    ],
    bodies: {
      en: "Sorry, order {{1}} was not sent by the seller in time, so we have cancelled it. Your full refund of {{2}} is on its way and can take 5 to 10 working days.",
      fr: "Désolé, la commande {{1}} n'a pas été envoyée à temps par le vendeur, nous l'avons donc annulée. Votre remboursement intégral de {{2}} est en route et peut prendre 5 à 10 jours ouvrés.",
    },
  },
  {
    key: "order_ready_for_collection",
    category: "utility",
    variables: [{ name: "orderRef", sample: "TF-ABC123" }],
    bodies: {
      en: "Good news, your order {{1}} is ready to collect. Reply here to arrange a time.",
      fr: "Bonne nouvelle, votre commande {{1}} est prête à retirer. Répondez ici pour convenir d'un horaire.",
    },
  },
  {
    key: "seller_new_order_alert",
    category: "utility",
    variables: [
      { name: "ref", sample: "TF-ABC123" },
      { name: "kind", sample: "collection" },
      { name: "total", sample: "£34.50" },
      { name: "url", sample: "https://jelillow.com/dashboard/orders/abc123" },
    ],
    bodies: {
      en: "New paid {{2}} order {{1}} for {{3}}. Open it in your Jelillow dashboard to review and prepare it: {{4}} Thank you.",
      fr: "Nouvelle commande payée ({{2}}) {{1}} pour {{3}}. Ouvrez-la dans votre tableau de bord Jelillow pour la consulter et la préparer : {{4}} Merci.",
    },
  },
  {
    key: "order_collection_reminder",
    category: "utility",
    variables: [
      { name: "ref", sample: "TF-ABC123" },
      { name: "date", sample: "Saturday 3 January" },
    ],
    bodies: {
      en: "Reminder: your order {{1}} is ready to collect until {{2}}. Reply here to arrange a time. Thank you.",
      fr: "Rappel : votre commande {{1}} est prête à retirer jusqu'au {{2}}. Répondez ici pour convenir d'un horaire. Merci.",
    },
  },
  {
    key: "seller_collection_overdue",
    category: "utility",
    variables: [
      { name: "ref", sample: "TF-ABC123" },
      { name: "date", sample: "Saturday 3 January" },
      {
        name: "url",
        sample: "https://jelillow.com/dashboard/orders/abc123",
      },
    ],
    bodies: {
      en: "Order {{1}} was not collected by {{2}}. Open it in your Jelillow dashboard to extend, cancel or refund: {{3}} Thank you.",
      fr: "La commande {{1}} n'a pas été retirée avant le {{2}}. Ouvrez-la dans votre tableau de bord Jelillow pour prolonger, annuler ou rembourser : {{3}} Merci.",
    },
  },
  {
    key: "order_ready_for_collection_link",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      {
        name: "url",
        sample:
          "https://jelillow.com/t/TF-ABC123?k=0123456789abcdef0123456789abcdef",
      },
    ],
    bodies: {
      en: "Good news, your order {{1}} is ready to collect. Address, hours and collect-by date: {{2}} Reply here to arrange a time.",
      fr: "Bonne nouvelle, votre commande {{1}} est prête à retirer. Adresse, horaires et date limite : {{2}} Répondez ici pour convenir d'un horaire.",
    },
  },
  {
    key: "order_collection_reminder_link",
    category: "utility",
    variables: [
      { name: "orderRef", sample: "TF-ABC123" },
      { name: "date", sample: "Saturday 3 January" },
      {
        name: "url",
        sample:
          "https://jelillow.com/t/TF-ABC123?k=0123456789abcdef0123456789abcdef",
      },
    ],
    bodies: {
      en: "Reminder: your order {{1}} is ready to collect until {{2}}. Details: {{3}} Reply here to arrange a time. Thank you.",
      fr: "Rappel : votre commande {{1}} est prête à retirer jusqu'au {{2}}. Détails : {{3}} Répondez ici pour convenir d'un horaire. Merci.",
    },
  },
  {
    key: "booking_confirmed",
    category: "utility",
    variables: [
      { name: "service", sample: "Cut and finish" },
      { name: "dateTime", sample: "Thu 8 Jan, 10:00" },
      { name: "shopName", sample: "Ada's Salon" },
      {
        name: "manageLink",
        sample:
          "https://jelillow.com/s/adas-salon/book/manage?ref=BK-ABCDEF12&t=0123456789abcdef",
      },
    ],
    bodies: {
      en: "Your {{1}} booking on {{2}} at {{3}} is confirmed. To view or cancel it, use this link: {{4}} Thank you.",
      fr: "Votre réservation {{1}} le {{2}} chez {{3}} est confirmée. Pour la consulter ou l'annuler, utilisez ce lien : {{4}} Merci.",
    },
  },
  {
    key: "booking_reminder",
    category: "utility",
    variables: [
      { name: "service", sample: "Cut and finish" },
      { name: "dateTime", sample: "Thu 8 Jan, 10:00" },
      { name: "shopName", sample: "Ada's Salon" },
      {
        name: "manageLink",
        sample:
          "https://jelillow.com/s/adas-salon/book/manage?ref=BK-ABCDEF12&t=0123456789abcdef",
      },
    ],
    bodies: {
      en: "Reminder: {{1}} on {{2}} at {{3}}. To view or cancel the booking, use this link: {{4}} See you soon.",
      fr: "Rappel : {{1}} le {{2}} chez {{3}}. Pour consulter ou annuler la réservation, utilisez ce lien : {{4}} À bientôt.",
    },
  },
  {
    key: "booking_cancelled",
    category: "utility",
    variables: [
      { name: "service", sample: "Cut and finish" },
      { name: "dateTime", sample: "Thu 8 Jan, 10:00" },
      { name: "refundLine", sample: "Refund: £12.00" },
    ],
    bodies: {
      en: "Hello, your {{1}} booking on {{2}} has been cancelled. {{3}}. If you have any questions, please reply to this message and the shop will get back to you. Thank you.",
      fr: "Bonjour, votre réservation {{1}} le {{2}} a été annulée. {{3}}. Pour toute question, répondez à ce message et le commerce reviendra vers vous. Merci.",
    },
  },
  {
    key: "seller_new_booking",
    category: "utility",
    variables: [
      { name: "service", sample: "Cut and finish" },
      { name: "dateTime", sample: "Thu 8 Jan, 10:00" },
      { name: "buyerName", sample: "Sam Taylor" },
      { name: "paidLine", sample: "Paid £12.00" },
    ],
    bodies: {
      en: "Good news, you have a new booking. Service: {{1}}. When: {{2}}. Customer: {{3}}. Payment: {{4}}. You can see the full details in your Jelillow diary.",
      fr: "Bonne nouvelle, vous avez une nouvelle réservation. Service : {{1}}. Date : {{2}}. Client : {{3}}. Paiement : {{4}}. Retrouvez tous les détails dans votre agenda Jelillow.",
    },
  },
  {
    key: "seller_booking_cancelled",
    category: "utility",
    variables: [
      { name: "service", sample: "Cut and finish" },
      { name: "dateTime", sample: "Thu 8 Jan, 10:00" },
      { name: "buyerName", sample: "Sam Taylor" },
      { name: "refundLine", sample: "Refund: £12.00" },
    ],
    bodies: {
      en: "A booking has been cancelled by the customer. Service: {{1}}. When: {{2}}. Customer: {{3}}. Outcome: {{4}}. The time is free again in your Jelillow diary.",
      fr: "Une réservation a été annulée par le client. Service : {{1}}. Date : {{2}}. Client : {{3}}. Résultat : {{4}}. Le créneau est de nouveau libre dans votre agenda Jelillow.",
    },
  },
  {
    key: "quote_sent",
    category: "utility",
    variables: [
      { name: "shopName", sample: "Ada's Salon" },
      { name: "title", sample: "Kitchen tap replacement" },
      { name: "total", sample: "£120.00" },
      {
        name: "link",
        sample:
          "https://jelillow.com/s/adas-salon/quote?ref=QT-ABCDEF12&t=0123456789abcdef",
      },
    ],
    bodies: {
      en: "Hello, {{1}} has sent you a quote for {{2}}. The total is {{3}}. You can view the details, accept the quote and choose a time using this link: {{4}} Thank you.",
      fr: "Bonjour, {{1}} vous a envoyé un devis pour {{2}}. Le total est de {{3}}. Vous pouvez consulter les détails, accepter le devis et choisir un horaire avec ce lien : {{4}} Merci.",
    },
  },
  {
    key: "ticket_confirmed",
    category: "utility",
    variables: [
      { name: "eventTitle", sample: "Summer fete" },
      { name: "whenText", sample: "Sat 12 Feb 2027, 7:30 pm" },
      { name: "venueText", sample: "Village hall" },
      {
        name: "link",
        sample:
          "https://jelillow.com/s/adas-salon/tickets/order?ref=TO-ABCDEF12&t=0123456789abcdef",
      },
    ],
    bodies: {
      en: "Hello, your tickets for {{1}} are confirmed. The event is on {{2}} at {{3}}. You can view your tickets, transfer them to someone else, or request a refund before the cutoff using this link: {{4}} Thank you.",
      fr: "Bonjour, vos billets pour {{1}} sont confirmés. L'événement a lieu le {{2}} à l'adresse suivante : {{3}}. Vous pouvez consulter vos billets, les transférer à quelqu'un d'autre ou demander un remboursement avant la date limite avec ce lien : {{4}} Merci.",
    },
  },
  {
    key: "ticket_transferred",
    category: "utility",
    variables: [
      { name: "fromName", sample: "Sam Taylor" },
      { name: "eventTitle", sample: "Summer fete" },
      { name: "whenText", sample: "Sat 12 Feb 2027, 7:30 pm" },
      {
        name: "link",
        sample:
          "https://jelillow.com/s/adas-salon/tickets/TK-ABCDEF12?t=0123456789abcdef",
      },
    ],
    bodies: {
      en: "Hello, {{1}} has transferred a ticket for {{2}} to you. The event is on {{3}}. You can view your ticket and entry code using this link: {{4}} See you there.",
      fr: "Bonjour, {{1}} vous a transféré un billet pour {{2}}. L'événement a lieu le {{3}}. Vous pouvez consulter votre billet et votre code d'entrée avec ce lien : {{4}} À bientôt.",
    },
  },
  {
    key: "event_cancelled",
    category: "utility",
    variables: [
      { name: "shopName", sample: "Ada's Salon" },
      { name: "eventTitle", sample: "Summer fete" },
      { name: "whenText", sample: "Sat 12 Feb 2027, 7:30 pm" },
      { name: "refundText", sample: "your tickets are being refunded in full." },
    ],
    bodies: {
      en: "Hello, {{1}} has had to cancel {{2}}, which was planned for {{3}}. Refund information: {{4}} We are sorry for the inconvenience.",
      fr: "Bonjour, {{1}} a dû annuler {{2}}, qui était prévu le {{3}}. Informations sur le remboursement : {{4}} Nous nous excusons pour la gêne occasionnée.",
    },
  },
] as const;

/** Keys removed from the registry; draft DB rows may be deleted by the seed. */
export const OBSOLETE_TEMPLATE_KEYS = [
  "return_update",
  "seller_new_order_link",
] as const;

export function getTemplateDefinition(
  key: string,
): TemplateDefinition | undefined {
  return TEMPLATE_REGISTRY.find((t) => t.key === key);
}

/** Map named caller variables → Twilio ContentVariables {"1":"...","2":"..."}. */
export function toContentVariables(
  key: TemplateKey,
  named: Record<string, string>,
): Record<string, string> {
  const def = getTemplateDefinition(key);
  if (!def) return {};
  const out: Record<string, string> = {};
  def.variables.forEach((v, i) => {
    const raw = named[v.name] ?? "";
    out[String(i + 1)] = sanitiseTemplateValue(raw);
  });
  return out;
}

/** Meta forbids newlines/tabs inside variable values. */
export function sanitiseTemplateValue(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim();
}
