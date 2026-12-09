/**
 * How a supplier order actually leaves the shop.
 *
 * Three transports, deliberately kept apart from the order itself:
 *
 *   WhatsApp  — live today. `wa.me` opens the owner's own WhatsApp with the
 *               exact PO text already typed, addressed to the supplier. No API
 *               key, no server, works on the phone in their hand.
 *   SMS       — live today on the handset (`sms:` fills the messaging app), and
 *               the path a server-side gateway drives once an account exists:
 *               the same payload POSTed to /ussd or /sms by the provider.
 *   USSD      — **not live in this prototype**. `*284#` is a placeholder
 *               shortcode: no carrier, no modem, no airtime. What ships is the
 *               adapter contract below (sessionId, phoneNumber, serviceCode,
 *               text) and a simulator that proves the menu tree, so swapping in
 *               Africa's Talking or Yo! Payments later is a transport change,
 *               not a redesign.
 *
 * Anything reading a USSD code out of this module must also read
 * `GATEWAY_PLACEHOLDER` and say so on screen. A demo that looks like a live
 * telco service is a lie a shopkeeper would act on.
 */

/** Placeholder shortcode. Reserved for the prototype; not a live carrier code. */
export const DEMO_GATEWAY_CODE = "*284#";

/** True while the USSD transport is simulated rather than connected. */
export const GATEWAY_PLACEHOLDER = true;

/** Where each transport stands, shown next to the send buttons. */
export const TRANSPORT_STATUS: Record<SupplierTransport, "live" | "handset" | "placeholder"> = {
  whatsapp: "live",
  sms: "handset",
  ussd: "placeholder",
};

export type SupplierTransport = "whatsapp" | "sms" | "ussd";

export type SupplierDispatch = {
  poNo: string;
  supplierName: string;
  phone: string;
  message: string;
  itemCount: number;
  total: number;
};

/** Ugandan numbers as the transports want them: 256XXXXXXXXX, no plus. */
export function toMsisdn(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const local = digits.startsWith("0") ? digits.slice(1) : digits;
  if (digits.startsWith("256")) return digits;
  return `256${local}`;
}

/** An SMS is billed per 160-character segment; a PO is often two. */
export function smsSegments(message: string): number {
  return Math.max(1, Math.ceil(message.length / 160));
}

/**
 * The link that hands the order to the owner's WhatsApp. A link, not
 * `window.open`, because the browser must see a user gesture or the popup
 * blocker eats the order.
 */
export function whatsappUrl(dispatch: SupplierDispatch): string {
  return `https://wa.me/${toMsisdn(dispatch.phone)}?text=${encodeURIComponent(dispatch.message)}`;
}

/** The link that fills the handset's messaging app with the same text. */
export function smsUrl(dispatch: SupplierDispatch): string {
  return `sms:+${toMsisdn(dispatch.phone)}?body=${encodeURIComponent(dispatch.message)}`;
}

/**
 * The request a real gateway adapter sends. Implemented as pure data so it can
 * be asserted offline and replayed from the sync queue when a session finished
 * without a connection.
 */
export function gatewayRequest(
  dispatch: SupplierDispatch,
  meta: { sessionId: string; transport?: SupplierTransport; trail?: string[] },
) {
  return {
    transport: meta.transport ?? "ussd",
    serviceCode: DEMO_GATEWAY_CODE,
    sessionId: meta.sessionId,
    phoneNumber: toMsisdn(dispatch.phone),
    text: meta.trail?.join("*") ?? "1*1",
    poNo: dispatch.poNo,
    supplierName: dispatch.supplierName,
    itemCount: dispatch.itemCount,
    total: dispatch.total,
    message: dispatch.message,
    /** Set while the shortcode is simulated — a real adapter sends `false`. */
    placeholder: GATEWAY_PLACEHOLDER,
  };
}
