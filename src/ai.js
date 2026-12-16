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
      optionalProperties: ['heard'],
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
- customer: ชื่อลูกค้า (ตอบเสมอ ถ้าไม่มีจริงๆ ให้เป็นค่าว่าง "") วิธีหา: คำที่อยู่ก่อนรายการสินค้าแรกคือชื่อลูกค้าทั้งหมด มักขึ้นต้นด้วยคำเรียก เช่น เจ๊ เฮีย ป้า พี่ น้า ลุง อา ยาย ตา ร้าน คุณ และมักมีคำต่อท้ายบอกว่าขายอะไรหรืออยู่ที่ไหน ให้รวมไว้ในชื่อด้วย เช่น "เฮียเล็กหอมกระเทียม" "พี่แจ็คโรงหมี่" "เจ๊หนิงตลาดใหม่" คำต่อท้ายพวกนี้ไม่ใช่สินค้าแม้จะคล้ายชื่อสินค้า (รายการสินค้าจริงมักมีจำนวนตามหลัง) ชื่อเล่นแปลกๆ เช่น "ผีหลอก" ก็เป็นชื่อลูกค้าได้ ถ้ามีช่องหรือคำว่า "ชื่อลูกค้า" / "ลูกค้า:" ให้ใช้ค่าในช่องนั้น และถ้าตรงหรือใกล้เคียงกับลูกค้าที่เคยมีให้ใช้ชื่อนั้นแบบเดิม
- items: แต่ละรายการมี said (คำที่พูดถึงสินค้านั้น), id (id สินค้าที่ตรงที่สุด ถ้าไม่มั่นใจให้เว้นไว้), qty, unit (เว้นถ้าไม่ได้บอก), price (ยอดเงินรวมของบรรทัด เฉพาะถ้าพูดราคา: ถ้าพูดราคาต่อหน่วย เช่น "ลังละ 800" หรือ "@800" ให้คูณจำนวน)
ระวัง: ขนาด เช่น 500 กรัม หรือ 1 ลิตร เป็นส่วนของชื่อสินค้า ไม่ใช่จำนวน คำพ้องเสียงที่มักฟังผิด เช่น "ไอ" อาจหมายถึง "อายิ" ให้ดูจากรายการสินค้าประกอบ
ข้อความอาจมาจากระบบแปลงเสียงของโทรศัพท์ ซึ่งมักสะกดผิดเป็นคำที่เสียงคล้าย เช่น "รอเรือ" = "รสดี" "ไอ" = "อายิ" ให้เทียบเสียงกับชื่อสินค้าและชื่อเรียกอื่นในรายการ แล้วเลือกตัวที่เสียงใกล้ที่สุด`;
  const parts = [{ text: prompt }];
  if (audio) parts.push({ inlineData: { mimeType: 'audio/wav', data: audio } });
  const r = await model.generateContent(parts);
  return JSON.parse(r.response.text());
}

/* ---- recording: any browser format → 16 kHz mono WAV (base64), which Gemini reads everywhere ---- */
export async function startRecording() {
  // Record raw PCM straight from the mic (works the same on iPhone and Android, no decoding step).
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  if (ctx.state === 'suspended') { try { await ctx.resume(); } catch {} }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const src = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const parts = []; let n = 0;
  node.onaudioprocess = e => { const d = e.inputBuffer.getChannelData(0); parts.push(new Float32Array(d)); n += d.length; };
  const mute = ctx.createGain(); mute.gain.value = 0;
  src.connect(node); node.connect(mute); mute.connect(ctx.destination);
  const end = () => { try { src.disconnect(); node.disconnect(); mute.disconnect(); } catch {} stream.getTracks().forEach(t => t.stop()); };
  return {
    stop: async () => {
      await new Promise(r => setTimeout(r, 300)); // catch the last words
      end();
      const rate = ctx.sampleRate; try { ctx.close(); } catch {}
      if (n < rate * 0.3) throw new Error('สั้นเกินไปหรือไม่มีเสียงเข้า (' + n + ')');
      const all = new Float32Array(n); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
      return wavBase64(resample(all, rate, 16000), 16000);
    },
    cancel: () => { end(); try { ctx.close(); } catch {} },
  };
}

function resample(x, from, to) {
  if (from === to) return x;
  const len = Math.floor(x.length * to / from), out = new Float32Array(len), k = from / to;
  for (let i = 0; i < len; i++) { // average over the source window (simple low-pass)
    const a = Math.floor(i * k), b = Math.min(x.length, Math.floor((i + 1) * k));
    let s = 0; for (let j = a; j < b; j++) s += x[j]; out[i] = b > a ? s / (b - a) : x[a] || 0;
  }
  return out;
}

function wavBase64(pcm, rate) {
  let peak = 0; for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  const g = peak > 0 && peak < 0.5 ? 0.9 / peak : 1; // boost quiet voices
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  w(36, 'data'); out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) { const v = Math.max(-1, Math.min(1, pcm[i] * g)); out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
  const bytes = new Uint8Array(out.buffer);
  let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
