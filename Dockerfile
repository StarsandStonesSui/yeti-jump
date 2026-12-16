# syntax=docker/dockerfile:1
#
# Cosmic Jump, as one server (Phase 3H, decision A).
#
# The image holds the whole game: the verifier, and the built client it serves
# from the same address. There is nothing else to deploy and no second origin,
# so no CORS, no separate static host and no two things to keep in step.
#
# It is built by Fly's remote builder, so the owner does not need Docker on
# their PC. `docs/PLAYTEST.md` is the instruction sheet.

# ---------------------------------------------------------------- build stage
FROM node:22-bookworm-slim AS build

# pnpm comes from corepack, pinned by the "packageManager" field in
# package.json, so the image builds with the version the repository was
# developed against.
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable

# better-sqlite3 is a native module. It ships prebuilt binaries for this
# platform and usually does not compile, but when it does these are what it
# needs - and a build that fails for a missing compiler two minutes in is a
# bad way to find that out.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# The manifests first, on their own layer: a change to the source does not
# re-resolve the dependency tree, which is most of the build time.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/bands/package.json ./packages/bands/
COPY packages/client/package.json ./packages/client/
COPY packages/core/package.json ./packages/core/
COPY packages/shared/package.json ./packages/shared/
COPY packages/verifier/package.json ./packages/verifier/
COPY tools/assets/package.json ./tools/assets/
COPY tools/badges/package.json ./tools/badges/
# `tools/music` publishes the soundtrack's loops under their bands' slugs
# (prompt M1). It never runs in the image - the published files are in the
# repository - but it is a workspace package, and `--frozen-lockfile` wants
# every workspace manifest present or it refuses to install at all.
COPY tools/music/package.json ./tools/music/
COPY tools/solver/package.json ./tools/solver/

# The whole workspace, development dependencies included: Vite builds the
# client and tsx runs the server, and both are development dependencies.
# NODE_ENV is deliberately not set here - it is what makes pnpm skip them.
RUN pnpm install --frozen-lockfile

COPY . .

# Which version this is. The build context has no .git in it (.dockerignore),
# so `git rev-parse` cannot answer, and the publish command stamps the commit
# in instead:
#
#   fly deploy --build-arg COSMIC_JUMP_BUILD=$(git rev-parse --short HEAD)
#
# It ends up in every tape this build records, so a crash report or a score
# mismatch names the version it came from.
ARG COSMIC_JUMP_BUILD=docker
ENV COSMIC_JUMP_BUILD=$COSMIC_JUMP_BUILD

# The client, and the disclosure check over it. `build` is `vite build &&
# check-bundle`, so an image whose bundle leaked the band table, a band name,
# the band count or the summit does not get built at all (ground rule 4).
RUN pnpm build:client

# The admin replay viewer (amendment 8.6.5), built to `dist-admin` - outside
# the directory the server serves - and handed out by the admin route behind
# the admin code. A player has no path to any of it, and `check:bundle` above
# still checks the player's bundle with nothing new in it.
RUN pnpm build:admin

# -------------------------------------------------------------- runtime stage
FROM node:22-bookworm-slim AS runtime

# No compiler and no apt lists in the image that faces the internet. The
# native module was built in the stage above, against this same base.
WORKDIR /app
COPY --from=build /app /app

ENV NODE_ENV=production
# Production is the switch that turns the development fallbacks off: a missing
# secret stops the process rather than printing a warning (see
# packages/verifier/src/config.ts).
ENV COSMIC_JUMP_ENV=production
# The built client, served from this same origin.
ENV COSMIC_JUMP_CLIENT_DIR=/app/packages/client/dist
# The admin replay viewer, read from disk by the admin route. **Not** under
# CLIENT_DIR: nothing here is served without the admin code (amendment 8.6.5).
ENV COSMIC_JUMP_ADMIN_BUNDLE=/app/packages/client/dist-admin/replay.js
# On the mounted volume, so the leaderboard survives a restart and a redeploy
# (decision C). fly.toml mounts it at /data.
#
# The NAME is renamed; the VALUE is a deployment identifier the owner will
# change as part of a planned migration. NOT to be edited as part of a rename:
# a new path does not rename the file, it opens a new, empty database on the
# same volume, and the leaderboard, runs and invites are still in the old one.
ENV COSMIC_JUMP_DB=/data/sui-jump.db
ENV COSMIC_JUMP_HOST=0.0.0.0
ENV COSMIC_JUMP_PORT=8080

EXPOSE 8080

# The host has its own health check (fly.toml). This one is for anyone running
# the image directly, and it uses Node rather than curl so the image needs
# nothing added to it.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.COSMIC_JUMP_PORT || 8080) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--import", "tsx", "packages/verifier/src/index.ts"]
