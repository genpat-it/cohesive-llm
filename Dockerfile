FROM eclipse-temurin:21-jre-jammy AS java
FROM docker:24-cli AS docker

FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep procps python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=java /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk PATH=/app/scripts:/opt/java/openjdk/bin:$PATH NXF_OFFLINE=true
WORKDIR /app

FROM base AS tools
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv python3-dev gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*
COPY scripts scripts
COPY environments environments
RUN python3 scripts/install-tools.py \
    && python3 scripts/install-parser.py \
    && python3 scripts/install_nextflow_graph.py \
    && rm -rf .tools/pip-cache .tools/tree-sitter-nextflow /root/.cache

FROM base AS runtime
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci --ignore-scripts --no-audit --no-fund --workspace backend --include-workspace-root
COPY --from=tools /app/.tools .tools
COPY scripts scripts
COPY environments environments
COPY backend/src backend/src
COPY backend/studio backend/studio
COPY shared shared

FROM runtime AS worker
ENV HOME=/tmp NXF_HOME=/state/nextflow PUBLIC_SOURCES_DIR=/references
ENTRYPOINT ["node","--import","tsx","backend/src/worker.ts"]

FROM runtime AS api
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
ENV HOST=0.0.0.0 PORT=8787 COOKIE_SECURE=true IZS_LOCAL_WORKER=0
EXPOSE 8787
CMD ["node","--import","tsx","backend/studio/server.ts"]
