import crypto from 'node:crypto';

/** ตรวจลายเซ็น X-Hub-Signature-256 ของ webhook จาก Meta (Facebook/Instagram) */
export function verifyMetaSignature(rawBody, header, appSecret) {
  if (!header || !appSecret || !header.startsWith('sha256=')) return false;
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * ดึงรายละเอียดลีดจาก Graph API (webhook ของ Meta ส่งมาแค่ leadgen_id)
 * ต้องใช้ Page access token ที่มีสิทธิ์ leads_retrieval
 */
export function createMetaClient({ token, version, fetchImpl = fetch, log = console }) {
  const base = `https://graph.facebook.com/${version}`;
  const formNames = new Map();

  async function get(id, fields) {
    const url = `${base}/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;
    const res = await fetchImpl(url);
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(`Graph API ${res.status}: ${body.error?.message || 'unknown error'}`);
    return body;
  }

  return {
    async getLead(leadgenId) {
      try {
        return await get(leadgenId, 'id,created_time,field_data,form_id,ad_id,ad_name,campaign_name,platform');
      } catch (err) {
        // บางบัญชี/เวอร์ชันไม่อนุญาตบาง field ลองขอแบบพื้นฐาน
        log.warn(`getLead (full) failed, retry basic: ${err.message}`);
        return get(leadgenId, 'id,created_time,field_data,form_id');
      }
    },
    async getFormName(formId) {
      if (!formId) return null;
      if (formNames.has(formId)) return formNames.get(formId);
      try {
        const f = await get(formId, 'name');
        formNames.set(formId, f.name || null);
        return f.name || null;
      } catch (err) {
        log.warn(`getFormName failed: ${err.message}`);
        return null;
      }
    },
  };
}
