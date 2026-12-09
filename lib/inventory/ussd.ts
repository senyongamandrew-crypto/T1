/**
 * Demo session for the supplier gateway adapter.
 *
 * The shortcode is a PLACEHOLDER: `*284#` is not connected to a carrier in this
 * prototype, no airtime is spent and nothing leaves the phone. What is real is
 * the contract — the menu tree, the keypress trail and the payload a provider
 * (Africa's Talking, Yo! Payments) expects at its `/ussd` endpoint with
 * `sessionId` and `text`. `ussdInput()` takes the same "text" the gateway posts.
 *
 * So the flow can be built, taught and tested today, and connecting a live
 * gateway is a transport swap, not a rewrite. The adapter contract itself lives
 * in `lib/inventory/gateway.ts`, which also exports `GATEWAY_PLACEHOLDER` so
 * every screen that shows a code can label it honestly.
 */
import { DEMO_GATEWAY_CODE, GATEWAY_PLACEHOLDER } from "./gateway";

export const USSD_CODE = DEMO_GATEWAY_CODE;

/** True while the code on screen is a demo, not a live shortcode. */
export const USSD_IS_PLACEHOLDER = GATEWAY_PLACEHOLDER;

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
      return ["HAX Supplier Gateway", `Dial ${DEMO_GATEWAY_CODE} to open`, "(demo shortcode)"];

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
        "Demo session — the supplier",
        "connects in production.",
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
    serviceCode: DEMO_GATEWAY_CODE,
    text: state.trail.join("*"),
    status: ussdSucceeded(state) ? "sent" : "abandoned",
    poNo: state.poNo,
    total: state.total,
  };
}
