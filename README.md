# WishLink — Wishlist & Price Tracker

A full-stack personal wishlist and price tracker built with HTML, CSS, vanilla JavaScript, and a Node.js + Express backend with JSON file persistence.

## Features

- **Authentication & OTP System**: Register with email + password and 6-digit OTP verification, Sign In with password **or** passwordless Login OTP, Forgot/Reset Password with OTP, session tokens (`Bearer`), per-user isolated wishlists, and Logout.
- **Demo OTP Mode**: Runs out of the box without email/SMS credentials — OTPs are logged in the server terminal and shown in a demo banner with one-click Auto-fill. Set `DEMO_OTP=false` when connecting a real email/SMS provider.
- **Dashboard**: Live stats (Total Products, Categories, Price Alerts, Total Value), price-drop alerts, and quick access to your wishlist.
- **My Wishlist**: Add, edit, delete, search, filter by category, and sort products (Default, Newest, Price Low-High / High-Low, Name A-Z) via a modal form with auto-fetched product images.
- **Categories**: View counts and total value per category, jump into filtered views, and add, rename, or delete categories.
- **Price Tracker**: Set target prices, update current prices to build price history, see target-met / above-target badges, and open saved store links.
- **Settings**: Customize profile name/initials, currency (`INR`, `USD`, `EUR`, `GBP`), default sort, backup/restore JSON, reset sample data, and sign out.
- **Persistence**: Saves auth data to `backend/data/auth.json` (scrypt-hashed passwords, SHA-256 hashed OTPs & sessions) and per-user wishlist data to `backend/data/store.json`.

## How to Run

```powershell
cd "C:\Users\ROHIT\web development\projects\wishlink\backend"
npm install
npm start
```

Then open **http://localhost:5001** in your browser.

## Enable Real Gmail / Mobile SMS OTP Delivery

By default, WishLink runs in **Demo OTP Mode** so you can test every flow without API keys. To send real OTPs:

1. Copy `backend/.env.example` to `backend/.env`.
2. Fill in **Gmail SMTP** (for Email OTPs):
   - Enable 2-Step Verification on your Google Account.
   - Generate a 16-character App Password at https://myaccount.google.com/apppasswords.
   - Set `GMAIL_USER` and `GMAIL_APP_PASSWORD`.
3. Fill in **one SMS provider** (for Mobile Number OTPs):
   - **Twilio** (global): `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`
   - **Fast2SMS** (India `+91`): `FAST2SMS_API_KEY`
4. Set `DEMO_OTP=false` to hide demo OTP codes, then restart the server.

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Check backend status |
| `GET` | `/api/state` | Load products, categories, and settings |
| `GET` | `/api/products` | List all products |
| `POST` | `/api/products` | Create a product |
| `PUT` | `/api/products/:id` | Update a product & append price history |
| `DELETE` | `/api/products/:id` | Delete a product |
| `POST` | `/api/categories` | Add a category |
| `PUT` | `/api/categories/:name` | Rename a category |
| `DELETE` | `/api/categories/:name` | Delete a category (`?reassign=true` moves items to General) |
| `PUT` | `/api/settings` | Save user preferences |
| `GET` | `/api/export` | Download JSON backup |
| `POST` | `/api/import` | Restore JSON backup |
| `POST` | `/api/reset` | Reset to sample data |
| `GET` | `/api/images?search=...` | Search product thumbnails via DummyJSON |
