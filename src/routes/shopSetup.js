import { Router } from "express";
import { query } from "../db.js";
import { hashPassword, requirePermission } from "../auth.js";

const router = Router();

// --- Rate Card (Game Types) ---
router.get("/rate-card", async (_req, res, next) => {
  try {
    const { rows } = await query(`SELECT * FROM game_types ORDER BY id ASC`);
    res.json(rows);
  } catch (err) { next(err); }
});

router.post("/rate-card", requirePermission("Manage Rate Card"), async (req, res, next) => {
  try {
    const {
      name,
      pricing_mode = "fixed",
      billing_interval_min = 60,
      base_rate_per_hr = 80,
      day_pricing_json = {},
      accessories_json = [],
      grace_period_min = 0,
      happy_hours_json = [],
      bonus_time_json = [],
    } = req.body;
    const { rows } = await query(
      `INSERT INTO game_types
        (name, pricing_mode, billing_interval_min, base_rate_per_hr, day_pricing_json, accessories_json, grace_period_min, happy_hours_json, bonus_time_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        name,
        pricing_mode,
        Number(billing_interval_min),
        Number(base_rate_per_hr),
        JSON.stringify(day_pricing_json),
        JSON.stringify(accessories_json),
        Number(grace_period_min),
        JSON.stringify(happy_hours_json),
        JSON.stringify(bonus_time_json),
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

router.put("/rate-card/:id", requirePermission("Manage Rate Card"), async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      name,
      pricing_mode,
      billing_interval_min,
      base_rate_per_hr,
      day_pricing_json,
      accessories_json,
      grace_period_min,
      happy_hours_json,
      bonus_time_json,
    } = req.body;
    const { rows } = await query(
      `UPDATE game_types SET
        name = COALESCE($1, name),
        pricing_mode = COALESCE($2, pricing_mode),
        billing_interval_min = COALESCE($3, billing_interval_min),
        base_rate_per_hr = COALESCE($4, base_rate_per_hr),
        day_pricing_json = COALESCE($5, day_pricing_json),
        accessories_json = COALESCE($6, accessories_json),
        grace_period_min = COALESCE($7, grace_period_min),
        happy_hours_json = COALESCE($8, happy_hours_json),
        bonus_time_json = COALESCE($9, bonus_time_json)
       WHERE id = $10 RETURNING *`,
      [
        name,
        pricing_mode,
        billing_interval_min !== undefined ? Number(billing_interval_min) : null,
        base_rate_per_hr !== undefined ? Number(base_rate_per_hr) : null,
        day_pricing_json !== undefined ? JSON.stringify(day_pricing_json) : null,
        accessories_json !== undefined ? JSON.stringify(accessories_json) : null,
        grace_period_min !== undefined ? Number(grace_period_min) : null,
        happy_hours_json !== undefined ? JSON.stringify(happy_hours_json) : null,
        bonus_time_json !== undefined ? JSON.stringify(bonus_time_json) : null,
        id,
      ]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.delete("/rate-card/:id", requirePermission("Manage Rate Card"), async (req, res, next) => {
  try {
    await query(`DELETE FROM game_types WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// --- Manage Resources (Stations) ---
router.get("/resources", async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT r.*, g.name AS game_type_name, g.base_rate_per_hr
       FROM resources r
       JOIN game_types g ON g.id = r.game_type_id
       ORDER BY r.sort_order ASC, r.id ASC`
    );
    res.json(rows);
  } catch (err) { next(err); }
});

router.post("/resources", requirePermission("Manage Resources"), async (req, res, next) => {
  try {
    const { name, game_type_id } = req.body;
    const maxOrder = Number(
      (await query(`SELECT COALESCE(MAX(sort_order), 0) AS m FROM resources`)).rows[0].m
    );
    const { rows } = await query(
      `INSERT INTO resources (name, game_type_id, sort_order) VALUES ($1, $2, $3) RETURNING *`,
      [name, Number(game_type_id), maxOrder + 1]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

router.post("/resources/bulk", requirePermission("Manage Resources"), async (req, res, next) => {
  try {
    const { prefix, game_type_id, count } = req.body;
    let maxOrder = Number(
      (await query(`SELECT COALESCE(MAX(sort_order), 0) AS m FROM resources`)).rows[0].m
    );
    const created = [];
    const total = Math.min(Math.max(Number(count) || 1, 1), 50);
    for (let i = 1; i <= total; i++) {
      maxOrder += 1;
      const { rows } = await query(
        `INSERT INTO resources (name, game_type_id, sort_order) VALUES ($1, $2, $3) RETURNING *`,
        [`${prefix} ${i}`, Number(game_type_id), maxOrder]
      );
      created.push(rows[0]);
    }
    res.status(201).json(created);
  } catch (err) { next(err); }
});

router.put("/resources/reorder", requirePermission("Manage Resources"), async (req, res, next) => {
  try {
    const { orderedIds } = req.body;
    if (Array.isArray(orderedIds)) {
      for (let i = 0; i < orderedIds.length; i++) {
        await query(`UPDATE resources SET sort_order = $1 WHERE id = $2`, [i + 1, orderedIds[i]]);
      }
    }
    res.json({ ok: true });
  } catch (err) { next(err); }
});

router.put("/resources/:id", requirePermission("Manage Resources"), async (req, res, next) => {
  try {
    const { name, game_type_id, live_view_enabled } = req.body;
    const { rows } = await query(
      `UPDATE resources SET
        name = COALESCE($1, name),
        game_type_id = COALESCE($2, game_type_id),
        live_view_enabled = COALESCE($3, live_view_enabled)
       WHERE id = $4 RETURNING *`,
      [name, game_type_id ? Number(game_type_id) : null, live_view_enabled, req.params.id]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.delete("/resources/:id", requirePermission("Manage Resources"), async (req, res, next) => {
  try {
    await query(`DELETE FROM resources WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// --- Manage Staff & Attendance ---
router.get("/staff", requirePermission("Manage Staff"), async (_req, res, next) => {
  try {
    const staff = (
      await query(
        `SELECT id, name, username, role, permissions_json, active, created_at FROM staff ORDER BY id ASC`
      )
    ).rows;
    const attendance = (
      await query(
        `SELECT a.*, s.name AS staff_name, s.role
         FROM staff_attendance a
         JOIN staff s ON s.id = a.staff_id
         ORDER BY a.check_in DESC LIMIT 50`
      )
    ).rows;
    res.json({ staff, attendance });
  } catch (err) { next(err); }
});

router.post("/staff", requirePermission("Manage Staff"), async (req, res, next) => {
  try {
    const {
      name,
      username,
      password = "staff123",
      role = "Staff",
      permissions_json = ["Manage Snacks", "Daily Revenue"],
    } = req.body;
    const pwHash = hashPassword(password || "staff123");
    const { rows } = await query(
      `INSERT INTO staff (name, username, role, permissions_json, password_hash)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, username, role, permissions_json, active, created_at`,
      [name, username, role, JSON.stringify(permissions_json), pwHash]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

router.put("/staff/:id", requirePermission("Manage Staff"), async (req, res, next) => {
  try {
    const { name, role, permissions_json, active, password } = req.body;
    const pwHash = password ? hashPassword(password) : null;
    const { rows } = await query(
      `UPDATE staff SET
        name = COALESCE($1, name),
        role = COALESCE($2, role),
        permissions_json = COALESCE($3, permissions_json),
        active = COALESCE($4, active),
        password_hash = COALESCE($5, password_hash)
       WHERE id = $6
       RETURNING id, name, username, role, permissions_json, active, created_at`,
      [
        name,
        role,
        permissions_json !== undefined ? JSON.stringify(permissions_json) : null,
        active,
        pwHash,
        req.params.id,
      ]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.delete("/staff/:id", requirePermission("Manage Staff"), async (req, res, next) => {
  try {
    await query(`DELETE FROM staff WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

router.post("/staff/:id/attendance", requirePermission("Manage Staff"), async (req, res, next) => {
  try {
    const { action = "check_in", note = "" } = req.body;
    if (action === "check_out") {
      const { rows } = await query(
        `UPDATE staff_attendance SET check_out = NOW()
         WHERE id = (SELECT id FROM staff_attendance WHERE staff_id = $1 AND check_out IS NULL ORDER BY check_in DESC LIMIT 1)
         RETURNING *`,
        [req.params.id]
      );
      return res.json(rows[0] || { ok: true });
    }
    const { rows } = await query(
      `INSERT INTO staff_attendance (staff_id, note) VALUES ($1, $2) RETURNING *`,
      [req.params.id, note]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

// --- Manage Snacks ---
router.get("/snacks", async (_req, res, next) => {
  try {
    const { rows } = await query(`SELECT * FROM snacks ORDER BY id ASC`);
    res.json(rows);
  } catch (err) { next(err); }
});

router.post("/snacks", requirePermission("Manage Snacks"), async (req, res, next) => {
  try {
    const { name, is_inventory = false, sale_price, purchase_price = 0, stock_qty = 0 } = req.body;
    const { rows } = await query(
      `INSERT INTO snacks (name, is_inventory, sale_price, purchase_price, stock_qty)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [name, Boolean(is_inventory), Number(sale_price), Number(purchase_price), Number(stock_qty)]
    );
    if (Boolean(is_inventory) && Number(stock_qty) !== 0) {
      await query(
        `INSERT INTO snack_stock_logs (snack_id, change_qty, reason, note) VALUES ($1, $2, 'initial', 'Initial stock')`,
        [rows[0].id, Number(stock_qty)]
      );
    }
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

router.put("/snacks/:id", requirePermission("Manage Snacks"), async (req, res, next) => {
  try {
    const { name, is_inventory, sale_price, purchase_price, active } = req.body;
    const { rows } = await query(
      `UPDATE snacks SET
        name = COALESCE($1, name),
        is_inventory = COALESCE($2, is_inventory),
        sale_price = COALESCE($3, sale_price),
        purchase_price = COALESCE($4, purchase_price),
        active = COALESCE($5, active)
       WHERE id = $6 RETURNING *`,
      [
        name,
        is_inventory,
        sale_price !== undefined ? Number(sale_price) : null,
        purchase_price !== undefined ? Number(purchase_price) : null,
        active,
        req.params.id,
      ]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.post("/snacks/:id/stock", requirePermission("Manage Snacks"), async (req, res, next) => {
  try {
    const { change_qty, reason = "restock", note = "" } = req.body;
    const delta = Number(change_qty);
    const { rows } = await query(
      `UPDATE snacks SET stock_qty = GREATEST(0, stock_qty + $1) WHERE id = $2 RETURNING *`,
      [delta, req.params.id]
    );
    await query(
      `INSERT INTO snack_stock_logs (snack_id, change_qty, reason, note) VALUES ($1, $2, $3, $4)`,
      [req.params.id, delta, reason, note]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.delete("/snacks/:id", requirePermission("Manage Snacks"), async (req, res, next) => {
  try {
    await query(`DELETE FROM snacks WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// --- Tax Config ---
router.get("/tax", async (_req, res, next) => {
  try {
    const { rows } = await query(`SELECT * FROM tax_config WHERE id = 1`);
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.put("/tax", requirePermission("Tax & GST"), async (req, res, next) => {
  try {
    const {
      registered_name,
      business_email,
      business_phone,
      address,
      gst_enabled,
      gstin,
      gaming_tax_pct,
      food_tax_pct,
      composition_dealer,
    } = req.body;
    const { rows } = await query(
      `UPDATE tax_config SET
        registered_name = COALESCE($1, registered_name),
        business_email = COALESCE($2, business_email),
        business_phone = COALESCE($3, business_phone),
        address = COALESCE($4, address),
        gst_enabled = COALESCE($5, gst_enabled),
        gstin = COALESCE($6, gstin),
        gaming_tax_pct = COALESCE($7, gaming_tax_pct),
        food_tax_pct = COALESCE($8, food_tax_pct),
        composition_dealer = COALESCE($9, composition_dealer)
       WHERE id = 1 RETURNING *`,
      [
        registered_name,
        business_email,
        business_phone,
        address,
        gst_enabled,
        gstin,
        gaming_tax_pct !== undefined ? Number(gaming_tax_pct) : null,
        food_tax_pct !== undefined ? Number(food_tax_pct) : null,
        composition_dealer,
      ]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// --- Shop Details ---
router.get("/details", async (_req, res, next) => {
  try {
    const { rows } = await query(`SELECT * FROM shop_settings WHERE id = 1`);
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.put("/details", requirePermission("Shop Details"), async (req, res, next) => {
  try {
    const {
      shop_name,
      contact_number,
      business_type,
      country,
      timezone,
      state,
      language,
      email,
      upi_id,
      gstin,
      whatsapp_message,
      logo_url,
      shop_day_start_hour,
    } = req.body;
    const { rows } = await query(
      `UPDATE shop_settings SET
        shop_name = COALESCE($1, shop_name),
        contact_number = COALESCE($2, contact_number),
        business_type = COALESCE($3, business_type),
        country = COALESCE($4, country),
        timezone = COALESCE($5, timezone),
        state = COALESCE($6, state),
        language = COALESCE($7, language),
        email = COALESCE($8, email),
        upi_id = COALESCE($9, upi_id),
        gstin = COALESCE($10, gstin),
        whatsapp_message = COALESCE($11, whatsapp_message),
        logo_url = COALESCE($12, logo_url),
        shop_day_start_hour = COALESCE($13, shop_day_start_hour)
       WHERE id = 1 RETURNING *`,
      [
        shop_name,
        contact_number,
        business_type,
        country,
        timezone,
        state,
        language,
        email,
        upi_id,
        gstin,
        whatsapp_message,
        logo_url,
        shop_day_start_hour !== undefined ? Number(shop_day_start_hour) : null,
      ]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

export default router;
