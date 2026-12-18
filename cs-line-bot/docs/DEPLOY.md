# ขึ้นระบบจริงบน Google Cloud Run (เฟส 1 + 2)

ใช้เวลาประมาณ 30–60 นาที ทำครั้งเดียว ทุกขั้นทำผ่านเว็บเบราว์เซอร์ ไม่ต้องติดตั้งโปรแกรมในเครื่อง

## ภาพรวม
```
LINE OA ──webhook──▶ Cloud Run (บอท 1 เครื่อง เปิดตลอด) ──สำรองทุก 1 วินาที──▶ Cloud Storage
Meta Lead Ads ─────▶        │
TikTok (Make/Zapier) ─────▶ │ ──▶ Secret Manager (เก็บรหัส LINE/Meta)
```
- ฐานข้อมูลเป็น SQLite และ **Litestream** จะสำรองขึ้น Cloud Storage ต่อเนื่อง เมื่อ Cloud Run เริ่มเครื่องใหม่จะดึงข้อมูลกลับมาเอง
- รหัสลับทั้งหมดอยู่ใน Secret Manager ไม่อยู่ในโค้ด และไม่ต้องส่งให้ใครทางแชท

---

## ขั้นที่ 0: เตรียมข้อมูล (จดไว้ก่อน)

### LINE (ต้องมี)
1. เข้า https://manager.line.biz → เลือก LINE OA ของบริษัท → **ตั้งค่า → Messaging API → เปิดใช้งาน** (เลือก/สร้าง Provider)
2. ใน LINE OA Manager → **ตั้งค่าการตอบกลับ**: ปิด "ข้อความตอบกลับอัตโนมัติ" และ "ข้อความทักทาย" (ถ้าเปิดไว้ บอทจะตอบซ้อนกัน)
3. เข้า https://developers.line.biz/console → เลือก channel ของ OA
   - แท็บ **Basic settings**: คัดลอก **Channel secret**
   - แท็บ **Messaging API**: เปิด **Allow bot to join group chats**, กด **Issue** ที่ **Channel access token (long-lived)** แล้วคัดลอก

### Meta (ใส่ภายหลังได้)
1. https://developers.facebook.com → My Apps → **Create app** (ประเภท Business) ผูกกับ Business Manager ของบริษัท
2. ใน App settings → Basic: จด **App ID** และ **App Secret**
3. ออก **Page access token** ของเพจที่ยิงโฆษณา Lead Ads ให้มีสิทธิ์อ่านลีด (`leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`, `pages_manage_ads`) และเป็นแบบไม่หมดอายุ (System User token ใน Business Manager สะดวกที่สุด)
4. ถ้าแอปอยู่โหมด Development จะได้เฉพาะลีดทดสอบ ต้องเปลี่ยนเป็น Live และผ่าน App Review / Business verification ตามที่ Meta ระบุ

> ชื่อสิทธิ์และเมนูของ Meta เปลี่ยนบ่อย ให้ยึดหน้า Lead Ads ในเอกสาร Meta ณ วันที่ทำ

### Claude API key (ไม่บังคับ)
ใช้สำหรับ AI จัดหมวดปัญหา ถ้าไม่ใส่ ระบบจะใช้กฎคำสำคัญแทน

---

## ขั้นที่ 1: Google Cloud
1. เข้า https://console.cloud.google.com → สร้างโปรเจกต์ใหม่ เช่น `cs-line-bot` และ **ผูกบัญชีเรียกเก็บเงิน (Billing)**
2. กดไอคอน **Cloud Shell** (มุมขวาบน `>_`) จะได้หน้าต่างพิมพ์คำสั่งในเบราว์เซอร์
3. ในหน้าต่าง Cloud Shell กดเมนู **⋮ → Upload** แล้วเลือกไฟล์ `cs-line-bot.tar.gz` (หรือดึงโค้ดจาก GitHub ตามคำสั่งในข้อ 4)
4. พิมพ์:
   ```bash
   tar xzf cs-line-bot.tar.gz && cd cs-line-bot
   # หรือดึงจาก GitHub แทนการอัปโหลด:
   # git clone https://github.com/locationfmbb/customer-service-workflow-optimization && cd customer-service-workflow-optimization/cs-line-bot
   gcloud config set project <PROJECT_ID>
   bash deploy/gcp-deploy.sh
   ```
5. สคริปต์จะถามทีละข้อ:
   - วาง **LINE Channel secret** และ **Channel access token** (ตัวอักษรจะไม่แสดง ถือว่าปกติ)
   - ADMIN_CODE, รหัส Dashboard, กุญแจ webhook และ Meta verify token **สคริปต์สุ่มให้เอง**
   - Meta App secret / Page token / Claude key: ใส่เลย หรือกด Enter ข้ามแล้วค่อยรันสคริปต์ซ้ำทีหลัง
   - ถ้าใส่ Meta จะถาม **App ID** เพื่อตั้ง webhook ให้อัตโนมัติ
6. รอ 3–6 นาที เมื่อจบสคริปต์จะ:
   - ตั้ง **Webhook URL ของ LINE** ให้อัตโนมัติ และให้ LINE ทดสอบส่งข้อความมาที่เซิร์ฟเวอร์
   - ตั้ง **Webhook ของ Meta** และผูกเพจ (ถ้าใส่ข้อมูล Meta แล้ว)
   - แสดงลิงก์ Dashboard, รหัสผ่าน, ADMIN_CODE ให้ **จดเก็บไว้ในที่ปลอดภัย**

## ขั้นที่ 2: เปิด webhook ใน LINE Developers Console
แท็บ **Messaging API → Webhook settings** ตรวจว่า URL ลงท้าย `/webhook` แล้ว **เปิด Use webhook** (สคริปต์ตั้ง URL ให้ แต่ปุ่มเปิดต้องกดเอง)

## ขั้นที่ 3: เริ่มใช้ในไลน์
1. เชิญบอทเข้า **กลุ่มทีม CS** → พิมพ์ `#ตั้งค่ากลุ่มทีม <ADMIN_CODE>`
2. พนักงาน CS ทุกคนพิมพ์ `#ลงทะเบียน` ในกลุ่มทีม (หัวหน้าพิมพ์ `#ลงทะเบียนหัวหน้า <ADMIN_CODE>`)
3. เชิญบอทเข้า **กลุ่มทีมขาย** → พิมพ์ `#ตั้งค่ากลุ่มขาย <ADMIN_CODE>`
4. เชิญบอทเข้ากลุ่มสาขา **2–3 สาขาก่อน** ใช้ 1–2 สัปดาห์ แล้วค่อยขยายทุกสาขา

## ขั้นที่ 4: ทดสอบ
| ทดสอบ | ผลที่ควรได้ |
|---|---|
| ในกลุ่มสาขา ใช้บัญชีที่ไม่ใช่พนักงาน พิมพ์ "เครื่อง POS ปริ้นบิลไม่ออก" | บอทตอบ "รับเรื่องแล้ว (#1)" |
| รอ 20 นาทีโดยไม่ตอบ (ในเวลาทำการ) | กลุ่มทีมได้ ⏰ แจ้งเตือน |
| พนักงานพิมพ์ `#ปิด` | ปุ่มยืนยันขึ้นในกลุ่มสาขา |
| เปิด `/dashboard` | เห็นตั๋ว #1 |
| Meta **Lead Ads Testing Tool** (developers.facebook.com/tools/lead-ads-testing) ส่งลีดทดสอบ | การ์ดลีดเข้ากลุ่มขายภายในไม่กี่วินาที |
| TikTok: ใน Make/Zapier ตั้ง HTTP POST ไปที่ Lead webhook พร้อม header `x-api-key` | การ์ดลีดเข้ากลุ่มขาย |

---

## อัปเดตโค้ด / เปลี่ยนรหัส / เพิ่ม Meta ภายหลัง
อัปโหลดไฟล์ใหม่แล้วรัน `bash deploy/gcp-deploy.sh` ซ้ำ สคริปต์จะถามว่ารหัสไหนต้องการเปลี่ยน (ตอบ N = ใช้ของเดิม) ข้อมูลในฐานข้อมูลไม่หาย
แนะนำให้อัปเดต **นอกเวลาทำการ** เพราะช่วงสลับเวอร์ชัน (ไม่กี่วินาที) ข้อความที่เข้ามาพอดีอาจไม่ถูกบันทึก

## ค่าใช้จ่ายโดยประมาณ
- Cloud Run เปิดตลอด 1 vCPU / 512MB (ต้องเปิดตลอดเพื่อจับเวลา SLA และส่งสรุปตามเวลา): ราว **40–50 USD/เดือน**
- Cloud Storage, Secret Manager, Cloud Build: ไม่กี่ดอลลาร์ต่อเดือน
- ตรวจราคาจริงที่ https://cloud.google.com/products/calculator ก่อนใช้งาน และ **ตั้ง Budget alert** ใน Billing
- ถ้าต้องการประหยัดกว่านี้ image เดียวกันรันบน Compute Engine VM ขนาดเล็กได้ (ราว 10–15 USD/เดือน) แต่ต้องดูแลเครื่องเอง

## ดูแลระบบ
- **ดู log:** Cloud Console → Cloud Run → `cs-line-bot` → Logs
- **ข้อมูลสำรอง:** อยู่ใน bucket `<project>-cs-line-bot-db` ห้ามลบ bucket นี้
- **ปิดระบบชั่วคราว:** Cloud Run → `cs-line-bot` → Edit → Minimum instances = 0 (บอทจะไม่ส่งแจ้งเตือนตามเวลา)

## ปัญหาที่พบบ่อย
| อาการ | วิธีแก้ |
|---|---|
| Deploy ไม่ผ่าน: permission denied ตอน build | ให้สิทธิ์ `Cloud Build Service Account` และ `Storage Admin` แก่ `<เลขโปรเจกต์>-compute@developer.gserviceaccount.com` ใน IAM แล้วรันใหม่ |
| Deploy ผ่าน แต่ `--allow-unauthenticated` ถูกปฏิเสธ | องค์กรล็อกนโยบาย Domain restricted sharing ให้ผู้ดูแล Google Workspace/Cloud อนุญาต `allUsers` สำหรับโปรเจกต์นี้ (LINE/Meta ต้องเรียกเข้ามาได้) |
| LINE ทดสอบ webhook ไม่ผ่าน (401) | Channel secret ผิด รันสคริปต์ใหม่แล้วเปลี่ยน LINE_CHANNEL_SECRET |
| บอทไม่ตอบในกลุ่ม | ตรวจว่าเปิด Use webhook และ Allow bot to join group chats แล้ว ปิด Auto-reply แล้ว |
| `#ลงทะเบียน` แล้วไม่พบ userId | ให้คนนั้นเพิ่มบอทเป็นเพื่อนก่อน แล้วลองใหม่ |
| ลีด Meta ไม่เข้า | ดู Logs หาข้อความ "ดึงลีด … ไม่สำเร็จ" ส่วนใหญ่เป็นเรื่องสิทธิ์ของ Page token หรือแอปยังไม่ Live |
