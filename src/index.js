import express from "express";
import cors from "cors";
import http from "http";
import { WebSocketServer } from "ws";
import { initDatabase, query } from "./db.js";
import { requireAuth } from "./auth.js";
import authRouter from "./routes/auth.js";
import shopSetupRouter from "./routes/shopSetup.js";
import reportsRouter from "./routes/reports.js";
import createDashboardRouter from "./routes/dashboard.js";

await initDatabase();

const app = express();
app.use(cors());
app.use(express.json({ limit: "5mb" }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

function broadcast(payload) {
  const msg = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(msg);
  }
}

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "connected", timestamp: new Date().toISOString() }));
});

app.get("/api/health", async (_req, res) => {
  const shop = (await query(`SELECT shop_name FROM shop_settings WHERE id = 1`)).rows[0];
  const resourceCount = Number((await query(`SELECT COUNT(*) AS count FROM resources`)).rows[0].count);
  res.json({
    ok: true,
    database: "neon-postgres",
    shop: shop?.shop_name ?? "Turbo Gaming Zone",
    resources: resourceCount,
  });
});

app.use("/api/auth", authRouter);

// Public read-only endpoint for /live/:id QR viewer
app.get("/api/public/live/:id", async (req, res, next) => {
  try {
    const resourceId = Number(req.params.id);
    const station = (
      await query(
        `SELECT r.id, r.name, r.live_view_enabled, r.status, g.name AS game_type_name, g.base_rate_per_hr
         FROM resources r JOIN game_types g ON g.id = r.game_type_id WHERE r.id = $1`,
        [resourceId]
      )
    ).rows[0];
    const session = (
      await query(
        `SELECT id, resource_id, players, started_at, paused_at, accumulated_paused_sec, status, snacks_used_json
         FROM sessions WHERE resource_id = $1 AND status IN ('Running', 'Paused') LIMIT 1`,
        [resourceId]
      )
    ).rows[0];
    const shop = (await query(`SELECT shop_name FROM shop_settings WHERE id = 1`)).rows[0];
    res.json({ station, session, shopName: shop?.shop_name || "Turbo Gaming Zone" });
  } catch (err) {
    next(err);
  }
});

app.use("/api/shop-setup", requireAuth, shopSetupRouter);
app.use("/api/reports", requireAuth, reportsRouter);
app.use("/api/dashboard", requireAuth, createDashboardRouter(broadcast));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || "Internal server error" });
});

const PORT = Number(process.env.PORT || 4000);
server.listen(PORT, () => {
  console.log(`GameZone server (Neon Postgres) listening on http://localhost:${PORT}`);
});
