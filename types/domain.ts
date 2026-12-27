/**
 * Row shapes shared by Postgres (supabase/migrations) and IndexedDB (lib/db).
 * Field names are snake_case on purpose: a local row can be POSTed to PostgREST
 * without a mapping layer, which removes a whole class of sync bugs.
 */
import type {
  AuditAction,
  CreditEntryType,
  EfrisStatus,
  EscrowStatus,
  ExpenseCategory,
  MomoMessageStatus,
  Permission,
  MomoProvider,
  PaymentMethod,
  SaleStatus,
  StockMovementType,
  SyncStatus,
  TaxKind,
  UserRole,
} from "@/lib/domain";
import type { TaxBasis, TaxClass, TaxScope } from "@/lib/tax/engine";
import type { ShopFeatureConfig } from "@/lib/features/config";

/** Every mutable, syncable row carries this block. */
export type SyncColumns = {
  /** Server truth marker for the offline queue. */
  sync_status: SyncStatus;
  /** Optimistic-concurrency counter — server rejects stale writes. */
  version: number;
  created_at: string;
  updated_at: string;
  /** Soft delete: rows are never hard-deleted after a sale references them. */
  deleted_at: string | null;
  /** Device that last wrote this row (audit + conflict diagnosis). */
  last_device_id: string | null;
};

/**
 * The **eleven** categories a shop can be. The category is not just a label: it
 * decides which modules the counter runs (`lib/categories/registry.ts`) — expiry
 * and batches for a pharmacy, sizes and colours for a boutique, tickets for a
 * salon, the float for an agent — and which starter catalogue onboarding seeds.
 *
 * This is the only declaration of the union. Everything else — the registry, the
 * onboarding grid, the settings card, the SQL enum — reads from here, because a
 * second copy drifts the first time a category is added.
 */
export const BUSINESS_CATEGORIES = [
  "retail",
  "pharmacy",
  "hardware",
  "boutique",
  "wholesale",
  "agro_inputs",
  "food_beverage",
  /** Service shapes: a chair, a workbench, a float. See lib/categories/registry.ts. */
  "salon",
  "workshop",
  "momo_agent",
  /** Goods *and* services — the owner picks the modules. */
  "hybrid",
] as const;
export type BusinessCategory = (typeof BUSINESS_CATEGORIES)[number];
/** Historical name for the same union — one column, one meaning. */
export type BusinessType = BusinessCategory;

export type PlanCode = "starter" | "growth" | "pro";
export type PlanStatus = "trial" | "active" | "past_due" | "cancelled";

/**
 * Everything a business configures about itself. Stored as JSONB so a new
 * setting ships without a migration, but typed here so the UI cannot invent
 * keys or read a string where a number belongs.
 */
export type BusinessSettings = {
  /** Default UI language for staff who have not chosen one. */
  locale?: string;
  /** Printed at the bottom of every receipt. */
  receipt_footer?: string;
  /** Where customer money lands. */
  collection?: {
    method: "mtn_momo" | "airtel_money";
    number: string;
    merchant_code?: string | null;
  };
  /** Category presets the owner confirmed during onboarding. */
  presets?: {
    expiry: boolean;
    batches: boolean;
    variants: boolean;
    bulk_to_unit: boolean;
  };
  /**
   * Feature modules the owner switched on, on top of their category's
   * essentials. Unknown ids are ignored on read (`resolveModules`), so an older
   * build opening a newer settings blob simply shows fewer panels.
   */
  addons?: string[];
  /**
   * The shop's feature switchboard: the fifteen features the owner switched on
   * and the allow-list the plan entitles. Absent on a shop that predates the
   * registry — `ensureFeatureConfig()` seeds it from the category on load, and a
   * switch only ever hides UI, never deletes a row.
   */
  featureConfig?: ShopFeatureConfig;
  /** True once the wizard has been completed (or explicitly skipped). */
  onboarding_complete?: boolean;
  /**
   * How much a cashier may knock off a bill without asking, in whole shillings.
   * Anything above needs a manager's PIN (see `discountDecision`).
   */
  discount_limit?: number;
  /**
   * Is the counter phone shared? On means it locks behind the PIN pad whenever
   * nobody is signed in, and every handover is a recorded session.
   */
  shared_device?: boolean;
  /** Ask a manager before a void, even for a cashier who normally may void. */
  require_void_approval?: boolean;
  /**
   * The QR menu, lead capture and SMS wallet.
   *
   * Kept in one object because the whole module is optional and plan-gated: a
   * shop on the base plan has no `marketing` key at all, and every reader treats
   * a missing object as "off" rather than "default on".
   */
  marketing?: MarketingSettings;
  /** Free-text notes the owner keeps on the business. */
  [key: string]: unknown;
};

/** What the owner configures for the QR menu, rewards and SMS campaigns. */
export type MarketingSettings = {
  /** The module's own switch, on top of the plan gate. */
  enabled?: boolean;
  /** The public menu's address segment: `/m?b=<slug>`. Derived from the name. */
  slug?: string;
  /** What the welcome card offers — "a FREE soft drink", "10% off". */
  reward_label?: string;
  /** How long a claim code lives, in days. */
  reward_expiry_days?: number;
  /** The sender ID shown on the handset. */
  sms_sender_id?: string;
  /** The wallet the campaign builder spends from. */
  sms_credits_balance?: number;
  /**
   * Hours when a blast is not allowed to leave, in 24h local time. Defaults to
   * 21 → 7: a marketing SMS at 02:00 is how an opt-out is born.
   */
  quiet_hours?: { start: number; end: number };
  /** Publish the menu automatically whenever a price or availability changes. */
  auto_publish?: boolean;
};

/** Where a CRM customer came from. */
export const MARKETING_SOURCES = ["QR_SCAN", "TILL_CREDIT", "MANUAL_ENTRY"] as const;
export type MarketingSource = (typeof MARKETING_SOURCES)[number];

/**
 * A station a QR code can point at — a table, a barber chair, a wash bay, a
 * reception counter. The `code` is what the URL carries, so staff can see where
 * the scan came from without asking.
 */
export type QrStation = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  name: string;
  kind: QrStationKind;
  /** URL-safe, unique per business: "table-1", "chair-3", "counter". */
  code: string;
  is_active: boolean;
  /** How many scans this code has taken, written by the public page. */
  scan_count: number;
};

export const QR_STATION_KINDS = ["counter", "table", "chair", "bay", "room"] as const;
export type QrStationKind = (typeof QR_STATION_KINDS)[number];

/** A one-time welcome reward, issued by a QR claim and spent at the till. */
export type RewardRedemption = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  customer_id: string;
  customer_name: string;
  /** Printed on the handset as `HAX-4K9`: six characters, prefixed for staff. */
  code: string;
  reward_label: string;
  status: RewardStatus;
  issued_at: string;
  expires_at: string;
  redeemed_at: string | null;
  /** The operator who took the code, and the drawer it came out of. */
  redeemed_by: string | null;
  redeemed_by_name: string | null;
  shift_id: string | null;
  /** Which QR station issued it, when the scan carried one. */
  station_code: string | null;
};

export const REWARD_STATUSES = ["ACTIVE", "REDEEMED", "EXPIRED"] as const;
export type RewardStatus = (typeof REWARD_STATUSES)[number];

/** One campaign: the copy, who gets it, and what it cost. */
export type SmsCampaign = SyncColumns & {
  id: string;
  business_id: string;
  name: string;
  /** The template id, or `custom`. */
  template: string;
  body: string;
  audience: SmsAudience;
  status: SmsCampaignStatus;
  /** ISO timestamp when it should leave, if scheduled. */
  scheduled_at: string | null;
  sent_at: string | null;
  recipients: number;
  segments: number;
  credits: number;
  /** Why it was blocked, when it was. */
  blocked_reason: string | null;
  created_by: string;
  created_by_name: string;
};

export const SMS_CAMPAIGN_STATUSES = ["DRAFT", "SCHEDULED", "SENT", "BLOCKED"] as const;
export type SmsCampaignStatus = (typeof SMS_CAMPAIGN_STATUSES)[number];

export const SMS_AUDIENCES = [
  "all_opted_in",
  "first_time",
  "regulars",
  "inactive_14",
  "inactive_30",
  "birthday_today",
  "birthday_week",
] as const;
export type SmsAudience = (typeof SMS_AUDIENCES)[number];

/**
 * One handset's copy of a campaign.
 *
 * Kept per recipient so a failed send is a row with an error, not a number in a
 * summary nobody can chase, and so "did Kato get it?" has an answer.
 */
export type SmsMessage = SyncColumns & {
  id: string;
  business_id: string;
  /** Null for the transactional welcome SMS, which belongs to no campaign. */
  campaign_id: string | null;
  customer_id: string | null;
  phone: string;
  body: string;
  status: SmsMessageStatus;
  provider: string;
  provider_ref: string | null;
  error: string | null;
  sent_at: string | null;
};

export const SMS_MESSAGE_STATUSES = ["QUEUED", "SENT", "FAILED", "SKIPPED"] as const;
export type SmsMessageStatus = (typeof SMS_MESSAGE_STATUSES)[number];

/**
 * One item as the public page draws it.
 *
 * Prices and availability are **snapshotted at publish**, because the customer's
 * phone has no access to the shop's IndexedDB and a menu must not lie about what
 * a thing costs today.
 */
export type PublicMenuItem = {
  id: string;
  name: string;
  description: string | null;
  /** Whole UGX, the branch's selling price. */
  price: number;
  category_id: string | null;
  category_name: string;
  emoji: string | null;
  photo_url: string | null;
  /** False when the shelf is empty or the owner hid it at the counter. */
  available: boolean;
  /** A service (haircut, wash) rather than a packet off the shelf. */
  is_service: boolean;
  /**
   * The sides and upgrades this dish asks about, frozen at publish time.
   *
   * Frozen like the price: the guest's phone cannot read the shop's catalogue,
   * and a group edited mid-service must not change what a guest is looking at
   * while they tap it. Empty means the dish goes straight into the order.
   */
  choice_groups: ChoiceGroup[];
};

/** Everything the public menu needs, in one object — one read, no N+1. */
export type PublicMenuPayload = {
  version: 1;
  slug: string;
  business_id: string;
  business_name: string;
  logo_emoji: string | null;
  logo_url: string | null;
  district: string | null;
  /**
   * The branch the QR code belongs to, so a guest's order lands in the right
   * kitchen. Null only for a shop published before branches were carried on the
   * menu — ordering is then closed rather than guessed at.
   */
  branch_id: string | null;
  branch_name: string | null;
  currency: "UGX";
  /** The welcome offer, and how long a claim lasts. */
  reward_label: string | null;
  reward_expiry_days: number;
  items: PublicMenuItem[];
  stations: { code: string; name: string; kind: QrStationKind }[];
  published_at: string;
};

/** The menu a customer's phone reads. One row per shop, rewritten on publish. */
export type PublicMenu = SyncColumns & {
  id: string;
  business_id: string;
  slug: string;
  /** The whole menu as the public page needs it, in one read. */
  payload: PublicMenuPayload;
  published_at: string;
  published_by: string | null;
  item_count: number;
};

export type Business = {
  id: string;
  name: string;
  legal_name: string | null;
  /** URA Tax Identification Number — printed on receipts when present. */
  tin: string | null;
  category: BusinessCategory;
  /**
   * What this shop calls the person at the counter — "Cashier", "Bartender",
   * "Dispenser". Defaulted from the category at onboarding and editable in
   * settings (`lib/staff/titles.ts` owns the vocabulary).
   */
  operator_label?: string | null;
  currency: "UGX";
  timezone: string;
  district: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  owner_user_id: string;
  logo_emoji: string;
  /** Optional uploaded mark; when set it wins over the emoji everywhere. */
  logo_url: string | null;
  efris_enabled: boolean;
  efris_device_id: string | null;
  /** Business can close the day at a set time for cash-ups. */
  closing_time: string | null;
  plan: PlanCode;
  plan_status: PlanStatus;
  trial_ends_at: string | null;
  settings: BusinessSettings;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type Branch = {
  id: string;
  business_id: string;
  name: string;
  code: string;
  address: string | null;
  district: string | null;
  phone: string | null;
  is_default: boolean;
  opens_at: string | null;
  closes_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type UserRoleRecord = SyncColumns & {
  id: string;
  business_id: string;
  /** null = access to every branch (owner/manager). */
  branch_id: string | null;
  user_id: string;
  full_name: string;
  phone: string;
  role: UserRole;
  /** Last two characters, for the owner's "Passkey ••t7". Never the secret. */
  pin_hint: string | null;
  /**
   * The stored secret. Columns keep their `pin_*` names so existing rows, sync
   * payloads and audit exports stay readable; `pin_algo` says which kind:
   *
   *   · `pbkdf2-sha256` — a passkey (six or more characters), hashed with Web
   *     Crypto and a random per-person salt;
   *   · absent or `sha256-chain-v1` — a legacy four-digit PIN hash, accepted
   *     once so a shop can upgrade at its own pace, then replaced.
   *
   * Null means "no secret set yet": the person can only be switched to from an
   * already-unlocked screen.
   */
  pin_hash?: string | null;
  pin_salt?: string | null;
  pin_iterations?: number | null;
  pin_updated_at?: string | null;
  /** `pbkdf2-sha256` for a passkey; absent/`sha256-chain-v1` for a legacy PIN. */
  pin_algo?: string | null;
  /** Wrong attempts since the last success, and the resulting lock. */
  failed_pin_attempts?: number;
  pin_locked_until?: string | null;
  /**
   * What THIS person is called at the counter ("Head Bartender", "Pharmacist").
   * Empty means "use the shop's operator label", which comes from the category.
   */
  job_title?: string | null;
  /**
   * Per-person exceptions to the role matrix: what they may do beyond it, and
   * what they may not do despite it. Applied by `lib/rbac.ts`; a revocation
   * always wins.
   */
  permission_overrides?: { granted: Permission[]; revoked: Permission[] } | null;
  is_active: boolean;
  /**
   * This person's chosen UI language (a code from locales/languages.ts).
   * A preference, not a permission — synced so a second phone keeps it.
   */
  locale: string | null;
  last_seen_at: string | null;
};

export type Category = SyncColumns & {
  id: string;
  business_id: string;
  name: string;
  name_lg: string | null;
  emoji: string | null;
  color: string | null;
  sort_order: number;
};

export type ProductUnit =
  | "pcs"
  | "kg"
  | "g"
  | "litre"
  | "ml"
  | "box"
  | "crate"
  | "pack"
  | "tablet"
  | "roll"
  | "bag"
  /**
   * Hospitality selling units. A plate is not a "pcs": the word on the tile, the
   * receipt and the menu is what the customer ordered, and a bar that prints
   * "1 pcs" for a shot has told the counter nothing about the drink.
   */
  | "plate"
  | "portion"
  | "dish"
  | "bowl"
  | "platter"
  | "glass"
  | "shot"
  | "bottle"
  | "jug"
  | "can"
  /** Kitchen units — what a cook buys, weighs and ladles. */
  | "bunch"
  | "tray"
  | "sack";

/** The units a finished dish or drink is sold in. */
export const MENU_UNITS = [
  "plate",
  "portion",
  "dish",
  "bowl",
  "platter",
  "glass",
  "shot",
  "bottle",
  "jug",
  "can",
  "pcs",
] as const;
export type MenuUnit = (typeof MENU_UNITS)[number];

/** The units a raw material is bought, stored and written into a recipe in. */
export const KITCHEN_UNITS = [
  "kg",
  "g",
  "litre",
  "ml",
  "pcs",
  "crate",
  "sack",
  "bunch",
  "tray",
  "bag",
] as const;
export type KitchenUnit = (typeof KITCHEN_UNITS)[number];

/**
 * What a row is *for* in a kitchen shop.
 *
 * `menu` is what the till sells (a plate, a bottle). `ingredient` is raw stock
 * that is never sold on its own: 5 kg of chicken goes into a grilled chicken,
 * and if it appeared on the till a waiter would charge a customer for a kilo of
 * raw meat. Absent means `menu`, so every product written before this field
 * existed keeps selling exactly as it did.
 */
export const PRODUCT_ROLES = ["menu", "ingredient"] as const;
export type ProductRole = (typeof PRODUCT_ROLES)[number];

/**
 * Which door a row belongs to.
 *
 * A restaurant has three kinds of row in one catalogue and they are not
 * interchangeable — this is the line the whole app reasons about:
 *
 *   · `MENU_ITEM` — a prepared dish, a main sauce, a combo. **Front door only.**
 *     The till sells it, the guest's phone shows it, and its ingredients were
 *     bought behind the scenes. It is never "received" as a delivery, because a
 *     plate of grilled chicken does not arrive on a lorry.
 *   · `BAR_RETAIL_ITEM` — a sealed drink. **Both doors.** The till sells it, the
 *     guest's phone shows it, and it *is* received, by the crate or the bottle,
 *     so its shelf count is real.
 *   · `RAW_INGREDIENT` — meat, rice, oil, charcoal. **Back door only.** It is
 *     bought, recorded as kitchen COGS and cooked; it can never be rung up or
 *     shown to a customer, in any state, by any screen.
 *
 * Absent on a row means "derive it": `lib/menu/kitchen.ts#itemRoleOf` reads the
 * legacy `role` plus the unit and stock flags, so every row written before this
 * field existed lands on the right side of the wall.
 */
export const ITEM_ROLES = ["MENU_ITEM", "BAR_RETAIL_ITEM", "RAW_INGREDIENT"] as const;
export type ItemRole = (typeof ITEM_ROLES)[number];

/**
 * One choice a guest may make on a dish — the side, the drink, the upgrade.
 *
 * `price_ugx` is an **extra**, not a price: Matooke at 0 changes nothing, Chips
 * at 2 000 adds two thousand to the plate. The till adds the chosen extras to
 * the dish's own price, so a price rise on the plate moves the whole combination.
 */
export type ChoiceOption = {
  id: string;
  name: string;
  price_ugx: number;
  /**
   * Is there any of it left today? Absent = yes, because every option written
   * before this field existed is one the shop still serves.
   *
   * This is the kitchen's answer, not a stock count: "Matooke is finished" is
   * said at the pass, and it must reach the till tile and the guest's phone in
   * the same breath. A disabled option is shown, greyed and unsellable — deleting
   * it would lose the fact that it is on the menu at all.
   */
  available?: boolean;
};

/**
 * A group of choices on one dish — "Choose your side", "Choose up to 2".
 *
 * `min_select`/`max_select` are what makes the group a rule rather than a menu:
 * 0 means the guest may skip it, 1 means exactly one is required, 2 caps a
 * "pick two" plate. A group with no options is not saved.
 */
export type ChoiceGroup = {
  id: string;
  title: string;
  min_select: number;
  max_select: number;
  options: ChoiceOption[];
};

/** Uganda VAT treatment: standard 18%, zero-rated (exports), or exempt. */
export type VatClass = "standard" | "zero_rated" | "exempt";

export const PRODUCT_CONDITIONS = ["new", "used_a", "used_b", "used_c", "defective", "scrap"] as const;
export type ProductCondition = (typeof PRODUCT_CONDITIONS)[number];

export type Product = SyncColumns & {
  id: string;
  business_id: string;
  sku: string;
  barcode: string | null;
  name: string;
  name_lg: string | null;
  category_id: string | null;
  supplier_id: string | null;
  /** The package the product is bought in ("kg", "bag", "pcs"…). */
  unit: ProductUnit;
  /**
   * The unit every stock number for this product is counted in: the smallest
   * one the shop can sell (g for sugar sold by the quarter, pcs for a crate of
   * soda). Stored explicitly so a 50 kg sack product can be kept in grams
   * without anyone having to re-derive it from `unit` at the till.
   */
  base_unit: ProductUnit;
  /** All money is a whole-shilling integer (UGX has no minor unit). */
  cost_price: number;
  sell_price: number;
  wholesale_price: number | null;
  tax_rate: number;
  /**
   * How URA treats this product. Kept explicit rather than inferred from
   * tax_rate, because "0%" means two very different things: exempt (no VAT,
   * no credit) and zero-rated (0% but still taxable and creditable).
   */
  vat_class: VatClass;
  track_stock: boolean;
  reorder_level: number;
  expiry_tracked: boolean;
  emoji: string | null;
  is_active: boolean;
  /**
   * How the same bottle is priced depending on how it leaves the shop: warm off
   * the shelf, cold from the chiller, or opened at the bar. It is a **price
   * list, not stock**: every condition draws down the one base-piece count, so
   * a cold soda and a warm soda are the same inventory row.
   *
   * Absent or empty means the shop prices one way, which is what every product
   * that is not a drink does.
   */
  serving_prices?: ServingPrice[];
  /**
   * Returnable-empty deposit, in UGX **per base piece** (one bottle, one crate
   * of 24, one gas cylinder). Zero/absent means nothing comes back.
   *
   * It is charged only on a warm takeaway line when the drink is priced by
   * condition — a soda opened at the bar does not leave with a crate.
   */
  deposit_ugx?: number;
  /**
   * The physical place this product lives — a `ShelfLocation.id`. Absent means
   * the shop has not said where it is, and no badge is drawn.
   */
  shelf_location_id?: string | null;
  /**
   * What this unit *is*, not what it does: a sealed new phone, a graded used one
   * taken in against a new sale, or a defective unit parked in the RMA bin after
   * a warranty swap. Absent means new — every product that existed before this
   * field was written is a new one.
   */
  condition?: ProductCondition | null;
  /**
   * The promise that goes with this product. When it is set, the till asks for
   * the IMEI/serial of every unit sold and issues a warranty record for it.
   */
  warranty_policy_id?: string | null;
  /**
   * How many **base units** of it are on the shop floor right now, and how many
   * are still in the store room. Together they are the branch's stock level:
   * `qty_on_shelf + qty_in_store = stock_levels.quantity`.
   *
   * `qty_in_store` is a cache written with `qty_on_shelf` by the same act; the
   * stock level is still the truth. Absent = the shop does not split its stock,
   * and the restock alert stays silent.
   */
  qty_on_shelf?: number | null;
  qty_in_store?: number | null;
  /**
   * The shelf refill point, in base units. At or below this number the stock
   * screen says "move stock from Store to <bin>" — a message about *placement*,
   * never a stock movement: the units already belong to the branch.
   */
  shelf_min_qty?: number | null;
  /**
   * Shown on the public QR menu. Absent means "not yet decided": the publisher
   * treats a product with no answer as visible, so a shop that turns the module
   * on for the first time sees its real menu rather than an empty one, and the
   * owner hides what should not be public.
   */
  show_on_qr_menu?: boolean;
  /**
   * Menu item or raw material. Absent = `menu`, because everything that existed
   * before the kitchen split was something the till had to be able to sell.
   */
  role?: ProductRole;
  /**
   * Which door this row belongs to — see `ItemRole`. Written explicitly by the
   * item form; absent means "derive from `role` and the selling unit".
   */
  item_role?: ItemRole;
  /**
   * The kitchen has run out of it — one tap on the dish, no recipe required.
   * A sold-out dish stays in the catalogue and on the menu, greyed, until the
   * owner turns it back on; deleting it would take its sales history with it.
   */
  sold_out?: boolean;
  /**
   * The choices a guest makes on this dish. Empty or absent = tapping the tile
   * adds it straight to the cart, which is the fast path a bar needs.
   */
  choice_groups?: ChoiceGroup[];
  /** One line under the name on the menu — "served with chapati". */
  menu_description?: string | null;
  /** Optional photo for the public menu; falls back to the product's emoji. */
  menu_photo_url?: string | null;
};

/** How a drink leaves the shop. Ordered as the till shows the chips. */
export type ServingCondition = "WARM_TAKEAWAY" | "CHILLED_COUNTER" | "DINE_IN_BAR";

/**
 * One condition on a product's price list.
 *
 * `price_ugx` is per **one base piece** (bottle, sachet, can) — that is what
 * keeps the stock pool single. `surcharge_ugx` is kept only so the owner can see
 * the uplift they typed ("+500 cold"); it is derived from the price, never added
 * to it, so a stale surcharge cannot charge the customer twice.
 */
export type ServingPrice = {
  condition: ServingCondition;
  /** Whole UGX for one base piece under this condition. */
  price_ugx: number;
  /** Price minus the product's default shelf price, for display. */
  surcharge_ugx: number | null;
  /** A condition the shop offers today. Off = hidden at the till, kept in data. */
  is_active: boolean;
};

export type StockLevel = {
  id: string;
  business_id: string;
  branch_id: string;
  product_id: string;
  /**
   * Base units on the shelf. Always an integer, always the smallest unit the
   * product is sold in (grams for a sack of posho, pieces for a crate of soda).
   * `product_units` turns this number into whatever package a customer asks for.
   */
  quantity: number;
  /** Reorder point for THIS branch, in base units. */
  reorder_level: number;
  /** Weighted average cost of one BASE UNIT, rounded to whole shillings. */
  avg_cost: number;
  /**
   * The same cost held to four decimals (UGX per base unit), because a gram of
   * posho costs 3.6 shillings and rounding that to 4 invents profit.
   */
  avg_cost_per_base_unit: number;
  updated_at: string;
  sync_status: SyncStatus;
};

export type StockMovement = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  product_id: string;
  movement_type: StockMovementType;
  /** Signed base units: +50 000 g received, −250 g sold. */
  quantity: number;
  /** Cost of ONE base unit (UGX, up to 4 dp) at the moment of the movement. */
  unit_cost: number;
  quantity_after: number;
  /** Batch this movement created or drew down, when batch tracking is on. */
  batch_id: string | null;
  reference_type: "sale" | "purchase" | "transfer" | "manual" | "return" | null;
  reference_id: string | null;
  reason: string | null;
  note: string | null;
  created_by: string;
  created_by_name: string;
  occurred_at: string;
  device_id: string | null;
};

export type SaleChannel = "walk_in" | "whatsapp" | "phone_call" | "delivery" | "market_day";

export type PaymentStatus = "paid" | "partial" | "unpaid";

export type Sale = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  receipt_no: string;
  customer_id: string | null;
  customer_name: string | null;
  served_by: string;
  served_by_name: string;
  channel: SaleChannel;
  status: SaleStatus;
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  amount_paid: number;
  balance_due: number;
  payment_status: PaymentStatus;
  cost_total: number;
  /**
   * Of `total`, how much is a refundable empty deposit rather than revenue.
   * Kept apart from `subtotal` so a deposit never inflates the sales figure.
   */
  deposit_total?: number;
  /**
   * Refundable core deposits carried by this bill — a liability, not revenue.
   * Kept apart from `deposit_total` because a core comes back on a different
   * clock (a return window) and is chased by a person, not by the empties queue.
   */
  core_total?: number;
  /**
   * Points spent on this bill, and the money they stood for. Snapshotted on the
   * sale so a receipt reprinted next year still shows what the customer paid in
   * points — and so a void knows exactly how many points to give back.
   */
  loyalty_points_redeemed?: number;
  loyalty_discount_ugx?: number;
  note: string | null;
  sale_at: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  device_id: string | null;
  /**
   * Who has the goods. A kiosk sale is `pickup` by definition and never asks;
   * a hardware depot that sends iron sheets on a boda records `delivery` and the
   * rider, so "it left the shop" is a fact with a name on it. Optional because
   * every sale written before this existed is a pickup.
   */
  fulfilment?: SaleFulfilment;
  /** The rider, driver or shop assistant carrying it. */
  delivered_by?: string | null;
  /**
   * The drawer this bill was rung on. A sale outside a shift cannot happen on
   * the till, so this is what ties a receipt to the cash-up it belongs to —
   * without it, "the drawer is short" has no list of bills behind it.
   */
  shift_id?: string | null;
  /**
   * The person at the till, stamped at the moment of the sale. Usually the same
   * as `served_by`, but a manager approving a void or a hand-over mid-shift
   * makes the two worth keeping apart.
   */
  operator_id?: string | null;
  /** Idempotency key: two devices retrying the same sale create one row. */
  client_uuid: string;
};

export const SALE_FULFILMENTS = ["pickup", "delivery"] as const;
export type SaleFulfilment = (typeof SALE_FULFILMENTS)[number];

export type SaleItem = SyncColumns & {
  id: string;
  sale_id: string;
  business_id: string;
  product_id: string;
  product_name: string;
  /** Packages sold (1 sack, 3 half-kilos) — what the customer asked for. */
  quantity: number;
  /** The package that was sold; null on legacy rows written before tiers. */
  unit_id: string | null;
  /** Its name as printed on the receipt ("Sack 50kg", "Quarter Kg"). */
  unit_name: string | null;
  /** Base units in one package — 50 000 for the sack above. */
  base_unit_multiplier: number;
  /** quantity × multiplier: the shelf movement, in base units. */
  base_qty: number;
  /**
   * What the guest chose on the dish — "Chips (+UGX 2,000)", "No onions". Frozen
   * on the line, not read back from the product: the kitchen must still see what
   * was ordered after the menu changes on Monday.
   */
  modifiers?: string[];
  unit_price: number;
  unit_cost: number;
  discount: number;
  line_total: number;
  is_voided: boolean;
  /**
   * The tax actually applied to this line, snapshotted at the moment of sale.
   *
   * These are not derived later from the product or the rule table. A receipt
   * from March must still report March's rate after the rate changes in July, and
   * a rule edited in September must not rewrite August's return. The snapshot is
   * the immutable record; the rule is only how it was chosen.
   */
  tax_class?: TaxClass;
  tax_rate?: number;
  tax_basis?: TaxBasis;
  /** Tax inside (or on top of) `line_total`. */
  tax_amount?: number;
  /** `line_total` minus `tax_amount` — the turnover this line contributes. */
  net_amount?: number;
  tax_rule_id?: string | null;
  /**
   * The IMEI/serial of the unit(s) on this line, when the product carries a
   * warranty. Always one per unit sold; a line of two identical phones lists
   * both, separated by " · ", because the record table — not a thin receipt
   * column — is where each promise is looked up.
   */
  serial_no?: string | null;
  /**
   * What a metered job was — "24 pages · colour · A4 · double-sided" — so the
   * receipt line explains a price the customer cannot count off a shelf. Null
   * on every line that is just goods.
   */
  metered_note?: string | null;
};

export type PaymentDirection = "in" | "out";

export type Payment = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  sale_id: string | null;
  customer_id: string | null;
  expense_id: string | null;
  direction: PaymentDirection;
  method: PaymentMethod;
  amount: number;
  /** MoMo/Airtel transaction id, cheque no, or "cash". */
  reference: string | null;
  provider_tx_id: string | null;
  momo_sender_name: string | null;
  momo_sender_phone: string | null;
  received_by: string;
  received_by_name: string;
  paid_at: string;
  reconciled: boolean;
  momo_message_id: string | null;
  escrow_id: string | null;
  note: string | null;
};

export type Customer = SyncColumns & {
  id: string;
  business_id: string;
  name: string;
  phone: string;
  /**
   * The CRM columns. All optional: a customer created by the till is still a
   * customer, and a shop that never turns the marketing module on simply has
   * rows without them.
   */
  email?: string | null;
  /** `MM-DD` without a year — a birthday, not a date of birth. */
  dob_month_day?: string | null;
  source?: MarketingSource | null;
  sms_opt_in?: boolean;
  opt_out_at?: string | null;
  visit_count?: number;
  total_spent?: number;
  /** "VIP", "First-Timer", "Regular", "Credit Customer". */
  tags?: string[];
  location: string | null;
  credit_limit: number;
  /** 0–100, nudged by repayment behaviour. Seeds the ebanja risk badge. */
  trust_score: number;
  notes: string | null;
  last_activity_at: string | null;
};

export type CreditEntry = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  customer_id: string;
  customer_name: string;
  entry_type: CreditEntryType;
  /** Signed: + increases what the customer owes, − reduces it. */
  amount: number;
  balance_after: number;
  sale_id: string | null;
  payment_id: string | null;
  due_date: string | null;
  note: string | null;
  recorded_by: string;
  recorded_by_name: string;
  occurred_at: string;
};

export type Expense = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  category: ExpenseCategory;
  description: string;
  amount: number;
  payment_method: PaymentMethod;
  paid_to: string | null;
  spent_by: string;
  spent_by_name: string;
  spent_at: string;
  receipt_ref: string | null;
  is_recurring: boolean;
  /**
   * The drawer this money left. A kitchen purchase typed in at the store door
   * and a bill rung at the till meet in the same cash-up — without this, "the
   * drawer is short" has no kitchen receipts in the list behind it.
   */
  shift_id?: string | null;
};

export type MomoMessage = SyncColumns & {
  id: string;
  business_id: string;
  provider: MomoProvider;
  source: "sms" | "notification" | "manual" | "csv_import";
  raw_text: string;
  amount: number | null;
  fee: number | null;
  balance_after: number | null;
  transaction_id: string | null;
  sender_name: string | null;
  sender_phone: string | null;
  direction: PaymentDirection;
  /** 0–1 parser confidence; < 0.75 forces status "needs_review". */
  confidence: number;
  status: MomoMessageStatus;
  matched_payment_id: string | null;
  message_at: string;
  parsed_at: string;
};

export type EfrisRecord = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  sale_id: string;
  invoice_no: string | null;
  fiscal_code: string | null;
  taxable_amount: number;
  vat_amount: number;
  total: number;
  status: EfrisStatus;
  qr_payload: string | null;
  submitted_at: string | null;
  accepted_at: string | null;
  rejection_reason: string | null;
  retry_count: number;
};

export type EscrowTransaction = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  sale_id: string | null;
  buyer_name: string;
  buyer_phone: string;
  /** Shareable order reference, e.g. HX-4K7Q2. */
  order_ref: string;
  amount: number;
  fee: number;
  status: EscrowStatus;
  courier: string | null;
  delivery_note: string | null;
  /** Masked tail of the 6-digit delivery PIN, shown while the order is held. */
  release_code_hint: string | null;
  /** sha256(order_ref + ":" + pin). The PIN itself is never stored. */
  release_code_hash: string | null;
  pin_attempts: number;
  /** Who typed the PIN to release the money. */
  confirmed_by: "buyer" | "rider" | "shop" | null;
  held_at: string;
  released_at: string | null;
  refunded_at: string | null;
  dispute_reason: string | null;
};

export type AuditLog = {
  id: string;
  business_id: string;
  branch_id: string | null;
  actor_id: string;
  actor_name: string;
  actor_role: UserRole;
  action: AuditAction;
  table_name: string;
  record_id: string;
  entity_label: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  device_id: string | null;
  /**
   * The staff session the action happened in. A device id says "this phone";
   * the session says "this person, from 09:12 until 17:40". Optional so rows
   * written before sessions existed still read correctly.
   */
  session_id?: string | null;
  /** The manager who approved it with their PIN, when approval was required. */
  approved_by?: string | null;
  approved_by_name?: string | null;
  ip: string | null;
  created_at: string;
  sync_status: SyncStatus;
};

export type Device = {
  id: string;
  business_id: string;
  branch_id: string | null;
  name: string;
  platform: "android" | "ios" | "web" | "desktop";
  app_version: string;
  last_seen_at: string;
  last_sync_at: string | null;
};

/* -------------------------------------------------------------------------- */
/* Shift (cash-up) — the anti-theft control                                    */
/* -------------------------------------------------------------------------- */

export type ShiftStatus = "open" | "closed" | "flagged";

/**
 * One trading shift at one branch. The cash-up compares what the recorded
 * sales say should be in the drawer with what the attendant actually counted.
 * A variance is never silently accepted: it is stored here AND written to
 * `audit_logs` (append-only) with the person who closed the shift.
 */
export type Shift = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  closed_by: string | null;
  closed_by_name: string | null;
  closed_at: string | null;
  /** Cash the attendant started with (float / change). */
  opening_float: number;
  /** Snapshot of what the app expected at the moment of closing. */
  expected_cash: number;
  expected_mtn: number;
  expected_airtel: number;
  counted_cash: number | null;
  counted_mtn: number | null;
  counted_airtel: number | null;
  /** counted − expected. Negative = short (theft or error). */
  cash_variance: number;
  momo_variance: number;
  variance_reason: string | null;
  status: ShiftStatus;
  closed_by_role: UserRole | null;
  /** The staff session the drawer was opened in — who was accountable for it. */
  session_id?: string | null;
  opened_session_id?: string | null;
  closed_session_id?: string | null;
  note: string | null;
};

/* --------------------------------------------------------------- sessions */

/**
 * One person, signed in, on one device, for a stretch of time.
 *
 * A shift is the drawer's session; this is the *person's*. They are separate on
 * purpose: a manager can approve an override without taking over the till, and a
 * cashier can hand the device to a colleague mid-day without closing the drawer
 * (the shift stays open, the session changes, and the audit trail says who was
 * signed in for every sale in between).
 */
export type StaffSession = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  staff_id: string;
  staff_name: string;
  role: UserRole;
  device_id: string | null;
  /** pin = typed their own PIN; switch = chosen from an unlocked screen; auto = restored. */
  started_by: "pin" | "switch" | "auto";
  started_at: string;
  ended_at: string | null;
  /**
   * Why it ended. `inactive` is the shop deactivating the person mid-shift (an
   * ex-employee must not finish the sale they were on); `timeout` is the counter
   * phone locking itself after a stretch of no activity.
   */
  ended_reason: "switched" | "signed_out" | "inactive" | "closed" | "timeout" | null;
  /** Set when this session was opened by a manager's approval, not by the person. */
  approved_by: string | null;
  note: string | null;
};

/* ------------------------------------------------------------------ services */

/**
 * Where a job is, from the customer handing it over to the customer leaving with
 * it. `waiting_parts` is its own stage rather than a note, because "come back
 * Thursday" is the single most common thing a workshop says.
 */
export const TICKET_STAGES = [
  "queued",
  "in_progress",
  "waiting_parts",
  "ready",
  "collected",
  "cancelled",
] as const;
export type TicketStage = (typeof TICKET_STAGES)[number];

/** Stages after which a ticket is done and stops appearing on the bench. */
export const CLOSED_TICKET_STAGES: readonly TicketStage[] = ["collected", "cancelled"];

/**
 * One job at the counter: a braiding appointment, a phone on the bench, a
 * passport photo. Written offline like everything else, and never deleted —
 * `cancelled` is a stage, not a removal, so the shop keeps the paper trail.
 */
export type ServiceTicket = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** Shop-facing reference: T-0001, per branch, never reused. */
  ticket_no: string;
  customer_name: string;
  customer_phone: string | null;
  /** What the customer is buying: "Knotless braids", "Screen replacement". */
  service_name: string;
  /** Diagnostics, instructions, what the customer asked for. */
  description: string | null;
  /** What was handed over (a phone, a dress, a laptop). Null for a service. */
  item_description: string | null;
  /** Stylist, technician or whoever the chair belongs to. */
  assigned_to: string | null;
  stage: TicketStage;
  /** What the shop expects to charge; the sale settles the truth. */
  estimated_total: number;
  /** Paid at intake, so a no-show is not a total loss. */
  deposit_paid: number;
  /** Promised collection time, as the customer was told it. */
  due_at: string | null;
  opened_at: string;
  closed_at: string | null;
  opened_by: string;
  opened_by_name: string;
  note: string | null;
};

/**
 * A mobile-money agent's shift: the float they started with, the commission
 * they earned, the cash they pushed back to the owner, and what was actually
 * counted at hand-over. `variance` is `counted − expected`; a short shift is
 * recorded, never smoothed over.
 */
export type FloatShift = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  status: "open" | "closed";
  opening_float: number;
  commissions: number;
  withdrawals: number;
  /** Null until the shift is counted and closed. */
  closing_count: number | null;
  /** Null until closed: counted − (opening + commissions − withdrawals). */
  variance: number | null;
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  closed_by: string | null;
  closed_by_name: string | null;
  closed_at: string | null;
  note: string | null;
};

export type TaxObligation = {
  id: string;
  business_id: string;
  kind: TaxKind;
  label: string;
  period: string;
  amount_due: number;
  due_date: string;
  status: "upcoming" | "due" | "paid" | "overdue";
};

/* -------------------------------------------------------------------------- */
/* Purchasing (Module 2)                                                       */
/* -------------------------------------------------------------------------- */

export type Supplier = SyncColumns & {
  id: string;
  business_id: string;
  name: string;
  contact_name: string | null;
  phone: string;
  district: string | null;
  /** Free text: "30 days", "cash on delivery", "half now" */
  terms: string | null;
  /** Days between sending an order and the lorry arriving. */
  lead_days: number;
  is_active: boolean;
  notes: string | null;
};

/**
 * One delivery of one product into one branch, at a known cost and (for food
 * and medicine) a known expiry date.
 *
 * Stock is the sum of its batches; the batch table is what makes "expiring
 * soon", FEFO pick order and a truthful write-off possible. Quantities are in
 * BASE UNITS, and the per-base-unit cost is kept to four decimals so a sack
 * bought in bulk does not round itself into profit.
 */
export type StockBatch = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  product_id: string;
  /** Who delivered it — null for opening balances and stock found in a audit. */
  supplier_id: string | null;
  /** The supplier's batch/lot number, as printed on the delivery note. */
  batch_number: string | null;
  /** ISO date (YYYY-MM-DD) or null for products that do not expire. */
  expiry_date: string | null;
  /** UGX per base unit, 4 dp: 180 000 for a 50 kg sack = 3.6000 per gram. */
  buying_cost_per_base_unit: number;
  /** What arrived, in base units. Never changes — it is the batch's history. */
  initial_base_qty: number;
  /** What is left, in base units. Never goes below zero. */
  remaining_base_qty: number;
  received_at: string;
  note: string | null;
};

/** Historical name — the table was renamed to `stock_batches` in migration 0009. */
export type ProductBatch = StockBatch;

/* -------------------------------------------------------------------------- */
/* Tester / opened stock                                                       */
/* -------------------------------------------------------------------------- */

/** Why a sealed piece left the shelf to become a tester. */
export const TESTER_REASONS = ["COUNTER_TESTER", "SALON_USE", "EXPIRED_WRITE_OFF"] as const;
export type TesterReason = (typeof TESTER_REASONS)[number];

/**
 * `ACTIVE` is the only state that is on the shelf of the counter; `EMPTY` and
 * `DAMAGED` are how it ended. Nothing is deleted — a tester that was opened and
 * used is the proof that the stock was not stolen.
 */
export const TESTER_STATUSES = ["ACTIVE", "EMPTY", "DAMAGED"] as const;
export type TesterStatus = (typeof TESTER_STATUSES)[number];

/**
 * One sealed piece opened for customers to see, touch or smell — a foundation
 * shade on the counter, a perfume the attendant sprays, a serum past its date
 * that cannot be sold but must still be explained.
 *
 * The point of the record is the *money*: the piece already left sellable stock,
 * so its cost was moved to Marketing / Tester Expense in the same transaction.
 * A shop that cannot say "this is a tester" says "this is missing" instead, and
 * the next stock count blames the cashier.
 *
 * Field names follow the rest of the schema (`opened_at`, `pao_months`), because
 * the offline rows, the SQL mirror and the sync payload are one shape.
 */
export type TesterRecord = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  product_id: string;
  /** Frozen at open time: a renamed product must not rewrite the history. */
  product_name: string;
  /**
   * The shade / scent / size the tester actually is ("Sand 04", "50ml"). Free
   * text because the catalogue has no variant table; null when it does not
   * matter, and part of the duplicate test when it does.
   */
  sku_variant: string | null;
  /** The batch the piece came out of (FEFO when the opener did not choose). */
  batch_id: string | null;
  /** When the seal was broken — the audit timestamp, not a date. */
  opened_at: string;
  /** Period after opening, in months, from the label. Null = not stated. */
  pao_months: number | null;
  opened_by: string;
  opened_by_name: string;
  /** Base pieces taken out of sellable stock. Always 1 today; the column is not a constant. */
  initial_qty_units: number;
  status: TesterStatus;
  /** What the piece cost, moved to Marketing / Tester Expense. Whole UGX. */
  cost_expensed_ugx: number;
  reason: TesterReason;
  closed_at: string | null;
  closed_by: string | null;
  closed_by_name: string | null;
  /** "Finished", "Dried out", "Spoiled" — the human note on how it ended. */
  close_note: string | null;
  /** The manager whose PIN allowed the conversion. Never empty. */
  approved_by: string;
  approved_by_name: string;
  /**
   * Why a second ACTIVE tester was allowed for the same product. Null on the
   * normal path — the guard refuses the duplicate instead.
   */
  override_reason: string | null;
};

/* -------------------------------------------------------------------------- */
/* Loyalty points                                                              */
/* -------------------------------------------------------------------------- */

export const LOYALTY_ENTRY_TYPES = ["EARN", "REDEEM", "ADJUST", "EXPIRE"] as const;
export type LoyaltyEntryType = (typeof LOYALTY_ENTRY_TYPES)[number];

/**
 * A shop's loyalty rules, per branch.
 *
 * One row per branch because a supermarket's Kikuubo counter and its Ntinda
 * branch may run different rates — and because the row is what "the programme is
 * on" means: no config, no points. The till never invents a rate.
 */
export type LoyaltyConfig = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** Whole UGX a customer must spend to earn **one** point (1 000 = 1 pt). */
  earn_rate_ugx: number;
  /** What one point is worth when it is spent (1 pt = 50 UGX). */
  redeem_value_ugx: number;
  /** Below this balance the till does not offer a redemption at all. */
  min_redeem_points: number;
  /** Days after earning a point dies. Null = points never expire. */
  expiry_days: number | null;
  /** Category ids that earn nothing: airtime, soda, whatever the owner rules out. */
  excluded_category_ids: string[];
  /** A sale priced at a wholesale tier earns nothing when this is on. */
  exclude_wholesale_sales: boolean;
  /** Off = the rules are kept but the till stops earning and redeeming. */
  is_active: boolean;
};

/**
 * One movement of points. **Append-only**: a balance is never written on a
 * customer row, because two phones offline would each overwrite the other's
 * number and the customer would arrive at a third branch holding points that
 * never existed.
 *
 * So the balance is the sum of the ledger, and `balance_after` is the chain that
 * makes a disputed balance readable: "you had 120, earned 8, spent 100, kept 28."
 */
export type LoyaltyLedger = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  customer_id: string;
  /** Frozen at write time: a renamed customer must not rewrite history. */
  customer_name: string;
  /** The sale that earned or spent them, when there was one. */
  sale_id: string | null;
  type: LoyaltyEntryType;
  /**
   * Signed. `EARN` and a positive `ADJUST` are positive; `REDEEM`, `EXPIRE` and
   * a negative `ADJUST` are negative — so a balance is one sum, never a mix of
   * "+EARN −REDEEM" rules in three places.
   */
  points: number;
  /** The balance after this entry, in the order it was written. */
  balance_after: number;
  /** Whole UGX this entry was worth at the time (a discount given, or value earned). */
  value_ugx: number;
  /** "Receipt R-0042", "Manager correction", "Expired after 180 days". */
  reason: string | null;
  created_by: string;
  created_by_name: string;
  /** The manager whose PIN allowed a manual ADJUST. Null on every other type. */
  approved_by: string | null;
  approved_by_name: string | null;
  occurred_at: string;
  /**
   * When this batch of points dies (`occurred_at + expiry_days`), on earn rows
   * only. The sweep reads it instead of re-deriving a policy that may since have
   * changed — a point earned under "never expires" stays alive.
   */
  expires_at: string | null;
};

/* -------------------------------------------------------------------------- */
/* Warranty registration                                                       */
/* -------------------------------------------------------------------------- */

export const WARRANTY_STATUSES = ["ACTIVE", "CLAIMED", "EXPIRED", "VOIDED"] as const;
export type WarrantyStatus = (typeof WARRANTY_STATUSES)[number];

export const WARRANTY_RESOLUTIONS = ["REPAIRED", "REPLACED", "REJECTED"] as const;
export type WarrantyResolution = (typeof WARRANTY_RESOLUTIONS)[number];

/**
 * What the shop promises for a kind of device.
 *
 * A policy is a **duration and a sentence**, not a legal document: "90 days,
 * covering manufacturing defects, not screen breakage". It is per branch because
 * the same phone sold in Kampala and in Mbale may be backed differently, and it
 * is its own row because the promise must survive an edit — a record written
 * under the 90-day policy still ends 90 days later after the shop moves to 30.
 */
export type WarrantyPolicy = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  name: string;
  /** Calendar days from the sale date. 7 = dead-on-arrival, 365 = a year. */
  duration_days: number;
  /** The promise in the owner's own words, printed on the receipt. */
  coverage_terms: string;
  /** Off = no new record is issued under it; every existing record stands. */
  is_active: boolean;
};

/**
 * One unit's warranty, tied to the IMEI/serial that left the shop.
 *
 * The serial is the identity, not the product: two identical phones have two
 * warranties, and the one that comes back is the one with the cracked screen.
 * `claim_history` is embedded because it is read with the record every time and
 * is small (a phone is claimed once, twice at most); each entry is also written
 * to the audit trail, so a reprinted claim cannot be quietly removed.
 */
export type ClaimEntry = {
  id: string;
  date: string;
  issue_reported: string;
  resolution: WarrantyResolution;
  /** The new IMEI handed over on a REPLACED claim; null otherwise. */
  replacement_imei: string | null;
  staff_id: string;
  staff_name: string;
  approved_by_name: string | null;
};

export type WarrantyRecord = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** IMEI (15 digits) or a manufacturer serial — normalised, upper case, no spaces. */
  serial_imei: string;
  product_id: string;
  /** Frozen at issue: a renamed product must not rewrite an old warranty. */
  product_name: string;
  sale_id: string;
  receipt_no: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  policy_id: string;
  policy_name: string;
  start_date: string;
  end_date: string;
  status: WarrantyStatus;
  claim_history: ClaimEntry[];
  /**
   * Swap linking. When a claim is REPLACED the old record is `CLAIMED` and
   * points at the new one; the new record carries the **remaining** days and
   * points back at the old serial, so a chain of two swaps is still readable.
   */
  replaced_by_imei: string | null;
  replacement_of_imei: string | null;
  /** The defective unit taken back in, parked in the RMA bin as an inventory item. */
  defective_product_id: string | null;
  voided_at: string | null;
};

/* -------------------------------------------------------------------------- */
/* Trade-in valuation                                                          */
/* -------------------------------------------------------------------------- */

export const TRADE_IN_GRADES = ["A", "B", "C"] as const;
export type TradeInGrade = (typeof TRADE_IN_GRADES)[number];

export const TRADE_IN_STATUSES = ["QUOTED", "ACCEPTED", "RESTOCKED", "REJECTED"] as const;
export type TradeInStatus = (typeof TRADE_IN_STATUSES)[number];

/** One line of the inspection: what is wrong, and what the shop knocks off for it. */
export type TradeInFault = {
  defect: string;
  deduction_ugx: number;
};

/**
 * A device a customer offered against a new purchase.
 *
 * The ticket is the whole argument, in one row: what the phone is, what the
 * counter could see was wrong, what it is worth, and **who approved that
 * number**. The appraised value is both the credit the customer gets and the
 * cost the device enters stock at, so a resale margin cannot be invented later.
 */
export type TradeInTicket = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** "TI-0007" — what the customer is quoted and what the receipt references. */
  ticket_no: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  device_model: string;
  imei: string;
  /** "64GB", "128GB + 3GB RAM" — free text, because the shelf label is. */
  storage: string | null;
  /** Battery health as a percentage; null when the device cannot report it. */
  battery_health_pct: number | null;
  cosmetic_grade: TradeInGrade;
  fault_checklist: TradeInFault[];
  /** What this model sells for second-hand before deductions. */
  base_value_ugx: number;
  /** `base − grade − battery − faults`, never below zero. */
  appraised_value_ugx: number;
  /** The manager whose PIN accepted the device and its price. */
  approved_by: string | null;
  approved_by_name: string | null;
  /** The sale that used the credit, once it is applied. */
  linked_sale_id: string | null;
  /** The Used/Grade inventory row this device became. */
  intake_product_id: string | null;
  status: TradeInStatus;
  note: string | null;
  resolved_at: string | null;
};

/* -------------------------------------------------------------------------- */
/* Shelf / aisle locations                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One physical place stock lives: a supermarket bay, a hardware rack, a
 * pharmacy shelf, a bin in the spares room.
 *
 * The point is not tidiness. A shop where nobody wrote down *where* the last
 * box of 100ml Colgate is answers "do we have it?" by walking the aisles, and a
 * supermarket with 4,000 lines cannot afford that walk during a queue. A
 * location is therefore a row with a code the shelf edge carries — `A3-M2` —
 * that the till, the stock sheet and the printed talker all say the same way.
 *
 * `bin_code` is the identity (`A3-M2`); zone/aisle/level are how a human reads
 * it out loud ("Aisle 3, middle rack, Cold Drinks"). Archiving sets
 * `is_active` false; the row and every assignment stay, because a bin that
 * moves is a rename, not a deletion.
 */
export type ShelfLocation = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** "Cold Drinks", "Household" — the sign over the aisle. */
  zone: string;
  /** "3", "A", "Produce" — the aisle, as this shop numbers it. */
  aisle: string;
  /** "M2", "Top", "1.2m" — the level on the rack. Null when it does not matter. */
  rack_level: string | null;
  /** The code that appears on the shelf edge, the badge and the talker: "A3-M2". */
  bin_code: string;
  /** Free text a person would read out: "Colgate 100ml", "Chiller door". */
  label: string | null;
  /** Off = archived. Assignments stay; no new product can be put in it. */
  is_active: boolean;
};

/* -------------------------------------------------------------------------- */
/* Returnable empties (crate deposits)                                         */
/* -------------------------------------------------------------------------- */

export const DEPOSIT_STATUSES = ["held", "refunded"] as const;
/** `held` = the shop holds the money and waits for the empty; then `refunded`. */
export type DepositStatus = (typeof DEPOSIT_STATUSES)[number];

/**
 * One refundable deposit the shop is holding: a crate, a cylinder, a bottle.
 *
 * It exists so that money is never silently counted as revenue. The customer
 * paid `amount_ugx` on top of the goods; when the empty comes back the row
 * turns `refunded`, and "how much do we owe in empties?" is one sum away.
 */
export type CrateDeposit = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  sale_id: string;
  receipt_no: string;
  customer_id: string | null;
  customer_name: string | null;
  product_id: string;
  product_name: string;
  /** Pieces that went out carrying a deposit (1 bottle, 1 crate of 24). */
  quantity: number;
  /** UGX per piece, frozen at what the customer was charged. */
  unit_deposit: number;
  /** `unit_deposit × quantity` — the money the shop is holding. */
  amount_ugx: number;
  status: DepositStatus;
  held_at: string;
  refunded_at: string | null;
  refunded_by: string | null;
  note: string | null;
};

/* -------------------------------------------------------------------------- */
/* Core exchange (refundable old-part deposits)                                */
/* -------------------------------------------------------------------------- */

/**
 * What a product asks for its old part before the new one leaves the counter.
 *
 * An alternator is sold with a core charge because the old alternator has value
 * to a rebuilder. The shop is not selling the core: it is **holding money until
 * the part comes back**. That is why the value lives here as a rule and not as a
 * price, why the sale books it as a liability, and why an unredeemed core can be
 * forfeited to income only by a manager.
 */
export const CORE_STATUSES = ["AWAITING_CORE", "RETURNED_FULL", "FORFEITED", "REFUNDED"] as const;
export type CoreStatus = (typeof CORE_STATUSES)[number];

export type CoreDepositRule = SyncColumns & {
  id: string;
  business_id: string;
  /** One live rule per product; the product row is the identity. */
  product_id: string;
  /** UGX per unit held on top of the shelf price. */
  core_value_ugx: number;
  /** Days the mechanic has to bring the old part back. */
  return_window_days: number;
  /** What counts as a returnable core: "complete, not cracked, no cut wires". */
  condition_notes: string;
  /** Off = new sales stop asking; entries already held stay exactly as they are. */
  is_active: boolean;
};

/**
 * One promise to take a part back and refund what was held for it.
 *
 * A line of three alternators is **one entry with `qty_owed: 3`** rather than
 * three rows: the mechanic returns them together, and a shop chasing a customer
 * wants one conversation, not three. `qty_returned` may climb one core at a time,
 * and the money follows it (`refunded_ugx`), so a partial return is honest money
 * rather than a rounded guess.
 */
export type CoreLedgerEntry = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  sale_id: string | null;
  receipt_no: string | null;
  customer_id: string | null;
  /** Frozen at sale time — the board says who to ring, not what they are called now. */
  customer_name: string | null;
  customer_phone: string | null;
  product_id: string;
  product_name: string;
  /** The part owed, in the shop's words ("Alternator — Toyota Premio 2011"). */
  core_part_name: string;
  /** Deposit held for the whole entry: `unit_value_ugx × qty_owed`. */
  expected_value_ugx: number;
  unit_value_ugx: number;
  qty_owed: number;
  qty_returned: number;
  /** Money already handed back against this entry (partial returns add up). */
  refunded_ugx: number;
  status: CoreStatus;
  /** `expected - refunded`; what a forfeiture would recognise as income. */
  forfeited_ugx?: number;
  due_date: string;
  returned_at: string | null;
  received_by: string | null;
  received_by_name: string | null;
  refund_method: PaymentMethod | null;
  forfeited_at: string | null;
  /** The Manager whose PIN allowed a forfeiture or a no-core refund. */
  approved_by: string | null;
  approved_by_name: string | null;
  note: string | null;
};

/* -------------------------------------------------------------------------- */
/* Metered services (per-page / per-minute work)                               */
/* -------------------------------------------------------------------------- */

/**
 * Print shops and cyber cafés do not sell a product with a price — they sell
 * **units of work**: a page, a side, a minute at a machine.
 *
 * So the price is a rule, not a sticker: a base rate, quantity breaks, a floor
 * (the shop does not start the machine for 50 UGX), a rounding step (the till
 * has no 50-shilling coin) and, optionally, the raw stock the work eats — one
 * sheet of paper per printed side. The line on the bill is a service product,
 * priced by the calculator; the consumables are deducted from the shelf in the
 * same transaction that takes the money.
 */
export const METERED_BILLING_MODES = ["PER_UNIT_TIERED", "PER_MINUTE"] as const;
export type MeteredBillingMode = (typeof METERED_BILLING_MODES)[number];

/** One quantity break: from `min_qty` units up, each unit costs `unit_rate_ugx`. */
export type MeteredTier = {
  min_qty: number;
  unit_rate_ugx: number;
};

/**
 * Raw stock the work consumes, per **billed page** (a sheet, when the job is
 * double-sided): one A4 sheet per printed page, one staple per booklet.
 */
export type MeteredConsumable = {
  product_id: string;
  qty_per_unit: number;
};

/** Paper size the work is printed on. A3 is a different sheet, not a bigger A4. */
export const METERED_PAPER_SIZES = ["A4", "A3"] as const;
export type MeteredPaperSize = (typeof METERED_PAPER_SIZES)[number];

export type MeteredService = SyncColumns & {
  id: string;
  business_id: string;
  /** A printer or a cyber café machine belongs to one counter. */
  branch_id: string;
  name: string;
  /**
   * The product this work is sold as — a `track_stock: false` service row
   * ("Photocopy A4", "Computer time"), so the bill, the receipt and the tax
   * engine see one ordinary sale line.
   */
  product_id: string;
  billing_mode: MeteredBillingMode;
  /** UGX per unit before any tier — the price of page 1. */
  base_rate_ugx: number;
  /** The shop does not start the machine for less than this. */
  min_charge_ugx: number;
  /** The bill is rounded **up** to this step (100 = a whole hundred shillings). */
  rounding_step: number;
  /** Quantity breaks, ascending. Empty = the base rate applies at every count. */
  tiers: MeteredTier[];
  /** Colour adds this percentage to whatever the tier rate is (0–500). */
  colour_uplift_pct: number;
  /** A3 paper adds this percentage (0–500). */
  a3_uplift_pct: number;
  /** Per-minute work: what one minute costs. Ignored by the tiered calculator. */
  rate_per_minute_ugx: number;
  consumable_links: MeteredConsumable[];
  /** Off retires the price list without touching a session or a past bill. */
  is_active: boolean;
};

export const TIMED_SESSION_STATUSES = [
  "RUNNING",
  "PAUSED",
  "STOPPED_UNPAID",
  "PAID",
] as const;
export type TimedSessionStatus = (typeof TIMED_SESSION_STATUSES)[number];

/**
 * One person at one machine, billed by the minute.
 *
 * The elapsed time is **never stored** — it is recomputed from `started_at`,
 * `paused_at` and `total_paused_sec` on every render, so closing the browser,
 * losing power or a phone dying mid-session cannot corrupt the clock. What is
 * stored is what a person decided: when the session started, when it was paused,
 * and what it was billed when it stopped.
 */
export type TimedSession = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** The per-minute service this station sells. */
  service_id: string;
  /** Frozen on the row: the price list may change while someone is playing. */
  service_name: string;
  /** "PC 3", "Console 1", "Charging bay". The shop's own words. */
  station_name: string;
  customer_name: string | null;
  started_at: string;
  /** Set while paused, null while running. */
  paused_at: string | null;
  /** Seconds accumulated by earlier pauses on this session. */
  total_paused_sec: number;
  rate_per_minute_ugx: number;
  min_charge_ugx: number;
  rounding_step: number;
  status: TimedSessionStatus;
  /** What the till will charge — 0 until the session is stopped. */
  total_ugx: number;
  stopped_at: string | null;
  /** The bill that paid for this session, once it is PAID. */
  sale_id: string | null;
  started_by: string;
  started_by_name: string;
  note: string | null;
};

/* -------------------------------------------------------------------------- */
/* Order slips — the pass, the printer, the kitchen screen                      */
/* -------------------------------------------------------------------------- */

/** A table is open from the first order to the bill that settles it. */
export const TABLE_TAB_STATUSES = ["OPEN", "CLOSED"] as const;
export type TableTabStatus = (typeof TABLE_TAB_STATUSES)[number];

/**
 * A seated table's running order.
 *
 * The tab is the parent of every line and every slip: the kitchen is told about
 * a table, not about a cart, and the bill at the end is the tab's lines. It is
 * closed by the sale that paid for it, never deleted — a busy Saturday is a
 * record, not a draft.
 */
export type TableTab = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** "Table 4", "Bar 2", "Takeaway 17" — the words the floor shouts. */
  code: string;
  seats: number;
  status: TableTabStatus;
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  closed_at: string | null;
  /** The bill that settled it, once the customer has paid. */
  sale_id: string | null;
  note: string | null;
  /**
   * Who ordered from their own phone, when the QR page asked and they answered.
   * All three are optional: a table is a table whether or not the guest typed a
   * name, and a phone number that did not parse is never stored as a guess.
   */
  guest_name?: string | null;
  guest_phone?: string | null;
  /** The CRM row the phone matched or created, for a visit count that follows. */
  customer_id?: string | null;
};

/** How a line is cooked: first, main, or poured at the bar. */
export const ORDER_COURSES = ["STARTER", "MAIN", "DRINK"] as const;
export type OrderCourse = (typeof ORDER_COURSES)[number];

/** One thing a table ordered, and how much of it has gone to a station. */
export type TableTabLine = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  tab_id: string;
  product_id: string;
  product_name: string;
  /** Frozen at the moment it was rung up, so a price change cannot rewrite a tab. */
  unit_price: number;
  qty: number;
  /** "no onions", "well done" — the kitchen reads these. */
  modifiers: string[];
  course: OrderCourse;
  /** Which station cooks it. Null = the shop runs one pass and it is routed later. */
  station_id: string | null;
  /** How many have already been fired — the whole point of delta sending. */
  sent_qty: number;
  /** How many were voided after being fired. */
  void_qty: number;
  note: string | null;
};

/** A station on the pass: Kitchen, Grill, Bar, Coffee. */
export type OrderStation = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  name: string;
  /**
   * Where the slip goes when the shop has a printer: a network queue name, an
   * IP, or "front desk" for a runner. Null = screen only.
   */
  printer_target: string | null;
  sort_order: number;
  is_active: boolean;
};

export const ORDER_SLIP_STATUSES = ["PENDING", "PREPARING", "READY", "SERVED", "VOIDED"] as const;
export type OrderSlipStatus = (typeof ORDER_SLIP_STATUSES)[number];

/**
 * One fire: the things sent to one station at one moment.
 *
 * Slips are append-only. A slip advances PENDING → PREPARING → READY → SERVED;
 * a mistake after firing is a **separate** VOIDED slip with its reason, so the
 * kitchen screen never rewrites what it was already told.
 */
export type OrderSlip = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  tab_id: string;
  /** "0007" — the number the runner calls out. Sequential per branch. */
  order_number: string;
  station_id: string;
  /** Frozen: a station renamed tomorrow must not relabel today's slip. */
  station_name: string;
  status: OrderSlipStatus;
  sent_by: string;
  sent_by_name: string;
  sent_at: string;
  ready_at: string | null;
  served_at: string | null;
  /** The table this belongs to, for the screen and the printed header. */
  tab_code: string;
  notes: string | null;
  /**
   * Why the shop refused the order — the guest's phone shows this sentence, so a
   * rejection is never a silent disappearance. Null on every slip that was not
   * refused, including one voided at the pass for a kitchen reason.
   */
  void_reason?: string | null;
  /**
   * Who fired it: the till, the pass, or the guest's own phone. The live board
   * marks the last kind, because an order nobody rang up needs a human to look
   * at it.
   */
  source?: "till" | "pass" | "qr";
};

/** One line of a fired slip. */
export type OrderSlipItem = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  slip_id: string;
  /** The tab line it came from, so a void can point back at the order. */
  tab_line_id: string;
  product_id: string;
  product_name: string;
  qty: number;
  modifiers: string[];
  course: OrderCourse;
  void_reason: string | null;
};

/* -------------------------------------------------------------------------- */
/* Recipes — the bill of materials behind a plate                               */
/* -------------------------------------------------------------------------- */

/**
 * A dish's recipe: what one *batch* of `yield_qty` costs and eats.
 *
 * The recipe is per output unit of production, not per sale: a pot of sauce
 * yields 20 portions, and a sale of one portion takes a twentieth of the pot.
 * Raw quantities live in their own unit (0.250 kg, 150 ml, 2 pcs) with the
 * multiplier to the raw product's base unit frozen alongside.
 */
export type Recipe = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** The menu item this recipe produces. */
  output_product_id: string;
  output_name: string;
  /** How many sellable units one run of the recipe makes. */
  yield_qty: number;
  /** The unit the yield is counted in ("plate", "cup", "loaf"). */
  yield_unit: string;
  /**
   * What one run cost when the recipe was written — the baseline the live plate
   * cost is compared against, so a supplier price rise shows up as a warning.
   */
  prep_cost_estimate_ugx: number;
  is_active: boolean;
  note: string | null;
};

/** One raw material in a recipe, with its waste allowance. */
export type RecipeIngredient = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  recipe_id: string;
  raw_product_id: string;
  raw_product_name: string;
  /** In `unit` — decimals are the point: 0.25 kg of beef, 0.15 of a litre. */
  qty_required: number;
  /** The unit the cook writes in ("kg", "ml", "pcs"). */
  unit: string;
  /** Base units of the raw product in one `unit` (1 kg = 1 000 g). */
  unit_multiplier: number;
  /** Trimming, spillage, evaporation — a percentage added on top. */
  waste_factor_pct: number;
};

/* -------------------------------------------------------------------------- */
/* Service bays — the wash, the pit, the bay fee                               */
/* -------------------------------------------------------------------------- */

export const BAY_TYPES = ["WASH", "OIL_CHANGE", "MECHANIC"] as const;
export type BayType = (typeof BAY_TYPES)[number];

export const BAY_STATUSES = ["FREE", "OCCUPIED", "CLEANING"] as const;
export type BayStatus = (typeof BAY_STATUSES)[number];

export const VEHICLE_TYPES = ["BODA", "SEDAN", "SUV", "TRUCK"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

/** One bay on the forecourt. A place, not a job. */
export type ServiceBay = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  name: string;
  bay_type: BayType;
  status: BayStatus;
  /** The ticket the bay is working on, when the shop runs tickets too. */
  active_ticket_id: string | null;
  /** The workers standing in it right now. */
  assigned_staff_ids: string[];
  sort_order: number;
  is_active: boolean;
};

/**
 * What one product costs for each vehicle size. A wash is not one price: a boda
 * is a bucket and ten minutes, a truck is two workers and forty.
 */
export type BayTariff = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  product_id: string;
  product_name: string;
  prices: Record<VehicleType, number>;
  is_active: boolean;
};

export const BAY_JOB_STATUSES = ["OPEN", "READY_TO_PAY", "PAID"] as const;
export type BayJobStatus = (typeof BAY_JOB_STATUSES)[number];

/** One vehicle in one bay, from arrival to the till. */
export type BayJob = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  bay_id: string;
  bay_name: string;
  vehicle_plate: string;
  vehicle_type: VehicleType;
  /** Priced at the moment the vehicle was booked in, by its size. */
  services: { product_id: string; product_name: string; price_ugx: number }[];
  started_at: string;
  completed_at: string | null;
  bay_fee_ugx: number;
  /** Who shares the labour, in whole percent. Must total exactly 100. */
  commission_split: { staff_id: string; staff_name: string; pct: number }[];
  status: BayJobStatus;
  sale_id: string | null;
  customer_name: string | null;
  note: string | null;
};

/** What a person is owed for work that is not paid hourly: a bay job, a ticket. */
export const STAFF_COMMISSION_STATUSES = ["pending", "paid"] as const;
export type StaffCommissionStatus = (typeof STAFF_COMMISSION_STATUSES)[number];

/**
 * One person's share of one job, written the moment the job closes.
 *
 * Amounts are stored, not percentages: a job closed at 40% of 25 000 earns a
 * 10 000 row for ever, even if the split rules change next month. A row is
 * `pending` until the owner marks it paid, and paying it is an audited act.
 */
export type StaffCommission = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  staff_id: string;
  staff_name: string;
  /** Which engine paid it — a bay job, a service ticket, a sale. */
  source: "bay_job" | "service_ticket" | "sale";
  source_id: string;
  job_label: string;
  /** The job's value the share was taken from, and the share itself. */
  base_ugx: number;
  pct: number;
  amount_ugx: number;
  status: StaffCommissionStatus;
  paid_at: string | null;
  paid_by: string | null;
  paid_by_name: string | null;
};

/* -------------------------------------------------------------------------- */
/* Fuel — the tank, the nozzle, the shift's meter                              */
/* -------------------------------------------------------------------------- */

/** A tank in the ground, measured by a dipstick as well as by the meter. */
export type FuelTank = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  name: string;
  product_id: string;
  product_name: string;
  capacity_litres: number;
  /** What the meters say is in the tank. Moves with every closed shift. */
  current_litres: number;
  /** What the dipstick said, and when. The physical truth, not the meter's. */
  dipstick_last_reading: number | null;
  dipstick_at: string | null;
  low_level_alert_litres: number;
  is_active: boolean;
};

/** A hose on a pump. The meter is the shop's cash register. */
export type PumpNozzle = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  tank_id: string;
  /** "N1", "Diesel 2" — what the attendant writes on the sheet. */
  nozzle_code: string;
  /** Two decimals: 12 345.75 litres is a normal reading. */
  last_closing_meter: number;
  is_active: boolean;
};

/**
 * One attendant's shift on one nozzle.
 *
 * `litres_sold = closing − opening − testLitresReturned`, and the cash the shop
 * expects is that figure × the litre price. The tank's meter-level and the
 * dipstick are the two independent accounts of the same fuel; the difference
 * between them is the only honest measure of leakage or pilferage.
 */
export type PumpShiftReading = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  nozzle_id: string;
  nozzle_code: string;
  /** The grouping a shift is signed off under (a float shift, or the date). */
  shift_id: string;
  attendant_id: string;
  attendant_name: string;
  opening_meter: number;
  closing_meter: number;
  /** Litres pumped into a can and returned to the tank while testing. */
  test_litres_returned: number;
  litres_sold: number;
  unit_price_ugx: number;
  expected_cash_ugx: number;
  actual_cash_ugx: number;
  variance_ugx: number;
  /** The dipstick's disagreement with the tank's own arithmetic, in litres. */
  variance_litres: number;
  solved_by: string | null;
  solved_by_name: string | null;
  solved_at: string | null;
  note: string | null;
};

/* -------------------------------------------------------------------------- */
/* Selling units (multi-tier pricing)                                          */
/* -------------------------------------------------------------------------- */

/**
 * One sellable package of a product. A 50 kg sack, a half-kilo, a single
 * sachet and a carton of twelve are four rows here and one product row.
 *
 * `base_unit_multiplier` is the whole point: it is the exact integer number of
 * base units in the package, so quantity × multiplier is the shelf movement and
 * no conversion is ever a decimal.
 */
export type ProductSellingUnit = SyncColumns & {
  id: string;
  business_id: string;
  /**
   * Null = this price applies at every branch. A branch row overrides it, which
   * is how a shop in a richer area prices the same sack differently without
   * forking the product.
   */
  branch_id: string | null;
  product_id: string;
  /** What the shop calls it: "Single Piece", "Quarter Kg (250g)", "Sack 50kg". */
  unit_name: string;
  unit_name_lg: string | null;
  /** Exact integer conversion to the product's base unit. */
  base_unit_multiplier: number;
  /** UGX for one of this package. */
  retail_price: number;
  /** UGX per package when the customer crosses `wholesale_min_qty`. */
  wholesale_price: number | null;
  /** Packages needed before the wholesale price applies. */
  wholesale_min_qty: number | null;
  /** Optional barcode unique to this pack size. */
  barcode: string | null;
  /** The unit the till starts on when this product is picked. */
  is_default_sale_unit: boolean;
  sort_order: number;
  is_active: boolean;
};

/* -------------------------------------------------------------------------- */
/* Category templates                                                          */
/* -------------------------------------------------------------------------- */

export const CATEGORY_TEMPLATE_CODES = [
  "general_retail",
  "pharmacy_agrovet",
  "hardware_building",
  "boutique_apparel",
  "wholesale_beverages",
] as const;
export type CategoryTemplateCode = (typeof CATEGORY_TEMPLATE_CODES)[number];

/**
 * Which product fields a shop of a given type actually sees. A pharmacy must be
 * asked for a batch number and an expiry date on every intake; a boutique needs
 * size and colour; a hardware shop needs neither, and asking makes the intake
 * form long enough that a busy shop stops recording stock at all.
 */
export type CategoryTemplateFields = {
  expiry_date: boolean;
  batch_number: boolean;
  size_color: boolean;
  fractional_weights: boolean;
  multi_tier_pricing: boolean;
};

export type CategoryTemplate = {
  code: CategoryTemplateCode;
  name: string;
  name_lg: string | null;
  /** Business categories that use this template by default. */
  applies_to: BusinessCategory[];
  fields: CategoryTemplateFields;
  /** Starter units offered when a product is created under this template. */
  default_units: { unit_name: string; base_unit_multiplier: number }[];
  sort_order: number;
};

export type PurchaseOrderChannel = "whatsapp" | "ussd" | "sms" | "manual";
export const PO_CHANNELS: PurchaseOrderChannel[] = ["whatsapp", "ussd", "sms", "manual"];

export type PurchaseOrderStatus =
  | "draft"
  | "sent"
  /** Some of the order arrived; the rest is still owed. */
  | "partially_received"
  | "received"
  | "cancelled";
export const PO_STATUSES: PurchaseOrderStatus[] = [
  "draft",
  "sent",
  "partially_received",
  "received",
  "cancelled",
];

export type PurchaseOrderItem = {
  product_id: string;
  name: string;
  sku: string;
  unit: ProductUnit;
  /**
   * The package being ordered when the product has a ladder ("Sack 50kg",
   * "Carton (100 pcs)"). Null on older rows, which ordered the product's own
   * pack. The supplier reads this name out to the loader, so it is part of the
   * order, not a display detail.
   */
  unit_name?: string | null;
  /** Base units in one ordered package; null = 1. */
  base_unit_multiplier?: number | null;
  /** Packages being ordered (not money) — suppliers sell whole packs. */
  quantity: number;
  /** Expected buying price per PACKAGE; the supplier may confirm a different one. */
  unit_cost: number;
  /**
   * Packages that have actually arrived, across all deliveries against this
   * order. Absent on orders placed before partial deliveries existed, which is
   * the same as zero for an order that is still open.
   */
  quantity_received?: number;
};

/** How transport is spread across the lines of one delivery. */
export const TRANSPORT_BASES = ["value", "quantity", "manual"] as const;
export type TransportBasis = (typeof TRANSPORT_BASES)[number];

export const SUPPLIER_INVOICE_STATUSES = ["open", "part_paid", "paid", "void"] as const;
export type SupplierInvoiceStatus = (typeof SUPPLIER_INVOICE_STATUSES)[number];

/**
 * What the shop owes one supplier for one delivery.
 *
 * It is deliberately not an `Expense`: an expense is money that left the till,
 * and a delivery on account is money that has not. The two meet when a payment
 * is recorded against the invoice.
 */
export type SupplierInvoice = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  supplier_id: string | null;
  supplier_name: string;
  /** The supplier's invoice number — what they quote on the phone. */
  invoice_no: string | null;
  /** The note the goods physically arrived with. */
  delivery_note_no: string | null;
  /** The purchase order this delivery answers, when there was one. */
  po_id: string | null;
  /** Goods only, before transport. */
  subtotal: number;
  transport_cost: number;
  transport_basis: TransportBasis;
  total: number;
  amount_paid: number;
  status: SupplierInvoiceStatus;
  /** Null when it was settled at the gate. */
  due_date: string | null;
  received_at: string;
  received_by: string;
  received_by_name: string;
  note: string | null;
};

/* -------------------------------------------------------------------------- */
/* Tax                                                                         */
/* -------------------------------------------------------------------------- */

/**
 * One rule, for one thing, for one window of time.
 *
 * A shop usually needs three: a business-wide default (standard 18% inclusive),
 * a category override (agro-inputs zero-rated, medicines exempt), and the
 * occasional product exception. Windows are what make the configuration safe to
 * change: a new rule starts on a date, the old one ends the day before, and no
 * historical sale is rewritten because of it.
 */
export type TaxRule = SyncColumns & {
  id: string;
  business_id: string;
  /** What the owner calls it: "VAT 18% — shelf prices include it". */
  name: string;
  scope: TaxScope;
  /** null for a business-wide rule; category id or product id otherwise. */
  scope_id: string | null;
  tax_class: TaxClass;
  /** Percent (18 for standard VAT). Ignored for zero-rated/exempt. */
  rate: number;
  basis: TaxBasis;
  effective_from: string;
  effective_to: string | null;
  is_active: boolean;
  note: string | null;
};

export const TAX_SOURCE_TYPES = ["sale", "refund", "purchase", "expense", "adjustment"] as const;
export type TaxSourceType = (typeof TAX_SOURCE_TYPES)[number];

/**
 * A ledger row for tax: one per rate/class per transaction, not one per item.
 *
 * Sales write `output`, eligible purchases and expenses write `input`. Refunds
 * write the same rows with a flipped sign, so the period nets out with no
 * separate reversal document and no chance of a credit being applied twice.
 */
export type TaxPosting = SyncColumns & {
  id: string;
  business_id: string;
  branch_id: string;
  /** When the tax event happened (the sale's own timestamp for a sale). */
  posted_at: string;
  /** YYYY-MM in the shop's local month, denormalised for period queries. */
  period: string;
  source_type: TaxSourceType;
  source_id: string;
  direction: "output" | "input";
  tax_class: TaxClass;
  rate: number;
  basis: TaxBasis;
  /** Turnover excluding tax (negative on a refund). */
  net: number;
  /** The tax itself (negative on a refund). */
  tax: number;
  /** What the customer paid, tax included (negative on a refund). */
  gross: number;
  rule_id: string | null;
  note: string | null;
};

export type PurchaseOrder = {
  id: string;
  business_id: string;
  branch_id: string;
  supplier_id: string;
  supplier_name: string;
  po_no: string;
  status: PurchaseOrderStatus;
  channel: PurchaseOrderChannel;
  items: PurchaseOrderItem[];
  item_count: number;
  total: number;
  /** The exact text that was sent, so the shop can prove what it asked for. */
  message: string;
  note: string | null;
  created_by: string;
  created_by_name: string;
  sent_at: string | null;
  received_at: string | null;
  created_at: string;
  updated_at: string;
};

/* -------------------------------------------------------------------------- */
/* Client-only tables                                                          */
/* -------------------------------------------------------------------------- */

export type OutboxOpKind = "upsert" | "delete";

export type OutboxOp = {
  id: string;
  business_id: string;
  entity: string;
  entity_id: string;
  op: OutboxOpKind;
  payload: unknown;
  status: "pending" | "synced" | "conflict" | "failed";
  attempts: number;
  last_error: string | null;
  created_at: string;
  synced_at: string | null;
  /**
   * Earliest time this op may be pushed again, after a failure. Absent on rows
   * written before backoff existed, which reads as "due now".
   */
  next_attempt_at?: string | null;
};

export type MetaRow = { key: string; value: unknown; updated_at: string };

/* -------------------------------------------------------------------------- */
/* Platform governance (supabase/migrations/0010_platform.sql)                 */
/* -------------------------------------------------------------------------- */

/**
 * Who operates the platform. Deliberately NOT `users_roles`: that table answers
 * "what may this person do inside THIS shop". A platform admin answers to the
 * platform owner, may be in no shop at all, and must never be able to read a
 * tenant's books.
 */
export const PLATFORM_ROLES = ["founder", "support", "moderator"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export type PlatformAdmin = {
  admin_id: string;
  user_id: string;
  full_name: string;
  role: PlatformRole;
  is_active: boolean;
  note: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  last_seen_at: string | null;
};

/**
 * The billing tiers the platform sells. They map onto the legacy `plan_code`
 * the shop already stores (free_starter→starter, pro_shop→growth,
 * enterprise_branch→pro) so branch limits keep working unchanged.
 */
export const SUBSCRIPTION_TIERS = ["free_starter", "pro_shop", "enterprise_branch"] as const;
export type SubscriptionTier = (typeof SUBSCRIPTION_TIERS)[number];

export const SUBSCRIPTION_STATES = ["trialing", "active", "past_due", "suspended"] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export const BILLING_CYCLES = ["monthly", "annual"] as const;
export type BillingCycle = (typeof BILLING_CYCLES)[number];

export type BusinessSubscription = {
  id: string;
  business_id: string;
  plan_tier: SubscriptionTier;
  status: SubscriptionState;
  billing_cycle: BillingCycle;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  amount_ugx: number;
  /** Arrears: what the shop still owes on the last period. */
  balance_ugx: number;
  /** Automated ebanja reminder SMS left in this period. */
  sms_credits_balance: number;
  sms_credits_reset_at: string | null;
  /** Field agent who closed the sale; null for self-service signups. */
  onboarded_by_agent_code: string | null;
  suspended_at: string | null;
  suspended_reason: string | null;
  last_payment_at: string | null;
  created_at: string;
  updated_at: string;
};

export const BILLING_METHODS = ["mtn_momo", "airtel_money", "cash", "bank_transfer"] as const;
export type BillingMethod = (typeof BILLING_METHODS)[number];

export const PAYMENT_STATES = ["pending", "confirmed", "failed", "refunded"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

export type SubscriptionPayment = {
  id: string;
  business_id: string;
  subscription_id: string | null;
  amount_ugx: number;
  method: BillingMethod;
  status: PaymentState;
  payer_phone: string | null;
  provider_tx_id: string | null;
  period_start: string | null;
  period_end: string | null;
  requested_by: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  failure_reason: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export const HEALTH_SEVERITIES = ["warning", "critical"] as const;
export type HealthSeverity = (typeof HEALTH_SEVERITIES)[number];

/**
 * A failure the shop's phone wants the platform to know about: a crash, an
 * offline-sync conflict, a webhook that never arrived. Filed by the device,
 * resolved by a human.
 */
export type SystemHealthLog = {
  log_id: string;
  /** Null = platform-wide (nothing to do with one shop). */
  business_id: string | null;
  device_id: string | null;
  app_version: string | null;
  severity: HealthSeverity;
  error_summary: string;
  error_detail: Record<string, unknown> | null;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_note: string | null;
  created_at: string;
};

/**
 * The single platform switchboard. Readable by every signed-in phone (a phone
 * in maintenance must be able to ask why), writable only by a founder.
 */
export type PlatformConfig = {
  id: "platform";
  maintenance_mode: boolean;
  maintenance_message: string | null;
  maintenance_ends_at: string | null;
  /** Below this, the app tells the shop to update (and says why). */
  min_supported_app_version: string;
  announcement_banner: string | null;
  support_phone: string | null;
  updated_by: string | null;
  updated_at: string;
};
