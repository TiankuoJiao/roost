FROM mcr.microsoft.com/playwright:v1.65.0-noble@sha256:9beb546099e11f52d62e505537914870e01a67e0e6b00ae41da4775324e73dbe
USER root
WORKDIR /app
COPY sandbox/package.json ./package.json
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund \
    && apt-get update && apt-get install -y --no-install-recommends python3 curl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 10001 roost && useradd -u 10001 -g 10001 -M -s /bin/bash roost \
    && mkdir /workspace && chown 10001:10001 /workspace
COPY sandbox/worker.mjs sandbox/client.mjs sandbox/policy.mjs sandbox/network.mjs sandbox/protocol.mjs sandbox/skill-runner.mjs ./
ENV NODE_ENV=production ROOST_WORKSPACE=/workspace HOME=/workspace
USER 10001:10001
WORKDIR /workspace
CMD ["node","/app/worker.mjs"]
