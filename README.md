# WishLink — Multi-User Wishlist, Price Tracker & Admin Panel

A full-stack personal wishlist and price tracker built with **HTML, CSS, vanilla JavaScript, Node.js, and Express** — featuring strict per-user wishlist isolation, Gmail/Mobile OTP authentication, automatic product image search, and a secure role-based Admin Panel.

## Key Features

- **User-Wise Separate Wishlists**: Every product is tied to its owner's unique `ownerId`. New accounts start with an empty wishlist (no shared/fake products), and backend authorization strictly blocks cross-user reads/edits/deletes (`403 Forbidden`).
- **Secure Admin Panel (`role: "admin"`)**:
  - Separate **Admin Login** (`/api/auth/admin-login`) rejecting normal user accounts (`403`).
  - **Overview Dashboard**: Total registered users, active users (7d), verified users, total products, price alerts, combined wishlist value, top categories, and recent signups.
  - **User Management**: Search users, inspect a user's full wishlist, promote/demote roles, and delete accounts (cascades their wishlist and revokes sessions).
  - **Product Moderation**: View all users' products with owner info, search/filter by category, and delete inappropriate items.
  - No hardcoded passwords or exposed `passwordHash` values anywhere.
- **Automatic Product Image Search**:
  - Typing a product name inside the **Add/Edit Product** modal automatically searches relevant photos (**Pexels** optional + **DummyJSON** + **Openverse** + **Wikimedia Commons**).
  - Shows a live loading preview and clickable thumbnail picker before saving.
  - Smart typo/synonym handling (e.g., `kingstone pendrive` → `Kingston USB flash drive`).
- **Login, Register, OTP & Password Reset**:
  - Supports both **Gmail / Email OTP** (`nodemailer`) and **Mobile Number SMS OTP** (Twilio / Fast2SMS).
  - Works immediately in **Demo OTP Mode** until real credentials are added in `backend/.env`.
- **Full Wishlist Tools**: Dashboard stats, My Wishlist (CRUD, search, category/priority filters, non-destructive sorting), Categories manager, Price Tracker with history trail, and Settings (currency `INR/USD/EUR/GBP`, JSON backup export/import, clear personal wishlist).

## How to Run Locally

```powershell
cd "C:\Users\ROHIT\web development\projects\wishlink\backend"
npm install
npm start
```

Open **http://localhost:5001** in your browser.

## Secure Initial Admin Setup

Never hardcode admin passwords in code! Use either method:

### Option A — Local CLI (Recommended for local PC)
```powershell
cd "C:\Users\ROHIT\web development\projects\wishlink\backend"
npm run create-admin
```
Follow the prompts to create (or promote) an admin account.

### Option B — Environment Variables (Recommended for Render / production)
In `backend/.env` (local) or **Render → Environment**:
```env
ADMIN_NAME=WishLink Admin
ADMIN_EMAIL=your-admin-email@gmail.com
ADMIN_PASSWORD=YourStrongPasswordHere
```
Restart the server — it automatically creates/promotes that admin account on startup using `scrypt` hashing.

## Optional Real Gmail / SMS OTP & Pexels Images

Copy `backend/.env.example` to `backend/.env` and fill in only what you need:
- **Gmail OTP**: `GMAIL_USER`, `GMAIL_APP_PASSWORD` (Google App Password)
- **SMS OTP**: `FAST2SMS_API_KEY` (India `+91`) **or** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`
- **Hide Demo OTP in production**: `DEMO_OTP=false`
- **Optional Pexels high-res product photos**: `PEXELS_API_KEY`

## API Endpoints

### Auth & OTP
| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Public | Register via Gmail or Mobile & send OTP |
| `POST` | `/api/auth/verify-otp` | Public | Verify signup/login OTP & issue session token |
| `POST` | `/api/auth/resend-otp` | Public | Resend OTP (30s cooldown) |
| `POST` | `/api/auth/login` | Public | User sign-in with email/mobile + password |
| `POST` | `/api/auth/admin-login` | Public | Separate role-enforced Admin login (`403` for non-admins) |
| `POST` | `/api/auth/login-otp/request` | Public | Passwordless OTP login request |
| `POST` | `/api/auth/forgot-password` | Public | Send password reset OTP |
| `POST` | `/api/auth/reset-password` | Public | Reset password via OTP & revoke old sessions |
| `POST` | `/api/auth/logout` | Auth | Revoke current session token |
| `GET` | `/api/auth/me` | Auth | Current user profile & role |

### User Wishlist (Strictly scoped to `req.user.id`)
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/state` | Load logged-in user's products, categories & settings |
| `GET` | `/api/products` | List logged-in user's products |
| `GET` | `/api/products/:id` | Get own product (`403` if owned by another user) |
| `POST` | `/api/products` | Create product owned by `req.user.id` |
| `PUT` | `/api/products/:id` | Update own product (`403` if owned by another user) |
| `DELETE` | `/api/products/:id` | Delete own product (`403` if owned by another user) |
| `POST/PUT/DELETE` | `/api/categories` | Manage own categories |
| `PUT` | `/api/settings` | Save user preferences |
| `GET` | `/api/export` | Export personal JSON backup |
| `POST` | `/api/import` | Import JSON backup into personal wishlist |
| `POST` | `/api/reset` | Clear personal wishlist only |
| `GET` | `/api/images?search=...` | Automatic multi-provider product image search |

### Admin Panel (`requireAuth` + `requireAdmin`)
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/admin/stats` | Platform user/product/category analytics |
| `GET` | `/api/admin/users?search=` | List/search all users (no passwords exposed) |
| `GET` | `/api/admin/users/:id` | Inspect user details & wishlist |
| `PATCH` | `/api/admin/users/:id` | Update role (`admin`/`user`) or verified flag |
| `DELETE` | `/api/admin/users/:id` | Delete user account, sessions & wishlist |
| `GET` | `/api/admin/products?search=&category=` | List/filter all products with owner details |
| `DELETE` | `/api/admin/products/:id?ownerId=` | Moderate/delete any user's product |

## Render Deployment

1. Upload the updated files to GitHub (use `wishlink-github-fix/` if deploying from your existing flat GitHub repo).
2. In Render (`Web Service`):
   - **Branch:** `main`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Root Directory:** leave blank for flat repo, or `backend` for nested repo.
3. In Render → **Environment**, add `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_NAME` to create your secure admin account automatically on boot (plus optional Gmail/SMS/Pexels keys).

> **Production Storage Note:** Free Render instances use ephemeral disk storage, so `backend/data/*.json` resets after sleep/redeploy. For permanent cloud data later, migrate `auth.json` and `store.json` to MongoDB Atlas or Supabase (or attach a Render Persistent Disk).
