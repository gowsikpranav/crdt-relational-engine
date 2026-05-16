FROM node:25-bookworm-slim

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json tsconfig.json ./
RUN npm ci

COPY src ./src
COPY bridge ./bridge
COPY adapters ./adapters
COPY docs ./docs
COPY scripts ./scripts
COPY Anvil-P-E ./Anvil-P-E

CMD ["sh", "-c", "npm test && python3 Anvil-P-E/bench-p01-crdt/run.py --adapter adapters.myteam:Engine --fk-policy tombstone --randomized-seeds 9999 31415 27182 16180 11235 --rand-peers 5 --rand-ops 150 --out report.json"]
