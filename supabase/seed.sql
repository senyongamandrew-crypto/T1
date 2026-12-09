-- ============================================================================
--  HAX · seed.sql  —  demo tenant "Kampala Central General Traders"
--
--  This is NOT a migration. Apply it only to a scratch database:
--      psql "$DATABASE_URL" -f supabase/migrations/0001_init.sql
--      psql "$DATABASE_URL" -f supabase/migrations/0002_rls.sql
--      psql "$DATABASE_URL" -f supabase/seed.sql
--
--  On Supabase, the equivalent demo data is generated on-device by
--  lib/db/seed/build.ts so that the PWA has something to show before the
--  first successful sync.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Demo identities. On Supabase, replace these with real auth.users ids.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'andrew@kampalacentral.co.ug'),
  ('22222222-2222-4222-8222-222222222222', 'patricia@kampalacentral.co.ug'),
  ('33333333-3333-4333-8333-333333333333', 'brian@kampalacentral.co.ug'),
  ('44444444-4444-4444-8444-444444444444', 'joan@kampalacentral.co.ug')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Business
-- ---------------------------------------------------------------------------
insert into businesses (
  id, name, legal_name, tin, business_type, district, address, phone, email,
  owner_user_id, logo_emoji, efris_enabled, efris_device_id, closing_time, settings
) values (
  'aaaaaaaa-0000-4000-8000-000000000001',
  'Kampala Central General Traders',
  'Kampala Central General Traders Ltd',
  '1002345678',
  'mixed', 'Kampala', 'Shop 14, Kikuubo Lane, Kampala',
  '+256772401882', 'accounts@kampalacentral.co.ug',
  '11111111-1111-4111-8111-111111111111',
  '🏪', true, 'EFRIS-UG-KLA-88213', '20:00',
  '{"vat_registered": true, "vat_rate": 18, "low_stock_alerts": true}'::jsonb
);

insert into branches (id, business_id, name, code, address, district, phone, is_default, opens_at, closes_at) values
  ('bbbbbbbb-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001',
   'Kikuubo Main', 'KKB', 'Shop 14, Kikuubo Lane', 'Kampala Central', '+256772401882', true, '07:30', '20:00'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001',
   'Nakawa Market', 'NKW', 'Block B, Stall 22, Nakawa Market', 'Nakawa', '+256759118730', false, '08:00', '19:00'),
  ('bbbbbbbb-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001',
   'Wandegeya Kikoni', 'WDG', 'Kikoni Junction, Wandegeya', 'Kawempe', '+256700233109', false, '08:30', '20:30');

insert into users_roles (id, business_id, branch_id, user_id, full_name, phone, role, is_active) values
  ('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', null,
   '11111111-1111-4111-8111-111111111111', 'Ssemakula Andrew', '+256772401882', 'owner', true),
  ('cccccccc-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', null,
   '22222222-2222-4222-8222-222222222222', 'Namuli Patricia', '+256700233109', 'manager', true),
  ('cccccccc-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001',
   'bbbbbbbb-0000-4000-8000-000000000001', '33333333-3333-4333-8333-333333333333',
   'Okello Brian', '+256782661004', 'cashier', true),
  ('cccccccc-0000-4000-8000-000000000004', 'aaaaaaaa-0000-4000-8000-000000000001',
   'bbbbbbbb-0000-4000-8000-000000000002', '44444444-4444-4444-8444-444444444444',
   'Nakimuli Joan', '+256759118730', 'cashier', true);

-- ---------------------------------------------------------------------------
-- Catalogue
-- ---------------------------------------------------------------------------
insert into categories (id, business_id, name, name_lg, emoji, sort_order) values
  ('dddddddd-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Groceries',   'Ebyokulya',   '🌾', 0),
  ('dddddddd-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Hardware',    'Ebizimba',    '🔧', 1),
  ('dddddddd-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001', 'Pharmacy',    'Eddagala',    '💊', 2),
  ('dddddddd-0000-4000-8000-000000000004', 'aaaaaaaa-0000-4000-8000-000000000001', 'Beverages',   'Ebyokunywa',  '🥤', 3),
  ('dddddddd-0000-4000-8000-000000000005', 'aaaaaaaa-0000-4000-8000-000000000001', 'Household',   'Ebya awaka',  '🧼', 4);

insert into suppliers (business_id, name, contact_name, phone, district, terms, lead_days, notes) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Mukwano Industries',         'Grace Auma',   '+256414234567', 'Kampala', '30 days',                      2, null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Kakira Sugar Depot',         'Sula Kizito',  '+256772501234', 'Jinja',   'Cash on delivery',             1, null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Hima Cement Depot Ntinda',   'Peter Ochieng','+256782114455', 'Kampala', 'Half now, half on delivery',   2, 'Price moves with the kiln. Always confirm before ordering a full pallet.'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Unilever Uganda (Kikuubo)',  'Diana Nakku',  '+256414301889', 'Kampala', '30 days',                      3, null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Maganjo Grain Millers',      'Hassan Ssembatya', '+256752993311', 'Wakiso', 'Cash on delivery',          1, null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Riham Depot Kawempe',        'Joan Kirabo',  '+256700445566', 'Kampala', '14 days',                      2, null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Situku Hardware Wholesale',  'Robert Mugisha','+256772334455','Kampala', '30 days',                      2, null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Joint Medical Store',        'Dr. Okumu',    '+256414510100', 'Kampala', '14 days',                      4, null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Coca-Cola Kwanza Depot',     'Brian Ssekitoleko', '+256414320000', 'Kampala', 'Cash on delivery',         1, null),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Fresh Dairy (Brookside)',    'Sylvia Namusoke', '+256414220300', 'Kampala', '7 days',                    1, 'Delivers every morning except Sunday.');

-- Products with deterministic ids derived from the SKU.
with p (sku, barcode, name, name_lg, category, unit, cost_price, sell_price, tax_rate, reorder_level, emoji, qty) as (
  values
    ('GRO-001', '6001234500011', 'Kabuye Sugar 1kg',            'Sukali Kabuye 1kg',  'Groceries', 'kg',     4300,  5000, 18, 24, '🧂', 96),
    ('GRO-002', '6001234500028', 'Kakira Sugar 2kg',            'Sukali Kakira 2kg',  'Groceries', 'kg',     8800, 10000, 18, 12, '🧂', 42),
    ('GRO-003', '6001234500035', 'Posho (Maize Flour) 2kg',     'Posho 2kg',          'Groceries', 'kg',     5600,  6500,  0, 20, '🌽', 61),
    ('GRO-004', '6001234500042', 'Super Konson Rice 5kg',       'Musi Konson 5kg',    'Groceries', 'kg',    24000, 28000,  0,  8, '🍚',  6),
    ('GRO-005', '6001234500059', 'Mukwano Cooking Oil 1L',      'Mafuta Mukwano 1L',  'Groceries', 'litre',  8900, 10500, 18, 10, '🫗', 34),
    ('GRO-006', '6001234500066', 'Blue Band 250g',              'Blue Band 250g',     'Groceries', 'pcs',    4200,  5000, 18, 10, '🧈', 22),
    ('GRO-007', '6001234500080', 'Top Score Salt 500g',         'Omunnyu 500g',       'Groceries', 'pcs',    1400,  2000, 18, 20, '🧂', 84),
    ('GRO-008', '6001234500097', 'Riham Baking Flour 1kg',      'Buliwa Riham 1kg',   'Groceries', 'kg',     4600,  5500, 18, 10, '🥖', 29),
    ('HOU-001', '6001234500073', 'Omo Washing Powder 500g',     'Omo 500g',           'Household', 'pcs',    5100,  6000, 18, 12, '🧺', 48),
    ('HOU-002', '6001234500264', 'Matchbox (pack of 10)',       'Ebibiriiti (10)',    'Household', 'pack',   2500,  4000, 18, 10, '🔥', 26),
    ('HOU-003', '6001234500271', 'Candles (pack of 6)',         'Amakandulo (6)',     'Household', 'pack',   3200,  4500, 18,  8, '🕯️', 14),
    ('HOU-004', '6001234500288', 'Always Sanitary Pads',        'Padi Always',        'Household', 'pcs',    4800,  6000, 18, 10, '🩷', 18),
    ('HOU-005', '6001234500295', 'Lux Bar Soap 100g',           'Sabbuuni Lux',       'Household', 'pcs',    2800,  3500, 18, 12, '🧼', 32),
    ('HOU-006', '6001234500301', 'Broom (soft)',                'Kyesaniriro',        'Household', 'pcs',    5000,  7000, 18,  4, '🧹',  9),
    ('HRD-001', '6001234500110', 'Hima Cement 50kg',            'Simenti Hima 50kg',  'Hardware',  'bag',   31000, 35000, 18, 10, '🧱', 38),
    ('HRD-002', '6001234500127', 'Iron Sheet G28 (2m)',         'Mabaati G28 (2m)',   'Hardware',  'pcs',   27500, 32000, 18, 10, '🪟', 31),
    ('HRD-003', '6001234500134', 'Nails 4 inch 1kg',            'Ensonzi 1kg',        'Hardware',  'kg',     7200,  9000, 18,  8, '🔨', 24),
    ('HRD-004', '6001234500141', 'Padlock 50mm',                'Ekkufulu 50mm',      'Hardware',  'pcs',    8500, 12000, 18,  6, '🔒',  4),
    ('HRD-005', '6001234500158', 'Jembe (Hoe)',                 'Ejjembe',            'Hardware',  'pcs',   12000, 16000, 18,  5, '⛏️',  9),
    ('HRD-006', '6001234500165', 'Wheelbarrow',                 'Akagaawo',           'Hardware',  'pcs',   68000, 85000, 18,  2, '🛞',  1),
    ('HRD-007', '6001234500172', 'PVC Pipe 1/2" (3m)',          'Pipa ya PVC 1/2"',   'Hardware',  'pcs',    6500,  8500, 18,  6, '🚰',  0),
    ('HRD-008', '6001234500189', 'Gloss Paint 4L (Crown)',      'Langi 4L',           'Hardware',  'pcs',   42000, 52000, 18,  3, '🎨',  2),
    ('PHR-001', '6001234500196', 'Panadol 500mg (10 tabs)',     'Panadol (10)',       'Pharmacy',  'tablet', 1800,  2500,  0, 15, '💊', 38),
    ('PHR-002', '6001234500202', 'ORS Sachet',                  'ORS',                'Pharmacy',  'pcs',     700,  1000,  0, 20, '💧', 58),
    ('PHR-003', '6001234500219', 'Coartem 20/120 (6 tabs)',     'Coartem (6)',        'Pharmacy',  'tablet', 5500,  8000,  0, 10, '🦟',  6),
    ('PHR-004', '6001234500226', 'Cough Syrup 100ml',           'Eddagala ly''Okukolola', 'Pharmacy', 'pcs', 6000,  8500,  0,  5, '🍯',  3),
    ('BEV-001', '6001234500103', 'Fresh Dairy Milk 500ml',      'Amata 500ml',        'Beverages', 'pcs',    2300,  3000, 18, 12, '🥛', 19),
    ('BEV-002', '6001234500233', 'Coca-Cola 300ml (crate 24)',  'Soda (kereeti 24)',  'Beverages', 'crate', 26000, 30000, 18,  3, '🥤',  7),
    ('BEV-003', '6001234500240', 'Rwenzori Water 500ml (pack 12)', 'Amazzi Rwenzori (12)', 'Beverages', 'pack', 12000, 15000, 18, 5, '🚰', 11),
    ('BEV-004', '6001234500257', 'Uganda Waragi 200ml',         'Waragi 200ml',       'Beverages', 'pcs',    8000, 10000, 18,  6, '🥃',  5)
)
insert into products (
  id, business_id, sku, barcode, name, name_lg, category_id, unit,
  cost_price, sell_price, tax_rate, vat_class, reorder_level, emoji, expiry_tracked
)
select
  md5('hax:product:' || p.sku)::uuid,
  'aaaaaaaa-0000-4000-8000-000000000001',
  p.sku, p.barcode, p.name, p.name_lg, c.id, p.unit::product_unit,
  p.cost_price, p.sell_price, p.tax_rate,
  -- Unprocessed food and medicines are exempt in Uganda; everything else on
  -- this shelf is standard-rated. Keep in step with EXEMPT_SKUS in the app seed.
  case when p.sku in ('GRO-003', 'GRO-004', 'PHR-001', 'PHR-002', 'PHR-003', 'PHR-004')
       then 'exempt'::vat_class else 'standard'::vat_class end,
  p.reorder_level, p.emoji,
  p.category in ('Pharmacy', 'Groceries')
from p
join categories c on c.name = p.category and c.business_id = 'aaaaaaaa-0000-4000-8000-000000000001';

-- Stock on hand for all three branches (main full, satellite stores leaner).
insert into stock_levels (business_id, branch_id, product_id, quantity, reorder_level, avg_cost)
select
  'aaaaaaaa-0000-4000-8000-000000000001',
  b.id,
  p.id,
  greatest(0, round(
    (case p.sku
      when 'GRO-004' then 6   when 'HRD-004' then 4   when 'PHR-004' then 3
      when 'HRD-006' then 1   when 'HRD-008' then 2   when 'HRD-007' then 0
      when 'BEV-004' then 5   when 'PHR-003' then 6   else 30
    end) * (case b.code when 'KKB' then 1.0 when 'NKW' then 0.58 else 0.4 end)
  ))::int,
  greatest(1, round(
    p.reorder_level * (case b.code when 'KKB' then 1.0 when 'NKW' then 0.6 else 0.4 end)
  ))::int,
  p.cost_price
from branches b
cross join products p
where b.business_id = 'aaaaaaaa-0000-4000-8000-000000000001'
  and p.business_id = 'aaaaaaaa-0000-4000-8000-000000000001'
on conflict (branch_id, product_id) do nothing;

-- ---------------------------------------------------------------------------
-- Customers / ebanja
-- ---------------------------------------------------------------------------
-- Every unit on the shelf belongs to a batch. Food and medicine carry a real
-- expiry date; hardware carries none. Later movements eat the oldest batch
-- first, so these two numbers stay in step (see v_batch_drift).
insert into stock_batches (
  business_id, branch_id, product_id, supplier_id, batch_number,
  buying_cost_per_base_unit, initial_base_qty, remaining_base_qty, expiry_date, received_at
)
select
  sl.business_id, sl.branch_id, sl.product_id, p.supplier_id,
  'B-' || p.sku, sl.avg_cost_per_base_unit, sl.quantity, sl.quantity,
  case p.sku
    when 'BEV-001' then current_date - 1   -- milk already off
    when 'PHR-004' then current_date + 6   -- cough syrup, use it this week
    when 'GRO-006' then current_date + 12
    when 'GRO-008' then current_date + 26
    when 'PHR-001' then current_date + 41
    when 'PHR-002' then current_date + 90
    when 'PHR-003' then current_date + 150
    else null
  end,
  current_date - 14
from stock_levels sl
join products p on p.id = sl.product_id
where sl.quantity > 0;

-- Two purchase orders: one sent to Situku on Monday, one still a draft.
insert into purchase_orders (
  business_id, branch_id, supplier_id, supplier_name, po_no, status, channel,
  items, item_count, total, message, note, created_by_name, sent_at
)
select
  'aaaaaaaa-0000-4000-8000-000000000001',
  'bbbbbbbb-0000-4000-8000-000000000001',
  s.id,
  s.name,
  v.po_no,
  v.status,
  v.channel,
  v.items,
  jsonb_array_length(v.items),
  (select sum((i ->> 'quantity')::bigint * (i ->> 'unit_cost')::bigint) from jsonb_array_elements(v.items) i),
  v.message,
  v.note,
  'Ssemakula Andrew',
  case when v.status = 'sent' then now() - interval '3 days' else null end
from (values
  ('PO-0001', 'sent', 'whatsapp', 'Situku Hardware Wholesale', 'Deliver to Kikuubo shop before Friday',
   '[{"name":"Iron Sheets 28g","unit":"pcs","quantity":24,"unit_cost":38000},
     {"name":"Padlock 50mm","unit":"pcs","quantity":8,"unit_cost":12000},
     {"name":"PVC Pipe 1/2in","unit":"roll","quantity":12,"unit_cost":26000}]'::jsonb),
  ('PO-0002', 'draft', 'manual', 'Hima Cement Depot Ntinda', null,
   '[{"name":"Hima Cement 50kg","unit":"bag","quantity":24,"unit_cost":31000}]'::jsonb)
) as v(po_no, status, channel, supplier_name, note, items)
join suppliers s
  on s.name = v.supplier_name
 and s.business_id = 'aaaaaaaa-0000-4000-8000-000000000001'
on conflict (business_id, po_no) do nothing;

insert into customers (id, business_id, name, phone, location, credit_limit, trust_score, notes) values
  ('eeeeeeee-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Nakato Sarah',    '0772345678', 'Kikuubo Lane, stall 41', 300000, 82, 'Buys sugar & posho for her food stall. Pays every Saturday.'),
  ('eeeeeeee-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'Mukasa John',     '0700112233', 'Nakawa, Block C',        150000, 58, 'Construction foreman. Slow payer — follow up weekly.'),
  ('eeeeeeee-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001', 'Aisha Nabirye',   '0759887665', 'Bwaise II',              500000, 91, 'Wholesale customer, buys cement by the pallet.'),
  ('eeeeeeee-0000-4000-8000-000000000004', 'aaaaaaaa-0000-4000-8000-000000000001', 'Kato Emmanuel',   '0782990011', 'Kalerwe, Restaurant',    800000, 88, 'Runs Kalerwe Eats. Weekly settlement on Mondays.'),
  ('eeeeeeee-0000-4000-8000-000000000005', 'aaaaaaaa-0000-4000-8000-000000000001', 'Namusoke Grace',  '0704556778', 'Wandegeya',              100000, 95, 'Cash-only regular.'),
  ('eeeeeeee-0000-4000-8000-000000000006', 'aaaaaaaa-0000-4000-8000-000000000001', 'Ssempala Robert', '0776221334', 'Kawempe Ttula',          200000, 41, 'Overdue since last month. Manager to visit.'),
  ('eeeeeeee-0000-4000-8000-000000000007', 'aaaaaaaa-0000-4000-8000-000000000001', 'Byaruhanga Moses','0703445990', 'Ntinda Kigoowa',         250000, 77, 'Hardware contractor.');

-- Opening ebanja balances (two of these are the shop's problem cases).
insert into customers_credit_ledger (
  business_id, branch_id, customer_id, customer_name, entry_type, amount, balance_after,
  due_date, note, recorded_by, recorded_by_name, occurred_at
) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'eeeeeeee-0000-4000-8000-000000000006', 'Ssempala Robert', 'credit_sale', 165000, 165000,
   current_date - 30, 'Cement on credit — site at Ttula',
   'cccccccc-0000-4000-8000-000000000002', 'Namuli Patricia', now() - interval '44 days'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002',
   'eeeeeeee-0000-4000-8000-000000000002', 'Mukasa John', 'credit_sale', 118000, 118000,
   current_date - 19, 'Iron sheets for school repair',
   'cccccccc-0000-4000-8000-000000000002', 'Namuli Patricia', now() - interval '33 days'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'eeeeeeee-0000-4000-8000-000000000001', 'Nakato Sarah', 'credit_sale', 69000, 69000,
   current_date + 9, 'Sugar & posho for the food stall',
   'cccccccc-0000-4000-8000-000000000003', 'Okello Brian', now() - interval '5 days'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'eeeeeeee-0000-4000-8000-000000000001', 'Nakato Sarah', 'repayment', -20000, 49000,
   null, 'Part payment received at counter',
   'cccccccc-0000-4000-8000-000000000003', 'Okello Brian', now() - interval '2 days');

-- ---------------------------------------------------------------------------
-- One worked sale, end to end (offline-created, then synced)
-- ---------------------------------------------------------------------------
insert into sales (
  id, business_id, branch_id, receipt_no, customer_id, customer_name,
  served_by, served_by_name, channel, status,
  subtotal, discount_total, tax_total, total, amount_paid, balance_due,
  payment_status, cost_total, sale_at, device_id, client_uuid, sync_status
) values (
  'ffffffff-0000-4000-8000-000000000001',
  'aaaaaaaa-0000-4000-8000-000000000001',
  'bbbbbbbb-0000-4000-8000-000000000001',
  'KKB-0119',
  'eeeeeeee-0000-4000-8000-000000000001', 'Nakato Sarah',
  'cccccccc-0000-4000-8000-000000000003', 'Okello Brian',
  'walk_in', 'completed',
  45000, 0, 6864, 45000, 45000, 0, 'paid', 37000,
  now() - interval '35 minutes', 'dev_techo_kkb', 'cu_demo_sale_1', 'synced'
);

insert into sale_items (sale_id, business_id, product_id, product_name, quantity, unit_price, unit_cost, discount, line_total)
values
  ('ffffffff-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001',
   md5('hax:product:GRO-001')::uuid, 'Kabuye Sugar 1kg', 2, 5000, 4300, 0, 10000),
  ('ffffffff-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001',
   md5('hax:product:HRD-001')::uuid, 'Hima Cement 50kg', 1, 35000, 31000, 0, 35000);

insert into payments (
  business_id, branch_id, sale_id, customer_id, direction, method, amount,
  reference, received_by, received_by_name, paid_at, reconciled
) values (
  'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
  'ffffffff-0000-4000-8000-000000000001', 'eeeeeeee-0000-4000-8000-000000000001',
  'in', 'cash', 45000, 'cash',
  'cccccccc-0000-4000-8000-000000000003', 'Okello Brian', now() - interval '35 minutes', true
);

-- Stock movement for that sale is written by the till; the trigger keeps
-- stock_levels in step.
insert into stock_movements (
  business_id, branch_id, product_id, movement_type, quantity, unit_cost,
  reference_type, reference_id, note, created_by, created_by_name, device_id
) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   md5('hax:product:GRO-001')::uuid, 'sale_out', -2, 4300, 'sale',
   'ffffffff-0000-4000-8000-000000000001', 'Sale KKB-0119',
   'cccccccc-0000-4000-8000-000000000003', 'Okello Brian', 'dev_techo_kkb'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   md5('hax:product:HRD-001')::uuid, 'sale_out', -1, 31000, 'sale',
   'ffffffff-0000-4000-8000-000000000001', 'Sale KKB-0119',
   'cccccccc-0000-4000-8000-000000000003', 'Okello Brian', 'dev_techo_kkb');

-- EFRIS invoice queued for that sale.
insert into efris_tax_records (
  business_id, branch_id, sale_id, taxable_amount, vat_amount, total, status
) values (
  'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
  'ffffffff-0000-4000-8000-000000000001', 38136, 6864, 45000, 'pending'
);

-- A parsed MTN MoMo SMS waiting to be matched.
insert into momo_parsed_messages (
  business_id, provider, source, raw_text, amount, transaction_id,
  sender_name, sender_phone, confidence, status, message_at
) values (
  'aaaaaaaa-0000-4000-8000-000000000001', 'mtn', 'sms',
  'Y''ello. You have received UGX 45,000 from NAKATO SARAH 256772345678. Ref: MP882134905. Your new balance is UGX 1,254,300.',
  45000, 'MP882134905', 'NAKATO SARAH', '0772345678', 0.96, 'parsed', now() - interval '3 hours'
);

-- An escrow order held for delivery.
insert into escrow_transactions (
  business_id, branch_id, buyer_name, buyer_phone, order_ref, amount, fee, status,
  courier, delivery_note, release_code_hint, release_code_hash, pin_attempts, held_at
) values (
  'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
  'Nabweteme Diana', '0776112233', 'HX-4K7Q2', 210000, 4200, 'held',
  'Boda — Kato (Wandegeya stage)', 'Deliver 6 bags Hima cement to Kikoni. Ask for Mama Diana.',
  '••13',
  -- sha256('HX-4K7Q2:482913') — the demo PIN is 482913 for this order
  '7323a28791c5c164cc9276c4c3d5ea0b3a2e00728697aa8adb1909d829befc5c',
  0, now() - interval '4 hours'
);

-- Expenses and tax obligations.
insert into expenses (business_id, branch_id, category, description, amount, payment_method, paid_to, spent_by, spent_by_name, spent_at, is_recurring) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 'rent',        'Shop rent — Kikuubo',            900000, 'cash',      'Landlord: Hajj Ssemwanga', 'cccccccc-0000-4000-8000-000000000001', 'Ssemakula Andrew', now() - interval '4 days',  true),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 'salaries',    'Staff salaries (3 attendants)',  780000, 'mtn_momo',  'Payroll',                 'cccccccc-0000-4000-8000-000000000001', 'Ssemakula Andrew', now() - interval '3 days',  true),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 'utilities',   'UMEME electricity token',        180000, 'mtn_momo',  'UMEME',                   'cccccccc-0000-4000-8000-000000000002', 'Namuli Patricia', now() - interval '6 days',  true),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 'transport',   'Boda deliveries to Kalerwe',      60000, 'cash',      'Boda stage',              'cccccccc-0000-4000-8000-000000000002', 'Namuli Patricia', now() - interval '1 day',   false);

insert into tax_obligations (business_id, kind, label, period, amount_due, due_date, status) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'presumptive', 'Presumptive tax — December', 'December', 120000, current_date + 4,  'due'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'vat',         'VAT return — Q4',            'Q4',       412000, current_date + 15, 'upcoming'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'withholding', 'PAYE — November payroll',    'November',  68000, current_date - 6,  'overdue');

-- Devices seen at the shop.
insert into devices (id, business_id, branch_id, name, platform, app_version, last_seen_at) values
  ('dev_techo_kkb',  'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001', 'Tecno Spark 8C (counter)', 'android', '1.0.0', now()),
  ('dev_samsung_nkw','aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 'Samsung A14 (Patricia)',   'android', '1.0.0', now() - interval '38 minutes'),
  ('dev_web_desktop','aaaaaaaa-0000-4000-8000-000000000001', null,                                   'Office laptop (Chrome)',   'web',     '1.0.0', now() - interval '5 hours');

-- Shift cash-ups. Yesterday's drawer came up UGX 45,000 short: it is closed,
-- flagged, and stamped into audit_logs. The other cash-up balanced, and the
-- shift that is open right now has not been counted yet.
insert into shifts (
  id, business_id, branch_id, opened_by, opened_by_name, opened_at,
  closed_by, closed_by_name, closed_by_role, closed_at,
  opening_float, expected_cash, expected_mtn, expected_airtel,
  counted_cash, counted_mtn, counted_airtel, cash_variance, momo_variance,
  variance_reason, status, note
) values
  ('55555555-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'cccccccc-0000-4000-8000-000000000003', 'Okello Brian', now() - interval '2 days' - interval '19 hours',
   'cccccccc-0000-4000-8000-000000000002', 'Namuli Patricia', 'manager', now() - interval '2 days' - interval '8 hours',
   100000, 664500, 118000, 45000,
   664500, 118000, 45000, 0, 0,
   null, 'closed', 'Balanced at close'),

  ('55555555-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'cccccccc-0000-4000-8000-000000000003', 'Okello Brian', now() - interval '1 day' - interval '19 hours',
   'cccccccc-0000-4000-8000-000000000002', 'Namuli Patricia', 'manager', now() - interval '1 day' - interval '8 hours',
   100000, 710500, 96000, 32000,
   665500, 96000, 32000, -45000, 0,
   'Cash count short after the evening rush. 3 receipts unaccounted for.', 'flagged', null),

  ('55555555-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'cccccccc-0000-4000-8000-000000000003', 'Okello Brian', now() - interval '6 hours',
   null, null, null, null,
   100000, 0, 0, 0,
   null, null, null, 0, 0,
   null, 'open', 'Counter opened at 08:30');

-- The short cash-up above, frozen in the audit trail.
insert into audit_logs (
  business_id, branch_id, actor_id, actor_name, actor_role, action,
  table_name, record_id, entity_label, before, after, reason, created_at
) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'cccccccc-0000-4000-8000-000000000002', 'Namuli Patricia', 'manager', 'cash_variance',
   'shifts', '55555555-0000-4000-8000-000000000002',
   'Cash-up 19:00 · short UGX 45,000',
   '{"expected_cash": 710500}'::jsonb,
   '{"counted_cash": 665500, "variance": -45000, "status": "flagged"}'::jsonb,
   'Cash count short after the evening rush. 3 receipts unaccounted for.',
   now() - interval '1 day' - interval '8 hours'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'cccccccc-0000-4000-8000-000000000002', 'Namuli Patricia', 'manager', 'shift_close',
   'shifts', '55555555-0000-4000-8000-000000000001',
   'Cash-up 19:00 · balanced',
   '{"expected_cash": 664500}'::jsonb,
   '{"counted_cash": 664500, "variance": 0, "status": "closed"}'::jsonb,
   null,
   now() - interval '2 days' - interval '8 hours');

-- ---------------------------------------------------------------------------
-- Platform governance (0010_platform.sql)
--
-- The demo tenant is a paying pro_shop shop, mid-period, signed up by a field
-- agent. Maintenance is OFF and the minimum app version is low, so the demo is
-- never gated by the guardrail — the guard's own behaviour is covered by
-- tests/platform.test.ts and scripts/check-platform.ts.
-- ---------------------------------------------------------------------------
insert into platform_config (
  id, maintenance_mode, maintenance_message, maintenance_ends_at,
  min_supported_app_version, announcement_banner, support_phone
) values (
  'platform', false, null, null, '0.1.0', null, null
)
on conflict (id) do nothing;

insert into business_subscriptions (
  business_id, plan_tier, status, billing_cycle, trial_ends_at,
  current_period_start, current_period_end, amount_ugx, balance_ugx,
  sms_credits_balance, sms_credits_reset_at, onboarded_by_agent_code, last_payment_at
) values (
  'aaaaaaaa-0000-4000-8000-000000000001', 'pro_shop', 'active', 'monthly', null,
  now() - interval '12 days', now() + interval '18 days', 49000, 0,
  214, now() + interval '18 days', 'AGT-KLA-014', now() - interval '12 days'
)
on conflict (business_id) do update
  set plan_tier = excluded.plan_tier,
      status = excluded.status,
      current_period_start = excluded.current_period_start,
      current_period_end = excluded.current_period_end,
      amount_ugx = excluded.amount_ugx,
      balance_ugx = excluded.balance_ugx,
      sms_credits_balance = excluded.sms_credits_balance,
      onboarded_by_agent_code = excluded.onboarded_by_agent_code,
      updated_at = now();

insert into subscription_payments (
  business_id, subscription_id, amount_ugx, method, status, payer_phone,
  provider_tx_id, period_start, period_end, confirmed_at, note, created_at
)
select
  'aaaaaaaa-0000-4000-8000-000000000001',
  s.id, 49000, 'mtn_momo', 'confirmed', '+256772401882',
  'MP241206.1412.A88213', now() - interval '12 days', now() + interval '18 days',
  now() - interval '12 days', 'Renewal confirmed by platform', now() - interval '12 days'
from business_subscriptions s
where s.business_id = 'aaaaaaaa-0000-4000-8000-000000000001'
on conflict (provider_tx_id) do nothing;

insert into system_health_logs (
  business_id, device_id, app_version, severity, error_summary, error_detail,
  resolved_at, resolution_note, created_at
) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'dev_techo_kkb', '0.1.0', 'warning',
   'MoMo webhook not received: transaction MP241206.1633.C55012',
   '{"provider": "mtn_momo", "transaction_id": "MP241206.1633.C55012"}'::jsonb,
   null, null, now() - interval '1 day'),
  ('aaaaaaaa-0000-4000-8000-000000000001', 'dev_samsung_nkw', '0.1.0', 'warning',
   'Offline sync conflict: stock was already deducted for sale 0007',
   '{"entity": "stock_movements", "retryable": false}'::jsonb,
   now() - interval '2 days', 'Stock recounted at the counter; conflict discarded.',
   now() - interval '3 days');

commit;
