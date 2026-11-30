# Shared Drive in Flow: implementation plan

Status: approved and built; see SHARED_DRIVE_SETUP.md for what remains before go-live. Written 2026-11-30.

## 1. Decisions already made

| Topic | Decision |
|---|---|
| Access | One company drive plus team drives, each with Viewer / Editor / Manager members |
| Existing files | Import from the current TelegramDrive; no re-upload |
| Telegram account | Same user account as today. Old files stay in Saved Messages; new files go to a private channel |
| Hosting | Coolify/VPS abroad, existing Docker image with the Express server |
| Other uploads (decided later) | Every upload anywhere in Flow uses this storage; nothing goes to Supabase Storage |

## 2. Approach

Rebuild the drive inside Flow. Do not embed the old app and do not run its Python service.

- **Metadata** (drives, folders, files, members, shares, notes) lives in Supabase, protected by RLS like Chat and Projects.
- **File bytes** go through Flow's Express server, which holds the only Telegram connection.
- **Login** is the existing Flow login. Friend accounts, their passwords and the phone-number login screen go away.
- **Telegram library:** `@mtcute/node`. It is actively released, runs in Node, and supports session strings, SOCKS5 and MTProto proxies, and ranged downloads. GramJS (`telegram`) has had no release since February 2025.
- **Not a bot.** Telegram's Bot Platform Developer Terms, section 5.2(e), name cloud storage sites as a prohibited use. The public Bot API is also limited to 50 MB uploads and 20 MB downloads.

```text
Browser -- metadata (Supabase JS, RLS) -------> Supabase Postgres
   |                                                 ^
   |  file chunks / downloads (user's JWT)           | checks access as the user
   +------------------------> Express /api/drive ----+
                                   |
                                   | MTProto, optional proxy
                                   v
                     Telegram: private channel (new files)
                               Saved Messages  (imported files)
```

## 3. Feature mapping

| TelegramDrive today | In Flow |
|---|---|
| Grid/list browsing, breadcrumbs, folder tree | Same, in the Flow shell. Every folder has its own URL |
| Create folder, recursive folder sizes | Same |
| Upload with progress tray, chunks over 50 MB | Multi-file and drag-and-drop; all files chunked; retry and resume |
| Download through a temp copy on the server | Streamed, with resume and video seeking |
| Preview PDF, text, documents | PDF, text, plus images, audio and video. Word files are download only |
| Move file | Move and rename files and folders within a drive |
| Delete (immediate, permanent) | Trash with restore, then automatic purge |
| Search current folder | Search every drive the user can access |
| Public share links that never expire | Links with expiry and revoke, created by Editors and Managers |
| Friend accounts with an upload flag | Drive roles assigned to Flow employees |
| Rename drive | Same, by the drive's Managers |
| Cloud notes | Notes per drive, using the same roles |
| Uploader name | Linked to the Flow profile |
| Proxy settings in the login form | One environment variable |

## 4. Database

New migration, all tables with RLS:

| Table | Purpose |
|---|---|
| `drives` | Name, `is_company`, `default_role` (none/viewer/editor) for all active employees |
| `drive_members` | Person and role in a drive, overriding `default_role` |
| `drive_folders` | Tree, same-drive parent check, cycle guard, soft delete |
| `drive_files` | Name, size, MIME type, folder, uploader, soft delete |
| `drive_uploads` | In-progress uploads, so retries and restarts are safe |
| `drive_shares` | Hashed token, expiry, revoked, creator |
| `drive_notes` | Title, body, color, author |
| `drive_activity` | Upload, download, share, move, delete, restore, purge |
| `private.drive_file_locations` | Telegram peer, message id, wrapped file key. Never readable from the browser |

Roles: **Viewer** reads and downloads. **Editor** also uploads, creates folders and notes, moves, trashes and shares.
**Manager** also restores, manages members and renames the drive. Flow admins can do everything. Purging is server-only.

Defaults: company drive is Viewer for everyone and Editor where an admin grants it. Admins and managers can create team drives.

Also: a `drive.use` and a `drive.create` permission in `src/lib/permissions.ts`, and checks in `supabase/tests/drive_checks.sql`.

## 5. Server (`server/drive/`, mounted in `server.js` before the static handler)

| Endpoint | Purpose |
|---|---|
| `POST /api/drive/uploads` | Start: checks Editor role, size and folder |
| `PUT /api/drive/uploads/:id/parts/:n` | Receives a chunk and relays it to Telegram |
| `POST /api/drive/uploads/:id/complete` | Sends the document, then records the file. Safe to retry |
| `POST /api/drive/files/:id/ticket` | Checks access and returns a short-lived signed URL |
| `GET /api/drive/content/:ticket` | Streams with HTTP Range support |
| `GET /api/drive/share/:token` | Public download for a valid, unrevoked link |
| `GET /api/drive/health` | Admin only: connected, account, proxy in use |

Rules:

- The server verifies the caller's JWT, then passes the user id to service-role-only database functions. They use the same role function as RLS, so access is decided in one place.
- Session tokens never appear in URLs; only signed tickets that expire.
- Only safe types are shown inline (images except SVG, PDF, audio, video, plain text). Everything else is forced to download with `nosniff`, because uploaded HTML on Flow's domain could otherwise steal a login.
- Respect Telegram's FLOOD_WAIT, limit parallel transfers, rate-limit public share downloads.
- If Telegram is not configured, the drive is disabled and the rest of Flow keeps working.
- **Encryption:** new uploads are encrypted with AES-256-CTR and a random key per file, wrapped by `DRIVE_ENCRYPTION_KEY`. Without this, anyone holding the Telegram account can read HR and Finance files whatever Flow's roles say. Imported files remain unencrypted.

Fixes needed in existing files:

- `server.js`: Stripe is created at startup and crashes without its key. Create it only when used.
- `public/sw.js`: it saves every navigation response as `/index.html`. A file download would overwrite the cached app. Exclude `/api/`.
- `.dockerignore`: exclude `.env.*`, not only `.env`.

## 6. Frontend (`src/features/drive/`)

Same structure as Chat and Projects: `api.ts`, `types.ts`, pages, and a `DriveSidebar`.

- Routes: `/drive`, `/drive/:driveId/:folderId?`, `/drive/:driveId/trash`, `/drive/:driveId/notes`, public `/share/:token`
- Drive item in the rail and command palette
- Upload tray that keeps running while moving between Flow pages
- Dialogs for new folder, rename, move, share, members and preview

## 7. Environment variables

Set these in Coolify. Server values must never start with `VITE_`, because those are compiled into public JavaScript.

### New

| Variable | Required | Where it comes from |
|---|---|---|
| `TELEGRAM_API_ID` | Yes | my.telegram.org, API development tools |
| `TELEGRAM_API_HASH` | Yes | Same page |
| `TELEGRAM_SESSION` | Yes | Printed by `npm run drive:login`. Full access to the account: treat as a password |
| `TELEGRAM_CHANNEL_ID` | Yes | Printed by `npm run drive:login` |
| `TELEGRAM_CHANNEL_ACCESS_HASH` | Yes | Printed by `npm run drive:login` |
| `TELEGRAM_PROXY_URL` | If Telegram is blocked | `socks5://user:pass@host:port` or a `tg://proxy?...` link |
| `DRIVE_SIGNING_SECRET` | Yes | Random 32 bytes; signs download URLs |
| `DRIVE_ENCRYPTION_KEY` | Yes | Random 32 bytes. Losing it makes encrypted files unrecoverable; keep an offline copy |
| `DRIVE_ENABLED` | No, default `false` | Turns the module on |
| `DRIVE_MAX_FILE_MB` | No, default `2000` | 2000 for a normal account, up to 4000 with Premium |
| `DRIVE_TRASH_DAYS` | No, default `30` | Days before trash is purged |

### Existing, also needed

| Variable | Note |
|---|---|
| `VITE_SUPABASE_URL` | Build time and runtime |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Build time and runtime |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional today; required for the drive |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `VITE_STRIPE_PUBLISHABLE_KEY` | Unchanged, for FlowPay |
| `VITE_WEB_PUSH_PUBLIC_KEY` | Unchanged, for push notifications |

The phone number, login code and 2FA password are typed into the login script once. They are never stored in environment variables.

## 8. Telegram setup (done once by the account owner)

1. Turn on two-step verification for the account.
2. Create an app at my.telegram.org and note the API ID and hash, or reuse the current pair.
3. Run `npm run drive:login`, enter the phone, code and 2FA password. It creates the private channel and prints the variables.
4. Add a second company Telegram account as an admin of that channel.
5. Enter the variables in Coolify. Use a different session for local development.

Do not copy the old app's session file. Using one session from two IP addresses at once can make Telegram revoke it.

## 9. Importing the old drive

`npm run drive:import -- --db telegram_drive.db [--commit]`, run on a copy of `/app/data/telegram_drive.db`:

1. Dry run by default: lists folders, files, notes, broken parents, and more than one authorized owner.
2. Checks that each Telegram message exists and its size matches.
3. Imports into the company drive, keeping the original ids so it can be run again safely.
4. Maps friend usernames to employees from a small CSV; unmatched names are kept as text.
5. Passwords and login tokens are not imported. Old share links stop working unless explicitly requested.

Cutover: stop uploads on the old drive, take the final database copy, import, verify, then stop the old app.
**Never delete files from the old app after import:** both systems point at the same Telegram messages.

## 10. Build order

0. **Connection test** on the VPS: log in, upload 2 GB in parts, range-download, proxy on and off. Confirms the two facts not yet proven: upload speed, and how long Telegram keeps unfinished parts.
1. Migration, RLS and SQL checks
2. Server: Telegram client, uploads, downloads, tickets, shares
3. UI: browse, upload, download, preview, folders, trash
4. Members, share links, notes, search
5. Import tool, `.env.example`, deployment guide
6. Staging test, then cutover

Each phase ends with `npm test`, `npm run build`, `npm run lint`, and the SQL checks on a local database. Migrations are not pushed to the live project without approval.

## 11. Risks

- **Telegram is not a backup.** Accounts using unofficial API clients are placed under observation and can be limited or banned. Keep a second copy of critical files.
- **Run one server instance.** The Telegram session should have one active user.
- **Unverified terms.** The bot terms were confirmed through search results. The full API terms page could not be opened from this network; the account owner should read core.telegram.org/api/terms.
- **Local development needs a proxy.** From the development PC, only one of three tested Telegram data center addresses was reachable.
- **Large files:** 2,000 MiB per file on a normal account. Splitting larger files is not included.
- **No virus scanning** is included.
