ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
COPY services/project-gateway /services/project-gateway
COPY services/project-runner/protocol.mjs /services/project-runner/protocol.mjs
COPY services/project-runner/ports.mjs /services/project-runner/ports.mjs
USER node
WORKDIR /services/project-gateway
EXPOSE 8080
CMD ["node", "server.mjs"]
