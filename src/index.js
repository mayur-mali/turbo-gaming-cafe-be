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
import adminRouter from "./routes/admin.js";
import { usageTrackerMiddleware } from "./usageTracker.js";

await initDatabase();

const DEFAULT_ALLOWED_ORIGINS = ["https://turbo-gaming-cafe-fe.vercel.app"];
const envOrigins = (process.env.ALLOWED_ORIGIN || "")
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter(Boolean);
const localDevOrigins =
  process.env.NODE_ENV !== "production" && !process.env.RENDER
    ? ["http://localhost:5173", "http://127.0.0.1:5173"]
    : [];
const ALLOWED_ORIGINS = new Set([
  ...DEFAULT_ALLOWED_ORIGINS,
  ...envOrigins,
  ...localDevOrigins,
]);

function isOriginAllowed(origin) {
  if (!origin) return true;
  return ALLOWED_ORIGINS.has(origin.replace(/\/+$/, ""));
}

const app = express();
app.use(
  cors({
    origin(origin, callback) {
      if (isOriginAllowed(origin)) return callback(null, true);
      return callback(new Error("Origin not allowed by CORS"));
    },
    credentials: true,
  }),
);
app.use(express.json({ limit: "5mb" }));
app.use(usageTrackerMiddleware);

const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: "/ws",
  verifyClient(info, done) {
    if (isOriginAllowed(info.origin)) return done(true);
    return done(false, 403, "Origin not allowed");
  },
});

function broadcast(payload) {
  const msg = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(msg);
  }
}

wss.on("connection", (ws) => {
  ws.send(
    JSON.stringify({ type: "connected", timestamp: new Date().toISOString() }),
  );
});

app.get("/", (_req, res) => {
  res.type("html").send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>GameZone Server</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b1020; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; text-align: center; padding: 24px; }
    h1 { font-size: clamp(2.5rem, 6vw, 4.5rem); margin: 0 0 12px; letter-spacing: -0.02em; }
    p { font-size: 1.125rem; color: #94a3b8; margin: 0; }
    .dot { display: inline-block; width: 14px; height: 14px; border-radius: 50%; background: #22c55e; margin-right: 12px; box-shadow: 0 0 16px #22c55e; vertical-align: middle; }
  </style>
</head>
<body>
  <main>
    <h1><span class="dot"></span>Server is Alive</h1>
    <p>GameZone Backend API is running.</p>
  </main>
</body>
</html>`);
});

app.get("/api/ping", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/health", async (_req, res) => {
  const shop = (await query(`SELECT shop_name FROM shop_settings WHERE id = 1`))
    .rows[0];
  const resourceCount = Number(
    (await query(`SELECT COUNT(*) AS count FROM resources`)).rows[0].count,
  );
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
        [resourceId],
      )
    ).rows[0];
    const session = (
      await query(
        `SELECT id, resource_id, players, started_at, paused_at, accumulated_paused_sec, status, snacks_used_json
         FROM sessions WHERE resource_id = $1 AND status IN ('Running', 'Paused') LIMIT 1`,
        [resourceId],
      )
    ).rows[0];
    const shop = (
      await query(`SELECT shop_name FROM shop_settings WHERE id = 1`)
    ).rows[0];
    res.json({
      station,
      session,
      shopName: shop?.shop_name || "Turbo Gaming Zone",
    });
  } catch (err) {
    next(err);
  }
});

app.use("/api/shop-setup", requireAuth, shopSetupRouter);
app.use("/api/reports", requireAuth, reportsRouter);
app.use("/api/dashboard", requireAuth, createDashboardRouter(broadcast));
app.use("/api/admin", requireAuth, adminRouter);

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || "Internal server error" });
});

const PORT = Number(process.env.PORT || 4000);
server.listen(PORT, () => {
  console.log(
    `GameZone server (Neon Postgres) listening on http://localhost:${PORT}`,
  );
});
