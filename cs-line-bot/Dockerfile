# ---------- ดาวน์โหลด Litestream (ตรวจ checksum) ----------
FROM debian:bookworm-slim AS litestream
ARG LITESTREAM_VERSION=0.5.20
ARG LITESTREAM_SHA256=4e1688865b0b3e064de9ca3c6b4145389c4835b05c416e584f034b9c3bf424f6
ADD https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-x86_64.tar.gz /tmp/litestream.tgz
RUN echo "${LITESTREAM_SHA256}  /tmp/litestream.tgz" | sha256sum -c - \
 && tar -xzf /tmp/litestream.tgz -C /usr/local/bin litestream

# ---------- แอป ----------
FROM node:22-slim
# ใบรับรอง CA ให้ Litestream เชื่อมต่อ Cloud Storage ผ่าน HTTPS ได้
COPY --from=gcr.io/distroless/static-debian12 /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY deploy/litestream.yml /etc/litestream.yml
COPY deploy/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh
ENV NODE_ENV=production DB_PATH=/data/cs-bot.db PORT=8080
EXPOSE 8080
CMD ["/app/entrypoint.sh"]
