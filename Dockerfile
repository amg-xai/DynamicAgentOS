# AgentOS on a server: one long-running container (API, scheduler, Telegram bot, cart browser).
# It only starts in server mode, behind a sign-in. See docs/deploy-server.md.

# ---- 1. Build the web app (site + Mission Control) ----
FROM node:22-bookworm-slim AS web
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
COPY frontend/control/package.json frontend/control/package-lock.json ./control/
RUN npm ci && npm --prefix control ci
COPY frontend/ ./
RUN npm run build:all

# ---- 2. The server ----
FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright \
    AGENTOS_DATABASE=/data/agentos.sqlite3 \
    AGENTOS_WORKSPACE_CONFIG=/data/workspace.json
WORKDIR /app

COPY backend/pyproject.toml backend/pyproject.toml
COPY backend/src backend/src
# Cart bot: Playwright with its own Chromium (no Chrome/Edge on a server).
RUN pip install --no-cache-dir "./backend[browser]" \
    && python -m playwright install --with-deps chromium \
    && useradd --create-home --uid 10001 agentos \
    && mkdir -p /data && chown agentos /data

COPY packages packages
COPY samples samples
COPY --from=web /src/frontend/dist frontend/dist
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Starts as root only to take ownership of the data disk, then runs as "agentos".
# Everything that must survive a redeploy (missions, approvals, sign-in, Telegram link,
# store sign-ins) lives on this volume.
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/health' % __import__('os').environ.get('PORT', '8000'))"
# --host 0.0.0.0 refuses to start unless AGENTOS_PUBLIC_ORIGIN and AGENTOS_ADMIN_PASSWORD are set.
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["sh", "-c", "python -m agentos serve --host 0.0.0.0 --port ${PORT:-8000}"]
