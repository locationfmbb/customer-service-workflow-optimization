# customer-service-workflow-optimization

ระบบลดงานและติดตามงานของแผนก Customer Service แฟรนไชส์ และแผนวางระบบกลางของบริษัท

| โฟลเดอร์ | คืออะไร |
|---|---|
| [`cs-line-bot/`](cs-line-bot/) | บอท LINE สำหรับทีม CS: **เฟส 1** บันทึกปัญหาจากกลุ่มสาขาเป็นตั๋ว จับเวลาตอบ (SLA 30 นาที) แจ้งเตือน สรุปประจำวัน Dashboard · **เฟส 2** ดึงลีดจาก Facebook / Instagram / TikTok / เว็บไซต์ ส่งการ์ดเข้ากลุ่มทีมขาย พร้อมติดตามสถานะ |
| [`cs-line-bot/docs/DEPLOY.md`](cs-line-bot/docs/DEPLOY.md) | คู่มือขึ้นระบบจริงบน Google Cloud Run + ต่อ LINE OA และ Meta |
| [`central-system-plan/`](central-system-plan/) | หน้าเว็บแผนวางระบบกลางให้ผู้บริหารเห็นงานทุกแผนก (Google Sheet + LINE + Looker Studio) พร้อมผังเวิร์กโฟลว์และแผน 6 เดือน เปิด `index.html` ในเบราว์เซอร์ |

## เริ่มต้นเร็ว
```bash
cd cs-line-bot
npm install
npm test        # ทดสอบอัตโนมัติ
npm run demo    # ข้อมูลตัวอย่าง + Dashboard ที่ http://localhost:3000/dashboard?date=2026-12-14 (admin / demo)
```
ต้องใช้ Node.js 22.13 ขึ้นไป รายละเอียดอยู่ใน [`cs-line-bot/README.md`](cs-line-bot/README.md)

> ห้าม commit ไฟล์ `.env` หรือรหัสใดๆ รหัสจริงเก็บใน Google Secret Manager ผ่านสคริปต์ `deploy/gcp-deploy.sh`
