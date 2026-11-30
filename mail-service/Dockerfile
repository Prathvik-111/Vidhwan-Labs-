FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi && npm cache clean --force
COPY src ./src
USER node
EXPOSE 8025
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8025/healthz || exit 1
CMD ["node", "src/index.js"]
