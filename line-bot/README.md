# บอทลงบิลใน LINE (Cloudflare Worker)

ส่งออเดอร์ในแชท LINE OA ของร้าน (พิมพ์ / ข้อความเสียง / รูปใบสั่งเขียนมือ) → บอทอ่านด้วย Gemini แล้วตอบบิลร่างกลับ → กด "ยืนยัน" → บิลไปอยู่ในกล่อง "บิลจาก LINE" ในแอปเพื่อพิมพ์

- Webhook URL: `https://<worker>.workers.dev/webhook`
- Secrets ที่ต้องใส่ใน Cloudflare (Settings > Variables and Secrets, ชนิด Secret):
  `LINE_CHANNEL_SECRET`, `LINE_TOKEN` (channel access token แบบ long-lived), `GEMINI_KEY` (Google AI Studio), `BOT_PASSWORD` (รหัสของผู้ใช้ `linebot` ที่สร้างในแอป ตั้งค่า > ผู้ใช้)
- เชื่อมคนในร้าน: แอป > ตั้งค่า > LINE > สร้างรหัสเชื่อม แล้วพิมพ์ `เชื่อม 123456` ในแชทบอท
- ข้อมูล: อ่าน `config/catalog` (แอปเขียนให้อัตโนมัติ), `config/line` (คนที่เชื่อมแล้ว), เขียน `inbox/{id}`
- หน้า "ไลน์วันนี้" ในแอป: บอทจด `lineDay/{message id}` ทุกข้อความในกลุ่ม (ลงบิล / รูปส่งของ / ไม่ได้ลง เพราะอะไร) เก็บ 5 วัน ไม่ใช้ AI ไม่ส่งอะไรเข้ากลุ่ม ทดสอบด้วย `npm test` (`test/line-day.test.mjs`)
