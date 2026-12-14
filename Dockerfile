# Runs the MCP server over stdio:
#   docker run -i --rm --add-host=host.docker.internal:host-gateway <image>
# tools/list needs no Docker daemon and no network. install_relayer needs the
# host's Docker daemon, which a container does not have, and says so.
#
# To reach a Relayer that runs on the host, use host.docker.internal. On Linux
# Docker Engine the name resolves only with the --add-host flag above (Docker
# Desktop adds it itself), and the Relayer must listen on an address the host
# gateway reaches: a Relayer installed with bind_address 127.0.0.1 is not reachable.
FROM node:24-alpine

ENV NODE_ENV=production \
    RELAYER_MCP_IN_CONTAINER=1

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src/index.js ./src/index.js
COPY src/lib ./src/lib
COPY src/tools ./src/tools
COPY LICENSE NOTICE manifest.json PRIVACY.md ./

# The node image ships an unprivileged "node" user.
USER node

ENTRYPOINT ["node", "src/index.js"]
