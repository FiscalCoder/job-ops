# What one self-heal needs: Claude's CLI, the dependencies at their locked versions, and a browser
# for the simulated sites. Built from apply-assistant/ (heal.sh); holds no login and no data.
FROM node:24.14.0-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code@2.1.332
ENV PLAYWRIGHT_BROWSERS_PATH=/browsers DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
WORKDIR /app
RUN npm init -y >/dev/null && npm install --no-audit --no-fund playwright@1.59.1 jsdom@26.1.0 && npx playwright install --with-deps --no-shell chromium
COPY package.json package-lock.json apply-assistant/
COPY extension/package.json extension/package-lock.json apply-assistant/extension/
RUN cd apply-assistant && npm ci --no-audit --no-fund && cd extension && npm ci --no-audit --no-fund --ignore-scripts
RUN chown -R node:node /app
USER node
