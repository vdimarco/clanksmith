FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
WORKDIR /app
COPY lib/sat-trial.mjs lib/
COPY worker/guild/proof.mjs worker/guild/proximity.mjs worker/guild/review-input.mjs worker/guild/
COPY services/guild-worker/review-*.mjs services/guild-worker/
COPY services/guild-review/*.mjs services/guild-review/
USER node
RUN node --test services/guild-worker/review-*.test.mjs services/guild-review/*.test.mjs
CMD ["node", "services/guild-review/start.mjs"]
