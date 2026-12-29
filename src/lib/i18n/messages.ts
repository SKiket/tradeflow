import type { MessageId, SupportedLang } from "@/lib/i18n/types";

/**
 * Fixed buyer-facing WhatsApp copy. Variables ({name}) are inserted unchanged.
 * Product names, prices (£), order refs, URLs, carriers, and tracking numbers
 * must never be translated by callers — pass them in as vars.
 */
export const MESSAGES: Record<MessageId, Record<SupportedLang, string>> = {
  "draft.confirmation": {
    en: "Here's your draft order:\n{items}\n\nTotal: {total}\n\nReply YES to confirm and pay, or tell us what to change.",
    fr: "Voici le brouillon de votre commande :\n{items}\n\nTotal : {total}\n\nRépondez OUI pour confirmer et payer, ou dites-nous ce qu'il faut modifier.",
  },
  "draft.stale_recap": {
    en: "Welcome back.\nYour draft from {day}:\n{old_items}\nGoods: {goods}\nNew request:\n{new_items}\nReply ADD to add it to that order, or NEW to start a new order with just these items. CANCEL drops the old order.",
    fr: "Bon retour.\nVotre brouillon de {day} :\n{old_items}\nMarchandises : {goods}\nNouvelle demande :\n{new_items}\nRépondez AJOUTER pour l'ajouter à cette commande, ou NOUVELLE pour une nouvelle commande avec seulement ces articles. ANNULER abandonne l'ancienne commande.",
  },
  "draft.stale_choice_add": {
    en: "ADD",
    fr: "AJOUTER",
  },
  "draft.stale_choice_new": {
    en: "NEW",
    fr: "NOUVELLE",
  },
  "draft.welcome_back_line": {
    en: "Welcome back, here's your order from {day}.",
    fr: "Bon retour, voici votre commande de {day}.",
  },
  "draft.last_time_line": {
    en: "By the way, on {day} you were also looking at:\n{items}\nJust tell us if you'd like any of them too.",
    fr: "Au fait, {day}, vous regardiez aussi :\n{items}\nDites-nous si vous en voulez aussi.",
  },
  "draft.nudge": {
    en: "Hi, just checking in. Your order is still saved:\n{items}\nGoods: {goods}\nReply when you're ready to carry on, or CANCEL to drop it.",
    fr: "Bonjour, petit suivi. Votre commande est toujours enregistrée :\n{items}\nMarchandises : {goods}\nRépondez quand vous voulez continuer, ou ANNULER pour l'abandonner.",
  },
  "draft.confirmation_with_breakdown": {
    en: "Here's your draft order:\n{items}\n\nGoods: {goods}\n{delivery_line}\nTotal to pay: {total}\n\nReply YES to confirm and pay, or tell us what to change.",
    fr: "Voici le brouillon de votre commande :\n{items}\n\nMarchandises : {goods}\n{delivery_line}\nTotal à payer : {total}\n\nRépondez OUI pour confirmer et payer, ou dites-nous ce qu'il faut modifier.",
  },
  "draft.delivery_line_paid": {
    en: "Delivery {amount}",
    fr: "Livraison {amount}",
  },
  "draft.delivery_line_paid_parcels": {
    en: "Delivery ({count} parcels) {amount}",
    fr: "Livraison ({count} colis) {amount}",
  },
  "draft.delivery_line_paid_estimate": {
    en: "Delivery {amount} — estimated {window}",
    fr: "Livraison {amount} — estimée {window}",
  },
  "draft.delivery_line_paid_parcels_estimate": {
    en: "Delivery ({count} parcels) {amount} — estimated {window}",
    fr: "Livraison ({count} colis) {amount} — estimée {window}",
  },
  "draft.delivery_line_free": {
    en: "Free delivery",
    fr: "Livraison gratuite",
  },
  "draft.delivery_line_free_estimate": {
    en: "Free delivery — estimated {window}",
    fr: "Livraison gratuite — estimée {window}",
  },
  "draft.delivery_line_collect": {
    en: "Collection in person — free",
    fr: "Retrait en personne — gratuit",
  },
  "draft.delivery_question": {
    en: "How would you like to receive it? Reply 1 for collection (free) or 2 for delivery ({amount}).",
    fr: "Comment souhaitez-vous la recevoir ? Répondez 1 pour un retrait (gratuit) ou 2 pour une livraison ({amount}).",
  },
  "draft.delivery_threshold_gap": {
    en: "Add {amount} more for free delivery.",
    fr: "Ajoutez encore {amount} pour bénéficier de la livraison gratuite.",
  },
  "draft.delivery_choice_pending": {
    en: "Here's your draft order:\n{items}\n\nGoods: {goods}\nCollection in person — free\n{delivery_line}\n\nHow would you like to receive it? Reply 1 for collection (free) or 2 for delivery ({amount}).{threshold_gap}",
    fr: "Voici le brouillon de votre commande :\n{items}\n\nMarchandises : {goods}\nRetrait en personne — gratuit\n{delivery_line}\n\nComment souhaitez-vous la recevoir ? Répondez 1 pour un retrait (gratuit) ou 2 pour une livraison ({amount}).{threshold_gap}",
  },
  "draft.delivery_choice_pending_nextday": {
    en: "Here's your draft order:\n{items}\n\nGoods: {goods}\n{options}\n\nReply with the number of your choice.{threshold_gap}",
    fr: "Voici le brouillon de votre commande :\n{items}\n\nMarchandises : {goods}\n{options}\n\nRépondez avec le numéro de votre choix.{threshold_gap}",
  },
  "draft.delivery_choice_ask_again": {
    en: "Please choose how you would like to receive your order. Reply 1 for collection (free) or 2 for delivery ({amount}).",
    fr: "Veuillez choisir comment vous souhaitez recevoir votre commande. Répondez 1 pour un retrait (gratuit) ou 2 pour une livraison ({amount}).",
  },
  "draft.delivery_choice_ask_again_nextday": {
    en: "Please choose how you would like to receive your order.\n{options}",
    fr: "Veuillez choisir comment vous souhaitez recevoir votre commande.\n{options}",
  },
  "draft.choice_collect": {
    en: "{n} Collect — free",
    fr: "{n} Retrait — gratuit",
  },
  "draft.choice_standard": {
    en: "{n} Standard delivery {amount} — est. {window}",
    fr: "{n} Livraison standard {amount} — est. {window}",
  },
  "draft.choice_standard_no_estimate": {
    en: "{n} Standard delivery {amount}",
    fr: "{n} Livraison standard {amount}",
  },
  "draft.choice_standard_free": {
    en: "{n} Standard delivery free — est. {window}",
    fr: "{n} Livraison standard gratuite — est. {window}",
  },
  "draft.choice_standard_free_no_estimate": {
    en: "{n} Standard delivery free",
    fr: "{n} Livraison standard gratuite",
  },
  "draft.choice_next_day": {
    en: "{n} Next working day {amount} — est. {window}",
    fr: "{n} Jour ouvré suivant {amount} — est. {window}",
  },
  "draft.choice_next_day_no_estimate": {
    en: "{n} Next working day {amount}",
    fr: "{n} Jour ouvré suivant {amount}",
  },
  "draft.delivery_line_next_day": {
    en: "Next working day {amount}",
    fr: "Jour ouvré suivant {amount}",
  },
  "draft.delivery_line_next_day_estimate": {
    en: "Next working day {amount} — estimated {window}",
    fr: "Jour ouvré suivant {amount} — estimée {window}",
  },
  "draft.delivery_choice_ack": {
    en: "Got it — {choice}.\n\nTotal to pay: {total}\n\nReply YES to confirm and pay, or tell us what to change.",
    fr: "Compris — {choice}.\n\nTotal à payer : {total}\n\nRépondez OUI pour confirmer et payer, ou dites-nous ce qu'il faut modifier.",
  },
  "draft.delivery_choice_escalate_buyer": {
    en: "Thanks — we'll ask the seller to get back to you about how you'd like to receive your order.",
    fr: "Merci — nous allons demander au vendeur de vous contacter pour savoir comment vous souhaitez recevoir votre commande.",
  },
  "draft.delivery_choice_escalate_seller": {
    en: "A buyer couldn't choose collection or delivery for draft order {orderRef}.\n\nBuyer WhatsApp: {phone}\nLast reply: \"{reply}\"\n\nPlease message them directly.",
    fr: "Un acheteur n'a pas pu choisir entre retrait et livraison pour le brouillon {orderRef}.\n\nWhatsApp de l'acheteur : {phone}\nDernière réponse : « {reply} »\n\nVeuillez lui écrire directement.",
  },
  "draft.clarification_unsure": {
    en: "Sorry — I wasn't sure which items you wanted. Could you tell me the product name and size/colour again?",
    fr: "Désolé — je n'étais pas sûr des articles souhaités. Pouvez-vous me redonner le nom du produit et la taille/couleur ?",
  },
  "draft.clarification_need_detail": {
    en: "I need a bit more detail before I can prepare that order — which product and size/colour did you want?",
    fr: "J'ai besoin d'un peu plus de détails avant de préparer cette commande — quel produit et quelle taille/couleur souhaitez-vous ?",
  },
  "draft.clarification_low_confidence": {
    en: "I wasn't confident enough to prepare that order. Could you rephrase the items you want?",
    fr: "Je n'étais pas assez sûr pour préparer cette commande. Pouvez-vous reformuler les articles souhaités ?",
  },
  "draft.clarification_unmatched": {
    en: 'I couldn\'t match "{query}" to anything in our catalogue. Which product did you mean?',
    fr: "Je n'ai pas pu associer « {query} » à un article de notre catalogue. De quel produit s'agit-il ?",
  },
  "draft.clarification_confirm_product": {
    en: 'I wasn\'t sure about "{query}". Could you confirm the exact product name?',
    fr: "Je n'étais pas sûr pour « {query} ». Pouvez-vous confirmer le nom exact du produit ?",
  },
  "draft.clarification_not_in_catalogue": {
    en: 'I couldn\'t find "{query}" in our catalogue right now. Could you pick something else?',
    fr: "Je n'ai pas trouvé « {query} » dans notre catalogue pour le moment. Pouvez-vous choisir autre chose ?",
  },
  "draft.clarification_which_option": {
    en: "Which option of {product} did you want ({options})?",
    fr: "Quelle option de {product} souhaitez-vous ({options}) ?",
  },
  "draft.clarification_no_option": {
    en: "I couldn't resolve a purchasable option for {product}.",
    fr: "Je n'ai pas pu trouver d'option achetable pour {product}.",
  },
  "draft.stock_shortage": {
    en: "Sorry — we don't have enough stock for that order right now:\n{details}\n\nWant a smaller quantity, or a different item?",
    fr: "Désolé — nous n'avons pas assez de stock pour cette commande pour le moment :\n{details}\n\nSouhaitez-vous une quantité plus petite, ou un autre article ?",
  },
  "draft.stock_out": {
    en: "• {name} is out of stock",
    fr: "• {name} est en rupture de stock",
  },
  "draft.stock_partial": {
    en: "• {name}: only {available} left (you asked for {requested})",
    fr: "• {name} : il n'en reste que {available} (vous en avez demandé {requested})",
  },
  "draft.stock_shortage_footer": {
    en: "Want a smaller quantity, or a different item?",
    fr: "Souhaitez-vous une quantité plus petite, ou un autre article ?",
  },
  "confirm.stock_unavailable": {
    en: "Sorry — we no longer have enough stock to fulfil that order. Nothing has been charged. Want to try a different item or quantity?",
    fr: "Désolé — nous n'avons plus assez de stock pour honorer cette commande. Aucun montant n'a été débité. Souhaitez-vous essayer un autre article ou une autre quantité ?",
  },
  "confirm.payment_link": {
    en: "Great — here's your secure payment link: {url} — valid for {hours} hours.",
    fr: "Parfait — voici votre lien de paiement sécurisé : {url} — valable {hours} heures.",
  },
  "confirm.draft_cancelled": {
    en: "No problem — I've cancelled that draft order. Just message us anytime if you'd like to order something else.",
    fr: "Pas de souci — j'ai annulé ce brouillon de commande. Écrivez-nous quand vous voulez pour commander autre chose.",
  },
  "confirm.awaiting_payment_cancelled": {
    en: "No problem — I've cancelled that order. The payment link is no longer valid. Message us anytime if you'd like to order something else.",
    fr: "Pas de souci — j'ai annulé cette commande. Le lien de paiement n'est plus valable. Écrivez-nous quand vous voulez pour commander autre chose.",
  },
  "confirm.payment_auto_cancelled": {
    en: "Your order has been cancelled because we didn't receive payment in time. The payment link is no longer valid. Message us anytime if you'd like to order again.",
    fr: "Votre commande a été annulée car nous n'avons pas reçu le paiement à temps. Le lien de paiement n'est plus valable. Écrivez-nous quand vous voulez pour commander à nouveau.",
  },
  "chase.reminder_12h_with_url": {
    en: "Just a reminder — here's your secure payment link: {url} — still valid.",
    fr: "Petit rappel — voici votre lien de paiement sécurisé : {url} — toujours valable.",
  },
  "chase.reminder_12h_no_url": {
    en: "Just a reminder — we haven't received payment for order {orderRef} yet. Reply here if you'd still like to complete it.",
    fr: "Petit rappel — nous n'avons pas encore reçu le paiement pour la commande {orderRef}. Répondez ici si vous souhaitez toujours la finaliser.",
  },
  "chase.reminder_23h_with_url": {
    en: "Final reminder — your order {orderRef} will be cancelled in about an hour if we don't receive payment. Here's your secure payment link: {url} — still valid.",
    fr: "Dernier rappel — votre commande {orderRef} sera annulée dans environ une heure si nous ne recevons pas le paiement. Voici votre lien de paiement sécurisé : {url} — toujours valable.",
  },
  "chase.reminder_23h_no_url": {
    en: "Final reminder — your order {orderRef} will be cancelled in about an hour if we don't receive payment. Reply here if you'd still like to complete it.",
    fr: "Dernier rappel — votre commande {orderRef} sera annulée dans environ une heure si nous ne recevons pas le paiement. Répondez ici si vous souhaitez toujours la finaliser.",
  },
  "chase.reminder_url_fallback": {
    en: "reply to this chat to complete payment",
    fr: "répondez à ce message pour finaliser le paiement",
  },
  "fulfil.payment_received": {
    en: "Payment received! Your order {orderRef} is confirmed.\nItems: {items}\nDelivery: {delivery}\nTotal paid: {paid}.\n\nTrack your order: {url}\nWe'll be in touch about dispatch. Thanks for your order!",
    fr: "Paiement reçu ! Votre commande {orderRef} est confirmée.\nArticles : {items}\nLivraison : {delivery}\nTotal payé : {paid}.\n\nSuivez votre commande : {url}\nNous vous recontacterons pour l'expédition. Merci pour votre commande !",
  },
  "fulfil.payment_received_collect": {
    en: "Payment received! Your order {orderRef} is confirmed.\nTotal paid: {total}.\n\nTrack your order: {url}\nWe'll message you when it's ready to collect. Thanks for your order!",
    fr: "Paiement reçu ! Votre commande {orderRef} est confirmée.\nTotal payé : {total}.\n\nSuivez votre commande : {url}\nNous vous écrirons quand elle sera prête à retirer. Merci pour votre commande !",
  },
  "fulfil.delivery_free": {
    en: "Free",
    fr: "gratuite",
  },
  "fulfil.payment_failed": {
    en: "Sorry — your payment for order {orderRef} didn't go through. We've released the items back to stock. Reply anytime if you'd like to order again.",
    fr: "Désolé — le paiement pour la commande {orderRef} n'a pas abouti. Nous avons remis les articles en stock. Répondez quand vous voulez pour commander à nouveau.",
  },
  "dispatch.dispatched": {
    en: "Your order {orderRef} has been dispatched!",
    fr: "Votre commande {orderRef} a été expédiée !",
  },
  "dispatch.carrier": {
    en: "Carrier: {carrier}",
    fr: "Transporteur : {carrier}",
  },
  "dispatch.tracking": {
    en: "Tracking: {trackingNumber}",
    fr: "Suivi : {trackingNumber}",
  },
  "dispatch.parcel_tracking": {
    en: "Parcel {index} of {total}: {carrier} – {trackingNumber}",
    fr: "Colis {index} sur {total} : {carrier} – {trackingNumber}",
  },
  "dispatch.track_order": {
    en: "Track your order: {url}",
    fr: "Suivez votre commande : {url}",
  },
  "dispatch.on_its_way": {
    en: "It's on its way to you!",
    fr: "Elle est en route vers vous !",
  },
  "deliver.delivered": {
    en: "Your order {orderRef} has been delivered!",
    fr: "Votre commande {orderRef} a été livrée !",
  },
  "deliver.enjoy": {
    en: "Enjoy — thanks for shopping with us!",
    fr: "Profitez-en — merci d'avoir commandé chez nous !",
  },
  "deliver.track_manage": {
    en: "Track or manage your order: {url}",
    fr: "Suivez ou gérez votre commande : {url}",
  },
  "refund.full": {
    en: "A full refund of {amount} has been processed for order {orderRef}.",
    fr: "Un remboursement intégral de {amount} a été effectué pour la commande {orderRef}.",
  },
  "refund.partial": {
    en: "A partial refund of {amount} has been processed for order {orderRef}.",
    fr: "Un remboursement partiel de {amount} a été effectué pour la commande {orderRef}.",
  },
  "refund.reason": {
    en: "Reason: {reason}",
    fr: "Motif : {reason}",
  },
  "refund.timing": {
    en: "The refund should appear in your account within a few business days.",
    fr: "Le remboursement devrait apparaître sur votre compte sous quelques jours ouvrés.",
  },
  "return_reason.wrong_size": {
    en: "wrong size",
    fr: "mauvaise taille",
  },
  "return_reason.damaged_faulty": {
    en: "item arrived damaged",
    fr: "article arrivé endommagé",
  },
  "return_reason.changed_mind": {
    en: "changed mind",
    fr: "changement d'avis",
  },
  "return_reason.not_as_described": {
    en: "not as described",
    fr: "ne correspond pas à la description",
  },
  "return_reason.arrived_late": {
    en: "arrived late",
    fr: "arrivé en retard",
  },
  "return_reason.other": {
    en: "other",
    fr: "autre",
  },
  "return.approved": {
    en: "Your return for order {orderRef} has been approved.\n\nPlease print your return slip: {slipUrl}\n\nYou're responsible for return postage — the slip has the return address.",
    fr: "Votre retour pour la commande {orderRef} a été approuvé.\n\nVeuillez imprimer votre bon de retour : {slipUrl}\n\nLes frais de retour sont à votre charge — l'adresse de retour figure sur le bon.",
  },
  "return.requested": {
    en: "Got it — return requested for order {orderRef}, reason: {reason}. We'll let you know once the seller's reviewed it.",
    fr: "C'est noté — retour demandé pour la commande {orderRef}, motif : {reason}. Nous vous tiendrons au courant dès que le vendeur l'aura examiné.",
  },
  "return.not_delivered_with_status": {
    en: "A return can only be requested after the order has been delivered. Order {orderRef} is currently {status}, so I can't start a return yet.",
    fr: "Un retour ne peut être demandé qu'après la livraison de la commande. La commande {orderRef} est actuellement {status}, je ne peux donc pas encore démarrer un retour.",
  },
  "return.not_delivered": {
    en: "A return can only be requested after an order has been delivered. I can't start a return for you yet.",
    fr: "Un retour ne peut être demandé qu'après la livraison d'une commande. Je ne peux pas encore démarrer un retour pour vous.",
  },
  "return.already_requested": {
    en: "A return has already been requested for order {orderRef}. The seller is still reviewing it.",
    fr: "Un retour a déjà été demandé pour la commande {orderRef}. Le vendeur est encore en train de l'examiner.",
  },
  "return.already_approved": {
    en: "A return for order {orderRef} has already been approved. Print your return slip from the tracking page to send it back.",
    fr: "Un retour pour la commande {orderRef} a déjà été approuvé. Imprimez votre bon de retour depuis la page de suivi pour le renvoyer.",
  },
  "return.declined": {
    en: "The return request for order {orderRef} was declined.",
    fr: "La demande de retour pour la commande {orderRef} a été refusée.",
  },
  "return.already_returned": {
    en: "Order {orderRef} has already been marked as returned.",
    fr: "La commande {orderRef} a déjà été marquée comme retournée.",
  },
  "return.already_started": {
    en: "A return has already been started for order {orderRef}.",
    fr: "Un retour a déjà été démarré pour la commande {orderRef}.",
  },
  "return.which_order": {
    en: "Which order would you like to return? {orderRefs}",
    fr: "Quelle commande souhaitez-vous retourner ? {orderRefs}",
  },
  "return.not_approved": {
    en: "Your return for order {orderRef} wasn't approved.",
    fr: "Votre retour pour la commande {orderRef} n'a pas été approuvé.",
  },
  "support.other_fallback": {
    en: "Sorry, I didn't quite catch that — did you want to place an order, or is there something else I can help with?",
    fr: "Désolé, je n'ai pas bien compris — souhaitiez-vous passer une commande, ou y a-t-il autre chose que je puisse faire ?",
  },
  "support.processing_apology": {
    en: "Sorry, something went wrong on our side — the seller has been notified",
    fr: "Désolé, quelque chose a mal tourné de notre côté — le vendeur a été informé",
  },
  "support.seller_will_confirm": {
    en: "I can't confirm that from the shop's information. The seller will confirm and reply here shortly.",
    fr: "Je ne peux pas confirmer cela à partir des informations de la boutique. Le vendeur confirmera et vous répondra ici sous peu.",
  },
  "support.allergy_confirm_footer": {
    en: "Please confirm with the seller if you have allergies.",
    fr: "Veuillez confirmer auprès du vendeur si vous avez des allergies.",
  },
  "support.shop_link_line": {
    en: "Here's our shop: {url}",
    fr: "Voici notre boutique : {url}",
  },
  "support.product_link_line": {
    en: "Here's the product: {url}",
    fr: "Voici le produit : {url}",
  },
  "support.shop_link_off": {
    en: "I can't send a shop link from here — the shop owner can share the details with you.",
    fr: "Je ne peux pas envoyer de lien boutique d'ici — le propriétaire de la boutique pourra vous transmettre les détails.",
  },
  "confirm.payments_unavailable": {
    en: "This shop cannot take card payments right now; the seller has been told. Your order is saved — they'll follow up here.",
    fr: "Cette boutique ne peut pas accepter les paiements par carte pour le moment ; le vendeur a été prévenu. Votre commande est enregistrée — ils vous répondront ici.",
  },
  "billing.shop_unavailable": {
    en: "This shop isn't currently taking new orders. If you already have an order with us, we'll still fulfil it. Please try again later.",
    fr: "Cette boutique n'accepte pas de nouvelles commandes pour le moment. Si vous avez déjà une commande chez nous, nous l'honorerons quand même. Veuillez réessayer plus tard.",
  },
  "billing.shop_closed": {
    en: "This shop has closed.",
    fr: "Cette boutique a fermé.",
  },
  "voice.too_long": {
    en: "That voice note is a bit long for me — could you send a shorter one or type your order?",
    fr: "Ce message vocal est un peu long pour moi — pouvez-vous en envoyer un plus court ou taper votre commande ?",
  },
  "voice.unclear": {
    en: "Sorry — I couldn't make out that voice note. Could you send it again, or type your order?",
    fr: "Désolé — je n'ai pas compris ce message vocal. Pouvez-vous le renvoyer, ou taper votre commande ?",
  },
  "voice.heard_prefix": {
    en: 'I heard: "{transcript}" — ',
    fr: 'J\'ai entendu : « {transcript} » — ',
  },
  "checkout.shipping_collect": {
    en: "Collect in person",
    fr: "Retrait en personne",
  },
  "checkout.shipping_delivery": {
    en: "Delivery",
    fr: "Livraison",
  },
  "checkout.shipping_delivery_parcels": {
    en: "Delivery ({count} parcels)",
    fr: "Livraison ({count} colis)",
  },
  "checkout.shipping_delivery_estimate": {
    en: "Delivery (est. {window})",
    fr: "Livraison (est. {window})",
  },
  "checkout.shipping_delivery_parcels_estimate": {
    en: "Delivery ({count} parcels) (est. {window})",
    fr: "Livraison ({count} colis) (est. {window})",
  },
  "checkout.shipping_free_delivery": {
    en: "Free delivery",
    fr: "Livraison gratuite",
  },
  "checkout.shipping_free_delivery_estimate": {
    en: "Free delivery (est. {window})",
    fr: "Livraison gratuite (est. {window})",
  },
  "checkout.shipping_next_day": {
    en: "Next working day",
    fr: "Jour ouvré suivant",
  },
  "checkout.shipping_next_day_estimate": {
    en: "Next working day (est. {window})",
    fr: "Jour ouvré suivant (est. {window})",
  },
  "collect.thanks": {
    en: "Thanks, your order {orderRef} has been collected.",
    fr: "Merci, votre commande {orderRef} a été retirée.",
  },
  "collect.ready": {
    en: "Good news, your order {orderRef} is ready to collect. Reply here to arrange a time.",
    fr: "Bonne nouvelle, votre commande {orderRef} est prête à retirer. Répondez ici pour convenir d'un horaire.",
  },
  "collect.ready_intro": {
    en: "Good news, your order {orderRef} is ready to collect.",
    fr: "Bonne nouvelle, votre commande {orderRef} est prête à retirer.",
  },
  "collect.from": {
    en: "Collect from: {address}",
    fr: "Retrait à : {address}",
  },
  "collect.hours": {
    en: "Collection hours: {hours}",
    fr: "Horaires de retrait : {hours}",
  },
  "collect.reply_time": {
    en: "Reply with the day and time you plan to come.",
    fr: "Répondez avec le jour et l'heure où vous comptez venir.",
  },
  "collect.reply_time_or_place": {
    en: "Reply with the day and time you plan to come, or suggest another place that suits you.",
    fr: "Répondez avec le jour et l'heure où vous comptez venir, ou proposez un autre lieu qui vous arrange.",
  },
  "collect.flexible": {
    en: "I'm happy to meet elsewhere",
    fr: "Je peux aussi vous retrouver ailleurs",
  },
  "collect.flexible_help": {
    en: "Buyers can suggest another place and time. You confirm it before anything is agreed.",
    fr: "Les acheteurs peuvent proposer un autre lieu et un autre horaire. Vous confirmez avant que quoi que ce soit soit convenu.",
  },
  "collect.address_label": {
    en: "Collection address or meeting point",
    fr: "Adresse de retrait ou point de rendez-vous",
  },
  "collect.hours_label": {
    en: "Collection days and hours",
    fr: "Jours et horaires de retrait",
  },
  "collect.instructions_label": {
    en: "Instructions",
    fr: "Instructions",
  },
  "collect.missing_place": {
    en: "Buyers will not see where or when to collect",
    fr: "Les acheteurs ne verront pas où ni quand retirer",
  },
  "collect.buyers_told": {
    en: "Buyers are told: {address} / {hours}",
    fr: "Les acheteurs voient : {address} / {hours}",
  },
  "collect.details_heading": {
    en: "Collection details",
    fr: "Détails du retrait",
  },
  "collect.please_collect_by": {
    en: "Please collect by {date}.",
    fr: "Merci de retirer avant le {date}.",
  },
  "collect.collect_by": {
    en: "Collect by {date}",
    fr: "À retirer avant le {date}",
  },
  "collect.extend": {
    en: "Extend by 7 days",
    fr: "Prolonger de 7 jours",
  },
  "collect.extend_confirm": {
    en: "Confirm extend by 7 days",
    fr: "Confirmer la prolongation de 7 jours",
  },
  "collect.reminder": {
    en: "Reminder: your order {ref} is ready to collect until {date}. Reply here to arrange a time.",
    fr: "Rappel : votre commande {ref} est prête à retirer jusqu'au {date}. Répondez ici pour convenir d'un horaire.",
  },
  "collect.overdue_seller": {
    en: "Order {ref} was not collected by {date}. Open it in your dashboard to extend, cancel or refund: {url}",
    fr: "La commande {ref} n'a pas été retirée avant le {date}. Ouvrez-la dans votre tableau de bord pour prolonger, annuler ou rembourser : {url}",
  },
  "collect.not_collected_by": {
    en: "Not collected by {date}",
    fr: "Non retirée avant le {date}",
  },
  "collect.cancel_refund": {
    en: "Cancel and refund",
    fr: "Annuler et rembourser",
  },
  "collect.cancel_confirm": {
    en: "Refund {amount} in full and return the items to stock?",
    fr: "Rembourser {amount} en totalité et remettre les articles en stock ?",
  },
  "collect.cancelled_uncollected": {
    en: "Your order {ref} was not collected in time, so it has been cancelled and refunded in full.",
    fr: "Votre commande {ref} n'a pas été retirée à temps, elle a donc été annulée et remboursée en totalité.",
  },
  "collect.proposal_ack": {
    en: "Thanks, I've passed your proposed time to the seller. You'll get a confirmation here.",
    fr: "Merci, j'ai transmis l'horaire proposé au vendeur. Vous recevrez une confirmation ici.",
  },
  "collect.proposal_seller": {
    en: 'Order {ref}: the buyer suggests "{text}". Open it to confirm: {url}',
    fr: 'Commande {ref} : l\'acheteur propose « {text} ». Ouvrez-la pour confirmer : {url}',
  },
  "collect.proposal_suggests": {
    en: 'Buyer suggests: "{text}"',
    fr: 'L\'acheteur propose : « {text} »',
  },
  "collect.proposal_confirm": {
    en: "Confirm",
    fr: "Confirmer",
  },
  "collect.proposal_edit_help": {
    en: "Edit the wording to add the place or time you agree, for example 'Saturday 11am at your home, 12 Oak Road'.",
    fr: "Modifiez le texte pour ajouter le lieu ou l'horaire convenu, par exemple « Samedi 11h chez vous, 12 Oak Road ».",
  },
  "collect.agree_box": {
    en: "Agree a time and place",
    fr: "Convenir d'un horaire et d'un lieu",
  },
  "collect.agree_send": {
    en: "Send to buyer",
    fr: "Envoyer à l'acheteur",
  },
  "collect.proposal_inbox": {
    en: "Need a different time? Reply to the buyer in your inbox",
    fr: "Besoin d'un autre horaire ? Répondez à l'acheteur dans votre boîte de réception",
  },
  "collect.proposal_confirmed": {
    en: "Confirmed: {text}",
    fr: "Confirmé : {text}",
  },
  "collect.proposal_confirmed_buyer": {
    en: "Confirmed: collection of order {ref}: {text}. See you then!",
    fr: "Confirmé : retrait de la commande {ref} : {text}. À bientôt !",
  },
  "collect.proposal_buyer_missed": {
    en: "Could not message the buyer",
    fr: "Impossible d'écrire à l'acheteur",
  },
  "collect.proposal_buyer_missed_inbox": {
    en: "Could not message the buyer; reply to them in your inbox",
    fr: "Impossible d'écrire à l'acheteur ; répondez-lui dans votre boîte de réception",
  },
  "collect.badge_time_suggested": {
    en: "Time suggested",
    fr: "Horaire proposé",
  },
  "collect.agreed": {
    en: "Collection agreed: {text}",
    fr: "Retrait convenu : {text}",
  },
  "collect.badge_to_prepare": {
    en: "Paid, to prepare",
    fr: "Payée, à préparer",
  },
  "collect.badge_ready": {
    en: "Ready for collection",
    fr: "Prête pour le retrait",
  },
  "collect.badge_collected": {
    en: "Collected",
    fr: "Retirée",
  },
  "collect.help_ready": {
    en: "Tell the buyer when it is ready to collect.",
    fr: "Prévenez l'acheteur quand elle est prête à retirer.",
  },
  "collect.help_collected": {
    en: "Mark it as collected when the buyer picks it up.",
    fr: "Marquez-la comme retirée quand l'acheteur vient la chercher.",
  },
  "collect.already_handed_over": {
    en: "Already handed over? Mark as collected",
    fr: "Déjà remis ? Marquer comme retiré",
  },
  "delivery.badge_to_prepare": {
    en: "Paid, to prepare",
    fr: "Payé, à préparer",
  },
  "orders.type_collection": {
    en: "Collection",
    fr: "Retrait",
  },
  "orders.type_delivery": {
    en: "Delivery",
    fr: "Livraison",
  },
  "tracking.ready_to_collect": {
    en: "Ready to collect",
    fr: "Prête à retirer",
  },
  "tracking.paid_awaiting_collection": {
    en: "Paid. We'll message you when it's ready to collect.",
    fr: "Payé. Nous vous écrirons quand elle sera prête à retirer.",
  },
  "tracking.paid_awaiting_dispatch": {
    en: "Paid. We'll message you when it's on its way.",
    fr: "Payé. Nous vous écrirons quand elle sera en route.",
  },
  "tracking.collected": {
    en: "Collected",
    fr: "Retirée",
  },
  "tracking.expected_delivery": {
    en: "Expected delivery: {window} (estimate)",
    fr: "Livraison prévue : {window} (estimation)",
  },
  "tracking.running_late": {
    en: "Running late — we are sorry. Your order has not been sent yet. New estimated delivery: {window} (estimate).",
    fr: "En retard — nous sommes désolés. Votre commande n'a pas encore été envoyée. Nouvelle livraison estimée : {window} (estimation).",
  },
  "tracking.late_cancel": {
    en: "To cancel and be refunded, reply CANCEL to the shop on WhatsApp.",
    fr: "Pour annuler et être remboursé, répondez ANNULER au magasin sur WhatsApp.",
  },
  "tracking.delivery_service": {
    en: "Delivery: {service}",
    fr: "Livraison : {service}",
  },
  "tracking.parcel_line": {
    en: "Parcel {index} of {total} · {carrier} · {tracking} · {status}",
    fr: "Colis {index} sur {total} · {carrier} · {tracking} · {status}",
  },
  "tracking.parcel_status_unknown": {
    en: "Waiting for an update",
    fr: "En attente d'une mise à jour",
  },
  "delivery.service_standard": {
    en: "Standard",
    fr: "Standard",
  },
  "delivery.service_next_day": {
    en: "Next working day",
    fr: "Jour ouvré suivant",
  },
  "onboarding.wrong_account": {
    en: "Signed in with the wrong account? Sign out and sign in again.",
    fr: "Mauvais compte ? Déconnectez-vous puis reconnectez-vous.",
  },
  "seller.new_order_collection": {
    en: "Collection order",
    fr: "Commande à retirer",
  },
  "seller.new_order_delivery": {
    en: "Delivery order",
    fr: "Commande à livrer",
  },
  "seller.new_order_open": {
    en: "Open order: {url}",
    fr: "Ouvrir la commande : {url}",
  },
  "seller.new_order_kind_collection": {
    en: "collection",
    fr: "retrait",
  },
  "seller.new_order_kind_delivery": {
    en: "delivery",
    fr: "livraison",
  },
  "seller.new_order_items": {
    en: "Items: {amount}",
    fr: "Articles : {amount}",
  },
  "seller.new_order_delivery_paid": {
    en: "Delivery paid by buyer: {amount}",
    fr: "Livraison payée par l'acheteur : {amount}",
  },
  "seller.new_order_free_delivery": {
    en: "Free delivery",
    fr: "Livraison gratuite",
  },
  "seller.new_order_total_paid": {
    en: "Total paid by buyer: {total}",
    fr: "Total payé par l'acheteur : {total}",
  },
  "product.weight_g": {
    en: "Weight (g)",
    fr: "Poids (g)",
  },
  "product.length_cm": {
    en: "Length (cm)",
    fr: "Longueur (cm)",
  },
  "product.width_cm": {
    en: "Width (cm)",
    fr: "Largeur (cm)",
  },
  "product.height_cm": {
    en: "Height (cm)",
    fr: "Hauteur (cm)",
  },
  "product.pick_typical": {
    en: "Pick a typical item",
    fr: "Choisir un article type",
  },
  "product.typical_placeholder": {
    en: "Choose…",
    fr: "Choisir…",
  },
  "product.use_weight_hint": {
    en: "Use {matched} + packaging = {grams}g",
    fr: "Utiliser {matched} + emballage = {grams} g",
  },
  "product.parcel_size": {
    en: "Parcel size: {size}",
    fr: "Taille du colis : {size}",
  },
  "product.parcel_too_big": {
    en: "These measurements do not fit a delivery parcel.",
    fr: "Ces mesures ne rentrent pas dans un colis de livraison.",
  },
  "product.no_delivery_fit": {
    en: "Does not fit delivery",
    fr: "Ne rentre pas en livraison",
  },
  "parcel.no_courier_quote": {
    en: "No courier could quote a {size} parcel of {weight}g. Try a smaller package size or a lower weight.",
    fr: "Aucun transporteur n'a pu chiffrer un colis {size} de {weight} g. Essayez un colis plus petit ou un poids plus faible.",
  },
  "product.size_letter": {
    en: "Letter",
    fr: "Lettre",
  },
  "product.size_small": {
    en: "Small",
    fr: "Petit",
  },
  "product.size_medium": {
    en: "Medium",
    fr: "Moyen",
  },
  "product.size_large": {
    en: "Large",
    fr: "Grand",
  },
  "product.add_weight": {
    en: "Add weight",
    fr: "Ajouter le poids",
  },
  "product.default_weights": {
    en: "{n} products still use default weights",
    fr: "{n} produits utilisent encore les poids par défaut",
  },
  "product.preset.tea_pouch": {
    en: "Tea pouch",
    fr: "Sachet de thé",
  },
  "product.preset.tea_tin": {
    en: "Tea tin",
    fr: "Boîte de thé",
  },
  "product.preset.bottle_500ml": {
    en: "Bottle 500ml",
    fr: "Bouteille 500 ml",
  },
  "product.preset.mug": {
    en: "Mug",
    fr: "Mug",
  },
  "product.preset.boxed_teapot": {
    en: "Boxed teapot",
    fr: "Théière en boîte",
  },
  "product.preset.t_shirt": {
    en: "T-shirt",
    fr: "T-shirt",
  },
  "product.preset.jumper": {
    en: "Jumper",
    fr: "Pull",
  },
  "product.preset.small_box": {
    en: "Small box",
    fr: "Petite boîte",
  },
  "pay.order_confirmed": {
    en: "Order confirmed",
    fr: "Commande confirmée",
  },
  "pay.payment_cancelled": {
    en: "Payment cancelled",
    fr: "Paiement annulé",
  },
  "pay.payment_submitted": {
    en: "Payment submitted",
    fr: "Paiement envoyé",
  },
  "pay.thank_you_whatsapp": {
    en: "Thank you — return to WhatsApp for your order confirmation.",
    fr: "Merci — revenez sur WhatsApp pour la confirmation de votre commande.",
  },
  "pay.processing_payment": {
    en: "We're processing your payment. You'll receive a WhatsApp confirmation shortly.",
    fr: "Nous traitons votre paiement. Vous recevrez bientôt une confirmation sur WhatsApp.",
  },
  "pay.payment_received_details": {
    en: "Payment received — your order is confirmed. Check WhatsApp for details.",
    fr: "Paiement reçu — votre commande est confirmée. Consultez WhatsApp pour les détails.",
  },
  "pay.bank_processing": {
    en: "Your bank payment is being processed. We'll confirm your order on WhatsApp once it clears.",
    fr: "Votre paiement bancaire est en cours de traitement. Nous confirmerons votre commande sur WhatsApp dès qu'il sera validé.",
  },
  "pay.status_fallback": {
    en: "Status: {status}. Return to WhatsApp if you need help.",
    fr: "Statut : {status}. Revenez sur WhatsApp si vous avez besoin d'aide.",
  },
  "pay.includes_delivery": {
    en: "Includes {fee} delivery",
    fr: "Inclut {fee} de livraison",
  },
  "pay.includes_free_delivery": {
    en: "Includes free delivery",
    fr: "Livraison gratuite incluse",
  },
  "pay.track_order": {
    en: "Track your order",
    fr: "Suivez votre commande",
  },
  "pay.cancelled_closed": {
    en: "You closed the payment page without completing checkout.",
    fr: "Vous avez fermé la page de paiement sans terminer le règlement.",
  },
  "pay.cancelled_retry": {
    en: "Return to WhatsApp if you'd like to try again.",
    fr: "Revenez sur WhatsApp si vous souhaitez réessayer.",
  },
  "rate_limit.wait": {
    en: "Please wait a moment and try again.",
    fr: "Veuillez patienter un instant et réessayer.",
  },
};
