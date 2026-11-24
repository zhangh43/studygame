FROM course-project-runner:1
COPY tests/fixtures/fake-project-agent.mjs /runner/agent.mjs
COPY tests/fixtures/isolated-server.mjs /runner/fixture-server.mjs
USER node
WORKDIR /workspace
CMD ["node", "/runner/agent.mjs"]
