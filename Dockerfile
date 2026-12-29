FROM node:24-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.base.json ./
COPY src ./src
RUN npm run build

FROM node:24-bookworm AS decoder
ARG B25_VERSION=0.2.9
RUN apt-get update \
  && apt-get install -y --no-install-recommends libpcsclite-dev pkg-config \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /decoder
RUN npm pack "arib-b25-stream-test@${B25_VERSION}" \
  && tar xzf ./*.tgz --strip-components=1 \
  && make

FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends libpcsclite1 \
  && rm -rf /var/lib/apt/lists/*
COPY --from=decoder /decoder/src/b25 /usr/local/bin/arib-b25-stream-test
WORKDIR /app
COPY package.json ./
COPY static ./static
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production \
  HOST=0.0.0.0 \
  PORT=8890 \
  DATA_DIRECTORY=/data
EXPOSE 8890
CMD ["node", "dist/server/main.js"]
