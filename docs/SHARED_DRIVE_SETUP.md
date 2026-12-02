# Shared Drive: setup and deployment

Design and decisions are in [SHARED_DRIVE_PLAN.md](SHARED_DRIVE_PLAN.md).

**Every upload in Flow uses this storage**, not only the Drive pages: chat and DMs, project tasks, the old work module,
profile photos and FlowPay logos. So a working Telegram connection is required in production:
without it nobody can upload a file anywhere, or open one that is stored here. Text, tasks and everything else keep working.
There is no fallback to Supabase Storage, on purpose.

Files from chat and tasks are not listed in any drive. Who can open one is decided by the channel, DM or project it is in.

## 1. Database

Apply these to a staging copy first, in this order:

1. `supabase/migrations/20261130235900_drive.sql`
2. `supabase/migrations/20261201000001_storage_in_drive.sql`
3. `supabase/migrations/20261201235900_drive_settings.sql`
4. `supabase/migrations/20261201235910_department_drives.sql`
5. `supabase/migrations/20261202000001_remove_chat_upload_limit.sql`

Then run `drive_checks.sql`, `storage_checks.sql`, `drive_settings_checks.sql` and `department_drives_checks.sql` from `supabase/tests` there. Every line must say PASS.
They roll themselves back, but never run them on production.

Then apply all five to production, before deploying the new version. The current version keeps working with them.
Apply each one once, in order. The first two refuse to run on top of the later ones, which replace parts of them. (The first was briefly named `20261130000001_drive.sql`, a number another migration already used.)

## 2. Connect Telegram

1. Turn on two-step verification for the account that stores the files.
2. Deploy the new version (section 3). No Telegram variables are needed.
3. In Flow, as an admin, open **Drive, Storage connection**. Enter the phone number, API ID and API hash
   (from <https://my.telegram.org>, or the ones the old drive uses) and, where Telegram is blocked, a SOCKS5 or MTProto proxy.
4. Press **Send code**, enter the code, then the two-step password.
5. In Telegram, add a second company account as an admin of the new channel "Flow Drive storage".

**Accounts that can't create channels.** When Telegram limits an account (`USER_RESTRICTED`, after spam reports) or it is in too
many channels, Flow keeps the files in the account's Saved Messages instead, as the old drive did. Everything works the same,
but a second account can't look after the files, so never delete the `.bin` files there. Send `/start` to @SpamBot in Telegram to
see the limit. The choice is made at the first sign-in and then stays.

After signing in, Flow stores, reads and deletes a small test file and shows a problem if that fails.

Flow makes the private channel and the file key itself and reconnects after every restart and redeploy.

Use a new sign-in, as above, rather than the old app's session file, and never run one session in two places: Telegram can
revoke it. The Docker image turns the drive on; on your PC it stays off unless `.env` says `DRIVE_ENABLED=true`. Never do that
with production's Supabase key.

**Where it is kept.** In `private.drive_settings`, readable only by the server. The API hash, session and proxy are encrypted
with a key made from `SUPABASE_SERVICE_ROLE_KEY`. Use a secret key (`sb_secret_...`) there that only this server has, **before**
connecting: replacing it later means signing in again (files stay readable). The file key is not encrypted with it, for that
reason. A database backup therefore holds everything needed to read the files, except access to the Telegram account.

Once files exist, only the same Telegram account can be used. The account can be changed while nothing is stored.

**With environment variables instead.** `npm run drive:login` makes them and writes `.env.drive`. When `TELEGRAM_SESSION` is
set, the form is off and all of them are required. Keep `DRIVE_ENCRYPTION_KEY` offline: there it is the only copy. To switch
to the form later, remove `TELEGRAM_SESSION` but leave `DRIVE_ENCRYPTION_KEY`, `TELEGRAM_CHANNEL_ID` and
`TELEGRAM_CHANNEL_ACCESS_HASH` until you have signed in with the same account.

## 3. Coolify

1. Needed: `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (build and runtime) and `SUPABASE_SERVICE_ROLE_KEY`
   (secret, runtime only). `.env.example` lists the optional ones.
2. Deploy from the `Dockerfile`, port 3000, **one instance**.
3. Uploads send 8 MB pieces. If another proxy sits in front, allow request bodies of at least 10 MB and 10-minute requests.
   Cloudflare's free plan limit (100 MB) is fine.
4. The log shows `Drive: connected to Telegram`, `Drive: waiting (Not connected to Telegram yet)` until an admin connects it,
   or `Drive: off (...)` with what is missing.

Static hosting such as Netlify, and the plain nginx setup, can't run the drive: it needs the Express server.

## 4. Connection test

Run this once on the server, in the container's terminal, before using the drive:

```powershell
npm run drive:check -- --mb 50
```

It uploads, downloads, compares and deletes a random file, and prints the speed. `--mb 2000` tests the largest size, and
`--pause-minutes 60` tests whether Telegram keeps a half-finished upload that long.

## 5. Import the old TelegramDrive

**In Flow, the usual way:**

1. Connect the Telegram account the old drive used.
2. As an admin, open **Drive, Storage connection, Files from the previous drive**.
3. Optional but recommended: choose `telegram_drive.db` from the old server (`/app/data`). With it, folders, notes, uploader names
   and photos are kept. Flow reads it once in a temporary file and deletes it. It never reads the old app's tokens or API hash.
4. Press **Find old files**. Flow looks through Saved Messages for documents, videos, audio and photos, and shows what it found.
   Nothing is changed yet.
5. Choose the drive and press **Import**. Everything goes into its folder "Old drive". Nothing is imported twice, and adding the
   database later puts files that are still in "Old drive" into their real folders.

Without the database, files are recognized by the temporary names the old app gave them. Compressed photos have no such name,
only a caption that looks like a file name: look at the list before importing them, because private photos can look the same.

Files stay where they are in Telegram. Emptying Flow's trash deletes the Telegram message, so the old drive loses the file too.

**On the command line**, with a map from old usernames to employees:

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
2. Every department automatically has its own drive space (created and renamed with the department; a department cannot be deleted while its drive has files, folders, notes, trash, or assigned employees). Active people assigned to a department get Editor access by default, and explicit member roles or general access still apply.
3. Admins can add a password to any department drive in **Drive settings → Security** (protecting either opening/viewing or editing only; unlocked for 8 hours per user, and admins are never prompted).
4. Create additional team drives (HR, Finance, ...) if needed and add their members. Admins and managers can do this.

## Operations

- **Roles** take effect on the next request, for running downloads too when they resume.
- **Deleting a chat message, attachment, task or photo** removes its file from Telegram within about an hour. It does not go
  through the trash. Uploads that were never posted are removed after two days.
- **Memory:** the server keeps up to 64 MB of recently viewed images in memory. Nothing is written to its disk.
- **Limits** per file: Drive and chat use Telegram's `DRIVE_MAX_FILE_MB` (up to 2,000 MB, or 4,000 MB with Telegram Premium), tasks 25 MB, old work module 10 MB, photos and logos 5 MB.
- **Trash** is purged hourly after `DRIVE_TRASH_DAYS`. Purging deletes the Telegram message and can't be undone.
- **Proxy stopped working:** Drive, Storage connection, Change proxy. No new sign-in is needed.
- **Changing `DRIVE_SIGNING_SECRET`** only invalidates open download links. **Never change `DRIVE_ENCRYPTION_KEY`.**
- **Session revoked or leaked:** end it in Telegram (Settings, Devices), then Drive, Storage connection, Sign in again, with
  the same account. With environment variables: keep `DRIVE_ENCRYPTION_KEY`, `TELEGRAM_CHANNEL_ID` and
  `TELEGRAM_CHANNEL_ACCESS_HASH` in `.env`, move `.env.drive` away and run `npm run drive:login` again.
- **Website hosted separately from the Node server:** set `VITE_SOCKET_URL` (website build) and `SOCKET_ALLOWED_ORIGINS`
  (server), the same settings realtime chat uses. The drive follows them. `--app-url` in the mover is then the Node server's address.
- **Health:** admins can open `/api/drive/health` with their login token; it shows the connection state and last error.
- **Backups:** back up the Supabase database as well. Without it nothing in the channel can be named or decrypted.
  Keep a second copy of critical files, because Telegram can limit or ban an account.

## Local development

Telegram may be unreachable from the office network; use a proxy. Set `DRIVE_ENABLED=true` with a test
Supabase project and a different Telegram account. Run the API and the website side by side:

```powershell
npm start
```

```powershell
npm run dev
```
