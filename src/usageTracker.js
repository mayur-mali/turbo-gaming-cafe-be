import { query } from "./db.js";

// In-memory daily usage buffer: key = `${date}|${service}`
const buffer = new Map();
let tableReady = false;

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function classifyService(pathname) {
  if (pathname.startsWith("/api/dashboard")) return "Dashboard";
  if (pathname.startsWith("/api/shop-setup")) return "Shop Setup";
  if (pathname.startsWith("/api/reports")) return "Reports";
  if (pathname.startsWith("/api/auth")) return "Auth";
  if (pathname.startsWith("/api/public")) return "Public Live";
  if (pathname.startsWith("/api/admin")) return "Admin";
  if (pathname.startsWith("/api/health") || pathname.startsWith("/api/ping"))
    return "Health";
  return "Other";
}

export async function ensureUsageTable() {
  if (tableReady) return;
  await query(`
    CREATE TABLE IF NOT EXISTS api_usage_daily (
      usage_date DATE NOT NULL,
      service TEXT NOT NULL,
      requests INT NOT NULL DEFAULT 0,
      errors INT NOT NULL DEFAULT 0,
      bytes_out BIGINT NOT NULL DEFAULT 0,
      total_ms BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (usage_date, service)
    )
  `);
  tableReady = true;
}

export function usageTrackerMiddleware(req, res, next) {
  if (!req.path.startsWith("/api/")) return next();
  const service = classifyService(req.path);
  const start = Date.now();
  let bytesOut = 0;

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  res.write = (chunk, ...args) => {
    if (chunk) bytesOut += Buffer.byteLength(chunk);
    return origWrite(chunk, ...args);
  };
  res.end = (chunk, ...args) => {
    if (chunk) bytesOut += Buffer.byteLength(chunk);
    const ms = Date.now() - start;
    const date = todayKey();
    const key = `${date}|${service}`;
    const prev = buffer.get(key) || {
      date,
      service,
      requests: 0,
      errors: 0,
      bytes_out: 0,
      total_ms: 0,
    };
    prev.requests += 1;
    if (res.statusCode >= 400) prev.errors += 1;
    prev.bytes_out += bytesOut;
    prev.total_ms += ms;
    buffer.set(key, prev);
    return origEnd(chunk, ...args);
  };
  next();
}

export async function flushUsageBuffer() {
  if (buffer.size === 0) return;
  try {
    await ensureUsageTable();
    const entries = Array.from(buffer.values());
    buffer.clear();
    for (const e of entries) {
      await query(
        `INSERT INTO api_usage_daily (usage_date, service, requests, errors, bytes_out, total_ms)
         VALUES ($1::date, $2, $3, $4, $5, $6)
         ON CONFLICT (usage_date, service) DO UPDATE SET
           requests = api_usage_daily.requests + EXCLUDED.requests,
           errors = api_usage_daily.errors + EXCLUDED.errors,
           bytes_out = api_usage_daily.bytes_out + EXCLUDED.bytes_out,
           total_ms = api_usage_daily.total_ms + EXCLUDED.total_ms`,
        [e.date, e.service, e.requests, e.errors, e.bytes_out, e.total_ms],
      );
    }
  } catch (err) {
    console.error("Failed to flush api_usage_daily:", err.message);
  }
}

// Flush buffered metrics every 60s without adding latency to live API requests
setInterval(() => {
  if (buffer.size > 0) flushUsageBuffer();
}, 60 * 1000).unref();
