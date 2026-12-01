# One container for Render's free tier: the built website + learning app, the FastAPI backend and the
# Nodemailer mail service (localhost only). Build context: repository root.

# 1) Website + learning app, talking to the API on the same address ("/").
FROM node:22-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN VITE_API_BASE_URL=/ npm run build

# 2) Mail service dependencies.
FROM node:22-slim AS mail
WORKDIR /mail
COPY mail-service/package.json mail-service/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY mail-service/src src

# 3) Runtime: Python API + a Node binary for the mail service.
FROM python:3.14-slim@sha256:f57c4c23b985d95deea5bc5249e2f9c8a512b4cc9d5d3fd31900cbd2f5f0a604
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp
COPY backend/requirements-prod.lock .
RUN pip install --no-cache-dir --require-hashes -r requirements-prod.lock
COPY --from=web /usr/local/bin/node /usr/local/bin/node
COPY backend/app app
COPY backend/scripts scripts
COPY backend/migrations migrations
COPY backend/packs packs
COPY packs /app/apppacks
COPY --from=web /src/dist /app/web
COPY --from=mail /mail /mail
COPY deploy/render/start.sh /app/start.sh
RUN mkdir -p /app/uploads && chown 10001:10001 /app/uploads
USER 10001:10001
EXPOSE 10000
CMD ["sh", "/app/start.sh"]
