# Multi-stage production Dockerfile for NoesisFlow (@flow/reader)
# Build & run: docker compose up --build

FROM node:22-alpine AS builder
RUN apk add --no-cache libc6-compat
WORKDIR /app
RUN npm install -g turbo@1.11.3
COPY . .
RUN turbo prune --scope=@flow/reader --docker

FROM node:22-alpine AS installer
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY .gitignore .gitignore
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-*.yaml .
RUN corepack enable && corepack prepare pnpm@10.6.4 --activate
RUN pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .
COPY turbo.json turbo.json
COPY tsconfig*.json ./

ENV NEXT_TELEMETRY_DISABLED=1
RUN DOCKER=1 pnpm --filter @flow/reader build

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=7127
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs
USER nextjs

COPY --from=installer /app/apps/reader/next.config.js ./apps/reader/next.config.js
COPY --from=installer /app/apps/reader/package.json ./apps/reader/package.json
COPY --from=installer --chown=nextjs:nodejs /app/apps/reader/.next/standalone ./
COPY --from=installer --chown=nextjs:nodejs /app/apps/reader/.next/static ./apps/reader/.next/static
COPY --from=installer --chown=nextjs:nodejs /app/apps/reader/public ./apps/reader/public

EXPOSE 7127
CMD ["node", "apps/reader/server.js"]
