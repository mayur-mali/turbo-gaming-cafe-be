import { Router } from "express";
import { query } from "../db.js";
import { requirePermission } from "../auth.js";

const router = Router();

function requireInvoicePerm(req, res, next) {
  const user = req.user;
  if (!user) return res.status(401).json({ error: "Authentication required" });
  if (
    user.isOwner ||
    (Array.isArray(user.permissions) &&
      (user.permissions.includes("Daily Revenue") ||
        user.permissions.includes("Monthly Revenue")))
  ) {
    return next();
  }
  return res.status(403).json({ error: "Permission denied" });
}

function dateRangeClause(col, from, to, params) {
  const parts = [];
  if (from) {
    params.push(from);
    parts.push(`${col} >= $${params.length}::date`);
  }
  if (to) {
    params.push(to);
    parts.push(`${col} < ($${params.length}::date + INTERVAL '1 day')`);
  }
  return parts.length ? `WHERE ${parts.join(" AND ")}` : "";
}

// 1. System Usage Report
router.get("/usage", requirePermission("System Usage"), async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const params = [];
    const where = dateRangeClause("s.started_at", from, to, params);

    const kpiRes = await query(
      `SELECT
        COALESCE(SUM(s.duration_sec), 0) AS total_seconds,
        COUNT(*) AS total_sessions,
        COALESCE(AVG(s.duration_sec), 0) AS avg_seconds
       FROM sessions s ${where}`,
      params
    );

    const hourlyRes = await query(
      `SELECT EXTRACT(HOUR FROM s.started_at)::int AS hour, COUNT(*)::int AS sessions,
        COALESCE(SUM(s.gaming_cost), 0)::float AS revenue
       FROM sessions s ${where}
       GROUP BY 1 ORDER BY 1`,
      params
    );

    const byGameRes = await query(
      `SELECT g.name AS game_type, COUNT(*)::int AS sessions,
        COALESCE(SUM(s.duration_sec), 0)::int AS total_seconds,
        COALESCE(SUM(s.gaming_cost), 0)::float AS revenue
       FROM sessions s
       JOIN game_types g ON g.id = s.game_type_id
       ${where}
       GROUP BY g.name ORDER BY revenue DESC`,
      params
    );

    const logRes = await query(
      `SELECT s.*, r.name AS resource_name, g.name AS game_type_name
       FROM sessions s
       JOIN resources r ON r.id = s.resource_id
       JOIN game_types g ON g.id = s.game_type_id
       ${where}
       ORDER BY s.started_at DESC LIMIT 100`,
      params
    );

    const hourly = Array.from({ length: 24 }, (_, h) => {
      const found = hourlyRes.rows.find((r) => r.hour === h);
      return { hour: h, sessions: found ? found.sessions : 0, revenue: found ? found.revenue : 0 };
    });
    const peak = hourly.reduce((a, b) => (b.sessions > a.sessions ? b : a), { hour: 0, sessions: 0 });

    res.json({
      kpis: {
        total_seconds: Number(kpiRes.rows[0].total_seconds),
        total_sessions: Number(kpiRes.rows[0].total_sessions),
        avg_seconds: Math.round(Number(kpiRes.rows[0].avg_seconds)),
        peak_hour: peak.sessions > 0 ? `${String(peak.hour).padStart(2, "0")}:00` : "—",
      },
      hourly,
      byGameType: byGameRes.rows,
      sessions: logRes.rows,
    });
  } catch (err) { next(err); }
});

// 2. Daily Revenue Report
router.get("/daily-revenue", requirePermission("Daily Revenue"), async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const params = [];
    const where = dateRangeClause("created_at", from, to, params);

    const kpiRes = await query(
      `SELECT
        COUNT(*)::int AS total_invoices,
        COALESCE(SUM(total_amount), 0)::float AS total_amount,
        COALESCE(SUM(cash_amount), 0)::float AS cash_amount,
        COALESCE(SUM(online_amount), 0)::float AS online_amount,
        COALESCE(SUM(credit_amount), 0)::float AS pending_amount,
        COALESCE(SUM(discount_amount), 0)::float AS discount_amount
       FROM invoices ${where}`,
      params
    );

    const listRes = await query(
      `SELECT * FROM invoices ${where} ORDER BY created_at DESC LIMIT 100`,
      params
    );

    const sParams = [];
    const sWhere = dateRangeClause("s.started_at", from, to, sParams);
    const byPlatformRes = await query(
      `SELECT g.name AS game_type, COUNT(DISTINCT s.resource_id)::int AS stations,
        COALESCE(SUM(s.gaming_cost), 0)::float AS revenue
       FROM sessions s
       JOIN game_types g ON g.id = s.game_type_id
       ${sWhere}
       GROUP BY g.name ORDER BY revenue DESC`,
      sParams
    );

    const hourlyRes = await query(
      `SELECT EXTRACT(HOUR FROM created_at)::int AS hour,
        COALESCE(SUM(total_amount), 0)::float AS revenue
       FROM invoices ${where}
       GROUP BY 1 ORDER BY 1`,
      params
    );
    const hourly = Array.from({ length: 24 }, (_, h) => {
      const f = hourlyRes.rows.find((r) => r.hour === h);
      return { hour: h, value: f ? f.revenue : 0 };
    });

    res.json({
      kpis: kpiRes.rows[0],
      invoices: listRes.rows,
      byPlatform: byPlatformRes.rows,
      hourly,
    });
  } catch (err) { next(err); }
});

// 3. Monthly Revenue Report (supports month/year OR from/to range)
router.get("/monthly-revenue", requirePermission("Monthly Revenue"), async (req, res, next) => {
  try {
    const now = new Date();
    const year = Number(req.query.year || now.getFullYear());
    const month = Number(req.query.month || now.getMonth() + 1);
    const { from, to } = req.query;

    const params = [];
    const sParams = [];
    let where = "";
    let sWhere = "";
    if (from || to) {
      where = dateRangeClause("created_at", from, to, params);
      sWhere = dateRangeClause("s.started_at", from, to, sParams);
    } else {
      params.push(year, month);
      where = `WHERE EXTRACT(YEAR FROM created_at) = $1 AND EXTRACT(MONTH FROM created_at) = $2`;
      sParams.push(year, month);
      sWhere = `WHERE EXTRACT(YEAR FROM s.started_at) = $1 AND EXTRACT(MONTH FROM s.started_at) = $2`;
    }

    const kpiRes = await query(
      `SELECT
        COUNT(*)::int AS total_invoices,
        COALESCE(SUM(total_amount), 0)::float AS total_amount,
        COALESCE(SUM(cash_amount), 0)::float AS cash_amount,
        COALESCE(SUM(online_amount), 0)::float AS online_amount,
        COALESCE(SUM(credit_amount), 0)::float AS pending_amount,
        COALESCE(SUM(discount_amount), 0)::float AS discount_amount
       FROM invoices ${where}`,
      params
    );

    const byPlatformRes = await query(
      `SELECT g.name AS game_type, COUNT(DISTINCT s.resource_id)::int AS stations,
        COALESCE(SUM(s.gaming_cost), 0)::float AS revenue
       FROM sessions s
       JOIN game_types g ON g.id = s.game_type_id
       ${sWhere}
       GROUP BY g.name ORDER BY revenue DESC`,
      sParams
    );

    const hourlyRes = await query(
      `SELECT EXTRACT(HOUR FROM created_at)::int AS hour,
        COALESCE(SUM(total_amount), 0)::float AS revenue
       FROM invoices ${where}
       GROUP BY 1 ORDER BY 1`,
      params
    );
    const hourly = Array.from({ length: 24 }, (_, h) => {
      const f = hourlyRes.rows.find((r) => r.hour === h);
      return { hour: h, value: f ? f.revenue : 0 };
    });

    const txRes = await query(
      `SELECT * FROM invoices ${where} ORDER BY created_at DESC LIMIT 200`,
      params
    );

    res.json({
      year,
      month,
      kpis: kpiRes.rows[0],
      byPlatform: byPlatformRes.rows,
      hourly,
      transactions: txRes.rows,
    });
  } catch (err) { next(err); }
});

// 4. Snacks Report (Sales, P&L, Stock)
router.get("/snacks", requirePermission("Snacks Sales"), async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const params = [];
    const where = dateRangeClause("created_at", from, to, params);

    const kpiRes = await query(
      `SELECT
        COALESCE(SUM(line_total), 0)::float AS total_revenue,
        COALESCE(SUM(qty * unit_purchase_price), 0)::float AS total_cost,
        COALESCE(SUM(qty), 0)::int AS items_sold
       FROM invoice_snacks ${where}`,
      params
    );

    const breakdownRes = await query(
      `SELECT snack_name,
        COALESCE(SUM(qty), 0)::int AS qty_sold,
        COALESCE(SUM(line_total), 0)::float AS revenue,
        COALESCE(SUM(qty * unit_purchase_price), 0)::float AS cost,
        COALESCE(SUM(line_total - (qty * unit_purchase_price)), 0)::float AS profit
       FROM invoice_snacks ${where}
       GROUP BY snack_name ORDER BY revenue DESC`,
      params
    );

    const stockRes = await query(
      `SELECT id, name, is_inventory, sale_price, purchase_price, stock_qty FROM snacks ORDER BY name ASC`
    );

    const logsRes = await query(
      `SELECT l.*, s.name AS snack_name
       FROM snack_stock_logs l
       JOIN snacks s ON s.id = l.snack_id
       ORDER BY l.created_at DESC LIMIT 50`
    );

    const k = kpiRes.rows[0];
    res.json({
      kpis: {
        total_revenue: k.total_revenue,
        total_cost: k.total_cost,
        net_profit: k.total_revenue - k.total_cost,
        items_sold: k.items_sold,
      },
      breakdown: breakdownRes.rows,
      stock: stockRes.rows,
      stockLogs: logsRes.rows,
    });
  } catch (err) { next(err); }
});

// 5. Activity Timeline (Session Audit Log)
router.get("/timeline", requirePermission("Activity Timeline"), async (req, res, next) => {
  try {
    const { resourceId, from, to } = req.query;
    const params = [];
    const clauses = [];
    if (resourceId && resourceId !== "all") {
      params.push(Number(resourceId));
      clauses.push(`s.resource_id = $${params.length}`);
    }
    if (from) {
      params.push(from);
      clauses.push(`s.started_at >= $${params.length}::date`);
    }
    if (to) {
      params.push(to);
      clauses.push(`s.started_at < ($${params.length}::date + INTERVAL '1 day')`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";

    const kpiRes = await query(
      `SELECT
        COUNT(*)::int AS total_sessions,
        COALESCE(SUM(s.gaming_cost + s.snacks_cost + s.accessories_cost), 0)::float AS total_revenue,
        COUNT(*) FILTER (WHERE s.status = 'Completed')::int AS completed,
        COUNT(*) FILTER (WHERE s.status != 'Completed')::int AS incomplete
       FROM sessions s ${where}`,
      params
    );

    const listRes = await query(
      `SELECT s.*, r.name AS resource_name, g.name AS game_type_name,
        i.invoice_no, i.status AS invoice_status
       FROM sessions s
       JOIN resources r ON r.id = s.resource_id
       JOIN game_types g ON g.id = s.game_type_id
       LEFT JOIN invoices i ON i.id = s.invoice_id
       ${where}
       ORDER BY s.started_at DESC LIMIT 150`,
      params
    );

    res.json({ kpis: kpiRes.rows[0], events: listRes.rows });
  } catch (err) { next(err); }
});

// 6. Expenses & Other Income
router.get("/expenses", requirePermission("Expense Tracker"), async (req, res, next) => {
  try {
    const now = new Date();
    const year = Number(req.query.year || now.getFullYear());
    const month = Number(req.query.month || now.getMonth() + 1);

    const grossRes = await query(
      `SELECT COALESCE(SUM(total_amount), 0)::float AS gross_revenue
       FROM invoices
       WHERE EXTRACT(YEAR FROM created_at) = $1 AND EXTRACT(MONTH FROM created_at) = $2`,
      [year, month]
    );

    const entriesRes = await query(
      `SELECT * FROM expenses
       WHERE EXTRACT(YEAR FROM entry_date) = $1 AND EXTRACT(MONTH FROM entry_date) = $2
       ORDER BY entry_date DESC, id DESC`,
      [year, month]
    );

    const gross = grossRes.rows[0].gross_revenue;
    const otherIncome = entriesRes.rows
      .filter((e) => e.entry_type === "income")
      .reduce((acc, e) => acc + Number(e.amount), 0);
    const totalExpenses = entriesRes.rows
      .filter((e) => e.entry_type === "expense")
      .reduce((acc, e) => acc + Number(e.amount), 0);
    const netProfit = gross + otherIncome - totalExpenses;
    const marginPct = gross + otherIncome > 0 ? (netProfit / (gross + otherIncome)) * 100 : 0;

    res.json({
      year,
      month,
      kpis: {
        gross_revenue: gross,
        other_income: otherIncome,
        expenses: totalExpenses,
        net_profit: netProfit,
        profit_margin_pct: Number(marginPct.toFixed(1)),
      },
      entries: entriesRes.rows,
    });
  } catch (err) { next(err); }
});

router.post("/expenses", requirePermission("Expense Tracker"), async (req, res, next) => {
  try {
    const {
      entry_type = "expense",
      category,
      description = "",
      amount,
      payment_type = "Cash",
      entry_date,
    } = req.body;
    const { rows } = await query(
      `INSERT INTO expenses (entry_type, category, description, amount, payment_type, entry_date)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE)) RETURNING *`,
      [entry_type, category, description, Number(amount), payment_type, entry_date || null]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

router.delete("/expenses/:id", requirePermission("Expense Tracker"), async (req, res, next) => {
  try {
    await query(`DELETE FROM expenses WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// --- Invoice Detail, Edit, Delete ---
router.get("/invoices/:id", requireInvoicePerm, async (req, res, next) => {
  try {
    const inv = (await query(`SELECT * FROM invoices WHERE id = $1`, [req.params.id])).rows[0];
    if (!inv) return res.status(404).json({ error: "Invoice not found" });
    const sessions = (
      await query(
        `SELECT s.*, r.name AS resource_name, g.name AS game_type_name
         FROM sessions s
         JOIN resources r ON r.id = s.resource_id
         JOIN game_types g ON g.id = s.game_type_id
         WHERE s.invoice_id = $1 ORDER BY s.id ASC`,
        [inv.id]
      )
    ).rows;
    const snacks = (
      await query(`SELECT * FROM invoice_snacks WHERE invoice_id = $1 ORDER BY id ASC`, [inv.id])
    ).rows;
    res.json({ invoice: inv, sessions, snacks });
  } catch (err) { next(err); }
});

router.put("/invoices/:id", requireInvoicePerm, async (req, res, next) => {
  try {
    const {
      customer_name,
      customer_phone,
      payment_mode,
      status,
      discount_amount,
      total_amount,
    } = req.body;
    const total = Number(total_amount || 0);
    let cash = 0;
    let online = 0;
    let credit = 0;
    if (payment_mode === "Cash") cash = total;
    else if (payment_mode === "Online") online = total;
    else if (payment_mode === "Credit") credit = total;

    const { rows } = await query(
      `UPDATE invoices SET
        customer_name = COALESCE($1, customer_name),
        customer_phone = COALESCE($2, customer_phone),
        payment_mode = COALESCE($3, payment_mode),
        status = COALESCE($4, status),
        discount_amount = COALESCE($5, discount_amount),
        total_amount = COALESCE($6, total_amount),
        cash_amount = $7,
        online_amount = $8,
        credit_amount = $9
       WHERE id = $10 RETURNING *`,
      [
        customer_name,
        customer_phone,
        payment_mode,
        status,
        discount_amount !== undefined ? Number(discount_amount) : null,
        total_amount !== undefined ? total : null,
        cash,
        online,
        credit,
        req.params.id,
      ]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});

router.delete("/invoices/:id", requireInvoicePerm, async (req, res, next) => {
  try {
    await query(`DELETE FROM invoices WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
