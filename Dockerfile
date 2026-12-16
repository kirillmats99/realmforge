# Build the Vite client
FROM node:22-bookworm-slim AS client-build
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# Build the Rust game server
FROM rust:1.85-bookworm AS server-build
WORKDIR /app
COPY server/ ./server/
RUN cargo build --release --manifest-path server/Cargo.toml

# Single public service: static Mini App + WebSocket game server
FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=server-build /app/server/target/release/realmforge-server /app/realmforge-server
COPY --from=client-build /app/client/dist /app/client/dist
ENV RUST_LOG=realmforge_server=info,tower_http=info
EXPOSE 8080
CMD ["/app/realmforge-server"]
