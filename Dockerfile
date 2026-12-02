FROM node:22-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY . .
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ARG VITE_SOCKET_URL
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_PUBLISHABLE_KEY=$VITE_SUPABASE_PUBLISHABLE_KEY
ENV VITE_SOCKET_URL=$VITE_SOCKET_URL
RUN npm run build

# Production stage: run Express server
FROM node:22-alpine AS production

WORKDIR /app

# Install only production dependencies. Install scripts are skipped: the only one
# builds better-sqlite3, which the Telegram library lists but the drive doesn't use.
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts

# Copy built frontend and server.js
COPY --from=build /app/dist ./dist
COPY server.js ./
COPY server ./server
COPY scripts ./scripts

# Every upload uses the shared drive. An admin connects it in Flow: Drive, Storage connection.
# Not the default elsewhere, so a developer's PC never opens production's Telegram session.
ENV DRIVE_ENABLED=true

# Expose port
EXPOSE 3000

# Start the Express server
CMD ["node", "server.js"]
