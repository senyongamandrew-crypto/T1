/**
 * Deterministic demo catalogue — "Kampala Central General Traders".
 * A real Kikuubo general trader: groceries + hardware + a small pharmacy
 * counter + drinks, three branches, four staff on the payroll.
 *
 * Prices are realistic Kampala shelf prices (Dec 2025) in whole shillings.
 */
import type { ProductUnit, VatClass } from "@/types/domain";
import type { ExpenseCategory, PaymentMethod, UserRole } from "@/lib/domain";

export const BUSINESS_ID = "biz_kampala_central";

/**
 * The demo tenant. Nothing in the UI reads these strings directly any more —
 * every header, receipt and SMS renders the *active* business row, and a real
 * signup lands here through /onboarding instead. This is just the sample the
 * seeded device starts with.
 */
export const BUSINESS = {
  id: BUSINESS_ID,
  name: "Sample Shop",
  legal_name: "Sample Shop Ltd",
  tin: null,
  category: "retail" as const,
  currency: "UGX" as const,
  timezone: "Africa/Kampala",
  district: "Kampala",
  address: "Market Street, Kampala",
  phone: null,
  email: null,
  owner_user_id: "usr_owner",
  logo_emoji: "🏪",
  logo_url: null,
  efris_enabled: true,
  efris_device_id: "EFRIS-UG-KLA-88213",
  closing_time: "20:00",
  plan: "growth" as const,
  plan_status: "active" as const,
  trial_ends_at: null,
};

export const BRANCHES = [
  {
    id: "br_kikuubo",
    name: "Main counter",
    code: "KKB",
    address: "Market Street",
    district: "Kampala",
    phone: null,
    is_default: true,
    opens_at: "07:30",
    closes_at: "20:00",
  },
  {
    id: "br_nakawa",
    name: "Second counter",
    code: "NKW",
    address: "Market Street",
    district: "Kampala",
    phone: null,
    is_default: false,
    opens_at: "08:00",
    closes_at: "19:00",
  },
  {
    id: "br_wandegeya",
    name: "Third counter",
    code: "WDG",
    address: "Market Street",
    district: "Kampala",
    phone: null,
    is_default: false,
    opens_at: "08:30",
    closes_at: "20:30",
  },
] as const;

export type StaffSeed = {
  id: string;
  branch_id: string | null;
  full_name: string;
  phone: string;
  role: UserRole;
  /** Demo only — the seeder hashes this, it is never stored in clear. */
  pin: string;
  pin_hint: string;
  is_active: boolean;
  /**
   * A pre-hashed PBKDF2 row, for a demo person the seed gives a real passkey.
   *
   * `buildSeed` is synchronous (six check scripts call it as a plain function),
   * and Web Crypto's PBKDF2 is not, so the owner's demo passkey is computed once
   * and written here with its salt and iteration count. It verifies through the
   * same `verifyPassword` the till uses — this is a real passkey, not a fixture
   * that pretends to be one.
   */
  passkey?: { hash: string; salt: string; iterations: number };
};

/**
 * Demo secrets — printed in `docs/RBAC.md` and on the sign-in screen's hint line.
 *
 * The owner carries a genuine passkey (`122sss`, PBKDF2); everybody else keeps a
 * legacy four-digit PIN so the upgrade notice can be seen on a real row. A real
 * shop sets its own, and every one of these is replaced on the first reset.
 */
export const STAFF: StaffSeed[] = [
  {
    id: "usr_owner",
    branch_id: null,
    full_name: "Ssemakula Andrew",
    phone: "+256772401882",
    role: "owner",
    pin: "122sss",
    pin_hint: "ss",
    is_active: true,
    // Pre-computed PBKDF2-SHA-256("122sss", salt, 120 000) — see `passkey`.
    passkey: {
      hash: "9b66a9ab5975432bfc586aad67c7c3db29e9f5b2c534cfaec5cf1e72b93e3b2a",
      salt: "2rVo0MFtUnQw6s3xy7xu+w==",
      iterations: 120_000,
    },
  },
  {
    id: "usr_manager",
    branch_id: null,
    full_name: "Namuli Patricia",
    phone: "+256700233109",
    role: "manager",
    pin: "1357",
    pin_hint: "••••",
    is_active: true,
  },
  {
    id: "usr_cashier_brian",
    branch_id: "br_kikuubo",
    full_name: "Okello Brian",
    phone: "+256782661004",
    role: "cashier",
    pin: "4321",
    pin_hint: "••••",
    is_active: true,
  },
  {
    id: "usr_cashier_joan",
    branch_id: "br_nakawa",
    full_name: "Nakimuli Joan",
    phone: "+256759118730",
    role: "cashier",
    pin: "4321",
    pin_hint: "••••",
    is_active: true,
  },
  {
    id: "usr_stock_abel",
    branch_id: "br_kikuubo",
    full_name: "Kato Abel",
    phone: "+256701884566",
    role: "stock_clerk",
    pin: "5678",
    pin_hint: "••••",
    is_active: true,
  },
  {
    id: "usr_auditor_sarah",
    branch_id: null,
    full_name: "Were Sarah",
    phone: "+256774200118",
    role: "auditor",
    pin: "9012",
    pin_hint: "••••",
    is_active: true,
  },
];

export const CATEGORIES = [
  { id: "cat_grocery", name: "Groceries", name_lg: "Ebyokulya", emoji: "🌾", color: "#D97706" },
  { id: "cat_hardware", name: "Hardware", name_lg: "Ebizimba", emoji: "🔧", color: "#0F766E" },
  { id: "cat_pharmacy", name: "Pharmacy", name_lg: "Eddagala", emoji: "💊", color: "#1D4ED8" },
  { id: "cat_beverage", name: "Beverages", name_lg: "Ebyokunywa", emoji: "🥤", color: "#B91C1C" },
  { id: "cat_household", name: "Household", name_lg: "Ebya awaka", emoji: "🧼", color: "#7C3AED" },
];

/**
 * Which products are VAT-exempt. Medicines and unprocessed food are exempt in
 * Uganda; everything else on this shelf is standard-rated. No exports yet, so
 * the zero-rated bucket is genuinely empty — the dashboard says so rather than
 * inventing a number.
 */
export const EXEMPT_SKUS = new Set(["GRO-003", "GRO-004", "PHR-001", "PHR-002", "PHR-003", "PHR-004"]);

/**
 * One sellable package on the demo shelf. `multiplier` is the exact number of
 * base units in it — 500 g for a half-kilo, 50 000 g for a 50 kg sack.
 */
export type UnitSeed = {
  name: string;
  nameLg?: string | null;
  multiplier: number;
  retail: number;
  wholesale?: number | null;
  wholesaleMin?: number | null;
  barcode?: string | null;
  isDefault?: boolean;
};

export type ProductSeed = {
  id: string;
  sku: string;
  barcode: string;
  name: string;
  name_lg: string | null;
  category_id: string;
  unit: ProductUnit;
  cost_price: number;
  sell_price: number;
  wholesale_price: number | null;
  tax_rate: number;
  /** Optional per-product override; defaults from EXEMPT_SKUS + tax_rate. */
  vat_class?: VatClass;
  reorder_level: number;
  /** Curated on-hand quantity at Kikuubo Main. */
  stock: number;
  /** Relative demand weight for the sales generator. */
  weight: number;
  expiry_tracked: boolean;
  emoji: string;
  supplier_id: string;
  /**
   * Extra sellable packages beyond the product's own pack. The demo uses these
   * where a Ugandan counter really does sell by the spoonful: posho by the sack
   * or the quarter-kilo, nails by the kilo, soda by the crate.
   */
  extra_units?: UnitSeed[];
};

export const PRODUCTS: ProductSeed[] = [
  {
    id: "prd_sugar_kabuye_1kg", sku: "GRO-001", barcode: "6001234500011",
    name: "Kabuye Sugar 1kg", name_lg: "Sukali Kabuye 1kg", category_id: "cat_grocery",
    unit: "kg", cost_price: 4300, sell_price: 5000, wholesale_price: 4700,
    tax_rate: 18, reorder_level: 24, stock: 96, weight: 12, expiry_tracked: false,
    emoji: "🧂", supplier_id: "sup_kakira",
    extra_units: [
      { name: "Half Kg (500g)", nameLg: "Nusu kilo", multiplier: 500, retail: 2700, barcode: "6001234500018" },
      { name: "Quarter Kg (250g)", nameLg: "Kizinga", multiplier: 250, retail: 1400, barcode: "6001234500019" },
      { name: "Carton (12 × 1kg)", multiplier: 12000, retail: 57000, wholesale: 55200, wholesaleMin: 2, barcode: "6001234500107" },
    ],
  },
  {
    id: "prd_sugar_kakira_2kg", sku: "GRO-002", barcode: "6001234500028",
    name: "Kakira Sugar 2kg", name_lg: "Sukali Kakira 2kg", category_id: "cat_grocery",
    unit: "kg", cost_price: 8800, sell_price: 10000, wholesale_price: 9400,
    tax_rate: 18, reorder_level: 12, stock: 42, weight: 6, expiry_tracked: false,
    emoji: "🧂", supplier_id: "sup_kakira",
  },
  {
    id: "prd_posho_2kg", sku: "GRO-003", barcode: "6001234500035",
    name: "Posho (Maize Flour) 2kg", name_lg: "Posho 2kg", category_id: "cat_grocery",
    unit: "kg", cost_price: 5600, sell_price: 6500, wholesale_price: 6100,
    tax_rate: 0, reorder_level: 20, stock: 61, weight: 11, expiry_tracked: false,
    emoji: "🌽", supplier_id: "sup_maganjo",
    extra_units: [
      { name: "Half Kg (500g)", nameLg: "Nusu kilo", multiplier: 500, retail: 1800 },
      { name: "Quarter Kg (250g)", nameLg: "Kizinga", multiplier: 250, retail: 1000 },
      { name: "Sack 50kg", nameLg: "Saga", multiplier: 50000, retail: 160000, wholesale: 152000, wholesaleMin: 2, barcode: "6001234500036" },
    ],
  },
  {
    id: "prd_rice_konson_5kg", sku: "GRO-004", barcode: "6001234500042",
    name: "Super Konson Rice 5kg", name_lg: "Musi Konson 5kg", category_id: "cat_grocery",
    unit: "kg", cost_price: 24000, sell_price: 28000, wholesale_price: 26000,
    tax_rate: 0, reorder_level: 8, stock: 6, weight: 4, expiry_tracked: false,
    emoji: "🍚", supplier_id: "sup_maganjo",
    extra_units: [
      { name: "1 Kg", nameLg: "Kilo", multiplier: 1000, retail: 6000 },
      { name: "Sack 25kg", nameLg: "Saga", multiplier: 25000, retail: 138000, wholesale: 132000, wholesaleMin: 1, barcode: "6001234500043" },
    ],
  },
  {
    id: "prd_oil_mukwano_1l", sku: "GRO-005", barcode: "6001234500059",
    name: "Mukwano Cooking Oil 1L", name_lg: "Mafuta Mukwano 1L", category_id: "cat_grocery",
    unit: "litre", cost_price: 8900, sell_price: 10500, wholesale_price: 9700,
    tax_rate: 18, reorder_level: 10, stock: 34, weight: 8, expiry_tracked: false,
    emoji: "🫗", supplier_id: "sup_mukwano",
    extra_units: [
      { name: "Half Litre (500ml)", nameLg: "Nusu lita", multiplier: 500, retail: 5600 },
      { name: "Jerrycan (5L)", multiplier: 5000, retail: 49000, wholesale: 47500, wholesaleMin: 2, barcode: "6001234500058" },
    ],
  },
  {
    id: "prd_blueband_250g", sku: "GRO-006", barcode: "6001234500066",
    name: "Blue Band 250g", name_lg: "Blue Band 250g", category_id: "cat_grocery",
    unit: "pcs", cost_price: 4200, sell_price: 5000, wholesale_price: 4600,
    tax_rate: 18, reorder_level: 10, stock: 22, weight: 4, expiry_tracked: true,
    emoji: "🧈", supplier_id: "sup_unilever",
  },
  {
    id: "prd_omo_500g", sku: "HOU-001", barcode: "6001234500073",
    name: "Omo Washing Powder 500g", name_lg: "Omo 500g", category_id: "cat_household",
    unit: "pcs", cost_price: 5100, sell_price: 6000, wholesale_price: 5500,
    tax_rate: 18, reorder_level: 12, stock: 48, weight: 7, expiry_tracked: false,
    emoji: "🧺", supplier_id: "sup_unilever",
  },
  {
    id: "prd_salt_500g", sku: "GRO-007", barcode: "6001234500080",
    name: "Top Score Salt 500g", name_lg: "Omunnyu 500g", category_id: "cat_grocery",
    unit: "pcs", cost_price: 1400, sell_price: 2000, wholesale_price: 1700,
    tax_rate: 18, reorder_level: 20, stock: 84, weight: 9, expiry_tracked: false,
    emoji: "🧂", supplier_id: "sup_maganjo",
  },
  {
    id: "prd_flour_riham_1kg", sku: "GRO-008", barcode: "6001234500097",
    name: "Riham Baking Flour 1kg", name_lg: "Buliwa Riham 1kg", category_id: "cat_grocery",
    unit: "kg", cost_price: 4600, sell_price: 5500, wholesale_price: 5000,
    tax_rate: 18, reorder_level: 10, stock: 29, weight: 5, expiry_tracked: true,
    emoji: "🥖", supplier_id: "sup_riham",
  },
  {
    id: "prd_milk_fresh_500ml", sku: "BEV-001", barcode: "6001234500103",
    name: "Fresh Dairy Milk 500ml", name_lg: "Amata 500ml", category_id: "cat_beverage",
    unit: "pcs", cost_price: 2300, sell_price: 3000, wholesale_price: 2600,
    tax_rate: 18, reorder_level: 12, stock: 19, weight: 8, expiry_tracked: true,
    emoji: "🥛", supplier_id: "sup_freshdairy",
    extra_units: [
      { name: "Crate (12 × 500ml)", multiplier: 12, retail: 33000, wholesale: 31800, wholesaleMin: 1, barcode: "6001234500104" },
    ],
  },
  {
    id: "prd_cement_hima_50kg", sku: "HRD-001", barcode: "6001234500110",
    name: "Hima Cement 50kg", name_lg: "Simenti Hima 50kg", category_id: "cat_hardware",
    unit: "bag", cost_price: 31000, sell_price: 35000, wholesale_price: 33000,
    tax_rate: 18, reorder_level: 10, stock: 38, weight: 9, expiry_tracked: false,
    emoji: "🧱", supplier_id: "sup_hima",
    extra_units: [
      { name: "Pallet (20 bags)", multiplier: 20, retail: 660000, wholesale: 640000, wholesaleMin: 1, barcode: "6001234500111" },
    ],
  },
  {
    id: "prd_ironsheet_g28", sku: "HRD-002", barcode: "6001234500127",
    name: "Iron Sheet G28 (2m)", name_lg: "Mabaati G28 (2m)", category_id: "cat_hardware",
    unit: "pcs", cost_price: 27500, sell_price: 32000, wholesale_price: 30000,
    tax_rate: 18, reorder_level: 10, stock: 31, weight: 5, expiry_tracked: false,
    emoji: "🪟", supplier_id: "sup_situku",
  },
  {
    id: "prd_nails_4inch_1kg", sku: "HRD-003", barcode: "6001234500134",
    name: "Nails 4 inch 1kg", name_lg: "Ensonzi 1kg", category_id: "cat_hardware",
    unit: "kg", cost_price: 7200, sell_price: 9000, wholesale_price: 8200,
    tax_rate: 18, reorder_level: 8, stock: 24, weight: 6, expiry_tracked: false,
    emoji: "🔨", supplier_id: "sup_situku",
    extra_units: [
      { name: "Half Kg (500g)", multiplier: 500, retail: 4800 },
      { name: "Quarter Kg (250g)", multiplier: 250, retail: 2500 },
      { name: "Sack 20kg", multiplier: 20000, retail: 168000, wholesale: 160000, wholesaleMin: 1 },
    ],
  },
  {
    id: "prd_padlock_50mm", sku: "HRD-004", barcode: "6001234500141",
    name: "Padlock 50mm", name_lg: "Ekkufulu 50mm", category_id: "cat_hardware",
    unit: "pcs", cost_price: 8500, sell_price: 12000, wholesale_price: 10500,
    tax_rate: 18, reorder_level: 6, stock: 4, weight: 3, expiry_tracked: false,
    emoji: "🔒", supplier_id: "sup_situku",
  },
  {
    id: "prd_jembe", sku: "HRD-005", barcode: "6001234500158",
    name: "Jembe (Hoe)", name_lg: "Ejjembe", category_id: "cat_hardware",
    unit: "pcs", cost_price: 12000, sell_price: 16000, wholesale_price: 14500,
    tax_rate: 18, reorder_level: 5, stock: 9, weight: 3, expiry_tracked: false,
    emoji: "⛏️", supplier_id: "sup_situku",
  },
  {
    id: "prd_wheelbarrow", sku: "HRD-006", barcode: "6001234500165",
    name: "Wheelbarrow", name_lg: "Akagaawo", category_id: "cat_hardware",
    unit: "pcs", cost_price: 68000, sell_price: 85000, wholesale_price: 78000,
    tax_rate: 18, reorder_level: 2, stock: 1, weight: 1, expiry_tracked: false,
    emoji: "🛞", supplier_id: "sup_situku",
  },
  {
    id: "prd_pvc_pipe_half", sku: "HRD-007", barcode: "6001234500172",
    name: 'PVC Pipe 1/2" (3m)', name_lg: 'Pipa ya PVC 1/2"', category_id: "cat_hardware",
    unit: "pcs", cost_price: 6500, sell_price: 8500, wholesale_price: 7600,
    tax_rate: 18, reorder_level: 6, stock: 0, weight: 4, expiry_tracked: false,
    emoji: "🚰", supplier_id: "sup_situku",
  },
  {
    id: "prd_paint_gloss_4l", sku: "HRD-008", barcode: "6001234500189",
    name: "Gloss Paint 4L (Crown)", name_lg: "Langi 4L", category_id: "cat_hardware",
    unit: "pcs", cost_price: 42000, sell_price: 52000, wholesale_price: 48000,
    tax_rate: 18, reorder_level: 3, stock: 2, weight: 2, expiry_tracked: false,
    emoji: "🎨", supplier_id: "sup_crown",
  },
  {
    id: "prd_panadol_10", sku: "PHR-001", barcode: "6001234500196",
    name: "Panadol 500mg (10 tabs)", name_lg: "Panadol (10)", category_id: "cat_pharmacy",
    unit: "tablet", cost_price: 1800, sell_price: 2500, wholesale_price: 2200,
    tax_rate: 0, reorder_level: 15, stock: 38, weight: 10, expiry_tracked: true,
    emoji: "💊", supplier_id: "sup_pharm",
  },
  {
    id: "prd_ors_sachet", sku: "PHR-002", barcode: "6001234500202",
    name: "ORS Sachet", name_lg: "ORS", category_id: "cat_pharmacy",
    unit: "pcs", cost_price: 700, sell_price: 1000, wholesale_price: 850,
    tax_rate: 0, reorder_level: 20, stock: 58, weight: 8, expiry_tracked: true,
    emoji: "💧", supplier_id: "sup_pharm",
  },
  {
    id: "prd_coartem_6", sku: "PHR-003", barcode: "6001234500219",
    name: "Coartem 20/120 (6 tabs)", name_lg: "Coartem (6)", category_id: "cat_pharmacy",
    unit: "tablet", cost_price: 5500, sell_price: 8000, wholesale_price: 7000,
    tax_rate: 0, reorder_level: 10, stock: 6, weight: 5, expiry_tracked: true,
    emoji: "🦟", supplier_id: "sup_pharm",
  },
  {
    id: "prd_cough_syrup", sku: "PHR-004", barcode: "6001234500226",
    name: "Cough Syrup 100ml", name_lg: "Eddagala ly'Okukolola", category_id: "cat_pharmacy",
    unit: "pcs", cost_price: 6000, sell_price: 8500, wholesale_price: 7500,
    tax_rate: 0, reorder_level: 5, stock: 3, weight: 4, expiry_tracked: true,
    emoji: "🍯", supplier_id: "sup_pharm",
  },
  {
    id: "prd_soda_crate", sku: "BEV-002", barcode: "6001234500233",
    name: "Coca-Cola 300ml (crate 24)", name_lg: "Soda (kereeti 24)", category_id: "cat_beverage",
    unit: "crate", cost_price: 26000, sell_price: 30000, wholesale_price: 28000,
    tax_rate: 18, reorder_level: 3, stock: 7, weight: 4, expiry_tracked: false,
    emoji: "🥤", supplier_id: "sup_cocacola",
  },
  {
    id: "prd_water_pack_12", sku: "BEV-003", barcode: "6001234500240",
    name: "Rwenzori Water 500ml (pack 12)", name_lg: "Amazzi Rwenzori (12)", category_id: "cat_beverage",
    unit: "pack", cost_price: 12000, sell_price: 15000, wholesale_price: 13500,
    tax_rate: 18, reorder_level: 5, stock: 11, weight: 4, expiry_tracked: false,
    emoji: "🚰", supplier_id: "sup_rwenzori",
  },
  {
    id: "prd_waragi_200ml", sku: "BEV-004", barcode: "6001234500257",
    name: "Uganda Waragi 200ml", name_lg: "Waragi 200ml", category_id: "cat_beverage",
    unit: "pcs", cost_price: 8000, sell_price: 10000, wholesale_price: 9000,
    tax_rate: 18, reorder_level: 6, stock: 5, weight: 3, expiry_tracked: false,
    emoji: "🥃", supplier_id: "sup_uganda_breweries",
  },
  {
    id: "prd_matchbox_pack", sku: "HOU-002", barcode: "6001234500264",
    name: "Matchbox (pack of 10)", name_lg: "Ebibiriiti (10)", category_id: "cat_household",
    unit: "pack", cost_price: 2500, sell_price: 4000, wholesale_price: 3200,
    tax_rate: 18, reorder_level: 10, stock: 26, weight: 3, expiry_tracked: false,
    emoji: "🔥", supplier_id: "sup_maganjo",
  },
  {
    id: "prd_candles_6", sku: "HOU-003", barcode: "6001234500271",
    name: "Candles (pack of 6)", name_lg: "Amakandulo (6)", category_id: "cat_household",
    unit: "pack", cost_price: 3200, sell_price: 4500, wholesale_price: 3800,
    tax_rate: 18, reorder_level: 8, stock: 14, weight: 3, expiry_tracked: false,
    emoji: "🕯️", supplier_id: "sup_maganjo",
  },
  {
    id: "prd_pads_always", sku: "HOU-004", barcode: "6001234500288",
    name: "Always Sanitary Pads", name_lg: "Padi Always", category_id: "cat_household",
    unit: "pcs", cost_price: 4800, sell_price: 6000, wholesale_price: 5400,
    tax_rate: 18, reorder_level: 10, stock: 18, weight: 5, expiry_tracked: false,
    emoji: "🩷", supplier_id: "sup_unilever",
  },
  {
    id: "prd_soap_lux", sku: "HOU-005", barcode: "6001234500295",
    name: "Lux Bar Soap 100g", name_lg: "Sabbuuni Lux", category_id: "cat_household",
    unit: "pcs", cost_price: 2800, sell_price: 3500, wholesale_price: 3100,
    tax_rate: 18, reorder_level: 12, stock: 32, weight: 5, expiry_tracked: false,
    emoji: "🧼", supplier_id: "sup_unilever",
  },
  {
    id: "prd_broom", sku: "HOU-006", barcode: "6001234500301",
    name: "Broom (soft)", name_lg: "Kyesaniriro", category_id: "cat_household",
    unit: "pcs", cost_price: 5000, sell_price: 7000, wholesale_price: 6000,
    tax_rate: 18, reorder_level: 4, stock: 9, weight: 2, expiry_tracked: false,
    emoji: "🧹", supplier_id: "sup_maganjo",
  },
];

export type SupplierSeed = {
  id: string;
  name: string;
  contact: string;
  phone: string;
  district: string;
  terms: string;
  lead_days: number;
};

export const SUPPLIERS: SupplierSeed[] = [
  { id: "sup_mukwano", name: "Mukwano Industries", contact: "Grace Auma", phone: "+256414234567", district: "Kampala", terms: "30 days", lead_days: 2 },
  { id: "sup_kakira", name: "Kakira Sugar Depot", contact: "Sula Kizito", phone: "+256772501234", district: "Jinja", terms: "Cash on delivery", lead_days: 1 },
  { id: "sup_hima", name: "Hima Cement Depot Ntinda", contact: "Peter Ochieng", phone: "+256782114455", district: "Kampala", terms: "Half now, half on delivery", lead_days: 2 },
  { id: "sup_unilever", name: "Unilever Uganda (Kikuubo)", contact: "Diana Nakku", phone: "+256414301889", district: "Kampala", terms: "30 days", lead_days: 3 },
  { id: "sup_maganjo", name: "Maganjo Grain Millers", contact: "Hassan Ssembatya", phone: "+256752993311", district: "Wakiso", terms: "Cash on delivery", lead_days: 1 },
  { id: "sup_riham", name: "Riham Depot Kawempe", contact: "Joan Kirabo", phone: "+256700445566", district: "Kampala", terms: "14 days", lead_days: 2 },
  { id: "sup_situku", name: "Situku Hardware Wholesale", contact: "Robert Mugisha", phone: "+256772334455", district: "Kampala", terms: "30 days", lead_days: 2 },
  { id: "sup_crown", name: "Crown Paints Uganda", contact: "Alice Nabweteme", phone: "+256414567890", district: "Kampala", terms: "30 days", lead_days: 3 },
  { id: "sup_pharm", name: "Joint Medical Store", contact: "Dr. Okumu", phone: "+256414510100", district: "Kampala", terms: "14 days", lead_days: 4 },
  { id: "sup_cocacola", name: "Coca-Cola Kwanza Depot", contact: "Brian Ssekitoleko", phone: "+256414320000", district: "Kampala", terms: "Cash on delivery", lead_days: 1 },
  { id: "sup_rwenzori", name: "Rwenzori Beverages", contact: "Miriam Achieng", phone: "+256414345678", district: "Kampala", terms: "14 days", lead_days: 2 },
  { id: "sup_uganda_breweries", name: "Uganda Breweries Depot", contact: "Fred Kaggwa", phone: "+256414300100", district: "Kampala", terms: "30 days", lead_days: 3 },
  { id: "sup_freshdairy", name: "Fresh Dairy (Brookside)", contact: "Sylvia Namusoke", phone: "+256414220300", district: "Kampala", terms: "7 days", lead_days: 1 },
];

/**
 * Days from seed time until the open batch expires. Negative means the batch
 * has already gone off and is waiting to be written off — that is what the
 * "Expiring soon" filter is for, and it is a normal thing to find in a duka.
 */
export const EXPIRY_PLAN: Record<string, number> = {
  prd_milk_fresh_500ml: -1,
  prd_blueband_250g: 12,
  prd_flour_riham_1kg: 26,
  prd_panadol_10: 41,
  prd_ors_sachet: 90,
  prd_coartem_6: 150,
  prd_cough_syrup: 6,
};

export type CustomerSeed = {
  id: string;
  name: string;
  phone: string;
  location: string;
  credit_limit: number;
  trust_score: number;
  notes: string | null;
};

export const CUSTOMERS: CustomerSeed[] = [
  {
    id: "cus_nakato", name: "Nakato Sarah", phone: "0772345678",
    location: "Kikuubo Lane, stall 41", credit_limit: 300000, trust_score: 82,
    notes: "Buys sugar & posho for her food stall. Pays every Saturday.",
  },
  {
    id: "cus_mukasa", name: "Mukasa John", phone: "0700112233",
    location: "Nakawa, Block C", credit_limit: 150000, trust_score: 58,
    notes: "Construction foreman. Slow payer — follow up weekly.",
  },
  {
    id: "cus_aisha", name: "Aisha Nabirye", phone: "0759887665",
    location: "Bwaise II", credit_limit: 500000, trust_score: 91,
    notes: "Wholesale customer, buys cement by the pallet.",
  },
  {
    id: "cus_kato", name: "Kato Emmanuel", phone: "0782990011",
    location: "Kalerwe, Restaurant", credit_limit: 800000, trust_score: 88,
    notes: "Runs Kalerwe Eats. Weekly settlement on Mondays.",
  },
  {
    id: "cus_namusoke", name: "Namusoke Grace", phone: "0704556778",
    location: "Wandegeya", credit_limit: 100000, trust_score: 95,
    notes: "Cash-only regular.",
  },
  {
    id: "cus_ssempala", name: "Ssempala Robert", phone: "0776221334",
    location: "Kawempe Ttula", credit_limit: 200000, trust_score: 41,
    notes: "Overdue since last month. Manager to visit.",
  },
  {
    id: "cus_byaruhanga", name: "Byaruhanga Moses", phone: "0703445990",
    location: "Ntinda Kigoowa", credit_limit: 250000, trust_score: 77,
    notes: "Hardware contractor.",
  },
];

export type ExpenseSeed = {
  category: ExpenseCategory;
  description: string;
  amount: number;
  method: PaymentMethod;
  paid_to: string;
  days_ago: number;
  recurring: boolean;
};

export const EXPENSES: ExpenseSeed[] = [
  { category: "rent", description: "Shop rent — Kikuubo", amount: 900000, method: "cash", paid_to: "Landlord: Hajj Ssemwanga", days_ago: 4, recurring: true },
  { category: "salaries", description: "Staff salaries (3 attendants)", amount: 780000, method: "mtn_momo", paid_to: "Payroll", days_ago: 3, recurring: true },
  { category: "utilities", description: "UMEME electricity token", amount: 180000, method: "mtn_momo", paid_to: "UMEME", days_ago: 6, recurring: true },
  { category: "utilities", description: "NWSC water bill", amount: 45000, method: "airtel_money", paid_to: "NWSC", days_ago: 8, recurring: true },
  { category: "transport", description: "Boda deliveries to Kalerwe", amount: 60000, method: "cash", paid_to: "Boda stage", days_ago: 1, recurring: false },
  { category: "licensing", description: "KCCA trading licence renewal", amount: 125000, method: "cash", paid_to: "KCCA", days_ago: 12, recurring: false },
  { category: "security", description: "Night guard — November", amount: 80000, method: "cash", paid_to: "SGA Security", days_ago: 5, recurring: true },
  { category: "airtime_data", description: "Airtime & data bundles", amount: 20000, method: "mtn_momo", paid_to: "MTN", days_ago: 2, recurring: true },
  { category: "stock_purchase", description: "Sugar restock — 20 bags Kakira", amount: 860000, method: "mtn_momo", paid_to: "Kakira Sugar Depot", days_ago: 7, recurring: false },
  { category: "stock_purchase", description: "Cement restock — 30 bags Hima", amount: 930000, method: "cash", paid_to: "Hima Cement Depot", days_ago: 10, recurring: false },
  { category: "tax", description: "URA presumptive tax — Q4", amount: 350000, method: "cash", paid_to: "URA", days_ago: 15, recurring: true },
  { category: "other", description: "Shop repairs — door hinge", amount: 35000, method: "cash", paid_to: "Fundi Ismail", days_ago: 3, recurring: false },
  { category: "transport", description: "Lorry hire from Kikuubo to Nakawa", amount: 80000, method: "cash", paid_to: "Transporters Assoc.", days_ago: 9, recurring: false },
  { category: "utilities", description: "Water tank cleaning", amount: 25000, method: "cash", paid_to: "Fundi", days_ago: 18, recurring: false },
];
