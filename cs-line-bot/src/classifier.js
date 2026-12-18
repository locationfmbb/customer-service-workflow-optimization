import Anthropic from '@anthropic-ai/sdk';

export const CATEGORIES = [
  'POS/Foodstory',
  'Delivery',
  'โปรโมชั่น',
  'สั่งของ/สต๊อก',
  'อุปกรณ์/ร้าน',
  'เอกสาร/การเงิน',
  'สูตร/การผลิต',
  'ร้องเรียน',
  'อื่นๆ',
];
export const PRIORITIES = ['ด่วน', 'ปกติ', 'ต่ำ'];

// กฎคำสำคัญ ใช้เมื่อไม่ได้เปิด AI หรือ AI ใช้งานไม่ได้
const RULES = [
  ['POS/Foodstory', /pos|foodstory|ฟู้ดสตอรี่|เครื่องคิดเงิน|ปิดยอด|บิล|ใบเสร็จ|ปริ้น|พิมพ์บิล|รหัสเข้า|ล็อกอิน|login/i],
  ['Delivery', /grab|แกร็บ|แกรบ|foodpanda|แพนด้า|line ?man|ไลน์แมน|shopee|ช้อปปี้|เดลิเวอรี่|delivery|ไรเดอร์|rider/i],
  ['โปรโมชั่น', /โปร|promotion|ส่วนลด|คูปอง|โค้ด/i],
  ['สั่งของ/สต๊อก', /สั่งของ|วัตถุดิบ|สต๊อก|สต็อก|stock|ของหมด|ส่งของ|ขนส่ง|order/i],
  ['อุปกรณ์/ร้าน', /เครื่อง|เสีย|พัง|ตู้|แอร์|ไฟดับ|ไฟฟ้า|น้ำรั่ว|ซ่อม|อินเทอร์เน็ต|เน็ต|wifi/i],
  ['เอกสาร/การเงิน', /เคลม|สลิป|โอน|เงิน|ใบแจ้งหนี้|invoice|เอกสาร|ภาษี|ค่า/i],
  ['สูตร/การผลิต', /สูตร|shortcut|ชง|รสชาติ|ปริมาณ|วิธีทำ/i],
  ['ร้องเรียน', /ร้องเรียน|ไม่พอใจ|ลูกค้าด่า|รีวิวแย่|complain/i],
];
const URGENT = /ด่วน|เร่งด่วน|ขายไม่ได้|เปิดร้านไม่ได้|ระบบล่ม|ใช้งานไม่ได้|ไฟดับ|ลูกค้ารอ|urgent/i;

export function classifyByRules(text) {
  const t = text || '';
  const hit = RULES.find(([, re]) => re.test(t));
  return {
    category: hit ? hit[0] : 'อื่นๆ',
    priority: URGENT.test(t) ? 'ด่วน' : 'ปกติ',
    summary: t.replace(/\s+/g, ' ').slice(0, 80),
  };
}

const SYSTEM = `คุณคือผู้ช่วยทีม Customer Service ของบริษัทแฟรนไชส์ร้านอาหาร/เครื่องดื่มในประเทศไทย
หน้าที่: อ่านข้อความที่สาขาแฟรนไชส์ส่งมาในกลุ่ม LINE แล้วจัดหมวด ระดับความด่วน และสรุปปัญหาสั้นๆ เป็นภาษาไทย

หมวด:
- POS/Foodstory: ระบบขายหน้าร้าน การปิดยอด บิล รหัสเข้าระบบ เมนูในเครื่อง
- Delivery: Grab, foodpanda, LINE MAN, ShopeeFood ไรเดอร์ เมนูในแอป
- โปรโมชั่น: โปรประจำเดือน ส่วนลด การขึ้นโปร
- สั่งของ/สต๊อก: สั่งวัตถุดิบ ของหมด การจัดส่งสินค้า
- อุปกรณ์/ร้าน: อุปกรณ์เสีย ไฟ น้ำ อินเทอร์เน็ต
- เอกสาร/การเงิน: เคลมเงิน สลิป ใบแจ้งหนี้ เอกสารต่างๆ
- สูตร/การผลิต: สูตร วิธีทำ มาตรฐานรสชาติ
- ร้องเรียน: ลูกค้าปลายทางร้องเรียน หรือสาขาไม่พอใจบริษัท
- อื่นๆ: ไม่เข้าหมวดใด

ความด่วน:
- ด่วน: ร้านขายไม่ได้ ระบบใช้งานไม่ได้ ลูกค้ารออยู่หน้าร้าน กระทบยอดขายทันที
- ปกติ: ปัญหาทั่วไปที่ต้องแก้ภายในวัน
- ต่ำ: สอบถามข้อมูล ไม่เร่ง

summary: สรุปปัญหาไม่เกิน 80 ตัวอักษร ไม่ต้องใส่ชื่อสาขา`;

const SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: CATEGORIES },
    priority: { type: 'string', enum: PRIORITIES },
    summary: { type: 'string' },
  },
  required: ['category', 'priority', 'summary'],
  additionalProperties: false,
};

/**
 * ตัวจัดหมวดด้วย Claude ถ้า AI ใช้งานไม่ได้ (ไม่มี key, error, ปฏิเสธ) จะใช้กฎคำสำคัญแทนเสมอ
 * ต้องตั้ง ANTHROPIC_API_KEY และ AI_ENABLED=true
 */
export function createClassifier(cfg, log = console) {
  if (!cfg.aiEnabled) return { classify: async (t) => classifyByRules(t), ai: false };
  const client = new Anthropic();

  async function classify(text) {
    try {
      const response = await client.beta.messages.create({
        model: cfg.aiModel,
        max_tokens: 1024,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content: `ข้อความจากสาขา:\n${text}` }],
      });
      if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') {
        log.warn(`AI classify stopped: ${response.stop_reason}`);
        return classifyByRules(text);
      }
      const block = response.content.find((b) => b.type === 'text');
      const out = JSON.parse(block.text);
      if (!CATEGORIES.includes(out.category) || !PRIORITIES.includes(out.priority)) return classifyByRules(text);
      return { category: out.category, priority: out.priority, summary: String(out.summary).slice(0, 120) };
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) log.error('AI classify: API key ไม่ถูกต้อง');
      else if (err instanceof Anthropic.RateLimitError) log.warn('AI classify: rate limited');
      else if (err instanceof Anthropic.APIError) log.error(`AI classify API error ${err.status}: ${err.message}`);
      else log.error(`AI classify error: ${err.message}`);
      return classifyByRules(text);
    }
  }
  return { classify, ai: true };
}
