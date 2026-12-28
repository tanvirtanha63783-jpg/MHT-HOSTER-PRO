FROM node:20-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

# Install Python 3, OpenJDK 17, Gradle, and utilities for APK/bot builds
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    python3-venv \
    openjdk-17-jdk-headless \
    curl \
    unzip \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Node dependencies
COPY package.json ./
RUN npm install --omit=dev

# Python dependencies for bot worker
COPY requirements.txt ./
RUN pip3 install --no-cache-dir --break-system-packages -r requirements.txt

# Copy all flat-root application files
COPY . .

# Generate Prisma Client
RUN npx prisma generate --schema=prisma.schema

# Prepare non-root storage directories
RUN useradd -m -u 1001 mhtuser \
    && mkdir -p /data/mht-hoster-pro/sites /data/mht-hoster-pro/bots /data/mht-hoster-pro/apks /data/mht-hoster-pro/backups /data/mht-hoster-pro/uploads \
    && chown -R mhtuser:mhtuser /app /data/mht-hoster-pro

USER mhtuser

EXPOSE 3000 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT:-3000}/api/health || exit 1

CMD ["sh", "-c", "npx prisma db push --schema=prisma.schema && node server.js"]
