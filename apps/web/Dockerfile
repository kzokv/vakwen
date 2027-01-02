FROM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS build

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY libs/domain/package.json libs/domain/
COPY libs/shared-types/package.json libs/shared-types/
COPY libs/config/package.json libs/config/

RUN npm ci

# Cache-bust: any layer after this ARG is invalidated when the deploy SHA
# changes, ensuring source code is never stale. The npm ci layer above
# remains cached as long as package*.json files are unchanged.
ARG CACHE_BUST

COPY tsconfig.base.json ./
COPY libs/domain/ libs/domain/
COPY libs/shared-types/ libs/shared-types/
COPY libs/config/ libs/config/
COPY apps/web/ apps/web/

ARG NEXT_PUBLIC_API_BASE_URL
ENV NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL}
ARG NEXT_PUBLIC_AUTH_MODE
ENV NEXT_PUBLIC_AUTH_MODE=${NEXT_PUBLIC_AUTH_MODE}
ARG NEXT_PUBLIC_POINTS_PURCHASES=false
ENV NEXT_PUBLIC_POINTS_PURCHASES=${NEXT_PUBLIC_POINTS_PURCHASES}

# Mitigate intermittent @vercel/nft mkdir failures on Docker overlay2:
# - UV_THREADPOOL_SIZE=1 serialises filesystem operations during trace
# - Increased heap avoids GC pressure that amplifies the race
RUN UV_THREADPOOL_SIZE=1 NODE_OPTIONS="--max-old-space-size=4096" \
    npm run build -w @vakwen/config \
 && npm run build -w @vakwen/domain \
 && npm run build -w @vakwen/shared-types \
 && UV_THREADPOOL_SIZE=1 NODE_OPTIONS="--max-old-space-size=4096" \
    npm run build -w @vakwen/web

FROM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4

RUN addgroup -S app && adduser -S app -G app
WORKDIR /app

COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static apps/web/.next/static
COPY --from=build /app/apps/web/public/ apps/web/public/
COPY --from=build /app/libs/domain/dist/ libs/domain/dist/
COPY --from=build /app/libs/shared-types/dist/ libs/shared-types/dist/
COPY --from=build /app/libs/config/dist/ libs/config/dist/

RUN chown -R app:app /app
USER app

ENV NODE_ENV=production
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/ || exit 1

CMD ["node", "apps/web/server.js"]
