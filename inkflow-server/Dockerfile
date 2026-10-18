ARG BUILD_FROM=node:20-bookworm-slim
FROM ${BUILD_FROM}

# Install essential dependencies, git, and emoji fonts for Sharp E-ink rendering
RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-noto-color-emoji \
    fontconfig \
    git \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Clone latest inkflow-eink release/code from GitHub repository
ARG REPO_URL="https://github.com/DerrickJEvans/inkflow-eink.git"
ARG REPO_BRANCH="main"

RUN git clone --depth 1 --branch ${REPO_BRANCH} ${REPO_URL} /app \
    && npm install --omit=dev --no-audit --no-fund

COPY run.sh /run.sh
RUN chmod +x /run.sh

EXPOSE 5000

ENV PORT=5000
ENV HOST=0.0.0.0

CMD [ "/run.sh" ]
