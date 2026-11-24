ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS dependencies
WORKDIR /build
COPY services/project-runner/package.json services/project-runner/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev

FROM ${NODE_IMAGE}
COPY --from=dependencies /build/node_modules /node_modules
COPY services/project-runner /runner
RUN mkdir -p /app /workspace /data /source-data /incoming /state /home/node/.codex
WORKDIR /runner
EXPOSE 8080
CMD ["node", "server.mjs"]
