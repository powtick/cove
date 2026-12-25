# Keep pg_dump and pg_restore on the same major as the Compose database.
FROM oven/bun:1.4-debian AS bun-runtime
FROM postgres:18

COPY --from=bun-runtime /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock tsconfig.base.json ./
# The lockfile is for the entire workspace. Only manifests are needed for the other apps.
COPY desktop/package.json ./desktop/
COPY tools/mock-hub/package.json ./tools/mock-hub/
COPY abp/examples/package.json ./abp/examples/
COPY abp/tools/dev/package.json ./abp/tools/dev/
COPY abp/packages ./abp/packages
COPY abp/adapters ./abp/adapters
COPY backend ./backend
COPY deploy ./deploy
COPY .claude/skills/cove-plugin-creator ./.claude/skills/cove-plugin-creator
RUN bun install --production --frozen-lockfile --filter @cove/backend

COPY --chmod=0644 THIRD_PARTY_NOTICES.md /app/THIRD_PARTY_NOTICES.md
ARG COVE_BUILD_VERSION=0.0.0
ARG COVE_RELEASE_SPKI=
RUN bun build --conditions=source --compile backend/src/cli.ts --outfile /usr/local/bin/cove \
    --define "COVE_BUILD_VERSION=\"$COVE_BUILD_VERSION\"" --define "COVE_RELEASE_SPKI=\"$COVE_RELEASE_SPKI\""

ENV COVE_HUB_DIR=/data
ENV COVE_HUB_LISTEN=0.0.0.0:47600
ENV COVE_INSTALL=docker
EXPOSE 47600
ENTRYPOINT []
CMD ["cove", "hub", "run"]
