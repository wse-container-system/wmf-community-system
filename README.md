# WSE Container Management System

## Where your data lives (read this first)

Everything the system records - **Master Inventory, Movement Log, Request Log**, plus signatures,
item photos and the signed PDFs - is kept in ONE permanent store. There are two options:

| | Database mode (free) | File mode |
|---|---|---|
| Turn on by | setting `DATABASE_URL` | leaving `DATABASE_URL` unset |
| Where data lives | a free Neon Postgres database | `DATA_DIR` folder (default `./data`) |
| Use it for | **Render free plan** (recommended) | your own computer, or Render with a paid disk |

**Why this matters on Render's free plan:** a free instance has a temporary filesystem. Every
restart (it also spins down after ~15 minutes idle) and every redeploy throws away anything written
to files since the last deploy and starts again from the files in GitHub. That is why entries and stock
changes were "disappearing". The fix is to keep the data somewhere that is not the web server's disk.

How it behaves (both modes):

- The original Excel Master Inventory is **not** read by the app at run time. It was imported once
  (sheet "2026-07 + STORAGE", opening balances dated 1 Sep 2026) and ships as `seed/items.json` and
  `seed/movements.json`. On the very first start, if the store is empty, the seed is loaded. After that
  it is never read again - in database mode a "seeded" flag guarantees it can't happen twice, even if
  someone later empties the tables.
- **Master Inventory + Movement Log work together.** Current stock = the sum of the Movement Log for
  that item. Every movement row records `Previous Qty`, `Qty Change` and `New Qty`, e.g.
  `Stock Out | Jersey | Previous 20 | -5 | New 15`, then `Return to Stock | Previous 15 | +1 | New 16`.
  Rows are only ever added, never regenerated.
- In database mode a change is only reported as successful after the database has confirmed it. If
  the database is unreachable the person is told the save could not be confirmed, the change is kept
  and written as soon as the database is back, and the manager sees a red warning banner.
- Backups: a daily snapshot of items, movements and requests is kept for 30 days (in the database in
  database mode, in `DATA_DIR/backups/` in file mode).
- Log in as manager: **no red banner = data is being saved permanently.**

### Option A - free permanent storage with Neon (recommended for the Render free plan)

1. Go to **neon.tech** and sign up (Google, GitHub or email - no card needed).
2. Create a project (name it `wse-container`). Choose the region **AWS US West 2 (Oregon)** so it sits
   next to your Render service.
3. On the project page click **Connect** and copy the **connection string** (it starts with
   `postgresql://`). Treat it like a password - paste it only into Render, never into GitHub or an email.
4. In Render open your service > **Environment** > add `DATABASE_URL` = *(paste the string)* > Save.
   The service redeploys.
5. Open the site and log in as manager. On the very first start the opening inventory is loaded into the
   database (once). Make a test request, then in Render choose **Manual Deploy** to force a restart -
   the request must still be there afterwards.

Notes: Neon's free database pauses itself when idle and wakes in about a second on the next visit. The
whole inventory is well under 1 MB, far inside the free allowance (see Neon's pricing page for current
limits). Only one copy of the web service should run at a time.

### Option B - a paid Render disk instead

1. Render > your service > **Settings** > change the instance type to **Starter** (paid).
2. **Disks** > **Add Disk** - mount path `/var/data`, 1 GB.
3. **Environment** > add `DATA_DIR` = `/var/data` > Save.

(Leave `DATABASE_URL` unset in this case.) A service with a disk runs as a single instance and a
redeploy has a few seconds of downtime. Check Render's pricing page for current prices.

## What's new in this version: Requester vs Manager access

The website now shows two different views:

- **Requesters (default view, no password)** only see the **Catalog** and the
  **Request Portal**. The Catalog for requesters shows only: Item ID, Owner,
  Brand, Description, Colour, Size and current Stock. It does **not** show
  where the item is physically located in the container, its internal
  category, reorder level, or last-movement date.
- **Container/Inventory Custodian (password-protected)** — click **Manager Login** in the
  top-right corner and enter the admin password (`ADMIN_PASSWORD` in `.env`)
  to unlock the Dashboard, Movement Log, Requests Log and Reports tabs, plus
  the item **Location** column and the "Add New Item" form on the Catalog tab.

This isn't just a UI toggle: the server independently checks the manager
password on every request for that data (`/api/movements`, `/api/requests`,
`/api/dashboard`, `/api/export/excel`, and the `location`/`reorderLevel`
fields on `/api/items`), so someone can't see this information just by
calling the API directly or inspecting the page source. Manager login is
per-browser-tab (stored in `sessionStorage`) — logging out or closing the tab
requires the password again next time.

Two new item fields were added to support this: **Brand** and **Location**.
If you're adding items with the "Add New Item" form, fill both in — Location
stays manager-only automatically.

## What's new in this version: Manager CC on every request email

Every email tied to a request's lifecycle — the receipt confirmation, the
"new request" notice to you, Paola's approval request, Chris's accounts-check
request, the "ready for release" notice, collection/rejection notices, Stock In
confirmations, exchange/return confirmations, borrow approval and return-confirmation
emails, waiver emails, and maintenance status updates — now automatically CC's
your manager, **Lynsey (lynsey.usher@auroravisiongroup.com)**, from the moment
a request comes in until it's closed. You don't have to add her manually to
anything.

This is controlled by one setting in `.env`:

```
MANAGER_CC_EMAIL=lynsey.usher@auroravisiongroup.com
```

Change or remove this value any time you want to CC someone else, or no one.
Every email that goes out through the app's central `sendEmail()` function
picks this up automatically — no per-email work needed if you add new request
types later.

I also tightened the SMTP connection timeout (10s connect / 15s socket) so
that if an email fails to send, the app falls back to the local outbox almost
immediately instead of the request hanging for a couple of minutes.

## Running it locally

```
npm install
npm start
```

Then open http://localhost:3000

## Configuration (`.env`)

Copy `.env.example` to `.env` if you ever need to start fresh, or just edit
your existing `.env`. Key values:

- `EMAIL_HOST` / `EMAIL_PORT` / `EMAIL_USER` / `EMAIL_PASS` / `EMAIL_FROM` — your Resend.com SMTP credentials
- `EMAIL_FROM_NAME` — the display name on outgoing mail (defaults to "WSE Container Team")
- `CONTAINER_MANAGER_EMAIL` — you (Rona) — receives new-request notices and release-ready notices
- `PAOLA_EMAIL` — approver on the IRF chain
- `CHRIS_EMAIL` — accounts check / release clearance
- `MANAGER_CC_EMAIL` — Lynsey — CC'd on every request-lifecycle email
- `ADMIN_PASSWORD` — required for any admin action (adding items, approving/rejecting, fulfilling, etc.)
- `BASE_URL` — the public URL of the app (used to build links in emails)

**If no SMTP is configured or a send fails**, the app never crashes — it
writes the email as an `.html` file to `data/outbox/` instead, so you can
always see what would have been sent.

## The IRF signature chain (Stock Out - Giveaway/Merchandise)

1. Requester submits the request and signs on-screen.
2. Paola receives an email with a link to review and sign (approve or reject).
3. On approval, **you (Container/Inventory Custodian)** get an email to prepare the
   item(s) - **Chris is CC'd** on this email so he has visibility from this
   point. Once you've pulled and prepared everything, click **Prepare & Sign**
   in the Requests Log and sign. This step does **not** touch inventory.
4. Chris then receives an email with a link to do the **physical count and
   release** - he checks the prepared items against the request and signs to
   confirm. **This is the step where stock is actually deducted** (never
   earlier - a request is never itself an inventory transaction), and a
   fully signed, branded IRF PDF (all four signatures: Requester, Paola,
   Container/Inventory Custodian, Chris) is generated and stored under `data/reports/`.
5. The requester gets a "ready for collection" email with the signed IRF
   attached.

So the signing order is: **Requester → Paola (approve) → Container/Inventory Custodian
(prepare) → Chris (physical count & release)** - Chris is CC'd on the
"prepare" email as soon as Paola approves, even though his own signing step
comes after the Manager's.

Every one of these emails is CC'd to Lynsey automatically.

## All 9 request types

1. **Request Available Inventory** — pick categories (including "All"); the app
   emails back current stock for those categories with a link to request items.
2. **Stock Out - Giveaway/Merchandise** — multi-item, full IRF signature chain above.
3. **Giveaway/Merchandise Return or Exchange** — linked to the original item;
   inspected condition decides whether the returned item goes back to stock; a
   replacement issue is logged as a separate, linked movement.
4. **Stock In** — multi-item; the Container/Inventory Custodian ticks items one by one as
   they're physically received, each tick logs a Stock In movement and emails
   the requester confirmation of just the newly logged items (supports partial receipt).
5. **Borrow Company Property** — on approval, an email with a self-service
   "I have returned this item" link goes to the borrower; once they click it,
   you get notified to inspect and confirm, which logs the Borrow Return movement.
6. **Return Company Property** — inspection-gated return of borrowed assets.
7. **Personal/Non-Company Item Storage** — captures an on-screen signature and
   emails the requester a signed waiver PDF.
8. **Maintenance/Damage/Safety Report** — signed on submission; status moves
   Reported → In Progress → Completed (Completed requires your signature); a
   signed maintenance report PDF is generated and emailed on completion.
9. **General Container Request** — catch-all for anything else.

## The control rule

As in the SOP: **a request is never itself an inventory transaction.** Stock
only changes in the Movement Log once the Container/Inventory Custodian confirms the
physical movement — receiving stock, releasing an approved IRF, confirming a
returned borrow, etc. The Dashboard, Catalog stock figures, and the Excel
export are all computed live from the Movement Log, never edited directly.

## Live Excel export

`data/exports/WSE_Live_Inventory.xlsx` regenerates automatically every time
inventory changes (via the app, not manually). It has Item_Catalog,
Movement_Log, Requests_Log and a README tab. It does **not** automatically
push into your finance team's shared SharePoint file — that would need Power
Automate or the Microsoft Graph API, which either needs your own flow setup
or Azure admin consent. Download it any time from the app, or find it in
`data/exports/`.

## Deploying so it's reachable outside your machine

Render.com's free tier is the simplest option (no credit card required). This
project includes a `render.yaml` "Blueprint" file, so Render can set most of
this up for you automatically:

1. Push this project to a GitHub repo (private is fine) — see steps below if
   you haven't done this before.
2. On Render (render.com), sign up free and connect your GitHub account.
3. Click **New > Blueprint**, pick this repo. Render reads `render.yaml` and
   pre-fills the service — you just need to fill in the environment variables
   it asks for (the same values as your `.env` file).
4. Once it deploys, Render gives you a URL like `https://wse-container-system-xxxx.onrender.com`.
   Go back into the service's Environment tab and set `BASE_URL` to that exact
   URL, then save (this triggers a redeploy) — email links won't work correctly
   until this is set.
5. **Important:** on the free tier the server's own files reset on every restart/redeploy. Connect the
   free Neon database (`DATABASE_URL`) before real use - see "Where your data lives" at the top of this file.

### Getting the code onto GitHub (if you haven't done this before)

1. Create a free account at github.com if you don't have one.
2. Create a new repository (e.g. `wse-container-system`) — private is fine.
3. On the repo page, use **"uploading an existing file"** and drag in this
   entire project folder (everything except `node_modules` and `.env` — GitHub
   will accept the drag-and-drop for most files without needing the command
   line). Commit the upload.
4. That's it — Render's Blueprint step above will then be able to see it.

## Known limitations

- Single shared admin password rather than individual logins.
- Item photos, signatures and signed PDFs are kept in the permanent store (database or `DATA_DIR`);
  the local copies on a free Render server are only a working cache.
- Overdue-borrow reminders aren't wired up yet (mentioned in the original
  brief as a future item — happy to add a scheduled email for this).

## Inventory categories

Every item has two levels: a **Category** (the broad group, e.g. Merchandise) and a **Sub Category** (the product type, e.g. Jersey, Socks). The grouping lives in one place - `CATEGORY_GROUPS` in `server/categories.js`. To move a product type to another Category, or add a new one, edit it there and nothing else. Existing items are re-sorted automatically on the next start; stock and the Movement Log are never touched.


## Bike register and service log

Manager and maintenance (Yousef) open the **Bike Register** tab. Each bike (by tag number) keeps its full service history: date, type (basic, full, safety check, repair, inspection), fault, work done, parts, mechanic, condition after, follow-up and next service date. If the next date is left empty it is set automatically (basic +1 month, full +12 months, as in the SOP). Bikes overdue or due within 14 days are flagged. Bikes and past services can be loaded from a CSV (Import from CSV), and the live Excel export has `Bike_Register` and `Bike_Service_Log` sheets.

## Incident / damage report

Request type 9 on the portal (SOP section 15). It is emailed to the Container/Inventory Custodian, with the manager (`MANAGER_CC_EMAIL`) and Shameera (`SHAMEERA_EMAIL`) copied. Add more managers with `INCIDENT_CC_EMAIL` (comma-separated, optional). The Custodian can mark it Under Review, Action Taken or Resolved; the reporter is emailed each time.
