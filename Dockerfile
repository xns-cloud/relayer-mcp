# Runs the MCP server over stdio:  docker run -i --rm <image>
# tools/list needs no Docker daemon and no network. install_relayer needs the
# host's Docker daemon, which a container does not have, and says so.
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
