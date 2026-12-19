import crypto from "crypto";
import { query } from "./db.js";

const SECRET = process.env.AUTH_SECRET || "turbo-gaming-zone-local-secret-key-2026";
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function signToken(payload) {
  const data = { ...payload, exp: Date.now() + TOKEN_TTL_MS };
  const b64 = Buffer.from(JSON.stringify(data)).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(b64).digest("base64url");
  return `${b64}.${sig}`;
}

export function verifyToken(token) {
  if (!token || !token.includes(".")) return null;
  const [b64, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", SECRET).update(b64).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function resolveUserFromRequest(req) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  if (!token) return null;
  const decoded = verifyToken(token);
  if (!decoded) return null;

  if (decoded.isOwner) {
    const shop = (await query(`SELECT shop_name, owner_username FROM shop_settings WHERE id = 1`)).rows[0];
    return {
      id: 0,
      name: "Shop Owner",
      username: shop?.owner_username || "owner",
      role: "Admin",
      isOwner: true,
      permissions: ["*"],
    };
  }

  const staffRow = (
    await query(`SELECT id, name, username, role, permissions_json, active FROM staff WHERE id = $1`, [
      decoded.id,
    ])
  ).rows[0];
  if (!staffRow || !staffRow.active) return null;

  return {
    id: staffRow.id,
    name: staffRow.name,
    username: staffRow.username,
    role: staffRow.role,
    isOwner: staffRow.role === "Admin",
    permissions: Array.isArray(staffRow.permissions_json) ? staffRow.permissions_json : [],
  };
}

export async function requireAuth(req, res, next) {
  try {
    const user = await resolveUserFromRequest(req);
    if (!user) return res.status(401).json({ error: "Authentication required" });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    if (req.user.isOwner || req.user.permissions.includes("*")) return next();
    if (req.user.permissions.includes(permission)) return next();
    return res.status(403).json({ error: `Permission denied: requires "${permission}"` });
  };
}
