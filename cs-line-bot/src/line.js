import crypto from 'node:crypto';

const API = 'https://api.line.me/v2/bot';

/** ตรวจลายเซ็น x-line-signature ว่า webhook มาจาก LINE จริง */
export function verifySignature(rawBody, signature, channelSecret) {
  if (!signature || !channelSecret) return false;
  const expected = crypto.createHmac('sha256', channelSecret).update(rawBody).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * ตัวเชื่อม LINE Messaging API
 * ถ้าไม่ได้ใส่ access token จะทำงานโหมดทดลอง (พิมพ์ข้อความออก console แทนการส่งจริง)
 */
export function createLineClient(accessToken, log = console) {
  const dry = !accessToken;

  async function call(method, path, body) {
    if (dry) {
      log.info(`[LINE dry-run] ${method} ${path} ${body ? JSON.stringify(body) : ''}`);
      return null;
    }
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`LINE API ${method} ${path} -> ${res.status}: ${text}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  return {
    dry,
    // Reply ใช้ replyToken ไม่นับโควตาข้อความของ LINE OA
    reply: (replyToken, messages) => call('POST', '/message/reply', { replyToken, messages: [].concat(messages) }),
    // Push นับโควตาข้อความตามแพ็กเกจ LINE OA
    push: (to, messages) => call('POST', '/message/push', { to, messages: [].concat(messages) }),
    groupSummary: (groupId) => call('GET', `/group/${groupId}/summary`),
    memberProfile: (groupId, userId) => call('GET', `/group/${groupId}/member/${userId}`),
  };
}

export const text = (t) => ({ type: 'text', text: t.length > 5000 ? `${t.slice(0, 4990)}…` : t });
