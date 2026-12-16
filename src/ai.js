// Reads a whole spoken (or typed) order with Gemini through Firebase AI Logic:
// customer name, items, qty, unit, price, matched against the shop's product list.
import { getAI, getGenerativeModel, GoogleAIBackend, Schema } from 'firebase/ai';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { firebaseApp } from './store.js';
import { AI_MODEL, APP_CHECK_SITE_KEY } from './config.js';

let model = null;
export const aiReady = () => !!model;

export function initAI() {
  if (!firebaseApp || !APP_CHECK_SITE_KEY) return false;
  try {
    initializeAppCheck(firebaseApp, { provider: new ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY), isTokenAutoRefreshEnabled: true });
    const ai = getAI(firebaseApp, { backend: new GoogleAIBackend() });
    const schema = Schema.object({
      properties: {
        heard: Schema.string(),
        customer: Schema.string(),
        items: Schema.array({
          items: Schema.object({
            properties: {
              said: Schema.string(),
              id: Schema.string(),
              qty: Schema.number(),
              unit: Schema.string(),
              price: Schema.number(),
            },
            optionalProperties: ['id', 'unit', 'price'],
          }),
        }),
      },
      optionalProperties: ['customer', 'heard'],
    });
    model = getGenerativeModel(ai, {
      model: AI_MODEL,
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0 },
    });
    return true;
  } catch (e) { console.error(e); model = null; return false; }
}

export async function readOrder({ text, audio, products, customers, units }) {
  if (!model) throw new Error('ai-off');
  const cat = products.slice(0, 2000).map(p => `${p.id}|${p.name}|${p.unit || ''}|${(p.aliases || []).join('/')}`).join('\n');
  const prompt = `คุณช่วยร้านขายส่งของชำในไทยลงบิล ${audio ? 'ฟังเสียงที่แนบมา' : 'อ่านข้อความด้านล่าง'} ซึ่งเป็นออเดอร์ที่พูดรวบเดียว อาจมีชื่อลูกค้าอยู่ต้นประโยค เช่น "เจ๊หนิง เอา..." แล้วตามด้วยสินค้า จำนวน หน่วย และอาจมีราคา
รายการสินค้าของร้าน (id|ชื่อ|หน่วยหลัก|ชื่อเรียกอื่น):
${cat || '(ยังไม่มี)'}

ลูกค้าที่เคยมี: ${customers.slice(0, 300).join(', ') || '(ยังไม่มี)'}
หน่วยที่ใช้: ${units.join(', ')}
${text ? `ข้อความ${audio ? 'ที่ระบบแปลงจากเสียง (อาจผิด ให้เชื่อเสียงมากกว่า)' : ''}: """${text}"""` : ''}

ตอบเป็น JSON:
- heard: สิ่งที่ได้ยินทั้งหมดเป็นข้อความ
- customer: ชื่อลูกค้า ถ้าตรงกับลูกค้าที่เคยมีให้ใช้ชื่อนั้นแบบเดิม ถ้าไม่ได้พูดถึงให้เว้นไว้
- items: แต่ละรายการมี said (คำที่พูดถึงสินค้านั้น), id (id สินค้าที่ตรงที่สุด ถ้าไม่มั่นใจให้เว้นไว้), qty, unit (เว้นถ้าไม่ได้บอก), price (เฉพาะถ้าพูดราคา)
ระวัง: ขนาด เช่น 500 กรัม หรือ 1 ลิตร เป็นส่วนของชื่อสินค้า ไม่ใช่จำนวน คำพ้องเสียงที่มักฟังผิด เช่น "ไอ" อาจหมายถึง "อายิ" ให้ดูจากรายการสินค้าประกอบ`;
  const parts = [{ text: prompt }];
  if (audio) parts.push({ inlineData: { mimeType: 'audio/wav', data: audio } });
  const r = await model.generateContent(parts);
  return JSON.parse(r.response.text());
}

/* ---- recording: any browser format → 16 kHz mono WAV (base64), which Gemini reads everywhere ---- */
export async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.start(250);
  return {
    stop: () => new Promise(res => {
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        try { res(await toWavBase64(new Blob(chunks, { type: rec.mimeType }))); } catch (e) { console.error(e); res(null); }
      };
      rec.stop();
    }),
    cancel: () => { try { rec.stop(); } catch {} stream.getTracks().forEach(t => t.stop()); },
  };
}

async function toWavBase64(blob) {
  const buf = await blob.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  const decoded = await new Promise((ok, bad) => ctx.decodeAudioData(buf, ok, bad));
  ctx.close && ctx.close();
  const rate = 16000;
  const len = Math.max(1, Math.round(decoded.duration * rate));
  const off = new OfflineAudioContext(1, len, rate);
  const src = off.createBufferSource(); src.buffer = decoded; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  w(36, 'data'); out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) { const v = Math.max(-1, Math.min(1, pcm[i])); out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
  const bytes = new Uint8Array(out.buffer);
  let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
