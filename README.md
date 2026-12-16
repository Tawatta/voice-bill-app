# ลงบิลด้วยเสียง (แอปของร้าน)

เว็บแอปลงบิลด้วยเสียงสำหรับโกดังและหน้าร้าน ติดตั้งลงหน้าจอมือถือได้ (PWA) ใช้ Firebase เก็บข้อมูลและล็อกอิน

## ใช้ทำอะไรได้
- พูดหรือพิมพ์รายการ → จับคู่กับรายการสินค้า (จำชื่อเรียกที่แก้ไว้) → แก้ไข → พิมพ์บิล 80 มม.
- ประวัติบิล ค้นหา พิมพ์ซ้ำ ส่งออก CSV
- สรุปยอดขายรายวัน/รายเดือน สินค้าขายดี ยอดตามลูกค้า
- จำราคาครั้งก่อนของลูกค้าแต่ละราย
- เลขที่บิลไม่ซ้ำกันแม้หลายเครื่องพิมพ์พร้อมกัน, ใช้ต่อได้ตอนเน็ตหลุด แล้วซิงก์ทีหลัง

## โครงสร้าง
- `src/main.js` หน้าจอและการทำงาน, `src/store.js` ชั้นข้อมูล (Firebase หรือเก็บในเครื่อง), `src/config.js` ค่าของโปรเจกต์ Firebase
- `public/` ไฟล์ที่ขึ้นเว็บจริง (`app.js` สร้างจาก `npm run build`)
- `firestore.rules` ให้เฉพาะคนที่อยู่ในรายชื่อ `members` อ่าน/เขียนได้ (เพิ่มผู้ใช้จากหน้า "ตั้งค่า" ในแอป ใช้ชื่อภาษาไทยได้ ไม่ต้องมีอีเมล)

## ตั้งค่าครั้งแรก
1. สร้างโปรเจกต์ที่ console.firebase.google.com
2. Build > Authentication > Get started > เปิด Email/Password
3. Authentication > Users > Add user: อีเมล `ชื่อผู้ใช้@shop.local` เช่น `godang@shop.local`, `naran@shop.local` (ชื่อผู้ใช้เป็นภาษาอังกฤษ) ตอนเข้าแอปพิมพ์แค่ `godang`
4. Build > Firestore Database > Create database (เลือก asia-southeast1) แล้ววางกฎจาก `firestore.rules` ในแท็บ Rules
5. Project settings > Your apps > เพิ่มแอปแบบ Web แล้วคัดลอกค่า `firebaseConfig` มาใส่ `src/config.js`
6. `npm install && npm run build`
7. ขึ้นเว็บ: ต่อ repo นี้กับ Netlify หรือ Cloudflare Pages (build command `npm run build`, publish directory `public`) หรือ `firebase deploy`

ถ้า `apiKey` ใน `src/config.js` ว่าง แอปจะทำงานโหมดทดลอง เก็บข้อมูลในเครื่องเดียว

## ติดตั้งลงมือถือ
- Android (Chrome): เปิดลิงก์ > กดปุ่ม "ติดตั้งแอป" หรือเมนู ⋮ > เพิ่มลงในหน้าจอหลัก
- iPhone (Safari): ปุ่มแชร์ > เพิ่มไปยังหน้าจอโฮม
