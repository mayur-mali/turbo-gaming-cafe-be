import { Router } from "express";
import { pool, query } from "../db.js";
import {
  computeAccessoriesCost,
  computeElapsedSec,
  computeGamingCost,
  computeGstSplit,
  computeSnacksCost,
} from "../pricing.js";

export default function createDashboardRouter(broadcast) {
  const router = Router();

  router.get("/state", async (_req, res, next) => {
    try {
      const [
        resourcesRes,
        activeSessionsRes,
        billingSessionsRes,
        gameTypesRes,
        snacksRes,
        todayRevRes,
        taxRes,
        shopRes,
      ] = await Promise.all([
        query(
          `SELECT r.*, g.name AS game_type_name, g.base_rate_per_hr
           FROM resources r
           JOIN game_types g ON g.id = r.game_type_id
           ORDER BY r.sort_order ASC, r.id ASC`,
        ),
        query(
          `SELECT * FROM sessions WHERE status IN ('Running', 'Paused') ORDER BY id ASC`,
        ),
        query(
          `SELECT s.*, r.name AS resource_name, g.name AS game_type_name
           FROM sessions s
           JOIN resources r ON r.id = s.resource_id
           JOIN game_types g ON g.id = s.game_type_id
           WHERE s.status = 'Billing'
           ORDER BY s.ended_at DESC, s.id DESC`,
        ),
        query(`SELECT * FROM game_types ORDER BY id ASC`),
        query(`SELECT * FROM snacks WHERE active = TRUE ORDER BY name ASC`),
        query(
          `SELECT
            COALESCE(SUM(total_amount), 0)::float AS total,
            COALESCE(SUM(cash_amount), 0)::float AS cash,
            COALESCE(SUM(online_amount), 0)::float AS online
           FROM invoices
           WHERE created_at >= CURRENT_DATE`,
        ),
        query(`SELECT * FROM tax_config WHERE id = 1`),
        query(`SELECT * FROM shop_settings WHERE id = 1`),
      ]);

      res.json({
        resources: resourcesRes.rows,
        activeSessions: activeSessionsRes.rows,
        pendingBilling: billingSessionsRes.rows,
        gameTypes: gameTypesRes.rows,
        snacks: snacksRes.rows,
        todayRevenue: todayRevRes.rows[0],
        taxConfig: taxRes.rows[0],
        shopSettings: shopRes.rows[0],
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/sessions/start", async (req, res, next) => {
    try {
      const {
        resource_id,
        players = 1,
        customer_name = "",
        customer_phone = "",
        stop_after_min = null,
      } = req.body;

      const { rows } = await query(
        `WITH res_row AS (
           SELECT id, game_type_id FROM resources WHERE id = $1
         ),
         active AS (
           SELECT id FROM sessions WHERE resource_id = $1 AND status IN ('Running', 'Paused') LIMIT 1
         ),
         ins AS (
           INSERT INTO sessions (resource_id, game_type_id, customer_name, customer_phone, players, started_at, status, stop_after_min)
           SELECT r.id, r.game_type_id, $2, $3, $4, NOW(), 'Running', $5
           FROM res_row r
           WHERE NOT EXISTS (SELECT 1 FROM active)
           RETURNING *
         ),
         upd_res AS (
           UPDATE resources SET status = 'Running'
           WHERE id IN (SELECT resource_id FROM ins)
           RETURNING id
         )
         SELECT
           (SELECT COUNT(*)::int FROM res_row) AS resource_exists,
           (SELECT COUNT(*)::int FROM active) AS already_active,
           (SELECT row_to_json(ins.*) FROM ins) AS session`,
        [
          Number(resource_id),
          customer_name,
          customer_phone,
          Number(players),
          stop_after_min ? Number(stop_after_min) : null,
        ],
      );
      const r = rows[0];
      if (!r?.resource_exists)
        return res.status(404).json({ error: "Station not found" });
      if (r.already_active || !r.session) {
        return res
          .status(400)
          .json({ error: "Station already has an active session" });
      }
      broadcast({
        type: "dashboard:update",
        action: "start",
        session: r.session,
      });
      res.status(201).json(r.session);
    } catch (err) {
      next(err);
    }
  });

  router.post("/sessions/:id/pause", async (req, res, next) => {
    try {
      const { rows } = await query(
        `WITH upd AS (
           UPDATE sessions SET status = 'Paused', paused_at = NOW()
           WHERE id = $1 AND status = 'Running'
           RETURNING *
         ),
         upd_res AS (
           UPDATE resources SET status = 'Paused'
           WHERE id IN (SELECT resource_id FROM upd)
           RETURNING id
         )
         SELECT * FROM upd`,
        [req.params.id],
      );
      if (!rows[0])
        return res.status(400).json({ error: "Session is not running" });
      broadcast({
        type: "dashboard:update",
        action: "pause",
        session: rows[0],
      });
      res.json(rows[0]);
    } catch (err) {
      next(err);
    }
  });

  router.post("/sessions/:id/resume", async (req, res, next) => {
    try {
      const { rows } = await query(
        `WITH upd AS (
           UPDATE sessions SET
             status = 'Running',
             paused_at = NULL,
             accumulated_paused_sec = accumulated_paused_sec + COALESCE(GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - paused_at))))::int, 0)
           WHERE id = $1 AND status = 'Paused'
           RETURNING *
         ),
         upd_res AS (
           UPDATE resources SET status = 'Running'
           WHERE id IN (SELECT resource_id FROM upd)
           RETURNING id
         )
         SELECT * FROM upd`,
        [req.params.id],
      );
      if (!rows[0])
        return res.status(400).json({ error: "Session is not paused" });
      broadcast({
        type: "dashboard:update",
        action: "resume",
        session: rows[0],
      });
      res.json(rows[0]);
    } catch (err) {
      next(err);
    }
  });

  // Edit timer (set exact elapsed seconds by shifting started_at)
  router.post("/sessions/:id/edit-timer", async (req, res, next) => {
    try {
      const { elapsed_sec } = req.body;
      const s = (
        await query(`SELECT * FROM sessions WHERE id = $1`, [req.params.id])
      ).rows[0];
      if (!s || !["Running", "Paused"].includes(s.status)) {
        return res.status(400).json({ error: "Session is not active" });
      }
      const targetSec = Math.max(0, Number(elapsed_sec || 0));
      const refMs =
        s.status === "Paused" && s.paused_at
          ? new Date(s.paused_at).getTime()
          : Date.now();
      const newStartIso = new Date(
        refMs - (targetSec + Number(s.accumulated_paused_sec || 0)) * 1000,
      ).toISOString();
      const { rows } = await query(
        `UPDATE sessions SET started_at = $1 WHERE id = $2 RETURNING *`,
        [newStartIso, s.id],
      );
      broadcast({ type: "dashboard:update" });
      res.json(rows[0]);
    } catch (err) {
      next(err);
    }
  });

  router.post("/sessions/:id/details", async (req, res, next) => {
    try {
      const {
        players,
        customer_name,
        customer_phone,
        stop_after_min,
        accessories_used_json,
        snacks_used_json,
      } = req.body;
      const s = (
        await query(`SELECT * FROM sessions WHERE id = $1`, [req.params.id])
      ).rows[0];
      if (!s) return res.status(404).json({ error: "Session not found" });

      const nextAcc = accessories_used_json ?? s.accessories_used_json;
      const nextSnacks = snacks_used_json ?? s.snacks_used_json;
      const elapsedSec = computeElapsedSec(s);
      const accCost = computeAccessoriesCost(nextAcc, elapsedSec);
      const snacksCost = computeSnacksCost(nextSnacks);

      const { rows } = await query(
        `UPDATE sessions SET
          players = COALESCE($1, players),
          customer_name = COALESCE($2, customer_name),
          customer_phone = COALESCE($3, customer_phone),
          stop_after_min = $4,
          accessories_used_json = $5,
          snacks_used_json = $6,
          accessories_cost = $7,
          snacks_cost = $8
         WHERE id = $9 RETURNING *`,
        [
          players !== undefined ? Number(players) : null,
          customer_name,
          customer_phone,
          stop_after_min !== undefined
            ? stop_after_min
              ? Number(stop_after_min)
              : null
            : s.stop_after_min,
          JSON.stringify(nextAcc),
          JSON.stringify(nextSnacks),
          accCost,
          snacksCost,
          s.id,
        ],
      );
      broadcast({ type: "dashboard:update" });
      res.json(rows[0]);
    } catch (err) {
      next(err);
    }
  });

  router.post("/sessions/:id/transfer", async (req, res, next) => {
    try {
      const { to_resource_id } = req.body;
      const { rows } = await query(
        `WITH s AS (
           SELECT * FROM sessions WHERE id = $1 AND status IN ('Running', 'Paused')
         ),
         target AS (
           SELECT id, game_type_id, status FROM resources WHERE id = $2
         ),
         upd AS (
           UPDATE sessions SET resource_id = t.id, game_type_id = t.game_type_id
           FROM s, target t
           WHERE sessions.id = s.id AND t.status = 'Idle'
           RETURNING sessions.*
         ),
         old_res AS (
           UPDATE resources SET status = 'Idle'
           WHERE id IN (SELECT resource_id FROM s) AND EXISTS (SELECT 1 FROM upd)
           RETURNING id
         ),
         new_res AS (
           UPDATE resources SET status = (SELECT status FROM s LIMIT 1)
           WHERE id IN (SELECT resource_id FROM upd)
           RETURNING id
         )
         SELECT
           (SELECT COUNT(*)::int FROM s) AS session_found,
           (SELECT status FROM target LIMIT 1) AS target_status,
           (SELECT row_to_json(upd.*) FROM upd) AS session`,
        [Number(req.params.id), Number(to_resource_id)],
      );
      const r = rows[0];
      if (!r?.session_found)
        return res.status(404).json({ error: "Session not found" });
      if (r.target_status !== "Idle" || !r.session) {
        return res.status(400).json({ error: "Target station is not idle" });
      }
      broadcast({
        type: "dashboard:update",
        action: "transfer",
        session: r.session,
      });
      res.json(r.session);
    } catch (err) {
      next(err);
    }
  });

  router.post("/sessions/:id/reset", async (req, res, next) => {
    try {
      const { rows } = await query(
        `WITH prev AS (
           SELECT id, resource_id, status FROM sessions
           WHERE id = $1 AND status IN ('Running', 'Paused', 'Billing')
         ),
         upd AS (
           UPDATE sessions SET
             status = 'Reset',
             ended_at = COALESCE(ended_at, NOW()),
             duration_sec = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (COALESCE(paused_at, ended_at, NOW()) - started_at)))::int - COALESCE(accumulated_paused_sec, 0))
           WHERE id IN (SELECT id FROM prev)
           RETURNING id, resource_id
         ),
         upd_res AS (
           UPDATE resources SET status = 'Idle'
           WHERE id IN (SELECT resource_id FROM prev WHERE status IN ('Running', 'Paused'))
           RETURNING id
         )
         SELECT * FROM upd`,
        [Number(req.params.id)],
      );
      if (!rows[0]) return res.status(404).json({ error: "Session not found" });
      broadcast({
        type: "dashboard:update",
        action: "reset",
        sessionId: rows[0].id,
        resourceId: rows[0].resource_id,
      });
      res.json({ ok: true, id: rows[0].id, resource_id: rows[0].resource_id });
    } catch (err) {
      next(err);
    }
  });

  router.post("/sessions/:id/done", async (req, res, next) => {
    try {
      // Single joined read for session + game type + resource name
      const joined = (
        await query(
          `SELECT s.*,
                  r.name AS resource_name,
                  g.name AS game_type_name,
                  to_jsonb(g) AS game_type
           FROM sessions s
           JOIN resources r ON r.id = s.resource_id
           JOIN game_types g ON g.id = s.game_type_id
           WHERE s.id = $1`,
          [Number(req.params.id)],
        )
      ).rows[0];
      if (!joined || !["Running", "Paused"].includes(joined.status)) {
        return res.status(400).json({ error: "Session cannot be finished" });
      }
      const extraPause =
        joined.status === "Paused" && joined.paused_at
          ? Math.max(
              0,
              Math.floor(
                (Date.now() - new Date(joined.paused_at).getTime()) / 1000,
              ),
            )
          : 0;
      const totalPaused =
        Number(joined.accumulated_paused_sec || 0) + extraPause;
      const elapsedSec = computeElapsedSec({
        ...joined,
        accumulated_paused_sec: totalPaused,
        status: "Running",
      });
      const gamingCost = computeGamingCost(
        joined.game_type,
        elapsedSec,
        joined.players,
        joined.started_at,
      );
      const accCost = computeAccessoriesCost(
        joined.accessories_used_json || [],
        elapsedSec,
      );
      const snacksCost = computeSnacksCost(joined.snacks_used_json || []);

      // Single atomic CTE write for session + resource
      const { rows } = await query(
        `WITH upd AS (
           UPDATE sessions SET
             status = 'Billing',
             ended_at = NOW(),
             paused_at = NULL,
             accumulated_paused_sec = $1,
             duration_sec = $2,
             gaming_cost = $3,
             accessories_cost = $4,
             snacks_cost = $5
           WHERE id = $6 RETURNING *
         ),
         upd_res AS (
           UPDATE resources SET status = 'Idle'
           WHERE id IN (SELECT resource_id FROM upd)
           RETURNING id
         )
         SELECT * FROM upd`,
        [totalPaused, elapsedSec, gamingCost, accCost, snacksCost, joined.id],
      );
      const billingRow = {
        ...rows[0],
        resource_name: joined.resource_name,
        game_type_name: joined.game_type_name,
      };
      broadcast({
        type: "dashboard:update",
        action: "done",
        session: billingRow,
      });
      res.json(billingRow);
    } catch (err) {
      next(err);
    }
  });

  // Recover an accidental Done
  router.post("/sessions/:id/continue", async (req, res, next) => {
    try {
      const { rows } = await query(
        `WITH s AS (
           SELECT * FROM sessions WHERE id = $1 AND status = 'Billing'
         ),
         r AS (
           SELECT id, status FROM resources WHERE id IN (SELECT resource_id FROM s)
         ),
         upd AS (
           UPDATE sessions SET
             status = 'Running',
             ended_at = NULL,
             accumulated_paused_sec = accumulated_paused_sec + COALESCE(GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - ended_at))))::int, 0)
           WHERE id IN (SELECT id FROM s)
             AND EXISTS (SELECT 1 FROM r WHERE status = 'Idle')
           RETURNING *
         ),
         upd_res AS (
           UPDATE resources SET status = 'Running'
           WHERE id IN (SELECT resource_id FROM upd)
           RETURNING id
         )
         SELECT
           (SELECT COUNT(*)::int FROM s) AS in_billing,
           (SELECT status FROM r LIMIT 1) AS resource_status,
           (SELECT row_to_json(upd.*) FROM upd) AS session`,
        [Number(req.params.id)],
      );
      const r = rows[0];
      if (!r?.in_billing)
        return res
          .status(400)
          .json({ error: "Session is not in billing queue" });
      if (r.resource_status !== "Idle" || !r.session) {
        return res
          .status(400)
          .json({ error: "Original station is currently occupied" });
      }
      broadcast({
        type: "dashboard:update",
        action: "continue",
        session: r.session,
      });
      res.json(r.session);
    } catch (err) {
      next(err);
    }
  });

  // Edit timer (set exact elapsed seconds by shifting started_at)
  router.post("/sessions/:id/edit-timer", async (req, res, next) => {
    try {
      const { elapsed_sec } = req.body;
      const s = (
        await query(`SELECT * FROM sessions WHERE id = $1`, [req.params.id])
      ).rows[0];
      if (!s || !["Running", "Paused"].includes(s.status)) {
        return res.status(400).json({ error: "Session is not active" });
      }
      const targetSec = Math.max(0, Number(elapsed_sec || 0));
      const refMs =
        s.status === "Paused" && s.paused_at
          ? new Date(s.paused_at).getTime()
          : Date.now();
      const newStartIso = new Date(
        refMs - (targetSec + Number(s.accumulated_paused_sec || 0)) * 1000,
      ).toISOString();
      const { rows } = await query(
        `UPDATE sessions SET started_at = $1 WHERE id = $2 RETURNING *`,
        [newStartIso, s.id],
      );
      broadcast({ type: "dashboard:update" });
      res.json(rows[0]);
    } catch (err) {
      next(err);
    }
  });

  // Generate Invoice (combine 1+ Billing sessions)
  router.post("/billing/generate", async (req, res, next) => {
    const client = await pool.connect();
    try {
      const {
        session_ids = [],
        customer_name = "",
        customer_phone = "",
        payment_mode = "Cash",
        cash_amount = 0,
        online_amount = 0,
        discount_type = "flat", // 'flat' | 'percent'
        discount_value = 0,
        discount_on = { play: true, accessories: false, food: false },
      } = req.body;

      if (!session_ids.length) {
        return res
          .status(400)
          .json({ error: "Select at least one session to bill" });
      }

      await client.query("BEGIN");
      const sessions = (
        await client.query(
          `SELECT * FROM sessions WHERE id = ANY($1::int[]) AND status = 'Billing'`,
          [session_ids],
        )
      ).rows;
      if (!sessions.length) {
        await client.query("ROLLBACK");
        return res
          .status(400)
          .json({ error: "No valid billing sessions found" });
      }

      const tax = (await client.query(`SELECT * FROM tax_config WHERE id = 1`))
        .rows[0];
      const playSum = sessions.reduce(
        (sum, s) => sum + Number(s.gaming_cost),
        0,
      );
      const accSum = sessions.reduce(
        (sum, s) => sum + Number(s.accessories_cost),
        0,
      );
      const snacksSum = sessions.reduce(
        (sum, s) => sum + Number(s.snacks_cost),
        0,
      );

      const eligibleBase =
        (discount_on?.play !== false ? playSum : 0) +
        (discount_on?.accessories ? accSum : 0) +
        (discount_on?.food ? snacksSum : 0);

      const disc =
        discount_type === "percent"
          ? (eligibleBase * Number(discount_value || 0)) / 100
          : Number(discount_value || 0);

      const split = computeGstSplit({
        play: playSum,
        accessories: accSum,
        food: snacksSum,
        discountAmount: disc,
        discountOn: discount_on,
        gstEnabled: Boolean(tax?.gst_enabled),
        gamingTaxPct: Number(tax?.gaming_tax_pct ?? 18),
        foodTaxPct: Number(tax?.food_tax_pct ?? 5),
      });

      const taxAmount = split.taxAmount;
      const totalAmount = split.totalAmount;
      let cash = 0;
      let online = 0;
      let credit = 0;
      let invStatus = "Paid";

      if (payment_mode === "Cash") cash = totalAmount;
      else if (payment_mode === "Online") online = totalAmount;
      else if (payment_mode === "Split") {
        cash = Number(cash_amount || 0);
        online = Number(online_amount || 0);
      } else if (payment_mode === "Credit") {
        cash = Number(cash_amount || 0);
        online = Number(online_amount || 0);
        credit = Math.max(0, Number((totalAmount - cash - online).toFixed(2)));
        invStatus = credit > 0 ? "Pending" : "Paid";
      }

      const invoiceNo = `INV-${Date.now().toString().slice(-6)}`;
      const invRes = await client.query(
        `INSERT INTO invoices
          (invoice_no, customer_name, customer_phone, payment_mode, cash_amount, online_amount, credit_amount, discount_amount, tax_amount, total_amount, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [
          invoiceNo,
          customer_name || sessions[0].customer_name || "",
          customer_phone || sessions[0].customer_phone || "",
          payment_mode,
          cash,
          online,
          credit,
          Number(disc.toFixed(2)),
          taxAmount,
          totalAmount,
          invStatus,
        ],
      );
      const invoice = invRes.rows[0];

      // Record snacks & deduct inventory
      for (const s of sessions) {
        for (const item of s.snacks_used_json || []) {
          const qty = Number(item.qty || 1);
          const dbSnack = item.snack_id
            ? (
                await client.query(`SELECT * FROM snacks WHERE id = $1`, [
                  item.snack_id,
                ])
              ).rows[0]
            : null;
          await client.query(
            `INSERT INTO invoice_snacks (invoice_id, snack_id, snack_name, qty, unit_sale_price, unit_purchase_price, line_total)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [
              invoice.id,
              dbSnack?.id ?? null,
              item.name,
              qty,
              Number(item.sale_price),
              Number(dbSnack?.purchase_price ?? 0),
              Number(item.sale_price) * qty,
            ],
          );
          if (dbSnack?.is_inventory) {
            await client.query(
              `UPDATE snacks SET stock_qty = GREATEST(0, stock_qty - $1) WHERE id = $2`,
              [qty, dbSnack.id],
            );
            await client.query(
              `INSERT INTO snack_stock_logs (snack_id, change_qty, reason, note) VALUES ($1, $2, 'sale', $3)`,
              [dbSnack.id, -qty, invoiceNo],
            );
          }
        }
      }

      await client.query(
        `UPDATE sessions SET status = 'Completed', invoice_id = $1 WHERE id = ANY($2::int[])`,
        [invoice.id, session_ids],
      );

      await client.query("COMMIT");
      broadcast({ type: "dashboard:update" });
      res.status(201).json({ invoice, sessions });
    } catch (err) {
      await client.query("ROLLBACK");
      next(err);
    } finally {
      client.release();
    }
  });

  // Standalone Counter Snacks Sale
  router.post("/snacks-sale", async (req, res, next) => {
    const client = await pool.connect();
    try {
      const {
        items = [],
        customer_name = "",
        customer_phone = "",
        payment_mode = "Cash",
        discount_amount = 0,
      } = req.body;
      if (!items.length)
        return res.status(400).json({ error: "Add at least one snack item" });

      await client.query("BEGIN");
      const subtotal = items.reduce(
        (sum, i) => sum + Number(i.sale_price) * Number(i.qty || 1),
        0,
      );
      const totalAmount = Math.max(
        0,
        Number((subtotal - Number(discount_amount || 0)).toFixed(2)),
      );
      const invoiceNo = `SNK-${Date.now().toString().slice(-6)}`;

      const invRes = await client.query(
        `INSERT INTO invoices
          (invoice_no, customer_name, customer_phone, payment_mode, cash_amount, online_amount, discount_amount, total_amount, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Paid') RETURNING *`,
        [
          invoiceNo,
          customer_name,
          customer_phone,
          payment_mode,
          payment_mode === "Cash" ? totalAmount : 0,
          payment_mode === "Online" ? totalAmount : 0,
          Number(discount_amount || 0),
          totalAmount,
        ],
      );
      const invoice = invRes.rows[0];

      for (const item of items) {
        const qty = Number(item.qty || 1);
        const dbSnack = (
          await client.query(`SELECT * FROM snacks WHERE id = $1`, [
            item.snack_id,
          ])
        ).rows[0];
        await client.query(
          `INSERT INTO invoice_snacks (invoice_id, snack_id, snack_name, qty, unit_sale_price, unit_purchase_price, line_total)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            invoice.id,
            dbSnack?.id ?? null,
            item.name,
            qty,
            Number(item.sale_price),
            Number(dbSnack?.purchase_price ?? 0),
            Number(item.sale_price) * qty,
          ],
        );
        if (dbSnack?.is_inventory) {
          await client.query(
            `UPDATE snacks SET stock_qty = GREATEST(0, stock_qty - $1) WHERE id = $2`,
            [qty, dbSnack.id],
          );
          await client.query(
            `INSERT INTO snack_stock_logs (snack_id, change_qty, reason, note) VALUES ($1, $2, 'sale', $3)`,
            [dbSnack.id, -qty, invoiceNo],
          );
        }
      }

      await client.query("COMMIT");
      broadcast({ type: "dashboard:update" });
      res.status(201).json({ invoice });
    } catch (err) {
      await client.query("ROLLBACK");
      next(err);
    } finally {
      client.release();
    }
  });

  return router;
}
