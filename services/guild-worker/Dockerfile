FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
RUN npm install --global --ignore-scripts --no-audit --no-fund @openai/codex@0.177.4 \
    && codex --version && npm cache clean --force
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY lib/sat-trial.mjs lib/
COPY scripts/guild-worker.test.mjs scripts/guild-attempt.mjs scripts/guild-draft.mjs scripts/guild-runner.mjs scripts/guild-status.mjs scripts/guild-transport.mjs scripts/
COPY services/guild-worker/*.mjs services/guild-worker/
RUN node --test scripts/guild-worker.test.mjs services/guild-worker/*.test.mjs
ENV HOME=/home/node
CMD ["sh", "-ec", "install -d -o node -g node -m 700 /data/guild && exec setpriv --reuid=node --regid=node --clear-groups --no-new-privs node services/guild-worker/start.mjs"]
