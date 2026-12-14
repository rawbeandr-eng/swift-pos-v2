# SwiftPOS

A free, self-hosted retail & grocery point of sale. One codebase runs:

- **Offline as a desktop app** (Windows, macOS, Linux) with the server built in. No internet needed to sell.
- **Online as a web app** in any browser, for remote back-office access, extra registers, tablets and customer displays.

Total cost to run: **$0**. No subscriptions, no paid SaaS, no native database to install.

## Features

| Area | What you get |
|---|---|
| Register | Barcode/SKU scan (USB scanners work as keyboards), search, categories with product photos, a **Custom item** tile in every category (optionally saved as a new product), % or amount discounts, held sales, customer lookup/registration, loyalty redemption, cash/card/mobile tender with quick-cash buttons and change due, F2/F12 shortcuts |
| Shifts | **Start shift** with a counted starting balance, **cash in/out** during the shift, **End shift** with counted cash and automatic over/short, a detailed **PDF shift report**, a full-day PDF for all registers, and an admin search of every employee's past shifts |
| Age-restricted items | Give any category (or single product) a minimum age. The register stops and requires an ID check before the item can be sold, blocks under-age dates of birth, and records who verified it |
| Transaction history | Search by receipt, customer, cashier, item or SKU; filter by date, payment and status; per-sale detail with items, tax, tender and points; reprint; void (with stock and points reversal); CSV export. Available from the register and the back office |
| Customers & loyalty | Register customers at the till or in the back office; purchase history, visits, total and average spend, favorite items; points earned per currency unit and spendable as a payment method (**Loyalty points**) with PIN/phone authorization; manual point adjustments with reasons; full points ledger |
| Back office | Dashboard with live sales feed, transactions, customers, products & inventory with images + CSV import/export, employees, roles & per-permission control, password resets, settings, database backup |
| Time clock | PIN-based clock in/out on any device, shift and weekly hours shown to the employee, admin editing of entries, payroll with weekly overtime (1.5×) and CSV export |
| Customer display | Second monitor (auto full-screen in the desktop app) or any tablet browser. Live items, discount, tax and total; idle full-screen slideshow of admin-uploaded images/videos; 5-second thank-you + change-due screen after each sale |
| Cash drawer | Opens a USB-serial (COM port) drawer after every sale or cash sales only, a logged **Open drawer** button with reasons, test button, and drawer log |
| Receipts | 80 mm or 58 mm. Logo, store details, header, itemized lines, SKUs, discount, points redeemed/earned/balance, tax breakdown, tender, change, note, footer/return policy, QR or Code 128 for returns lookup. **Every element can be ticked on or off** with a live preview. Print preview, silent desktop printing, direct ESC/POS to network printers (with cash-drawer kick), or raw `.bin` download |

## Tech stack (all free and open source)

| Layer | Choice | Why |
|---|---|---|
| Server | Node.js 18+ and Express | Runs anywhere, including inside Electron |
| Database | SQLite via **sql.js** (WebAssembly) | Zero install, no native compile, single file you can back up |
| Real time | Socket.IO | Register → customer display sync, live dashboard |
| Auth | bcrypt + JWT, HMAC-hashed PINs | Passwords and PINs never stored in plain text |
| Receipts | Hand-built ESC/POS encoder, bwip-js (QR/barcodes), pngjs (logo raster) | Works with any ESC/POS thermal printer |
| Frontend | Plain HTML/CSS/JS, no build step | Loads instantly, works offline |
| Desktop | Electron + electron-builder | Installers for Windows/macOS/Linux |

## Quick start

Requires [Node.js 18 or newer](https://nodejs.org) (20 LTS recommended).

```bash
npm install
```

### Run as a web app

```bash
npm start            # http://localhost:3000
PORT=8080 npm start  # different port
```

### Run as a desktop app

```bash
npm run desktop
```

### Build desktop installers

```bash
npm run dist:win     # Windows .exe installer (build on Windows)
npm run dist:mac     # macOS .dmg (build on a Mac)
npm run dist:linux   # Linux AppImage
```

Installers land in `dist/`. Each platform is best built on that platform.

## First sign-in

| Username | Password |
|---|---|
| `admin` | `admin123` |

You'll be forced to set a new password immediately. Then in **Back office → Employees & roles**:

1. Add employees with a role (admin, manager, cashier, or your own custom role), an hourly rate, and a 4–8 digit time-clock PIN.
2. New employees get a temporary password and must change it at first sign-in.

## Pages

| URL | Who | Sign-in |
|---|---|---|
| `/` | Everyone | — |
| `/pos.html` | Cashiers | Yes (`pos` permission) |
| `/admin.html` | Managers/admins | Yes (any back-office permission) |
| `/clock.html` | Employees | PIN only |
| `/display.html?register=1` | Customer-facing screen | None (read-only) |
| `/transactions.html` | Cashiers (opens from the register) | Yes |
| `/receipt.html?id=N` | Print preview | Yes |

## Permissions

Admin always has everything. Built-in roles can be edited; custom roles can be added.

| Permission | Allows |
|---|---|
| `pos` | Use the register, print receipts, look up transactions, find/register customers |
| `products` | Add/edit/delete products, stock, CSV import |
| `sales` | View sales history, void sales |
| `customers` | Edit/delete customers, adjust loyalty points, welcome bonuses |
| `reports` | Dashboard, live sales feed, shift reports and employee shift search, daily PDF report |
| `users` | Employees, roles, passwords, PINs |
| `timeclock` | Edit time entries, run payroll |
| `media` | Customer-display slideshow |
| `settings` | Store, tax, receipt, printer settings, backups |

## Products, images and custom items

- **Back office → Products & inventory**: add or edit products with a photo (PNG/JPG/WebP/GIF up to 8 MB), SKU/barcode, category, price, cost, stock, low-stock alert, taxable flag. Pick a category in the filter and **Add product** files the new item straight into it.
- Photos appear on the register tiles, in the cart, and next to each line on the customer display. Products without a photo show their emoji.
- Every category on the register starts with a **Custom item** tile for things not in the catalog (deli weight, misc. charges). Enter description, price, quantity, category and taxable. Users with the `products` permission can tick **Also save as a product** (with SKU, stock and photo) so it can be scanned next time.
- CSV import columns: `name, sku, category, price, cost, stock, low_stock, taxable, emoji, active`. Existing SKUs are updated.

## Transaction history

From the register: **Transactions** (top bar) opens the history in its own window, so the current sale isn't lost. In the back office: **Transactions**.

Search matches receipt numbers, customer names, cashiers, notes, item names and SKUs. Filter by date range (including *All time*), payment method, status, and this register only. Click any row for full detail and to reprint or void. Voiding returns stock and reverses any points earned/redeemed.

## Customers & loyalty

- **At the till**: tap **Customer**, search by name/phone/email, or **Register new customer** (name, phone, email, birthday, notes). The selected customer shows above the totals with their points, and **History** shows their past purchases. The customer display greets them by first name and shows their points.
- **Paying with points**: in the payment screen choose **Loyalty points**. Link the customer if needed, choose how many points to use (**Use max** covers as much of the bill as points allow), and authorize. Anything left over is paid by cash, card or mobile in the same step. Points pay toward the total *after tax*, show on the receipt and customer display as "Paid with points", and are reversed if the sale is voided.
- **Earning**: points are added on the amount paid (after discounts and tax) and shown on the thank-you screen and receipt.
- **Back office → Customers & loyalty**: search, export, register (with optional welcome bonus), and open a profile for contact details, stats, favorite items, purchase history, points history, and **Add or remove points** with a reason.
- **Authorization:** spending points needs proof the customer is present: their **loyalty PIN** if they set one (set at registration or in their profile), otherwise the **last 4 digits of the phone number** on file, otherwise the cashier ticks that they checked the customer's identity. Wrong PINs lock the register's sign-in for a minute after 5 tries.
- **Settings → Loyalty** (administrators): set how points are **earned** ("N points for every $1 paid") and what they are **worth** ("N points = $M"), plus the minimum points per use and an on/off switch. The screen shows a live example such as "A $50.00 purchase earns 50 points. 100 points = $1.00. That returns about 1.0% of spend." Default: 1 point per $1, 100 points = $1 (1% back), 100-point minimum. Changes apply to future transactions; points customers already have keep their count.
- Points are earned on what the customer actually pays (after discounts, tax and points used).

Phone numbers are stored digits-only and must be unique, so a phone number reliably identifies a customer.

## Categories and age-restricted items

- **Category dropdown:** the register picks categories from a dropdown, and the product form uses a dropdown of existing categories (with a box to create a new one on the fly). Manage them under **Back office → Categories & age limits**.
- **Age limits:** set a minimum age on a category (e.g. 21 for Alcohol and Tobacco) and/or on an individual product. Restricted items show a badge on the register.
- **At the till:** the moment a restricted item is added, an **ID check** screen appears. The cashier confirms they checked ID, or enters the date of birth from it (not saved); an under-age date of birth blocks the item. One check covers the rest of the sale for that age or lower. The server also refuses to complete any sale containing restricted items without a recorded check, so it can't be skipped. Each sale records the age limit, who verified, and how (ID or date of birth), visible in the transaction detail.

## Shifts, cash counts and reports

1. **Start shift** (top bar of the register): count the drawer and enter the **starting balance**. The drawer opens if configured. By default cashiers can't take payments until a shift is open (turn off in Settings → Shifts).
2. **During the shift:** **Cash in/out** records bank drops, paid-outs and change brought in, each with a reason.
3. **End shift:** shows sales, cash sales, paid in/out and the **expected cash**; the cashier enters the **cash counted** and sees **over/short** instantly, adds a note, and closes the shift. They can then **download the shift report (PDF)**, and managers also get the **full day report (PDF)** for all registers.
4. **Reports** list per shift: cash reconciliation, sales summary (gross, discounts, tax, net, voids, points), payment methods, cashiers, categories, items sold, every transaction, cash in/out, drawer openings, plus signature lines.
5. **Back office → Shifts & reports:** administrators and managers search any employee's past shifts by name, employee, register, status and date range; open a shift for details, download its PDF, export the list to CSV, close a shift a cashier left open, or download the **daily report** for any date.

## Customer-facing display

- **Second monitor (desktop app):** click **Open customer display** on the register. It opens full-screen on the second monitor automatically.
- **Tablet or other PC:** open `http://<register-ip>:3000/display.html?register=1` on the same network. Tap once to go full-screen. The register number must match the one shown in the register's top bar (click it to change). Each register pairs with its own display.
- **Slideshow:** upload images (1920×1080 landscape works best) or MP4/WebM videos under **Back office → Display slideshow**. Set order, per-slide seconds, and show/hide. Changes appear on displays instantly.

The display shows: slideshow when the cart is empty → live items/discount/tax/total while ringing up → thank-you and change due for 5 seconds after payment → back to the slideshow (or straight to the next customer's cart).

## Receipt printing

Configure under **Back office → Settings → Receipt / Receipt layout / Printing**.

**Receipt layout** has a checkbox for each element (logo, store name, address, phone, top message, receipt number, date, cashier, register, customer, SKUs, qty × unit price, item count, subtotal, discounts, tax, tender/change, points, note, footer, QR/barcode). The preview beside it redraws as you tick boxes, and both the browser receipt and the ESC/POS printout follow the same settings. **Minimal** gives a short till receipt; **Show all** turns everything back on. The store logo, total, and line items always print.

| Printer type | Setup |
|---|---|
| **Network (Ethernet/Wi-Fi) ESC/POS** | Enter its IP (port usually 9100). Receipts print directly, the cash drawer opens on cash sales, and "Print automatically" makes it hands-free. Best option. |
| **USB thermal printer, desktop app** | Install the printer's OS driver, pick it under "Desktop app: printer for silent printing". Receipts print without a dialog. |
| **USB thermal printer, browser** | Install the driver, set it as default, use **Print preview**. In the print dialog choose the thermal printer, margins *None*, scale 100%. |
| **Raw ESC/POS** | **Download ESC/POS** saves the exact bytes, e.g. `copy /b receipt.bin \\.\USB001` on Windows or `cat receipt.bin > /dev/usb/lp0` on Linux. |

The logo prints best as a high-contrast **PNG**. It's converted to black-and-white for thermal printers. The QR/barcode encodes the receipt number (e.g. `R000042`), which you can scan or type into **Sales** to find the sale for returns.

## Cash drawer (USB serial / COM port)

Drawers that plug in by USB and appear in Windows Device Manager under **Ports (COM & LPT)**, such as *Prolific PL2303GC USB Serial COM Port (COM3)*, are opened directly by SwiftPOS.

1. Plug in the drawer. In Device Manager → Ports (COM & LPT), note the COM number (e.g. `COM3`). If it shows a yellow warning, install the Prolific PL2303 driver from the drawer maker or Prolific's site.
2. **Back office → Settings → Cash drawer**: pick the port (detected ports are listed), choose when it opens (**After every sale**, **After cash sales only**, or **button only**), and the register number the drawer is attached to.
3. Click **Test drawer now**. If it opens, save.
4. If it doesn't open, set **How the drawer is triggered** to **Pulse DTR line** (many PL2303 trigger boxes work this way), then **Pulse RTS line**, testing each. With "Send open command", try **Baud rate** 9600 (most common), then 19200/38400. Some drawers want a different command: `1B 70 01 19 FA` (pin 5), `07` (BEL), or `1B 70 00 32 32`. Check the drawer's manual.

On the register, **Open drawer** opens it without a sale; the cashier picks a reason (No sale, Make change, Cash drop, Count drawer, Refund). Every opening, by sale, button, or test, is recorded with time, register, employee, reason, and success/failure under **Settings → Cash drawer log**. If the drawer fails after a sale, the sale is still saved and the cashier sees why.

**Where the drawer must be plugged in:** the drawer is opened by the computer running the SwiftPOS server (the desktop app). Set "Register number this drawer is attached to" to that machine's register number so sales on other registers don't pop it open. The COM port can only be used by one program at a time, so close vendor test utilities or OPOS drivers that hold it.

Under the hood, SwiftPOS uses the free `serialport` package (installed automatically). If it can't be installed, it falls back to Windows PowerShell or the Linux/macOS device file, with no extra setup.

If your drawer instead plugs into the receipt printer (RJ11/RJ12 cable), leave the port blank and tick **Also open a drawer plugged into the network receipt printer** under Printing.

## Time clock & payroll

- Employees open `/clock.html` (any device), enter their PIN and tap **Clock in** or **Clock out**. They see shift length and hours this week.
- For breaks, clock out and back in.
- Five wrong PINs from one device lock it for one minute.
- **Back office → Time & payroll** shows hours, regular vs overtime (over 40 h per Monday–Sunday week by default, configurable), gross pay, and lets you fix or add entries. Run payroll on whole weeks so overtime is calculated correctly.

## Remote back office (free options)

The desktop app at the store is the source of truth, so all data stays on your hardware.

**Option A: Cloudflare Tunnel (recommended, free, persistent data).** On the register PC:

```bash
# install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
cloudflared tunnel --url http://localhost:3000
```

It prints a public `https://….trycloudflare.com` URL. Open it anywhere and sign in to the back office. For a permanent URL on your own domain, create a named tunnel (free Cloudflare account). Consider adding Cloudflare Access (free for small teams) for an extra login layer.

**Option B: Tailscale (free personal plan).** Install Tailscale on the register PC and your phone/laptop; open `http://<tailscale-ip>:3000`. Nothing is exposed to the public internet.

**Option C: Host the web app online (e.g. Render free web service).** Build command `npm install --omit=dev`, start command `npm start`. Caveat: free instances sleep when idle and their disk is wiped on redeploy/restart, so data is lost unless you attach a paid persistent disk. Good for demos, not for live stores.

## Multiple registers

Run the desktop app (or `npm start`) on one machine, the "server". Other registers open `http://<server-ip>:3000` in a browser (or Chrome's "Install app") and give each one a different register number. **Back office → Settings → Connect other devices** lists the addresses. Allow port 3000 through the server's firewall when prompted.

## Data, backups and restore

| Run mode | Data folder |
|---|---|
| `npm start` | `./data/` (or set `DATA_DIR=/path`) |
| Desktop, Windows | `%APPDATA%\SwiftPOS\data\` |
| Desktop, macOS | `~/Library/Application Support/SwiftPOS/data/` |
| Desktop, Linux | `~/.config/SwiftPOS/data/` |

The folder holds `swiftpos.sqlite` (everything) and `uploads/` (logo, slides).

- **Backup:** Back office → Settings → **Download backup**, or copy the data folder. Do this daily and keep copies off the machine.
- **Restore:** quit SwiftPOS, replace `swiftpos.sqlite` with the backup (copy `uploads/` too if you have it), start again.

Sales, voids and time-clock punches are written to disk before the screen confirms them; other changes are saved within a fraction of a second. Saves are atomic, so a power cut can't corrupt the file.

**Upgrading:** replace the program files and start it. New tables and columns are added to your existing database automatically; nothing is lost.

## Security notes

- Change the default admin password (enforced on first sign-in).
- Passwords: bcrypt. PINs: HMAC-SHA256 with a per-install secret. JWT sessions expire after 12 hours.
- Prices, tax and totals are recalculated on the server; the register can't alter them.
- Users are re-checked on every request, so deactivating someone or changing their role takes effect immediately.
- Login and PIN attempts are rate-limited per device.
- Over the internet, always use HTTPS (Cloudflare Tunnel and Tailscale handle this).

## API overview

All endpoints are under `/api`, JSON in/out, `Authorization: Bearer <token>`.

| Method | Path | Permission |
|---|---|---|
| POST | `/auth/login`, `/auth/password` | — / signed in |
| GET/POST/PUT/DELETE | `/products`, `/products/:id`, `/products/import` | products (GET also pos) |
| POST | `/sales` | pos |
| POST | `/shifts/open`, `/shifts/:id/movements`, `/shifts/:id/close` | pos |
| GET | `/shifts?user_id&q&register&status&from&to`, `/shifts/:id/summary`, `/shifts/:id/report.pdf`, `/reports/day.pdf` | reports (shift summary/PDF also pos) |
| GET/POST/PUT/DELETE | `/categories` | products (GET also pos) |
| GET | `/sales?from&to&q&method&status&register&customer_id`, `/sales/:id` | pos, sales, reports or customers |
| GET/POST | `/customers?q`, `/customers/:id` (profile, history, ledger) | pos or customers |
| PUT/DELETE | `/customers/:id`, POST `/customers/:id/points` | customers |
| POST/DELETE | `/products/:id/image` | products |
| POST | `/sales/:id/void`, `/sales/:id/print` | sales / pos |
| GET | `/sales/:id/escpos` | pos/sales |
| GET | `/reports/summary?from&to` | reports |
| GET/POST/PUT/DELETE | `/users`, `/roles` | users |
| POST | `/timeclock/punch` | PIN |
| GET/POST/PUT/DELETE | `/timeclock/entries`, `/timeclock/payroll` | timeclock |
| GET/PUT | `/settings`, POST `/settings/logo`, GET `/backup` | settings |
| GET/POST/PUT/DELETE | `/media` | media |
| POST | `/drawer/open` (no-sale, logged) | pos |
| POST/GET | `/drawer/test`, `/drawer/ports`, `/drawer/log` | settings (log also reports) |
| GET | `/public/display`, `/public/info`, `/barcode` | — |

Socket.IO events: `cart:update` (register → display), `display:join`, `sale:complete` (server → display), `sale:new` (server → dashboards), `media:changed`.

## Project structure

```
swiftpos/
├── electron/        main.js (desktop shell, 2nd-monitor display, silent print), preload.js
├── server/
│   ├── index.js     Express + Socket.IO bootstrap
│   ├── db.js        sql.js database, schema, seed data, atomic saves
│   ├── auth.js      JWT + permission middleware
│   ├── routes.js    REST API
│   ├── realtime.js  register ↔ display relay
│   └── receipt.js   ESC/POS encoder + network printing
└── public/          index (login), pos, admin, clock, display, receipt + css/js
```

## Troubleshooting

| Problem | Fix |
|---|---|
| "Port already in use" | Another copy is running, or start with `PORT=3001`. |
| Tablet display won't connect | Same network? Firewall allows port 3000? Use the exact address from Settings → Connect other devices. |
| Display shows the wrong register | Match `?register=` in the display URL to the register number in the register's top bar. |
| Network printer error | Check the IP prints a self-test page, port 9100, and that the PC can ping it. |
| Drawer: "COM3 is in use" | Another program holds the port. Close drawer/printer utilities, check you have only one SwiftPOS running. |
| Drawer: "COM3 wasn't found" | Replug the USB cable; the COM number can change between USB sockets. Recheck Device Manager. |
| Drawer opens on Test but not after a sale | Open **Settings → Cash drawer log**: each sale shows *Opened*, *Skipped* (with the reason, e.g. register number mismatch or port not saved) or *Failed*. The register also shows the reason right after the sale. |
| Drawer test says sent but nothing opens | Try another baud rate or command (see Cash drawer). Make sure the drawer key is in the unlocked/auto position. |
| Receipt prints too small/wide in browser | Print dialog: paper = 80 mm (or 58 mm) roll, margins None, scale 100%. |
| Locked out of admin | Stop SwiftPOS, restore a backup; or delete `swiftpos.sqlite` to start fresh (resets everything to `admin`/`admin123`). |

## License

MIT. Use it, change it, sell with it.
