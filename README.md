# Wedding Invitation

A database-driven digital wedding invitation. React + TypeScript + Vite + Tailwind, backed entirely by **Cloudflare** (Workers + D1 + Workers KV).

Guests open a shareable link, see a sealed envelope animation, and the invitation opens into a full wedding website with countdown, venue, gallery, RSVP, itinerary and registry. The couple signs in at `/admin` to edit every piece of content — no code changes needed.

## Stack

- Vite + React 18 + TypeScript
- Tailwind CSS
- **Cloudflare Workers** — serves the app and the JSON API from one deployment
- **Cloudflare D1** — the SQLite database that replaced Supabase Postgres
- **Cloudflare Workers KV** — gallery photos and videos, replacing Supabase Storage (free, no billing needed)
- React Router in browser mode with clean paths (`/`, `/details`, `/venue`, `/faq`, `/gallery`, `/guest`, `/admin`); the Worker falls back to `index.html` for deep links
- Admin auth: username + password, PBKDF2-SHA256 hashes, HttpOnly session cookies

## Project layout

```
src/
  lib/api.ts                 single API client (auth, queries, RPCs, uploads)
  types/invitation.ts        shared TypeScript types
  hooks/useInvitation.ts     loads invitation + sections + gallery + events + registry
  hooks/useCountdown.ts      timezone-aware countdown
  components/                Hero, Countdown, Venue, Gallery, RSVPForm, …
  pages/InvitationPage.tsx   public invitation
  pages/AdminPage.tsx        grouped admin dashboard
  pages/GuestPage.tsx        standalone guest book page
worker/index.ts              Cloudflare Worker: routes, auth, RPCs, uploads
db/schema.sql                D1 schema + starter content
scripts/set-admin.mjs        create or reset an admin account
```

## Local development

```bash
npm install
npm run db:local                          # create the local D1 database
node scripts/set-admin.mjs you apassword  # local admin account
npm run cf:dev                            # builds, then serves on :8787
```

Open `http://localhost:8787/` for the invitation and
`http://localhost:8787/admin` for the dashboard.

`npm run dev` still runs the Vite dev server for UI work, but the API lives in
the Worker — for anything touching data, use `npm run cf:dev`.

## Deploying

Everything is one Worker: static assets, `/api/*` and `/media/*`.

```bash
# once
npx wrangler login                        # or set CLOUDFLARE_API_TOKEN
npx wrangler d1 create wedding-db         # copy database_id into wrangler.toml
npx wrangler kv namespace create MEDIA_KV
npx wrangler kv namespace create ASSETS_KV
npm run db:init                           # apply the schema to the remote database
node scripts/set-admin.mjs you apassword --remote --owner

# every deploy
npm run deploy
```

The Worker is published at `invite.<your-subdomain>.workers.dev`;
attach a custom domain from the Cloudflare dashboard if you have one.

Pushing to `main` also deploys: `.github/workflows/deploy.yml` runs the build,
applies the idempotent D1 schema, then deploys. It needs two repository secrets —
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## Admin accounts

The admin area is at `/admin`. Sign in with a username and password.

- Passwords must be at least 10 characters, hashed with PBKDF2-SHA256 (120k iterations).
- Sessions are HttpOnly, Secure cookies valid for 14 days.
- Repeated failed logins lock that username/IP for 15 minutes.
- The **owner** account can add more editors under Settings → Access & security.
- `node scripts/set-admin.mjs <username> <password> [--remote] [--owner]` creates or
  resets an account directly against the database.

## What the admin edits

| Section | What it controls |
| --- | --- |
| Dashboard | Counts and the latest RSVPs |
| Couple & event details | Names, tagline, message, date, time, venue, map, contact, RSVP rules, fonts, publish toggle |
| Sections on the page | Show/hide and reorder each section |
| Page titles & buttons | Button labels and headings for the sub-pages |
| Details / Venue page items | Custom label-value rows |
| FAQ | Question and answer pairs |
| Gallery | Upload photos and video, captions, ordering, delete |
| RSVP list | Search, filter, export CSV, delete responses |
| Share & QR code | Invitation link with copy, plus a print-ready QR card in the invitation's palette and monogram |
| Events / itinerary | Multi-day celebrations |
| Gift registry | Registry links |
| Access & security | Password change and editor accounts |

## Guest features

Guests can add the wedding to Apple Calendar, Google Calendar or Outlook from the
Details page — the download is a standard `.ics` file with the time converted
from the invitation's own timezone.

## Security notes

- Guests can read only published invitations and their child rows. RSVP rows are
  never readable without an admin session.
- RSVP submission is validated server-side: deadline, open/closed state, name and
  phone lengths, and the per-RSVP guest cap.
- Uploaded media is type- and size-checked (max 24 MB) and written to Workers KV.
- No secrets live in the frontend bundle — there is nothing to configure at build time.
