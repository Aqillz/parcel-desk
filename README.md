# ParcelDesk

**Campus parcel pickup, tracking, and rewards.**

ParcelDesk gives campus desk staff a register for incoming parcels and gives students a place to request pickup, check status, access collection receipts, and spend reward points. It reworks a university coursework prototype into a full-stack web development portfolio project.

[Try the live demo](https://parcel-desk.aqillz.workers.dev)

## Try the demo

1. Select **Launch demo** to open a fresh workspace with sample deliveries and 85 points.
2. In **My parcels**, open **PD-DEMO-1042** and request pickup.
3. Switch to **Staff view**, open that parcel, and confirm collection. Staff can also register parcels and manage reward inventory.
4. Switch back to **Customer view** to open the RM1 receipt or redeem an item using the updated points balance.

**Track parcel** accepts a shareable tracking code. On the home page, **Try sample tracking** runs a lookup with a sample code. All demo data is synthetic and isolated per visitor. A demo session lasts up to eight hours, and demo records become inaccessible after 24 hours.

## What I built

| Workflow | Implementation |
| --- | --- |
| Customer parcel pickup | Customers see only their assigned parcels and can request a pickup when a delivery is ready. |
| Staff handover | Staff register incoming parcels against a customer ID and record a physical handover and the desk fee. |
| Receipts and points | A completed collection creates a printable receipt and awards 20 points once. The RM1 fee is recorded at the desk. |
| Rewards | Customers redeem points against inventory. A single database write records the redemption, debits points, and updates stock. |
| Public tracking | A random shareable code returns parcel status and courier details. Recipient details are private. |

The frontend uses semantic HTML, CSS, and JavaScript. It calls a same-origin JSON API on Cloudflare Workers. Cloudflare D1 manages persisted state, constraints, and transactions. The local development server uses Node.js and the same SQLite schema.

```mermaid
flowchart LR
    Browser[Customer or staff browser] -->|Static assets| Assets[Workers Static Assets]
    Browser -->|Same-origin JSON API| Worker[Cloudflare Worker]
    Worker -->|Bound SQL statements| Database[(Cloudflare D1)]
```

## Run locally

Install Node.js 24 or later. The application and test suite use Node.js built-ins.

```sh
npm run dev
npm test
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). The dev server automatically initializes the database in `.local/`. To run with the Cloudflare runtime and its local D1 simulator, use:

```sh
npm ci
npx wrangler d1 migrations apply parcel-desk --local
npx wrangler dev --ip 127.0.0.1
```

## Deploy on Cloudflare Free

The frontend, API, and persistent database fit on Cloudflare Workers Free with D1. Use these steps to deploy a separate instance on a free `workers.dev` hostname. Check current quotas before deploying. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)

1. In Cloudflare, select the Workers Free plan and set up your `workers.dev` subdomain.
2. Run the commands below from the repo. If account selection is requested, use the same Cloudflare account for both resources.

   ```sh
   npm ci
   npx wrangler login
   npx wrangler d1 create parcel-desk
   ```

3. Replace `database_id` in the `d1_databases` section of `wrangler.jsonc` with the ID returned for your new database.
4. Apply the schema and deploy.

   ```sh
   npx wrangler d1 migrations apply parcel-desk --remote
   npm run deploy
   ```

5. Open the printed deployment URL and append `/api/health` to check the database. Launch the demo and verify a pickup, receipt, and redemption.

To deploy future commits from GitHub, connect the repository to the existing Worker in **Settings → Builds**. Use `main` as the production branch and `npm run deploy` as the deploy command. Keep preview builds off when the configuration binds to a production database. Apply any new database migrations before deploying a release that needs them. [Cloudflare Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) · [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

## Security and data

- The portfolio deployment runs in demo mode by default. Role switching is restricted to synthetic demo workspaces.
- Server-side role and ownership checks scope reads and writes. Mutations require the same origin, bounded JSON bodies, and validated fields.
- Sessions use hashed random tokens, expiry, and HTTP-only, same-site cookies with Secure on HTTPS. The API disables caching of session and parcel responses.
- Parameterized SQL and database constraints guard data integrity. Transactional triggers handle points and inventory, and redemption request IDs prevent charging twice on a retry.
- Cloudflare rate-limit bindings constrain API traffic and workspace creation. A scheduled job removes expired sessions and demo records.

For a controlled deployment, setting the `OPERATOR_KEY` secret enables real account sign-in and registration. Generate a 64-character hexadecimal key with a password manager or a cryptographic random generator and enter it at the interactive `npx wrangler secret put OPERATOR_KEY` prompt. For local use, store it in the ignored `.env` file. Staff use that key to sign in. Customers receive a separate random access key once at registration and must retain it to sign in again. The portfolio workflow records fees and supports a single operator credential. An operational campus rollout would need staff-specific identities, account recovery, and an agreed data-retention policy.
