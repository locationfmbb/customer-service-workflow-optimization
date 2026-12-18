#!/bin/sh
set -e
DB_PATH="${DB_PATH:-/data/cs-bot.db}"
export DB_PATH
mkdir -p "$(dirname "$DB_PATH")"

if [ -z "$LITESTREAM_REPLICA_URL" ]; then
  echo "LITESTREAM_REPLICA_URL ไม่ได้ตั้ง: รันแบบไม่สำรองข้อมูล (ข้อมูลจะหายเมื่อรีสตาร์ต)"
  exec node --no-warnings src/index.js
fi

# ดึงฐานข้อมูลล่าสุดจาก Cloud Storage (ถ้าเป็นการติดตั้งครั้งแรกจะยังไม่มี ก็ข้ามไป)
litestream restore -config /etc/litestream.yml -if-db-not-exists -if-replica-exists "$DB_PATH"

# เปิดบอท โดยให้ Litestream สำรองข้อมูลตลอดเวลา และ flush ครั้งสุดท้ายเมื่อเครื่องปิด
exec litestream replicate -config /etc/litestream.yml -exec "node --no-warnings src/index.js"
