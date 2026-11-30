FROM node:22-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY . .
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

# Expose port
EXPOSE 3000

# Start the Express server
CMD ["node", "server.js"]
