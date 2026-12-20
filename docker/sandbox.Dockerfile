FROM node:24-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates python3 python3-venv python3-pip \
    && rm -rf /var/lib/apt/lists/*

RUN corepack enable

COPY docker/static-server.mjs /opt/static-server.mjs

WORKDIR /workspace

CMD ["sleep", "infinity"]
