/**
 * The shop's own *284# companion — the same shortcode the supplier gateway
 * uses, dispatched on who is dialling (the way a real aggregator routes on
 * MSISDN). Staff on feature phones, boda riders collecting stock and suppliers
 * confirming a delivery all land in the same menu tree but see different doors.
 *
 * Why a pure reducer: a USSD session is a string of characters and a state.
 * Modelling it as `(session, key) -> session` means the whole tree can be
 * scripted in `scripts/check-growth.ts` with no phone, no modem and no network.
 *
 * USSD constraints that shape every screen here:
 *  - 182 characters per screen, hard. Long text is cut off by the gateway, not
 *    wrapped, so lines stay short and totals are compact.
 *  - No back button beyond an explicit option; a wrong key re-renders.
 *  - `CON` continues, `END` closes the session. Every terminal screen ends.
 *  - Anything typed is visible on a shared handset — never echo a PIN.
 */

export const USSD_CODE = "*284#";

export type CallerRole = "owner" | "manager" | "cashier" | "supplier" | "rider";

export type UssdProduct = {
  id: string;
  name: string;
  sku: string;
  on_hand: number;
  reorder_level: number;
  price: number;
};

export type UssdOrder = {
  po_no: string;
  supplier_name: string;
  item_count: number;
  total: number;
  /** 6-digit receiving PIN printed on the delivery note. */
  pin: string;
};

export type UssdWorld = {
  shop_name: string;
  branch_name: string;
  products: UssdProduct[];
  orders: UssdOrder[];
  today: {
    takings: number;
    receipts: number;
    profit: number;
    top_item: string | null;
  };
  debt_total: number;
};

export type UssdOption = { key: string; label: string };

export type UssdScreen = {
  /** Stable id so the UI (and the scripted test) can assert where we are. */
  id: string;
  /** "CON" = still open, "END" = session closed. USSD prefixes every reply. */
  mode: "CON" | "END";
  lines: string[];
  options: UssdOption[];
  /** Set when the next keypress is a free-text value rather than a menu pick. */
  input: "pin" | "search" | null;
  /** A screen that writes something (a delivery confirmation). */
  writes: "receive_po" | null;
};

export type UssdSession = {
  role: CallerRole | null;
  /** Nested path of screen ids, for the "history" strip in the simulator. */
  path: string[];
  product_id: string | null;
  po_no: string | null;
  /** Wrong PIN attempts this session. Three strikes and the session closes. */
  tries: number;
  /** Orders confirmed during this session (ids only — the UI shows them). */
  received: string[];
  closed: boolean;
};

export function dial(): UssdSession {
  return {
    role: null,
    path: [],
    product_id: null,
    po_no: null,
    tries: 0,
    received: [],
    closed: false,
  };
}

const ugx = (n: number) => n.toLocaleString("en-UG");

function menu(id: string, title: string, lines: string[], options: UssdOption[]): UssdScreen {
  return { id, mode: "CON", lines: [title, "", ...lines], options, input: null, writes: null };
}

function end(id: string, lines: string[]): UssdScreen {
  return { id, mode: "END", lines, options: [{ key: "0", label: "Dial again" }], input: null, writes: null };
}

/** The screen for a session, computed from the world so numbers are live. */
export function screenOf(world: UssdWorld, s: UssdSession): UssdScreen {
  switch (s.path[s.path.length - 1] ?? "who") {
    case "who":
      return menu(
        "who",
        `${world.shop_name} ${USSD_CODE}`,
        ["1. Shop owner", "2. Cashier", "3. Supplier", "4. Boda rider"],
        [
          { key: "1", label: "Owner" },
          { key: "2", label: "Cashier" },
          { key: "3", label: "Supplier" },
          { key: "4", label: "Boda rider" },
        ],
      );

    case "owner":
    case "cashier": {
      const options: UssdOption[] = [
        { key: "1", label: "Check stock" },
        { key: "2", label: "Confirm delivery" },
        { key: "3", label: "Daily sales" },
        { key: "0", label: "Exit" },
      ];
      return menu(
        s.role ?? "owner",
        s.role === "cashier" ? "HAX Staff Menu" : "HAX Owner Menu",
        ["1. Check stock", "2. Confirm delivery", "3. Daily sales", "0. Exit"],
        options,
      );
    }

    case "supplier":
      return menu(
        "supplier",
        "HAX Supplier Desk",
        [
          `Open orders: ${world.orders.length}`,
          "1. My orders",
          "2. Confirm delivery PIN",
          "0. Exit",
        ],
        [
          { key: "1", label: "My orders" },
          { key: "2", label: "Confirm delivery" },
          { key: "0", label: "Exit" },
        ],
      );

    case "rider":
      return menu(
        "rider",
        "HAX Delivery Desk",
        ["1. Today's drops", "2. Confirm delivery PIN", "0. Exit"],
        [
          { key: "1", label: "Today's drops" },
          { key: "2", label: "Confirm delivery" },
          { key: "0", label: "Exit" },
        ],
      );

    case "stock": {
      const shown = world.products.slice(0, 5);
      return menu(
        "stock",
        "CHECK STOCK",
        [
          ...shown.map((p, i) => `${i + 1}. ${trim(p.name, 16)} ${p.on_hand}`),
          "0. Back",
        ],
        [
          ...shown.map((p, i) => ({ key: String(i + 1), label: trim(p.name, 16) })),
          { key: "0", label: "Back" },
        ],
      );
    }

    case "stock_detail": {
      const p = world.products.find((x) => x.id === s.product_id);
      if (!p) return end("stock_gone", ["Item not found.", "Dial again."]);
      const low = p.on_hand <= p.reorder_level;
      return menu(
        "stock_detail",
        trim(p.name, 18).toUpperCase(),
        [
          `${p.sku} · on hand ${p.on_hand}`,
          `Price UGX ${ugx(p.price)}`,
          low ? "LOW STOCK — reorder" : "Stock OK",
          "",
          "0. Back",
        ],
        [{ key: "0", label: "Back" }],
      );
    }

    case "orders": {
      if (world.orders.length === 0) {
        return menu("orders", "MY ORDERS", ["No open orders.", "0. Back"], [
          { key: "0", label: "Back" },
        ]);
      }
      return menu(
        "orders",
        "OPEN DELIVERIES",
        [
          ...world.orders.slice(0, 3).map((o, i) => `${i + 1}. ${o.po_no} UGX ${ugx(o.total)}`),
          "0. Back",
        ],
        [
          ...world.orders.slice(0, 3).map((o, i) => ({ key: String(i + 1), label: o.po_no })),
          { key: "0", label: "Back" },
        ],
      );
    }

    case "po_pick": {
      const orders = world.orders.slice(0, 3);
      if (orders.length === 0) {
        return end("po_none", ["No delivery is waiting.", "Nothing to confirm."]);
      }
      return {
        ...menu(
          "po_pick",
          "WHICH DELIVERY?",
          [
            ...orders.map((o, i) => `${i + 1}. ${trim(o.supplier_name, 14)}`),
            "0. Back",
          ],
          [
            ...orders.map((o, i) => ({ key: String(i + 1), label: trim(o.supplier_name, 14) })),
            { key: "0", label: "Back" },
          ],
        ),
      };
    }

    case "pin": {
      const o = world.orders.find((x) => x.po_no === s.po_no);
      return {
        ...menu(
          "pin",
          "DELIVERY PIN",
          [
            `${o?.po_no ?? "PO"} · ${o?.item_count ?? 0} items`,
            `UGX ${ugx(o?.total ?? 0)}`,
            "",
            "Enter the 6-digit PIN",
            "on the delivery note",
            s.tries > 0 ? `Attempt ${s.tries + 1} of 3` : "",
          ].filter(Boolean),
          [
            { key: "back", label: "Cancel" },
          ],
        ),
        input: "pin",
      };
    }

    case "pin_ok": {
      const o = world.orders.find((x) => x.po_no === s.po_no);
      return end("pin_ok", confirmationLines(s, o));
    }

    case "pin_wrong":
      return end("pin_wrong", [
        "TOO MANY TRIES",
        "Delivery NOT confirmed.",
        "",
        "The owner has been alerted.",
      ]);

    case "sales": {
      const t = world.today;
      if (s.role === "cashier") {
        return menu(
          "sales",
          "MY SALES TODAY",
          [
            `${t.receipts} receipts`,
            `Takings UGX ${ugx(t.takings)}`,
            "",
            "Profit is hidden on",
            "staff handsets.",
            "0. Back",
          ],
          [{ key: "0", label: "Back" }],
        );
      }
      return menu(
        "sales",
        "SALES TODAY",
        [
          `Takings UGX ${ugx(t.takings)}`,
          `${t.receipts} receipts`,
          `Gross profit UGX ${ugx(t.profit)}`,
          t.top_item ? `Top: ${trim(t.top_item, 16)}` : "",
          "0. Back",
        ].filter(Boolean),
        [{ key: "0", label: "Back" }],
      );
    }

    case "drops":
      return end("drops", [
        "TODAY'S DROPS",
        `${world.orders.length} delivery${world.orders.length === 1 ? "" : "s"} open`,
        world.orders[0] ? `Next: ${world.orders[0].po_no}` : "Nothing assigned yet.",
        "",
        "Call the shop for the PIN.",
      ]);

    case "bye":
      return end("bye", ["Session ended.", "No changes made."]);

    default:
      return end("bye", ["Session ended."]);
  }
}

/** Cut a name at a word-ish boundary so USSD text does not run off the screen. */
export function trim(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd();
}

const push = (s: UssdSession, id: string): UssdSession => ({ ...s, path: [...s.path, id] });

/**
 * One keypress, or one free-text value when the current screen expects input.
 * Unknown keys re-render the same screen, exactly like a real gateway.
 */
export function press(world: UssdWorld, s: UssdSession, key: string): UssdSession {
  if (s.closed) return s;
  const here = screenOf(world, s);
  if (here.mode === "END") return { ...s, closed: true };

  // Free text (a PIN) — never echoed back.
  if (here.input === "pin") {
    const order = world.orders.find((o) => o.po_no === s.po_no);
    if (key.toLowerCase() === "back" || key === "0") {
      return { ...s, path: [...s.path.slice(0, -1)] };
    }
    if (!order) return { ...s, path: [...s.path, "pin_wrong"], closed: true };
    if (key === order.pin) {
      return {
        ...push(s, "pin_ok"),
        received: [...s.received, order.po_no],
      };
    }
    const tries = s.tries + 1;
    if (tries >= 3) return { ...s, tries, path: [...s.path, "pin_wrong"], closed: true };
    return { ...s, tries };
  }

  switch (here.id) {
    case "who":
      if (key === "1" || key === "2") return { ...push(s, key === "1" ? "owner" : "cashier"), role: key === "1" ? "owner" : "cashier" };
      if (key === "3") return { ...push(s, "supplier"), role: "supplier" };
      if (key === "4") return { ...push(s, "rider"), role: "rider" };
      return s;

    case "owner":
    case "cashier":
      if (key === "1") return push(s, "stock");
      if (key === "2") return push(s, "po_pick");
      if (key === "3") return push(s, "sales");
      if (key === "0") return push(s, "bye");
      return s;

    case "supplier":
      if (key === "1") return push(s, "orders");
      if (key === "2") return push(s, "po_pick");
      if (key === "0") return push(s, "bye");
      return s;

    case "rider":
      if (key === "1") return push(s, "drops");
      if (key === "2") return push(s, "po_pick");
      if (key === "0") return push(s, "bye");
      return s;

    case "stock": {
      if (key === "0") return back(s);
      const p = world.products[Number(key) - 1];
      if (!p) return s;
      return { ...push(s, "stock_detail"), product_id: p.id };
    }

    case "stock_detail":
      return back(s);

    case "orders":
      return key === "0" ? back(s) : s;

    case "po_pick": {
      if (key === "0") return back(s);
      const o = world.orders[Number(key) - 1];
      if (!o) return s;
      return { ...push(s, "pin"), po_no: o.po_no, tries: 0 };
    }

    case "sales":
      return back(s);

    default:
      return s;
  }
}

/** Pop one screen; if that would leave the tree, close the session. */
export function back(s: UssdSession): UssdSession {
  if (s.path.length <= 1) return { ...s, path: ["who"] };
  return { ...s, path: s.path.slice(0, -1) };
}

/** A one-line rendering, the way a gateway logs a session. */
export function transcript(world: UssdWorld, s: UssdSession): string {
  const screen = screenOf(world, s);
  return `${screen.mode} ${screen.lines.join(" / ")}`;
}

/**
 * The WhatsApp bot reads typed words instead of keypresses. It maps a free-text
 * message onto the same keypress tree so both channels stay one product.
 * Returns null when the text is not understood and the bot should show help.
 */
export function whatsappIntent(text: string, world: UssdWorld): string | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (/^(hi|hey|hello|habari|start|menu|help|\?)$/.test(t)) return "menu";
  if (/(stock|stook|omuwendo|how many|available|do we have|tulina)/.test(t)) {
    // Match on any meaningful word of the name, not just the first: "sugar"
    // must find "Kabuye Sugar 1kg", and "panadol" must find "Panadol 10s".
    const hit = world.products.find((p) => {
      const words = p.name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
      return words.some((w) => t.includes(w)) || t.includes(p.sku.toLowerCase());
    });
    return hit ? `stock:${hit.id}` : "stock";
  }
  if (/(sales|today|mauzo|takings)/.test(t)) return "sales";
  if (/(pin|delivery|deliver|delivered|muzigo)/.test(t)) return "delivery";
  if (/(debt|ebanja|ebbanja|kwewola|kukopa|loan|balance)/.test(t)) return "debt";
  if (/(price|bei)/.test(t)) return "price";
  return null;
}

export const WHATSAPP_SAMPLES = [
  "Hi",
  "Do we have sugar?",
  "Sales today",
  "How much do I owe?",
  "Confirm delivery",
];

/* -------------------------------------------------------------------------- */
/* WhatsApp                                                                   */
/* -------------------------------------------------------------------------- */

export type WaReply = {
  lines: string[];
  options: UssdOption[];
  /** The bot just confirmed a delivery — the caller writes this to the audit log. */
  received_po: string | null;
};

/**
 * WhatsApp is the same bot with a keyboard and no 182-character limit, so it
 * answers with sentences rather than menus. It still refuses to show profit to
 * a cashier: the channel changes, the permission does not.
 */
export function whatsappReply(
  world: UssdWorld,
  text: string,
  role: CallerRole = "owner",
): WaReply {
  const t = text.trim().toLowerCase();
  const ugx2 = (n: number) => `UGX ${n.toLocaleString("en-UG")}`;
  const help: UssdOption[] = [
    { key: "stock", label: "Check stock" },
    { key: "sales", label: "Sales today" },
    { key: "delivery", label: "Confirm delivery" },
    { key: "debt", label: "Debt book" },
  ];

  // Pending PIN entry: "pin123456", "123456" while a delivery is queued.
  const pinMatch = t.match(/\b(\d{6})\b/);
  if (pinMatch && world.orders.length > 0) {
    const order = world.orders[0];
    if (pinMatch[1] === order.pin) {
      return {
        lines: [
          `✅ *${order.po_no} confirmed*`,
          `${order.supplier_name} · ${order.item_count} items · ${ugx2(order.total)}`,
          "",
          "Stock levels and the supplier ledger are updated. The EFRIS queue got the purchase note.",
        ],
        options: help,
        received_po: order.po_no,
      };
    }
    return {
      lines: [`That PIN does not match ${order.po_no}.`, "Check the delivery note and try again."],
      options: [],
      received_po: null,
    };
  }

  const intent = whatsappIntent(text, world);

  if (!intent || intent === "menu") {
    return {
      lines: [
        `👋 *${world.shop_name}* · ${world.branch_name}`,
        "Ask me in English or Luganda:",
        "",
        "• _Do we have sugar?_",
        "• _Sales today_",
        "• _Confirm delivery_",
        "• _How much do I owe?_",
      ],
      options: help,
      received_po: null,
    };
  }

  if (intent.startsWith("stock:")) {
    const p = world.products.find((x) => x.id === intent.slice(6));
    if (!p) return { lines: ["I could not find that item."], options: help, received_po: null };
    const low = p.on_hand <= p.reorder_level;
    return {
      lines: [
        `📦 *${p.name}*`,
        `${p.on_hand} ${low ? "left — reorder now" : "in stock"}`,
        `Selling at ${ugx2(p.price)}`,
        `${p.sku} · reorder level ${p.reorder_level}`,
      ],
      options: help,
      received_po: null,
    };
  }

  if (intent === "stock") {
    return {
      lines: [
        "📦 *Stock right now*",
        ...world.products.slice(0, 6).map((p) => `• ${p.name} — ${p.on_hand}`),
        "",
        "Type an item name for the price.",
      ],
      options: help,
      received_po: null,
    };
  }

  if (intent === "sales") {
    const s = world.today;
    const lines =
      role === "cashier"
        ? [
            `🧾 *Today* · ${s.receipts} receipts`,
            `Takings ${ugx2(s.takings)}`,
            "_Profit is not shown on staff accounts._",
          ]
        : [
            `🧾 *Today* · ${s.receipts} receipts`,
            `Takings ${ugx2(s.takings)}`,
            `Gross profit ${ugx2(s.profit)}`,
            s.top_item ? `Best seller: ${s.top_item}` : "",
          ].filter(Boolean);
    return { lines, options: help, received_po: null };
  }

  if (intent === "delivery") {
    const order = world.orders[0];
    if (!order) {
      return { lines: ["No delivery is waiting right now."], options: help, received_po: null };
    }
    return {
      lines: [
        `🚚 *${order.po_no}* from ${order.supplier_name}`,
        `${order.item_count} items · ${ugx2(order.total)}`,
        "",
        "Reply with the 6-digit PIN from the delivery note.",
      ],
      options: [],
      received_po: null,
    };
  }

  if (intent === "debt" || intent === "price") {
    return {
      lines: [
        `💸 *Debt book*`,
        `${ugx2(world.debt_total)} owed to you across the book.`,
        "",
        "Open Ledgers → Ebanja for the names.",
      ],
      options: help,
      received_po: null,
    };
  }

  return { lines: ["I did not catch that. Try _sales today_ or _stock_."], options: help, received_po: null };
}

/**
 * The confirmation screen must survive the world refreshing under it: once a
 * delivery is received the purchase order leaves the open-orders list, so the
 * text is rebuilt from the session, not from the world.
 */
export function confirmationLines(session: UssdSession, order?: UssdOrder): string[] {
  const po = order?.po_no ?? session.po_no ?? "";
  const items = order?.item_count ?? 0;
  const total = order?.total ?? 0;
  return [
    "DELIVERY CONFIRMED ✓",
    `${po} received`,
    `${items} items · UGX ${ugx(total)}`,
    "",
    "Stock and the ledger are",
    "updated on the shop phone.",
  ];
}
