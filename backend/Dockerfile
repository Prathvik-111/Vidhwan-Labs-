FROM python:3.14-slim@sha256:f57c4c23b985d95deea5bc5249e2f9c8a512b4cc9d5d3fd31900cbd2f5f0a604
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp
COPY requirements-prod.lock .
RUN pip install --no-cache-dir --require-hashes -r requirements-prod.lock
COPY app app
COPY scripts scripts
COPY migrations migrations
COPY packs packs
# Local object storage (OBJECT_STORAGE_BACKEND=local): writable by the runtime user; mount a volume here.
RUN mkdir -p /app/uploads && chown 10001:10001 /app/uploads
EXPOSE 8000
USER 10001:10001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
