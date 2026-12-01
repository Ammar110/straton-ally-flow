# Shared Drive: setup and deployment

Design and decisions are in [SHARED_DRIVE_PLAN.md](SHARED_DRIVE_PLAN.md).

**Every upload in Flow uses this storage**, not only the Drive pages: chat and DMs, project tasks, the old work module,
profile photos and FlowPay logos. So `DRIVE_ENABLED=true` and a working Telegram connection are required in production:
without them nobody can upload a file anywhere, or open one that is stored here. Text, tasks and everything else keep working.
There is no fallback to Supabase Storage, on purpose.

Files from chat and tasks are not listed in any drive. Who can open one is decided by the channel, DM or project it is in.

## 1. Database

Apply these to a staging copy first, in this order:

1. `supabase/migrations/20261130235900_drive.sql`
2. `supabase/migrations/20261201000001_storage_in_drive.sql`

Then run `supabase/tests/drive_checks.sql` and `supabase/tests/storage_checks.sql` there. Every line must say PASS.
They roll themselves back, but never run them on production.

Then apply both migrations to production, before deploying the new version. The current version keeps working with them.
Both can be run again safely. (The first was briefly named `20261130000001_drive.sql`, a number another migration already used.)

## 2. Telegram account

1. Turn on two-step verification for the account that stores the files.
2. Get the API ID and hash from <https://my.telegram.org> (API development tools), or reuse the ones the old drive uses.
3. In a terminal, in the project folder:

   ```powershell
   npm run drive:login
   ```

   It asks for the API ID and hash, an optional proxy, the phone number, the code and the 2FA password.
   It creates the private channel "Flow Drive storage" and writes every variable to `.env.drive`.
4. Store `DRIVE_ENCRYPTION_KEY` offline (password manager or safe). Files can't be read without it.
5. In Telegram, add a second company account as an admin of the channel.

Do not reuse the old app's session file, and never run one session in two places at once: Telegram can revoke it.
For local development run the login again with a different account.

## 3. Coolify

1. Add the variables from `.env.drive`, plus `SUPABASE_SERVICE_ROLE_KEY`. `.env.example` lists every name.
   Mark the secrets as secret, and make them available at runtime only. Only `VITE_...` names are needed at build time.
2. Deploy from the `Dockerfile`, port 3000, **one instance**.
3. Uploads send 8 MB pieces. If another proxy sits in front, allow request bodies of at least 10 MB and 10-minute requests.
   Cloudflare's free plan limit (100 MB) is fine.
4. The log shows `Drive: connected to Telegram`, or `Drive: off (...)` with what is missing.

Static hosting such as Netlify, and the plain nginx setup, can't run the drive: it needs the Express server.

## 4. Connection test

Run this once on the server, in the container's terminal, before using the drive:

```powershell
npm run drive:check -- --mb 50
```

It uploads, downloads, compares and deletes a random file, and prints the speed. `--mb 2000` tests the largest size, and
`--pause-minutes 60` tests whether Telegram keeps a half-finished upload that long.

## 5. Import the old TelegramDrive

1. Stop uploads on the old drive.
2. Copy `/app/data/telegram_drive.db` from the old container.
3. Optional: create `users.csv` with lines like `oldusername,person@stratonally.com`.
4. Check, read the report, then import:

   ```powershell
   npm run drive:import -- --db telegram_drive.db --users users.csv
   ```

   ```powershell
   npm run drive:import -- --db telegram_drive.db --users users.csv --commit
   ```

5. Open some imported files in Flow, then stop the old app. **Never delete files in the old app after importing.**

Images uploaded through the old app were compressed by Telegram. They are imported as they are; the originals aren't in Telegram.

Delete the copied database afterwards: it contains the old app's login tokens and API hash.

## 6. Move existing files out of Supabase Storage

New uploads need no action. To empty the old buckets, after the new version is live and a chat upload has worked:

1. Lock the old buckets so nothing can be added to them: run `supabase/post_deploy/lock_old_storage.sql` in the SQL editor.
   It also shows how much is stored in each bucket. Open browser tabs with the previous version must be reloaded to upload.
2. Report, then copy. Every copy is read back and compared before Flow is switched over to it:

   ```powershell
   npm run drive:move-storage
   ```

   ```powershell
   npm run drive:move-storage -- --commit --app-url https://your-flow-address
   ```

3. Open some old chat files, task files, photos and an invoice in Flow.
4. Back up Supabase Storage if you want a safety copy, then delete the originals. **This can't be undone.** Each original is
   compared with its copy once more, and kept if anything differs or still uses it:

   ```powershell
   npm run drive:move-storage -- --delete-originals
   ```

Not moved, and left in Supabase: files of deleted chat messages, and files no row points at. Review them in the Supabase
dashboard before deleting them there.

Do not run these from your PC unless it can reach Telegram, and not with the production session while the server is running
elsewhere. The container's terminal in Coolify is the right place.

## 7. First use

1. Open Drive, then Company drive, then settings: add the people who may upload as Editors. Everyone else can view.
2. Create team drives (HR, Finance, ...) and add their members. Admins and managers can do this.

## Operations

- **Roles** take effect on the next request, for running downloads too when they resume.
- **Deleting a chat message, attachment, task or photo** removes its file from Telegram within about an hour. It does not go
  through the trash. Uploads that were never posted are removed after two days.
- **Memory:** the server keeps up to 64 MB of recently viewed images in memory. Nothing is written to its disk.
- **Limits** per file: chat and tasks 25 MB, old work module 10 MB, photos and logos 5 MB (as before). Drive: `DRIVE_MAX_FILE_MB`.
- **Trash** is purged hourly after `DRIVE_TRASH_DAYS`. Purging deletes the Telegram message and can't be undone.
- **Changing `DRIVE_SIGNING_SECRET`** only invalidates open download links. **Never change `DRIVE_ENCRYPTION_KEY`.**
- **Session revoked or leaked:** end it in Telegram (Settings, Devices), keep `DRIVE_ENCRYPTION_KEY`,
  `TELEGRAM_CHANNEL_ID` and `TELEGRAM_CHANNEL_ACCESS_HASH` in `.env`, move `.env.drive` away and run `npm run drive:login` again.
  Use the same account: the channel's access hash belongs to it.
- **Website hosted separately from the Node server:** set `VITE_SOCKET_URL` (website build) and `SOCKET_ALLOWED_ORIGINS`
  (server), the same settings realtime chat uses. The drive follows them. `--app-url` in the mover is then the Node server's address.
- **Health:** admins can open `/api/drive/health` with their login token; it shows the connection state and last error.
- **Backups:** back up the Supabase database as well. Without it nothing in the channel can be named or decrypted.
  Keep a second copy of critical files, because Telegram can limit or ban an account.

## Local development

Telegram may be unreachable from the office network; set `TELEGRAM_PROXY_URL`. Run the API and the website side by side:

```powershell
npm start
```

```powershell
npm run dev
```
