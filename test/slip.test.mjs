// Handwritten slips. The slip below is a real one (2026-12-24) that came out almost all wrong; the customer name is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { warehouseOnly, slipLines, sizeWords, resembles, trust } from '../line-bot/src/slip.js';
import worker from '../line-bot/src/index.js';

const SLIP = `ลูกค้า: รถ 0000
[ก] องุ่น | 4 | ลัง
[ก] หยกลิตร | 2 | ลัง
โกศลแบน | 1 | ลัง
[ก] รสดีหมู | 1 | ลัง
พริกไทยดำพวง | 1 | แพ็ค
[ก] ยางแดง ล | 1 | ลูก
9*18 เด็ก | 2 | มัด
[ก] 6*11 ไฮโซ | 10 | โล
ถั่วทอง | 5 | โล
ถั่วเขียว | 5 | โล
[ก] ทิพรส ญ | 3 | ลัง
[ก] อร่อย ล | 1 | ลัง
[ก] อร่อย ญ | 1 | ลัง`;
const P = (id, name, unit, aliases = []) => ({ id, name, unit, aliases });
const grape = P('p1', 'น้ำมันองุ่นลิตร', 'ลัง'), jade = P('p2', 'น้ำมันหยกลิตร', 'ลัง'), aji = P('p3', 'อายิ1000g', 'ห่อ');

test('only the lines with ก, whichever side the mark is on', () => {
  const right = SLIP.replace(/^\[ก\] (.*)$/gm, '$1 | [ก]');
  for (const t of [SLIP, right]) {
    const w = warehouseOnly(t);
    assert.equal(slipLines(w.text), 8);
    assert.deepEqual(w.skipped, ['โกศลแบน', 'พริกไทยดำพวง', '9*18 เด็ก', 'ถั่วทอง', 'ถั่วเขียว']);
    assert.ok(!w.text.includes('[ก]'));
  }
});
test('one lone ก on a long slip is a misread: keep every line', () => {
  assert.equal(slipLines(warehouseOnly('[ก] a | 1 | ลัง\n' + 'b | 2 | ลัง\n'.repeat(5)).text), 6);
});
test('ล / ญ after the name is the size, after the number it stays a unit', () => {
  assert.equal(sizeWords('อร่อย ล | 1 | ล\nทิพรส ญ | 3 | ลัง\nน้ำตาล | 1 | ลัง\nลูกค้า: ป้า ล | x'), 'อร่อย เล็ก | 1 | ล\nทิพรส ใหญ่ | 3 | ลัง\nน้ำตาล | 1 | ลัง\nลูกค้า: ป้า ล | x');
});
test('a product that does not look like the written word is not trusted', () => {
  assert.ok(resembles('องุ่น', grape)); assert.ok(resembles('หยกลิตร', jade)); assert.ok(!resembles('องุ่น', aji));
  assert.ok(resembles('อร่อย เล็ก', P('x', 'อร่อยดีเล็ก', 'ลัง'))); assert.ok(resembles('ชูรส', { ...aji, aliases: ['ชูรส'] }));
  assert.ok(trust(grape, { see: 'องุ่น', said: 'องุ่น', sure: true }));
  assert.ok(!trust(aji, { see: 'องุ่น', said: 'อายิ1000g', sure: true }));
  assert.ok(!trust(aji, { see: 'อายิ', said: 'อายิ', sure: false }));
  assert.ok(trust(aji, { see: 'อายิ', said: 'อายิ', sure: false, usual: true }));
  assert.ok(trust(aji, { see: 'ชูรส', said: 'ชูรส', sure: true }));
  assert.ok(!trust(P('x', 'อร่อยดีใหญ่', 'ลัง'), { see: 'อร่อย เล็ก', said: 'อร่อย เล็ก', sure: true, usual: true }));
});

/* The whole photo path with a pretend AI: what is sent, and what comes out of its answers. */
async function readPhoto(answers, status = () => 200) {
  const calls = [], real = globalThis.fetch;
  const doc = f => new Response(JSON.stringify({ name: 'x/documents/a/b', fields: f }));
  globalThis.fetch = async (u, o = {}) => {
    u = String(u && u.url || u);
    const J = (x, s = 200) => new Response(JSON.stringify(x), { status: s });
    if (u.includes('accounts:lookup')) return J({ users: [{ localId: 'u1' }] });
    if (u.includes('signInWithPassword')) return J({ idToken: 't', expiresIn: '3600' });
    if (u.includes('/upload/')) return J({ file: { uri: 'file://1', mimeType: 'image/jpeg', state: 'ACTIVE' } });
    if (u.includes('/models?')) return J({ models: [] });
    if (u.includes(':generateContent')) {
      const model = u.match(/models\/([^:]+)/)[1], body = JSON.parse(o.body), st = status(model, body);
      calls.push({ model, body });
      if (st !== 200) return J({ error: { message: st === 429 ? 'quota PerDay' : 'thinking level is not supported' } }, st);
      return J({ candidates: [{ content: { parts: [{ text: body.generationConfig.responseSchema ? answers.match : answers.copy }] } }] });
    }
    if (u.includes(':runQuery')) return J([]);
    if (u.includes('/members/')) return doc({ name: { stringValue: 'x' } });
    if (u.includes('/config/catalog')) return doc({ list: { stringValue: 'p1|น้ำมันองุ่นลิตร|ลัง|||9\np2|น้ำมันหยกลิตร|ลัง|||8\np3|อายิ1000g|ห่อ|||7' } });
    return J({ error: {} }, 404);
  };
  try {
    const env = { FIREBASE_API_KEY: 'k', PROJECT_ID: 'p', BOT_EMAIL: 'b', BOT_PASSWORD: 'x', GEMINI_KEY: 'g', AI_MODEL: 'lite', IMAGE_MODEL: 'better' };
    const res = await worker.fetch(new Request('https://bot.test/api/read', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ image: btoa('jpeg') }) }), env, { waitUntil() {} });
    return { out: await res.json(), calls };
  } finally { globalThis.fetch = real; }
}
const line = (said, see, id, qty, sure = true) => ({ said, see, id, qty, sure, unit: 'ลัง', each: 0, total: 0, calc: '' });

test('photo: second look fixes a wrong first reading; a doubtful product is left for the person, without a price', async () => {
  const { out, calls } = await readPhoto({
    copy: 'ลูกค้า: รถ 0000\nอายิ1000g | 4 | ลัง\nหยกลิตร | 2 | ลัง\nฟหก | 1 | ลัง',
    match: JSON.stringify({ customer: 'รถ 0000', items: [line('อายิ1000g', 'องุ่น', 'p1', 4), line('หยกลิตร', 'หยกลิตร', 'p2', 2), line('ฟหก', 'ฟหก', 'p3', 1, false)] }),
  });
  assert.deepEqual(out.items.map(i => [i.pid, i.name, i.raw, i.qty, i.price]), [['p1', 'น้ำมันองุ่นลิตร', 'องุ่น', 4, ''], ['p2', 'น้ำมันหยกลิตร', 'หยกลิตร', 2, ''], [null, 'ฟหก', 'ฟหก', 1, '']]);
  assert.equal(out.weak, 0);
  assert.deepEqual(calls.map(c => c.model), ['better', 'lite']);
  assert.ok(calls.every(c => c.body.contents[0].parts.some(p => p.fileData)), 'both steps see the picture');
});
test('photo read by the small model is flagged; a model without thinking levels still answers', async () => {
  const { out } = await readPhoto({ copy: 'หยกลิตร | 2 | ลัง', match: JSON.stringify({ customer: '', items: [line('หยกลิตร', 'หยกลิตร', 'p2', 2)] }) },
    (m, b) => m === 'better' ? 429 : b.generationConfig.thinkingConfig ? 400 : 200);
  assert.equal(out.weak, 1); assert.equal(out.items[0].pid, 'p2');
});
