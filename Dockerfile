# syntax=docker/dockerfile:1

# ----------------------------------------------------------------------------
# Build stage: install dependencies and produce the Fresh production bundle.
# ----------------------------------------------------------------------------
FROM denoland/deno:2.4.3 AS build
WORKDIR /app

# Install dependencies first so this layer is cached when only source changes.
COPY deno.json deno.lock ./
RUN deno install --frozen

# Build the app. `deno task build` (vite) emits a fully self-contained server
# bundle under _fresh/ — no node_modules or source are needed at runtime.
COPY . .
RUN deno task build

# ----------------------------------------------------------------------------
# Runtime stage: serve the built bundle. Small image — just Deno + _fresh/.
# ----------------------------------------------------------------------------
FROM denoland/deno:2.4.3 AS runtime
WORKDIR /app

# Sessions, credentials and schedules live in Deno KV. Self-hosted, KV is a
# SQLite file — point it at a mounted volume so data survives restarts.
ENV DENO_KV_PATH=/data/kv.sqlite3
RUN mkdir -p /data && chown deno:deno /data
VOLUME ["/data"]

COPY --from=build /app/_fresh ./_fresh

EXPOSE 8000
USER deno

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["sh", "-c", "echo 'const response = await fetch(\"http://127.0.0.1:8000/api/health\"); if ((await response.json()).status !== \"ok\" || !response.ok) Deno.exit(1);' | deno run --allow-net=127.0.0.1:8000 -"]

# --unstable-kv:  SQLite-backed Deno KV
# --unstable-cron: the every-minute control loop registered in main.ts
# (the denoland/deno image's ENTRYPOINT is `deno`, so these are its args)
CMD ["serve", "--allow-net=0.0.0.0:8000,auth-api.8slp.net:443,app-api.8slp.net:443,client-api.8slp.net:443", "--allow-read=/app/_fresh,/data", "--allow-write=/data", "--allow-env=DENO_KV_PATH,FREESLEEP_ENCRYPTION_KEY,EIGHTSLEEP_CLIENT_ID,EIGHTSLEEP_CLIENT_SECRET", "--unstable-kv", "--unstable-cron", "--host", "0.0.0.0", "--port", "8000", "_fresh/server.js"]
