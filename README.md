# كراجي

تطبيق إدارة كراجات: واجهة PWA (في `public/`) + خادم Express + قاعدة بيانات PostgreSQL.

## التشغيل
- المتغيرات: `DATABASE_URL` (إلزامي)، `JWT_SECRET` (إلزامي في الإنتاج، يُولَّد تلقائياً في render.yaml).
- `npm install && npm start` ثم افتح `http://localhost:3000`.

## الدخول التجريبي
زر «تجربة التطبيق بدون حساب» ينشئ كراجاً تجريبياً معزولاً لكل زائر (`POST /api/demo`)، ويُحذف بعد 24 ساعة.

## النشر على Render
`render.yaml` ينشئ خدمة ويب + قاعدة بيانات Postgres.

## نشر التطبيق على Google Play (TWA)
1. انشر الموقع على Render، وانسخ نطاقه إلى `twa-manifest.json` (استبدل `REPLACE-WITH-YOUR-RENDER-HOST`).
2. `npm i -g @bubblewrap/cli` ثم `bubblewrap init --manifest=https://<host>/manifest.webmanifest` و`bubblewrap build` (يحتاج JDK وAndroid SDK، ينتج `.aab`).
3. ارفع الـ `.aab` في Google Play Console (حساب مطور 25$ مرة واحدة)، وفعّل Play App Signing.
4. انسخ بصمة SHA-256 لمفتاح التوقيع من Play Console (App integrity) إلى `public/.well-known/assetlinks.json`:
```json
[{"relation":["delegate_permission/common.handle_all_urls"],
  "target":{"namespace":"android_app","package_name":"com.karaji.app",
            "sha256_cert_fingerprints":["AA:BB:..."]}}]
```
5. أعد النشر؛ بدون هذا الملف يظهر شريط المتصفح داخل التطبيق.
