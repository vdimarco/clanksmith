FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY services/x-growth/*.mjs services/x-growth/*.json services/x-growth/
RUN node --test services/x-growth/*.test.mjs
CMD ["sh", "-ec", "install -d -o node -g node -m 700 /data && exec setpriv --reuid=node --regid=node --clear-groups --no-new-privs node services/x-growth/start.mjs"]
