import { Router } from "express";
import { query } from "../db.js";
import { ensureUsageTable, flushUsageBuffer } from "../usageTracker.js";

const router = Router();

function requireOwner(req, res, next) {
  if (!req.user)
    return res.status(401).json({ error: "Authentication required" });
  if (!req.user.isOwner) {
    return res.status(403).json({ error: "Admin (Owner) access required" });
  }
  return next();
}

// Free-tier defaults for Neon Launch/Free plan comparison
const FREE_LIMITS = {
  storageBytes: 512 * 1024 * 1024, // 0.5 GB
  computeCuHours: 100, // 100 CU-hrs/month
  dataTransferBytes: 5 * 1024 * 1024 * 1024, // 5 GB/month
};

async function fetchNeonApiMetrics() {
  const apiKey = process.env.NEON_API_KEY;
  const projectId = process.env.NEON_PROJECT_ID;
  if (!apiKey || !projectId) {
    return {
      configured: false,
      hint: "Add NEON_API_KEY and NEON_PROJECT_ID to your backend env vars to display official Neon billing & quota history.",
    };
  }
  try {
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    };
    const now = new Date();
    const from = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const to = now.toISOString();

    const [projRes, histRes] = await Promise.all([
      fetch(`https://console.neon.tech/api/v2/projects/${projectId}`, {
        headers,
      }),
      fetch(
        `https://console.neon.tech/api/v2/consumption_history/projects?project_ids=${projectId}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&granularity=daily`,
        { headers },
      ),
    ]);

    const projectData = projRes.ok ? (await projRes.json()).project : null;
    const histData = histRes.ok ? await histRes.json() : null;
    const periods = histData?.projects?.[0]?.periods?.[0]?.consumption || [];

    return {
      configured: true,
      projectName: projectData?.name || projectId,
      regionId: projectData?.region_id || "unknown",
      computeSecondsUsed: projectData?.compute_time_seconds ?? null,
      activeTimeSeconds: projectData?.active_time_seconds ?? null,
      dataTransferBytes: projectData?.data_transfer_bytes ?? null,
      writtenDataBytes: projectData?.written_data_bytes ?? null,
      syntheticStorageBytes: projectData?.synthetic_storage_size ?? null,
      dailyHistory: periods.map((p) => ({
        date: (p.timeframe_start || "").slice(0, 10),
        computeSeconds: Number(p.compute_time_seconds || 0),
        activeSeconds: Number(p.active_time_seconds || 0),
        dataTransferBytes: Number(p.data_transfer_bytes || 0),
        writtenDataBytes: Number(p.written_data_bytes || 0),
      })),
    };
  } catch (err) {
    return {
      configured: true,
      error: err.message,
    };
  }
}

router.get("/neon-usage", requireOwner, async (req, res, next) => {
  try {
    await flushUsageBuffer();
    await ensureUsageTable();

    const days = Math.min(90, Math.max(1, Number(req.query.days || 14)));

    const [dbInfoRes, tablesRes, dailyServiceRes, serviceTotalsRes, neonApi] =
      await Promise.all([
        query(`
        SELECT
          pg_database_size(current_database())::bigint AS db_size_bytes,
          (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS active_connections,
          (SELECT CASE WHEN (blks_hit + blks_read) > 0
                  THEN ROUND((blks_hit::numeric / (blks_hit + blks_read)) * 100, 2)::float
                  ELSE 100 END
           FROM pg_stat_database WHERE datname = current_database()) AS cache_hit_pct,
          current_setting('server_version') AS pg_version
      `),
        query(`
        SELECT
          relname AS table_name,
          COALESCE(n_live_tup, 0)::bigint AS row_count,
          pg_total_relation_size(relid)::bigint AS total_bytes
        FROM pg_stat_user_tables
        ORDER BY total_bytes DESC, relname ASC
      `),
        query(
          `SELECT
           usage_date::text AS date,
           service,
           requests,
           errors,
           bytes_out::bigint AS bytes_out,
           CASE WHEN requests > 0 THEN ROUND(total_ms::numeric / requests)::int ELSE 0 END AS avg_ms
         FROM api_usage_daily
         WHERE usage_date >= CURRENT_DATE - ($1::int - 1)
         ORDER BY usage_date DESC, requests DESC`,
          [days],
        ),
        query(
          `SELECT
           service,
           SUM(requests)::int AS requests,
           SUM(errors)::int AS errors,
           SUM(bytes_out)::bigint AS bytes_out,
           CASE WHEN SUM(requests) > 0 THEN ROUND(SUM(total_ms)::numeric / SUM(requests))::int ELSE 0 END AS avg_ms
         FROM api_usage_daily
         WHERE usage_date >= CURRENT_DATE - ($1::int - 1)
         GROUP BY service
         ORDER BY requests DESC`,
          [days],
        ),
        fetchNeonApiMetrics(),
      ]);

    const dbInfo = dbInfoRes.rows[0] || {};
    const dbSizeBytes = Number(dbInfo.db_size_bytes || 0);

    res.json({
      generatedAt: new Date().toISOString(),
      limits: FREE_LIMITS,
      database: {
        sizeBytes: dbSizeBytes,
        remainingStorageBytes: Math.max(
          0,
          FREE_LIMITS.storageBytes - dbSizeBytes,
        ),
        storageUsedPct: Number(
          ((dbSizeBytes / FREE_LIMITS.storageBytes) * 100).toFixed(2),
        ),
        activeConnections: Number(dbInfo.active_connections || 0),
        cacheHitPct: Number(dbInfo.cache_hit_pct || 0),
        pgVersion: dbInfo.pg_version || "",
      },
      tables: tablesRes.rows.map((t) => ({
        tableName: t.table_name,
        rowCount: Number(t.row_count || 0),
        totalBytes: Number(t.total_bytes || 0),
      })),
      serviceTotals: serviceTotalsRes.rows.map((r) => ({
        service: r.service,
        requests: Number(r.requests || 0),
        errors: Number(r.errors || 0),
        bytesOut: Number(r.bytes_out || 0),
        avgMs: Number(r.avg_ms || 0),
      })),
      dailyUsage: dailyServiceRes.rows.map((r) => ({
        date: r.date,
        service: r.service,
        requests: Number(r.requests || 0),
        errors: Number(r.errors || 0),
        bytesOut: Number(r.bytes_out || 0),
        avgMs: Number(r.avg_ms || 0),
      })),
      neonApi,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
