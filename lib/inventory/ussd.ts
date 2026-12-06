/**
 * Simulated *284# supplier gateway.
 *
 * Why simulate: most wholesalers in Kikuubo take orders on USSD or a phone call,
 * not on a web form, and the shop's cheapest phone may have no data at all. The
 * session below is the exact menu tree the gateway exposes, driven by a pure
 * reducer so the flow can be tested without a phone or a modem.
 *
 * A real gateway (Africa's Talking, Yo! Payments) would post the same payload
 * to /ussd with `sessionId` and `text`; `ussdInput()` takes the same "text"
 * argument. When the gateway exists, swap the reducer for the HTTP call and the
 * screens stay identical.
 */

export const USSD_CODE = "*284#";

export type UssdStep = "dial" | "menu" | "confirm" | "sending" | "done" | "exit";

export type UssdState = {
  step: UssdStep;
  poNo: string;
  supplierName: string;
  itemCount: number;
  total: number;
  /** Everything typed after the dial, as the gateway would see it ("1*1"). */
  trail: string[];
};

export type UssdOrder = {
  poNo: string;
  supplierName: string;
  itemCount: number;
  total: number;
};

export function startUssd(order: UssdOrder): UssdState {
  return {
    step: "dial",
    poNo: order.poNo,
    supplierName: order.supplierName,
    itemCount: order.itemCount,
    total: order.total,
    trail: [],
  };
}

/** The screen text the customer sees, in the order the gateway sends it. */
export function ussdScreen(state: UssdState): string[] {
  switch (state.step) {
    case "dial":
      return ["HAX Supplier Gateway", "Dial *284# to open"];

    case "menu":
      return [
        "HAX SUPPLIER ORDER",
        `PO ${state.poNo} ready`,
        `${state.itemCount} item${state.itemCount === 1 ? "" : "s"} · UGX ${state.total.toLocaleString("en-UG")}`,
        "",
        "1. Send order now",
        "2. View items",
        "3. Exit",
      ];

    case "sending":
      return ["Sending…", `To ${state.supplierName}`];

    case "done":
      return [
        "SENT ✓",
        `${state.poNo} delivered to`,
        state.supplierName,
        "",
        "You will get an SMS when",
        "the supplier confirms.",
      ];

    case "exit":
      return ["Session ended", "Nothing was sent."];

    case "confirm":
    default:
      return [
        "CONFIRM ORDER",
        `${state.poNo} · ${state.itemCount} item${state.itemCount === 1 ? "" : "s"}`,
        `UGX ${state.total.toLocaleString("en-UG")}`,
        "",
        "1. Confirm",
        "2. Back",
      ];
  }
}

/** Options the on-screen keypad shows; the real gateway only shows numbers. */
export function ussdOptions(state: UssdState): { key: string; label: string }[] {
  switch (state.step) {
    case "dial":
      return [{ key: "dial", label: "Dial" }];
    case "menu":
      return [
        { key: "1", label: "Send order" },
        { key: "2", label: "View items" },
        { key: "3", label: "Exit" },
      ];
    case "confirm":
      return [
        { key: "1", label: "Confirm" },
        { key: "2", label: "Back" },
      ];
    case "done":
      return [{ key: "1", label: "Finish" }];
    default:
      return [];
  }
}

/**
 * One keypress. Returns the next state; unknown keys are ignored (the gateway
 * re-sends the same screen, which is why this never throws).
 */
export function ussdInput(state: UssdState, key: string): UssdState {
  const trail = [...state.trail, key];

  switch (state.step) {
    case "dial":
      return { ...state, step: "menu", trail };

    case "menu":
      if (key === "1") return { ...state, step: "confirm", trail };
      if (key === "3") return { ...state, step: "exit", trail };
      return { ...state, trail };

    case "confirm":
      if (key === "1") return { ...state, step: "sending", trail };
      if (key === "2") return { ...state, step: "menu", trail };
      return { ...state, trail };

    case "sending":
      return { ...state, step: "done", trail };

    default:
      return { ...state, trail };
  }
}

/** Did this session end with an order actually sent? */
export function ussdSucceeded(state: UssdState): boolean {
  return state.step === "done";
}

/**
 * The payload a real gateway would POST. Keeping it here documents the contract
 * and lets the sync worker replay sessions that finished offline.
 */
export function ussdPayload(state: UssdState, input: { phone: string; sessionId: string }) {
  return {
    sessionId: input.sessionId,
    phoneNumber: input.phone,
    serviceCode: USSD_CODE,
    text: state.trail.join("*"),
    status: ussdSucceeded(state) ? "sent" : "abandoned",
    poNo: state.poNo,
    total: state.total,
  };
}
