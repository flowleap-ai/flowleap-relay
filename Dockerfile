# The relay has no package to install and no build: Node runs the TypeScript files as they are.
FROM node:24-slim
WORKDIR /relay
COPY package.json ./
COPY src ./src
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production RELAY_DATA=/data RELAY_HOST=0.0.0.0 RELAY_PORT=8787
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.RELAY_PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/main.ts"]
