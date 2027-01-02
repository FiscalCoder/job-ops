# The browser that applies: the extension as it is in this repo, and one round of apply.ts.
# Built from the repo root (deploy-auto-apply.yml); holds no login and no data.
FROM node:24.14.0-bookworm-slim AS extension
WORKDIR /src
COPY apply-assistant/extension/package.json apply-assistant/extension/package-lock.json apply-assistant/extension/
RUN cd apply-assistant/extension && npm ci --no-audit --no-fund --ignore-scripts
COPY career-boards/greenhouse career-boards/greenhouse
COPY apply-assistant/server/src apply-assistant/server/src
COPY apply-assistant/extension apply-assistant/extension
RUN cd apply-assistant/extension && npx wxt build --mode server && node src/phone/build.mjs /src/phone.user.js

FROM node:24.14.0-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/browsers CHROMIUM=/usr/local/bin/chromium EXTENSION_DIR=/app/extension TZ=Asia/Kolkata
WORKDIR /app
# Playwright only brings the browser; the round uses the Puppeteer the extension uses.
RUN npm init -y >/dev/null && npm install --no-audit --no-fund playwright@1.59.1 puppeteer-core@25.12.0 \
  && npx playwright install --with-deps --no-shell chromium \
  && apt-get install -y --no-install-recommends xvfb xauth openssl tzdata x11vnc novnc websockify openbox && rm -rf /var/lib/apt/lists/* \
  && ln -s "$(node -p "require('playwright').chromium.executablePath()")" "$CHROMIUM"
COPY --from=extension /src/apply-assistant/extension/.output/chrome-mv3-server /app/extension
COPY --from=extension /src/phone.user.js /app/phone.user.js
COPY apply-assistant/server/src/links.ts apply-assistant/server/src/
COPY apply-assistant/auto-apply/*.ts apply-assistant/auto-apply/practice*.mjs apply-assistant/auto-apply/
RUN echo '{"type":"module"}' > apply-assistant/package.json && mkdir /state && chown node:node /state
USER node
CMD ["xvfb-run", "-a", "-s", "-screen 0 1366x900x24", "node", "--no-warnings", "apply-assistant/auto-apply/apply.ts"]
