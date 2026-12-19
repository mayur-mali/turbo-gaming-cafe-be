import { Router } from "express";
import { query } from "../db.js";
import { hashPassword, requireAuth, signToken, verifyPassword } from "../auth.js";

const router = Router();

router.post("/login", async (req, res, next) => {
  try {
    const { username = "", password = "" } = req.body;
    const uname = username.trim();
    if (!uname || !password) {
      return res.status(400).json({ error: "Username and password are required" });
    }

    // Check Shop Owner / Admin account
    const shop = (
      await query(`SELECT owner_username, owner_password_hash FROM shop_settings WHERE id = 1`)
    ).rows[0];
    if (shop && uname.toLowerCase() === (shop.owner_username || "owner").toLowerCase()) {
      if (!verifyPassword(password, shop.owner_password_hash)) {
        return res.status(401).json({ error: "Invalid username or password" });
      }
      const user = {
        id: 0,
        name: "Shop Owner",
        username: shop.owner_username || "owner",
        role: "Admin",
        isOwner: true,
        permissions: ["*"],
      };
      const token = signToken({ id: 0, isOwner: true });
      return res.json({ token, user });
    }

    // Check Staff account
    const staffRow = (
      await query(
        `SELECT id, name, username, role, permissions_json, password_hash, active
         FROM staff WHERE LOWER(username) = LOWER($1)`,
        [uname]
      )
    ).rows[0];

    if (!staffRow || !verifyPassword(password, staffRow.password_hash)) {
      return res.status(401).json({ error: "Invalid username or password" });
    }
    if (!staffRow.active) {
      return res.status(403).json({ error: "This staff account is deactivated" });
    }

    const user = {
      id: staffRow.id,
      name: staffRow.name,
      username: staffRow.username,
      role: staffRow.role,
      isOwner: staffRow.role === "Admin",
      permissions: Array.isArray(staffRow.permissions_json) ? staffRow.permissions_json : [],
    };
    const token = signToken({ id: staffRow.id, isOwner: false });
    res.json({ token, user });
  } catch (err) {
    next(err);
  }
});

router.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

router.post("/change-password", requireAuth, async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;
    if (!new_password || String(new_password).length < 4) {
      return res.status(400).json({ error: "New password must be at least 4 characters" });
    }
    if (req.user.isOwner && req.user.id === 0) {
      const shop = (await query(`SELECT owner_password_hash FROM shop_settings WHERE id = 1`)).rows[0];
      if (!verifyPassword(current_password, shop.owner_password_hash)) {
        return res.status(400).json({ error: "Current password is incorrect" });
      }
      await query(`UPDATE shop_settings SET owner_password_hash = $1 WHERE id = 1`, [
        hashPassword(new_password),
      ]);
      return res.json({ ok: true });
    }

    const s = (await query(`SELECT password_hash FROM staff WHERE id = $1`, [req.user.id])).rows[0];
    if (!s || !verifyPassword(current_password, s.password_hash)) {
      return res.status(400).json({ error: "Current password is incorrect" });
    }
    await query(`UPDATE staff SET password_hash = $1 WHERE id = $2`, [
      hashPassword(new_password),
      req.user.id,
    ]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
