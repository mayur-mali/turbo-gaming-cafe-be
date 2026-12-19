# Backend (`server`) — Issues & Execution Plan

This document tracks what is **already working** and what is **planned next** for the Node.js + Express + WebSocket + Neon Postgres backend.

## Working Now (Completed)

1. **#1 [Phase 1] Neon Postgres schema, auto-migration & seed data** (`src/db.js`)
2. **#2 [Phase 1] Shop Setup APIs** (`src/routes/shopSetup.js`) — Rate Card, Resources, Staff, Snacks, Tax, Shop Details
3. **#3 [Phase 1] Reports & Invoice APIs** (`src/routes/reports.js`) — Usage, Daily/Monthly Revenue, Snacks, Timeline, Expenses, Invoice Edit/Delete
4. **#4 [Phase 2] Session Timer, Billing Desk, Snacks Sale & WebSocket Broadcast** (`src/routes/dashboard.js`, `src/index.js`)
5. **#5 [Phase 2] Authentication & 25-Permission RBAC Middleware** (`src/auth.js`, `src/routes/auth.js`)
6. **#6 [Ops] Render Deployment Prep** (`GET /` alive page, `GET /api/ping` DB-free keep-alive, Husky + Prettier)

## Pending Roadmap (In Order)

7. **#7 [Ops] Restrict CORS (`ALLOWED_ORIGIN`) & verify Render production deploy** (`P1-high`)
8. **#8 [Phase 3] Customers & Credit (Khata) Backend APIs** (`P1-high`)
9. **#9 [Phase 3] Membership Plans & Loyalty Points APIs** (`P1-high`)
10. **#10 [Phase 3] Advanced Bookings & Tournaments Backend APIs** (`P2-medium`)
11. **#11 [Phase 4] Device Control APIs (PC Lock, TV Lock, Smart Plug)** (`P2-medium`)

---

## How to Auto-Create All Issues on GitHub

1. Push this `server/` repo to GitHub.
2. Open your repo on GitHub → **Actions** tab → **Create Project Issues**.
3. Click **Run workflow** (choose whether to also create & auto-close completed `done` issues for history).
4. The workflow reads `.github/issues-plan.json`, creates labels, skips any duplicates, and opens all planned issues in order.
