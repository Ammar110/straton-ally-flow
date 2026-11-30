FROM node:22-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci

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

# Copy package files and install only production dependencies
COPY package*.json ./
RUN npm ci --only=production

# Copy built frontend and server.js
COPY --from=build /app/dist ./dist
COPY server.js ./
COPY server ./server

# Expose port
EXPOSE 3000

# Start the Express server
CMD ["node", "server.js"]
