# Welcome to your Lovable project

## Realtime chat

### Online, status and focus mode

The Node server knows who is connected (`server/chat-presence.js`) and tells everyone who is signed in: online, away after ten minutes without input, offline. It is kept in memory, so run one instance. Statuses, "appear away", paused notifications and focus mode are rows of `public.user_statuses` and reach other people through Supabase Realtime. While notifications are paused nothing rings, pops up or is pushed, except attendance and overtime; everything is still in the notification list. A Jam in a direct conversation rings with a popup anywhere in Flow (`src/features/chat/components/IncomingJam.tsx`); in a channel it is a short notice. Apply `supabase/migrations/20261202235900_jam_status_public_channels.sql` before deploying. Internal names still say `huddle` where an older version of Flow may be talking to the new one.

### Jams

Conversation members can start or join an eight-person LiveKit Jam from the chat header. Jams offer microphone, optional camera, screen sharing, and a chat panel that writes to the existing conversation. The Node server checks Supabase membership before issuing a room-scoped access token; LiveKit Cloud carries media, so audio and video do not pass through the Node host. The header checks active room count every 15 seconds while a conversation is open. The meeting UI loads only when someone opens a Jam.

Screen shares take the main stage with a fit/fill switch and fullscreen button; participant videos stay in a selectable strip. When the first participant connects, the Node server verifies their LiveKit presence and sends one invitation to every other conversation member through the existing notifications system. The notification opens that specific live room. Apply `supabase/migrations/20261130000005_chat_huddle_notifications.sql` before deploying this update, and set `SUPABASE_SERVICE_ROLE_KEY` on the Node host so it can issue invitations. Users with browser push enabled also receive a push invitation.

Add these **server runtime** variables to local `.env.local` and the production Node/Docker host:

```text
LIVEKIT_URL=wss://stratonally-flow-srmg4k6l.livekit.cloud
LIVEKIT_API_KEY=<your LiveKit API key>
LIVEKIT_API_SECRET=<your LiveKit API secret>
```

Keep the key and secret out of frontend build variables and source control. The existing `VITE_SOCKET_URL` and `SOCKET_ALLOWED_ORIGINS` settings also apply to the Jam API when the frontend and Node server use different origins. Jams return a clear unavailable response if the server credentials are missing. Recording is not enabled yet; it needs an approved storage destination and LiveKit Egress configuration before a recording control can save a usable file. Watch the LiveKit Cloud usage dashboard when using the free tier.

Channel headers include Messages, Files & links, and member-managed resource tabs. Members can add a canvas, saved link, folder, list, or workflow, rearrange or hide tabs, and start with a project, bug intake, or meeting template. Canvases use the same safe Markdown renderer as messages. Lists track status, priority, assignee, and due date. Workflows can be run manually or when a message contains a keyword; they can post a channel message or add a list item. Resources and foldered files follow channel read and membership permissions. Apply `supabase/migrations/20261130000002_chat_channel_tabs.sql` before deploying the frontend change.

The existing Node server hosts Socket.IO alongside the API. Messages and chat permissions remain in Supabase; Socket.IO carries typing, voice recording, video recording, and immediate saved-message notifications. The chat sidebar watches joined channels, so it shows activity beside the conversation name even while another channel is open. Activity clears when a person stops or a connection closes.

New active Flow members send a system join notice to each existing active member in a one-to-one DM. `supabase/migrations/20261130000003_flow_join_direct_messages.sql` also performs a one-time backfill between all current active members; it reuses existing DMs and uses a unique index so rerunning it cannot duplicate notices. Apply the following `20261130000004_flow_join_unread.sql` migration as well so new notices show as unread. Deploy the chat UI before applying these migrations so the notices render as join cards. The backfill creates up to `n × (n - 1) / 2` DMs and `n × (n - 1)` notices for `n` active members.

Direct messages show eight recent conversations until Load more is selected. Deactivated teammates keep their names in chat history; admins see their conversations with a deactivation marker, while other members can find old conversations by name in chat search. Those conversations are read-only. Apply `supabase/migrations/20261201000002_inactive_chat_profiles.sql` before deploying this chat UI so inactive names resolve and the database rejects new messages, attachments, reactions, and scheduled sends.

Messages show rich previews for public web links. The frontend requests metadata from the Node host at `/api/chat/link-preview`, using `VITE_SOCKET_URL` when the frontend is hosted separately. Deploy the updated Node server as well as the frontend for previews to appear. The route requires a signed-in user and uses `SOCKET_ALLOWED_ORIGINS` for cross-origin frontend requests. Mentions highlight while composing and in sent messages; unique full names typed after `@` are resolved when sent.

Attachments, voice clips and video clips are stored in the shared drive's Telegram storage (see `docs/SHARED_DRIVE_SETUP.md`) and uploaded in chunks with progress. They need the Node server; nothing is uploaded to Supabase Storage. A live camera view appears while recording, and a playable preview appears before sending. Apply `supabase/migrations/20261130000001_chat_orphan_upload_cleanup.sql` along with the other migrations so failed sends can remove staged files.

One-to-one chats show ticks on your own messages: sent, delivered once the other person's open Flow app has received it, and seen once it was on screen in a focused window. Group chats and channels show an eye with a view count; hover, tap or press Enter on it to see who saw the message and when. Reading a conversation does not count as seeing its thread replies, and marking a chat unread does not undo a receipt. Messages read before the migration have no receipt. Apply `supabase/migrations/20261203000001_chat_receipts.sql` before deploying this chat UI; until then receipts stay hidden and chat works as before.

Every chat in the list has a three-dot menu to star, mute or remove it. Remove from list is for direct messages and only changes that person's own list: no message is deleted, nobody leaves, and the chat stays in search and New message. It comes back when a new message arrives, or when the person opens it again. Apply `supabase/migrations/20261203000002_chat_remove_from_list.sql` before deploying this chat UI; until then Remove shows an error and star and mute keep working.

Channel messages now notify every unmuted member, not only @mentions: the message trigger inserts a `work_notifications` row for each member and the notification bell refreshes over Supabase Realtime. Channel messages can also carry labels (`Important`, `Decision`, `Action needed`, and so on), stored in `messages.metadata.labels` and set through `set_message_labels`. Apply `supabase/migrations/20261205120000_chat_notifications_labels.sql` before deploying this chat UI; without it, channel notifications stay mention-only and labelling a message shows an error.

Half-written messages are kept per person and conversation in the browser's local storage, so leaving a chat and coming back restores the text; the chat list marks those rows with a pencil. Nothing about drafts is sent to the server.

For local development, start the Node server with `node --env-file=.env.local server.js` on port 3000 and Vite with `npm run dev` on port 8080. Vite proxies `/api` and `/socket.io` to the Node server. The Node process needs `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (or `VITE_SUPABASE_ANON_KEY` / `SUPABASE_ANON_KEY`), and the existing server variables such as `STRIPE_SECRET_KEY`. Vite loads the Supabase variables from `.env.local`.

On the existing Node/Docker host, serve the frontend and Socket.IO from the same origin when possible. If Netlify serves the frontend, set `VITE_SOCKET_URL=https://your-node-host.example` in its build environment and `SOCKET_ALLOWED_ORIGINS=https://your-netlify-site.example` in the Node runtime environment. Use comma-separated origins for multiple frontend domains. The reverse proxy must forward WebSocket upgrades on `/socket.io`. Both frontend and socket host should use HTTPS in production.

For a Docker build, pass the public frontend values as build arguments and set the Node runtime values separately:

```sh
docker build \
  --build-arg VITE_SUPABASE_URL="$VITE_SUPABASE_URL" \
  --build-arg VITE_SUPABASE_PUBLISHABLE_KEY="$VITE_SUPABASE_PUBLISHABLE_KEY" \
  --build-arg VITE_SOCKET_URL="$VITE_SOCKET_URL" \
  -t straton-ally-flow .
docker run -p 3000:3000 --env-file ./server.env straton-ally-flow
```

`VITE_SOCKET_URL` can be omitted when this same container serves the frontend. `server.env` must provide the Supabase URL, publishable key, Stripe key, and any other existing server settings; keep it outside the image and source control. The current Socket.IO server uses in-memory rooms, so run one Node instance until a shared adapter is configured. If the socket host is unavailable, stored messages continue through Supabase Realtime; typing indicators disappear until it reconnects.

## Project info

**URL**: https://lovable.dev/projects/REPLACE_WITH_PROJECT_ID

## How can I edit this code?

There are several ways of editing your application.

**Use Lovable**

Simply visit the [Lovable Project](https://lovable.dev/projects/REPLACE_WITH_PROJECT_ID) and start prompting.

Changes made via Lovable will be committed automatically to this repo.

**Use your preferred IDE**

If you want to work locally using your own IDE, you can clone this repo and push changes. Pushed changes will also be reflected in Lovable.

The only requirement is having Node.js & npm installed - [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating)

Follow these steps:

```sh
# Step 1: Clone the repository using the project's Git URL.
git clone <YOUR_GIT_URL>

# Step 2: Navigate to the project directory.
cd <YOUR_PROJECT_NAME>

# Step 3: Install the necessary dependencies.
npm i

# Step 4: Start the development server with auto-reloading and an instant preview.
npm run dev
```

**Edit a file directly in GitHub**

- Navigate to the desired file(s).
- Click the "Edit" button (pencil icon) at the top right of the file view.
- Make your changes and commit the changes.

**Use GitHub Codespaces**

- Navigate to the main page of your repository.
- Click on the "Code" button (green button) near the top right.
- Select the "Codespaces" tab.
- Click on "New codespace" to launch a new Codespace environment.
- Edit files directly within the Codespace and commit and push your changes once you're done.

## What technologies are used for this project?

This project is built with:

- Vite
- TypeScript
- React
- shadcn-ui
- Tailwind CSS

## How can I deploy this project?

Simply open [Lovable](https://lovable.dev/projects/REPLACE_WITH_PROJECT_ID) and click on Share -> Publish.

## Can I connect a custom domain to my Lovable project?

Yes, you can!

To connect a domain, navigate to Project > Settings > Domains and click Connect Domain.

Read more here: [Setting up a custom domain](https://docs.lovable.dev/features/custom-domain#custom-domain)
