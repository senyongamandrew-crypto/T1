/**
 * The SMS provider seam.
 *
 * A blast is one function call per handset, and the only thing that changes
 * between Africa's Talking, EgoSMS and Twilio is that call. Everything the shop
 * cares about — segments, credits, opt-outs, the receipt in the audit trail — is
 * computed before this file is reached, so swapping the aggregator is a
 * configuration change and not a rewrite.
 *
 * The **demo** provider is the default in this build: it refuses nothing the
 * guardrails already refused, returns a reference that looks like a handset
 * receipt, and writes nothing outside IndexedDB. The real adapters are declared
 * with their endpoint and body shape so the wiring is a key away, and they throw
 * a clear "not configured" rather than pretending to have sent anything.
 */

export type SmsSendInput = { to: string; body: string; senderId: string };

export type SmsSendResult =
  | { ok: true; providerRef: string }
  | { ok: false; error: string };

export type SmsProvider = {
  name: string;
  /** Is a key present for this adapter in this build? */
  configured: boolean;
  send(input: SmsSendInput): Promise<SmsSendResult>;
};

const nowIso = () => new Date().toISOString();

/**
 * Demo transport: succeeds, cheaply, and says so in its reference.
 *
 * It is deliberately not "always true" in a way that hides bugs — it still
 * refuses a number that is not a Ugandan mobile, because a typo in a lead form
 * should fail here and not silently cost a credit.
 */
export const demoProvider: SmsProvider = {
  name: "demo",
  configured: true,
  async send(input) {
    if (!/^\+256\d{9}$/.test(input.to)) {
      return { ok: false, error: "Not a Ugandan mobile number." };
    }
    if (!input.body.trim()) return { ok: false, error: "Empty message." };
    return { ok: true, providerRef: `demo-${nowIso()}-${Math.random().toString(36).slice(2, 8)}` };
  },
};

/**
 * A real aggregator, declared but not configured.
 *
 * `at:` — Africa's Talking bulk SMS: `POST /version1/messaging` with
 * `username`, `to`, `message`, `from`. `ego:` — EgoSMS: `POST /api/v1/sendsms`
 * with `api_key`, `sender`, `message`, `recipients`. `twilio:` — `POST
 * /2010-04-01/Accounts/{sid}/Messages.json` with `To`, `From`, `Body`.
 */
function unconfigured(name: string): SmsProvider {
  return {
    name,
    configured: false,
    async send() {
      return {
        ok: false,
        error: `${name} is not configured on this device. Add its key in Settings → SMS, or send on the demo transport.`,
      };
    },
  };
}

export const PROVIDERS: Record<string, SmsProvider> = {
  demo: demoProvider,
  africas_talking: unconfigured("africas_talking"),
  egosms: unconfigured("egosms"),
  twilio: unconfigured("twilio"),
};

/** A provider by id, falling back to the demo transport. */
export function smsProviderFor(id: string | null | undefined): SmsProvider {
  return (id && PROVIDERS[id]) || demoProvider;
}

/** The sender ID rule the aggregators share: ≤11 chars, letters and digits. */
export function cleanSenderId(input: string): string {
  const cleaned = String(input ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 11);
  return cleaned || "HAX";
}
