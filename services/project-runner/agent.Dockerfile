ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS dependencies
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM ${NODE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*
COPY --from=dependencies /build/node_modules/@openai /node_modules/@openai
COPY --from=dependencies /build/node_modules/zod /node_modules/zod
COPY services/project-runner/agent.mjs /runner/agent.mjs
RUN mkdir -p /workspace /home/node/.codex /app
USER node
WORKDIR /workspace
CMD ["node", "/runner/agent.mjs"]
