import pg from "pg";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { hashPassword } from "./auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env.local") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config({ path: path.resolve(__dirname, "../../.env.local") });
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is missing. Run `neon init` or set it in .env.local",
  );
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
});

export async function query(text, params = []) {
  return pool.query(text, params);
}

export async function initDatabase() {
  await query(`
    CREATE TABLE IF NOT EXISTS shop_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      shop_name TEXT NOT NULL DEFAULT 'Turbo Gaming Zone',
      contact_number TEXT DEFAULT '',
      business_type TEXT DEFAULT 'Gaming Cafe',
      country TEXT DEFAULT 'India',
      timezone TEXT DEFAULT 'Asia/Kolkata',
      state TEXT DEFAULT '',
      language TEXT DEFAULT 'English',
      email TEXT DEFAULT '',
      upi_id TEXT DEFAULT '',
      gstin TEXT DEFAULT '',
      whatsapp_message TEXT DEFAULT 'Thank you for gaming at Turbo Gaming Zone! Here is your bill summary.',
      logo_url TEXT DEFAULT '',
      shop_day_start_hour INTEGER DEFAULT 0,
      owner_username TEXT DEFAULT 'owner',
      owner_password_hash TEXT DEFAULT ''
    );

    ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS owner_username TEXT DEFAULT 'owner';
    ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS owner_password_hash TEXT DEFAULT '';

    CREATE TABLE IF NOT EXISTS tax_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      registered_name TEXT DEFAULT '',
      business_email TEXT DEFAULT '',
      business_phone TEXT DEFAULT '',
      address TEXT DEFAULT '',
      gst_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      gstin TEXT DEFAULT '',
      gaming_tax_pct NUMERIC(5,2) NOT NULL DEFAULT 18,
      food_tax_pct NUMERIC(5,2) NOT NULL DEFAULT 5,
      composition_dealer BOOLEAN NOT NULL DEFAULT FALSE
    );

    CREATE TABLE IF NOT EXISTS game_types (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      pricing_mode TEXT NOT NULL DEFAULT 'fixed',
      billing_interval_min INTEGER NOT NULL DEFAULT 60,
      base_rate_per_hr NUMERIC(10,2) NOT NULL DEFAULT 80,
      day_pricing_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      accessories_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      grace_period_min INTEGER NOT NULL DEFAULT 0,
      happy_hours_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      bonus_time_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS resources (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      game_type_id INTEGER NOT NULL REFERENCES game_types(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Idle',
      live_view_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS staff (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'Staff',
      permissions_json JSONB NOT NULL DEFAULT '["Manage Snacks","Daily Revenue"]'::jsonb,
      password_hash TEXT DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE staff ADD COLUMN IF NOT EXISTS password_hash TEXT DEFAULT '';

    CREATE TABLE IF NOT EXISTS staff_attendance (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      check_in TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      check_out TIMESTAMPTZ,
      note TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS snacks (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      is_inventory BOOLEAN NOT NULL DEFAULT FALSE,
      sale_price NUMERIC(10,2) NOT NULL,
      purchase_price NUMERIC(10,2) NOT NULL DEFAULT 0,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS snack_stock_logs (
      id SERIAL PRIMARY KEY,
      snack_id INTEGER NOT NULL REFERENCES snacks(id) ON DELETE CASCADE,
      change_qty INTEGER NOT NULL,
      reason TEXT NOT NULL DEFAULT 'restock',
      note TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id SERIAL PRIMARY KEY,
      invoice_no TEXT NOT NULL UNIQUE,
      customer_name TEXT DEFAULT '',
      customer_phone TEXT DEFAULT '',
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      cash_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      online_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      credit_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      total_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Paid',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS invoice_snacks (
      id SERIAL PRIMARY KEY,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      snack_id INTEGER REFERENCES snacks(id) ON DELETE SET NULL,
      snack_name TEXT NOT NULL,
      qty INTEGER NOT NULL DEFAULT 1,
      unit_sale_price NUMERIC(10,2) NOT NULL,
      unit_purchase_price NUMERIC(10,2) NOT NULL DEFAULT 0,
      line_total NUMERIC(10,2) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id SERIAL PRIMARY KEY,
      resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
      game_type_id INTEGER NOT NULL REFERENCES game_types(id),
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      customer_name TEXT DEFAULT '',
      customer_phone TEXT DEFAULT '',
      players INTEGER NOT NULL DEFAULT 1,
      started_at TIMESTAMPTZ NOT NULL,
      ended_at TIMESTAMPTZ,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Completed',
      gaming_cost NUMERIC(10,2) NOT NULL DEFAULT 0,
      snacks_cost NUMERIC(10,2) NOT NULL DEFAULT 0,
      accessories_cost NUMERIC(10,2) NOT NULL DEFAULT 0,
      notes TEXT DEFAULT '',
      paused_at TIMESTAMPTZ,
      accumulated_paused_sec INTEGER NOT NULL DEFAULT 0,
      stop_after_min INTEGER,
      accessories_used_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      snacks_used_json JSONB NOT NULL DEFAULT '[]'::jsonb
    );

    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS accumulated_paused_sec INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS stop_after_min INTEGER;
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS accessories_used_json JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS snacks_used_json JSONB NOT NULL DEFAULT '[]'::jsonb;

    CREATE TABLE IF NOT EXISTS expenses (
      id SERIAL PRIMARY KEY,
      entry_type TEXT NOT NULL DEFAULT 'expense',
      category TEXT NOT NULL,
      description TEXT DEFAULT '',
      amount NUMERIC(10,2) NOT NULL,
      payment_type TEXT NOT NULL DEFAULT 'Cash',
      entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_type TEXT NOT NULL DEFAULT 'Cash';
  `);

  await query(
    `INSERT INTO shop_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
  );
  await query(
    `INSERT INTO tax_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
  );

  // Ensure default owner password ('admin123') and staff passwords ('staff123') are seeded if blank
  const shopAuth = (
    await query(`SELECT owner_password_hash FROM shop_settings WHERE id = 1`)
  ).rows[0];
  if (!shopAuth?.owner_password_hash) {
    await query(
      `UPDATE shop_settings SET owner_username = 'owner', owner_password_hash = $1 WHERE id = 1`,
      [hashPassword("admin123")],
    );
  }
  const blankStaff = (
    await query(
      `SELECT id FROM staff WHERE password_hash IS NULL OR password_hash = ''`,
    )
  ).rows;
  for (const st of blankStaff) {
    await query(`UPDATE staff SET password_hash = $1 WHERE id = $2`, [
      hashPassword("staff123"),
      st.id,
    ]);
  }

  const gtCount = Number(
    (await query(`SELECT COUNT(*) AS count FROM game_types`)).rows[0].count,
  );
  if (gtCount === 0) {
    const ps4 = (
      await query(
        `INSERT INTO game_types (name, base_rate_per_hr, accessories_json) VALUES ($1, $2, $3) RETURNING id`,
        [
          "PlayStation (PS4)",
          80,
          JSON.stringify([{ name: "Extra Controller", price: 30 }]),
        ],
      )
    ).rows[0].id;
    const pc = (
      await query(
        `INSERT INTO game_types (name, base_rate_per_hr) VALUES ($1, $2) RETURNING id`,
        ["PC/System Game", 80],
      )
    ).rows[0].id;
    const ps5 = (
      await query(
        `INSERT INTO game_types (name, base_rate_per_hr, accessories_json) VALUES ($1, $2, $3) RETURNING id`,
        [
          "PlayStation (PS5)",
          120,
          JSON.stringify([{ name: "Extra DualSense", price: 50 }]),
        ],
      )
    ).rows[0].id;

    const r1 = (
      await query(
        `INSERT INTO resources (name, game_type_id, sort_order) VALUES ($1, $2, $3) RETURNING id`,
        ["PS4 1", ps4, 1],
      )
    ).rows[0].id;
    const r2 = (
      await query(
        `INSERT INTO resources (name, game_type_id, sort_order) VALUES ($1, $2, $3) RETURNING id`,
        ["PS4 2", ps4, 2],
      )
    ).rows[0].id;
    const r3 = (
      await query(
        `INSERT INTO resources (name, game_type_id, sort_order) VALUES ($1, $2, $3) RETURNING id`,
        ["PC 1", pc, 3],
      )
    ).rows[0].id;
    const r4 = (
      await query(
        `INSERT INTO resources (name, game_type_id, sort_order) VALUES ($1, $2, $3) RETURNING id`,
        ["PS5 1", ps5, 4],
      )
    ).rows[0].id;
    const r5 = (
      await query(
        `INSERT INTO resources (name, game_type_id, sort_order) VALUES ($1, $2, $3) RETURNING id`,
        ["PS5 2", ps5, 5],
      )
    ).rows[0].id;

    // Seed sample staff
    const s1 = (
      await query(
        `INSERT INTO staff (name, username, role, permissions_json) VALUES ($1, $2, $3, $4) RETURNING id`,
        [
          "Rahul",
          "rahul_counter",
          "Manager",
          JSON.stringify(["dashboard", "snacks", "reports", "bookings"]),
        ],
      )
    ).rows[0].id;
    await query(
      `INSERT INTO staff_attendance (staff_id, check_in, note) VALUES ($1, NOW() - INTERVAL '4 hours', 'Morning shift')`,
      [s1],
    );

    // Seed sample snacks
    const sn1 = (
      await query(
        `INSERT INTO snacks (name, is_inventory, sale_price, purchase_price, stock_qty) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        ["Red Bull 250ml", true, 130, 95, 24],
      )
    ).rows[0].id;
    const sn2 = (
      await query(
        `INSERT INTO snacks (name, is_inventory, sale_price, purchase_price, stock_qty) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        ["Masala Maggi", false, 60, 20, 0],
      )
    ).rows[0].id;
    const sn3 = (
      await query(
        `INSERT INTO snacks (name, is_inventory, sale_price, purchase_price, stock_qty) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        ["Cold Coffee", false, 80, 25, 0],
      )
    ).rows[0].id;

    // Seed sample invoices, sessions, and expenses so Reports are immediately testable
    const inv1 = (
      await query(
        `INSERT INTO invoices (invoice_no, customer_name, customer_phone, payment_mode, cash_amount, online_amount, total_amount, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Paid', NOW() - INTERVAL '2 hours') RETURNING id`,
        ["INV-1001", "Aarav", "9876543210", "Online", 0, 370, 370],
      )
    ).rows[0].id;
    const inv2 = (
      await query(
        `INSERT INTO invoices (invoice_no, customer_name, customer_phone, payment_mode, cash_amount, online_amount, total_amount, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Paid', NOW() - INTERVAL '1 day') RETURNING id`,
        ["INV-1002", "Vikram", "9811122233", "Cash", 220, 0, 220],
      )
    ).rows[0].id;
    const inv3 = (
      await query(
        `INSERT INTO invoices (invoice_no, customer_name, customer_phone, payment_mode, cash_amount, online_amount, credit_amount, total_amount, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Pending', NOW() - INTERVAL '3 hours') RETURNING id`,
        ["INV-1003", "Karan", "9822233344", "Credit", 0, 0, 160, 160],
      )
    ).rows[0].id;

    await query(
      `INSERT INTO invoice_snacks (invoice_id, snack_id, snack_name, qty, unit_sale_price, unit_purchase_price, line_total, created_at)
       VALUES ($1, $2, 'Red Bull 250ml', 1, 130, 95, 130, NOW() - INTERVAL '2 hours'),
              ($3, $4, 'Masala Maggi', 1, 60, 20, 60, NOW() - INTERVAL '1 day')`,
      [inv1, sn1, inv2, sn2],
    );

    await query(
      `INSERT INTO sessions (resource_id, game_type_id, invoice_id, customer_name, customer_phone, players, started_at, ended_at, duration_sec, status, gaming_cost, snacks_cost)
       VALUES ($1, $2, $3, 'Aarav', '9876543210', 2, NOW() - INTERVAL '4 hours', NOW() - INTERVAL '2 hours', 7200, 'Completed', 240, 130),
              ($4, $5, $6, 'Vikram', '9811122233', 1, NOW() - INTERVAL '26 hours', NOW() - INTERVAL '24 hours', 7200, 'Completed', 160, 60),
              ($7, $8, $9, 'Karan', '9822233344', 1, NOW() - INTERVAL '5 hours', NOW() - INTERVAL '3 hours', 7200, 'Completed', 160, 0),
              ($10, $11, NULL, 'Walk-in', '', 1, NOW() - INTERVAL '6 hours', NOW() - INTERVAL '5 hours 45 minutes', 900, 'Reset', 0, 0)`,
      [r4, ps5, inv1, r1, ps4, inv2, r3, pc, inv3, r2, ps4],
    );

    await query(
      `INSERT INTO expenses (entry_type, category, description, amount, entry_date)
       VALUES ('expense', 'Electricity', 'Monthly EB bill advance', 4500, CURRENT_DATE - 2),
              ('expense', 'Internet', 'Fiber 1Gbps plan', 1500, CURRENT_DATE - 1),
              ('income', 'Accessories Sale', 'Sold spare mouse pad', 350, CURRENT_DATE)`,
    );
  }
}
