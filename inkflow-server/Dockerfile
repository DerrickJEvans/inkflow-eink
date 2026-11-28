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

# Pin release tag to bust Docker layer cache and guarantee fresh build
ARG REPO_URL="https://github.com/DerrickJEvans/inkflow-eink.git"
ARG REPO_VERSION="v1.0.7"

RUN git clone --depth 1 --branch ${REPO_VERSION} ${REPO_URL} /app \
    && npm install --omit=dev --no-audit --no-fund

COPY run.sh /run.sh
RUN chmod +x /run.sh

EXPOSE 5000

ENV PORT=5000
ENV HOST=0.0.0.0

CMD [ "/run.sh" ]
