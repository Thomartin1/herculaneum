# One process, one data folder (/data). Run exactly one container per data folder: the database is SQLite.
# Node 26 LTS, pinned by digest so the image cannot move under a deploy; move the digest on purpose (docs/DEPLOY.md, Upgrades).
# The build stage compiles the React pages and the script runner (npm run build: dist/app.js and dist/runner.js for browsers, dist/ssr.mjs for the server); the running image keeps only what it serves.
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app ./app
COPY runner ./runner
COPY src/shared.js ./src/shared.js
COPY scripts/build.js ./scripts/build.js
RUN node scripts/build.js

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4180 HERC_DATA=/data NODE_NO_WARNINGS=1
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src ./src
COPY bin ./bin
COPY cli ./cli
COPY templates ./templates
COPY legal ./legal
COPY web ./web
COPY --from=build /app/dist ./dist
# Readable by the unprivileged user whatever the file modes were on the machine that built the image.
RUN chmod -R a+rX /app && mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4180
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/server.js"]
