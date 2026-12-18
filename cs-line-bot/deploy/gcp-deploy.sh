#!/usr/bin/env bash
# ติดตั้ง/อัปเดตบอท CS + ลีด บน Google Cloud Run
# ใช้ใน Google Cloud Shell:  bash deploy/gcp-deploy.sh
# รันซ้ำได้ทุกเมื่อ (อัปเดตโค้ด / เปลี่ยนรหัส / เพิ่มค่า Meta ภายหลัง)
set -euo pipefail
cd "$(dirname "$0")/.."

SERVICE="${SERVICE:-cs-line-bot}"
REGION="${REGION:-asia-southeast1}"     # สิงคโปร์ (ใกล้ไทย)
META_GRAPH_VERSION="${META_GRAPH_VERSION:-v23.0}"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✔\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
ask_yes() { local a; read -rp "$1 (y/N): " a; [[ "$a" =~ ^[Yy]$ ]]; }

# ---------- 1. โปรเจกต์ ----------
bold "1) เลือกโปรเจกต์ Google Cloud"
PROJECT="${PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}"
if [[ -z "$PROJECT" ]]; then
  gcloud projects list --format='table(projectId,name)' || true
  read -rp "พิมพ์ Project ID: " PROJECT
fi
gcloud config set project "$PROJECT" >/dev/null
echo "  โปรเจกต์: $PROJECT | Region: $REGION | Service: $SERVICE"
ask_yes "ดำเนินการต่อ?" || exit 1

bold "2) เปิดบริการที่ต้องใช้ (ครั้งแรกอาจใช้เวลา 1-2 นาที)"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com storage.googleapis.com iam.googleapis.com >/dev/null
ok "เปิดบริการแล้ว"

# ---------- 2. ที่เก็บฐานข้อมูล + บัญชีบริการ ----------
bold "3) สร้างที่เก็บฐานข้อมูลสำรอง (Cloud Storage) และบัญชีบริการ"
BUCKET="${BUCKET:-${PROJECT}-${SERVICE}-db}"
if ! gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BUCKET" --location="$REGION" \
    --uniform-bucket-level-access --public-access-prevention >/dev/null
  ok "สร้าง bucket gs://$BUCKET"
else
  ok "มี bucket gs://$BUCKET แล้ว"
fi
SA_NAME="${SERVICE}"
SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
if ! gcloud iam service-accounts describe "$SA" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$SA_NAME" --display-name="CS LINE bot" >/dev/null
  ok "สร้างบัญชีบริการ $SA"
  sleep 5
else
  ok "มีบัญชีบริการ $SA แล้ว"
fi
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$SA" --role=roles/storage.objectAdmin >/dev/null
ok "ให้สิทธิ์บัญชีบริการเขียน bucket"

# ---------- 3. รหัสลับ (Secret Manager) ----------
bold "4) ตั้งค่ารหัสลับ (เก็บใน Secret Manager ไม่อยู่ในโค้ด)"
echo "  ช่องที่พิมพ์รหัสจะไม่แสดงตัวอักษร (ปกติ) วางด้วยคลิกขวา/Ctrl+V แล้วกด Enter"
SECRETS=()
secret_name() { echo "${SERVICE}-$(echo "$1" | tr '[:upper:]_' '[:lower:]-')"; }
secret_exists() { gcloud secrets describe "$1" >/dev/null 2>&1; }
secret_get() { gcloud secrets versions access latest --secret="$1" 2>/dev/null; }
secret_put() {
  local name="$1" value="$2"
  if secret_exists "$name"; then
    printf '%s' "$value" | gcloud secrets versions add "$name" --data-file=- >/dev/null
  else
    printf '%s' "$value" | gcloud secrets create "$name" --replication-policy=automatic --data-file=- >/dev/null
  fi
  gcloud secrets add-iam-policy-binding "$name" --member="serviceAccount:$SA" \
    --role=roles/secretmanager.secretAccessor >/dev/null
}
# setup_secret ENV_VAR "คำอธิบาย" mode   (mode: required | optional | generate)
setup_secret() {
  local env="$1" label="$2" mode="$3" name value=""
  name="$(secret_name "$env")"
  if secret_exists "$name"; then
    if ask_yes "  [$env] $label มีค่าอยู่แล้ว ต้องการเปลี่ยนไหม?"; then :; else SECRETS+=("$env=$name:latest"); return; fi
  fi
  if [[ "$mode" == generate ]]; then
    value="$(openssl rand -hex 12)"
    echo "  [$env] สร้างค่าสุ่มให้แล้ว"
  else
    local hint=""
    [[ "$mode" == optional ]] && hint=" (เว้นว่างได้ ใส่ภายหลังโดยรันสคริปต์นี้ซ้ำ)"
    while :; do
      read -rsp "  [$env] $label$hint: " value; echo
      value="$(printf '%s' "$value" | tr -d '[:space:]')"
      [[ -n "$value" || "$mode" == optional ]] && break
      warn "ต้องใส่ค่านี้"
    done
  fi
  [[ -z "$value" ]] && return
  secret_put "$name" "$value"
  SECRETS+=("$env=$name:latest")
}
setup_secret LINE_CHANNEL_SECRET        "LINE Channel secret"                       required
setup_secret LINE_CHANNEL_ACCESS_TOKEN  "LINE Channel access token (long-lived)"    required
setup_secret ADMIN_CODE                 "รหัสผู้ดูแล (ใช้ตั้งกลุ่มทีม/กลุ่มขาย)"      generate
setup_secret DASHBOARD_PASSWORD         "รหัสผ่าน Dashboard"                         generate
setup_secret LEAD_WEBHOOK_KEY           "กุญแจ webhook ลีด (TikTok/เว็บไซต์)"        generate
setup_secret META_VERIFY_TOKEN          "Meta verify token"                          generate
setup_secret META_APP_SECRET            "Meta App secret"                            optional
setup_secret META_PAGE_ACCESS_TOKEN     "Meta Page access token"                     optional
setup_secret ANTHROPIC_API_KEY          "Claude API key (สำหรับ AI จัดหมวด)"          optional
AI_ENABLED=false
for s in "${SECRETS[@]}"; do [[ "$s" == ANTHROPIC_API_KEY=* ]] && AI_ENABLED=true; done
ok "ตั้งค่ารหัสลับ ${#SECRETS[@]} รายการ"

# ---------- 4. Build + Deploy ----------
bold "5) สร้างและติดตั้งบน Cloud Run (ประมาณ 3-6 นาที)"
SECRET_ARG="$(IFS=,; echo "${SECRETS[*]}")"
gcloud run deploy "$SERVICE" \
  --source . \
  --region "$REGION" \
  --service-account "$SA" \
  --allow-unauthenticated \
  --min-instances 1 --max-instances 1 \
  --no-cpu-throttling \
  --cpu 1 --memory 512Mi \
  --timeout 60 \
  --set-env-vars "DB_PATH=/data/cs-bot.db,LITESTREAM_REPLICA_URL=gs://${BUCKET}/cs-bot,AI_ENABLED=${AI_ENABLED},META_GRAPH_VERSION=${META_GRAPH_VERSION}" \
  --set-secrets "$SECRET_ARG" \
  --quiet
URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"
ok "ติดตั้งแล้ว: $URL"

bold "6) ตรวจสุขภาพระบบ"
for _ in 1 2 3 4 5 6; do
  if curl -fsS "$URL/health" >/dev/null 2>&1; then ok "เซิร์ฟเวอร์ตอบ /health ปกติ"; break; fi
  sleep 5
done

# ---------- 5. ต่อ LINE อัตโนมัติ ----------
bold "7) ตั้ง Webhook ของ LINE OA"
LINE_TOKEN="$(secret_get "$(secret_name LINE_CHANNEL_ACCESS_TOKEN)" || true)"
line_api() { curl -sS -o /tmp/line_resp -w '%{http_code}' -H "Authorization: Bearer $LINE_TOKEN" -H 'Content-Type: application/json' "$@"; }
code="000"
[[ -n "$LINE_TOKEN" ]] && code="$(line_api https://api.line.me/v2/bot/info || true)"
if [[ "$code" == 200 ]]; then
  ok "LINE token ใช้ได้: บอท $(python3 -c 'import json;d=json.load(open("/tmp/line_resp"));print(d.get("displayName",""), d.get("basicId",""))')"
  code="$(line_api -X PUT https://api.line.me/v2/bot/channel/webhook/endpoint -d "{\"endpoint\":\"$URL/webhook\"}")"
  [[ "$code" == 200 ]] && ok "ตั้ง Webhook URL = $URL/webhook" || warn "ตั้ง Webhook ไม่สำเร็จ ($code): $(cat /tmp/line_resp)"
  code="$(line_api -X POST https://api.line.me/v2/bot/channel/webhook/test -d "{\"endpoint\":\"$URL/webhook\"}")"
  if [[ "$code" == 200 ]] && python3 -c 'import json,sys;sys.exit(0 if json.load(open("/tmp/line_resp")).get("success") else 1)'; then
    ok "LINE ทดสอบส่ง webhook มาที่เซิร์ฟเวอร์สำเร็จ"
  else
    warn "LINE ทดสอบ webhook ไม่ผ่าน: $(cat /tmp/line_resp) (ตรวจว่า Channel secret ถูกต้อง)"
  fi
  warn "อย่าลืมเปิด 'Use webhook' และ 'Allow bot to join group chats' ใน LINE Developers Console และปิด Auto-reply ใน LINE OA Manager"
else
  warn "LINE token ใช้ไม่ได้ ($code): $(cat /tmp/line_resp) รันสคริปต์ใหม่แล้วใส่ token ให้ถูก"
fi
rm -f /tmp/line_resp

# ---------- 6. ต่อ Meta (ถ้ามี token) ----------
PAGE_TOKEN="$(secret_get "$(secret_name META_PAGE_ACCESS_TOKEN)" || true)"
APP_SECRET="$(secret_get "$(secret_name META_APP_SECRET)" || true)"
VERIFY="$(secret_get "$(secret_name META_VERIFY_TOKEN)" || true)"
G="https://graph.facebook.com/${META_GRAPH_VERSION}"
if [[ -n "$PAGE_TOKEN" && -n "$APP_SECRET" ]]; then
  bold "8) ตั้ง Webhook ของ Meta (Facebook/Instagram Lead Ads)"
  read -rp "  Meta App ID (ตัวเลข ใน App settings > Basic): " APP_ID
  page_json="$(curl -sS "$G/me?fields=id,name&access_token=$PAGE_TOKEN")"
  PAGE_ID="$(printf '%s' "$page_json" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("id",""))')"
  if [[ -z "$PAGE_ID" ]]; then
    warn "Page token ใช้ไม่ได้: $page_json"
  else
    ok "เพจ: $(printf '%s' "$page_json" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("name",""))') ($PAGE_ID)"
    r="$(curl -sS -X POST "$G/$APP_ID/subscriptions" \
      --data-urlencode "object=page" --data-urlencode "callback_url=$URL/webhooks/meta" \
      --data-urlencode "fields=leadgen" --data-urlencode "verify_token=$VERIFY" \
      --data-urlencode "access_token=$APP_ID|$APP_SECRET")"
    [[ "$r" == *'"success":true'* ]] && ok "ตั้ง callback URL ของแอป (field: leadgen)" || warn "ตั้ง webhook ของแอปไม่สำเร็จ: $r (ทำเองในหน้า Webhooks ของแอปได้)"
    r="$(curl -sS -X POST "$G/$PAGE_ID/subscribed_apps" --data-urlencode "subscribed_fields=leadgen" --data-urlencode "access_token=$PAGE_TOKEN")"
    [[ "$r" == *'"success":true'* ]] && ok "ผูกเพจกับแอปเพื่อรับลีด" || warn "ผูกเพจกับแอปไม่สำเร็จ: $r"
    warn "ทดสอบด้วย Lead Ads Testing Tool ของ Meta แล้วดูว่าการ์ดลีดเข้ากลุ่มขาย"
  fi
else
  bold "8) Meta: ยังไม่ได้ใส่ App secret / Page token ข้ามไปก่อน (รันสคริปต์ซ้ำเมื่อพร้อม)"
fi

# ---------- สรุป ----------
bold "✅ เสร็จแล้ว เก็บข้อมูลด้านล่างไว้ (อย่าส่งในแชทสาธารณะ)"
cat <<INFO
  Dashboard CS     : $URL/dashboard
  Dashboard ลีด    : $URL/leads
  ผู้ใช้ / รหัสผ่าน : admin / $(secret_get "$(secret_name DASHBOARD_PASSWORD)")
  ADMIN_CODE       : $(secret_get "$(secret_name ADMIN_CODE)")
  LINE Webhook     : $URL/webhook
  Meta Webhook     : $URL/webhooks/meta   (verify token: $VERIFY)
  Lead webhook     : $URL/webhooks/lead?source=tiktok   (header x-api-key: $(secret_get "$(secret_name LEAD_WEBHOOK_KEY)"))
  ฐานข้อมูลสำรอง   : gs://$BUCKET/cs-bot

ขั้นต่อไปในไลน์:
  1. เชิญบอทเข้ากลุ่มทีม CS แล้วพิมพ์  #ตั้งค่ากลุ่มทีม <ADMIN_CODE>
  2. พนักงาน CS ทุกคนพิมพ์  #ลงทะเบียน  ในกลุ่มทีม
  3. เชิญบอทเข้ากลุ่มทีมขาย แล้วพิมพ์  #ตั้งค่ากลุ่มขาย <ADMIN_CODE>
  4. เชิญบอทเข้ากลุ่มสาขา (เริ่มจาก 2-3 สาขาก่อน)
INFO
