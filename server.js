const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const DEMO_HOURS = 24;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: /\.render\.com/.test(process.env.DATABASE_URL || '') ? { rejectUnauthorized: false } : false,
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS garages (
  id SERIAL PRIMARY KEY,
  data JSONB NOT NULL,
  demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  garage_id INT NOT NULL REFERENCES garages(id) ON DELETE CASCADE,
  phone TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner',
  perms JSONB,
  active BOOLEAN NOT NULL DEFAULT TRUE
);`;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '5mb' }));

/* ---------- helpers ---------- */
const H = 36e5;
const fail = (res, code, msg) => res.status(code).json({ error: msg });
const wrap = fn => (req, res) => fn(req, res).catch(e => { console.error(e); fail(res, 500, 'خطأ في الخادم'); });
const sign = (uid, hours) => jwt.sign({ uid }, SECRET, { expiresIn: hours + 'h' });

function newGarage(name, info) {
  const now = Date.now();
  return {
    name, wallet: 0, pricings: [], cars: [], expenses: [], backups: [], accountants: [],
    info: { created: now, expires: now + 30 * 864e5, ...info },
    settings: { autoPrint: false },
  };
}

function demoGarage() {
  const n = Date.now();
  const g = newGarage('كراج تجريبي', { owner: 'مستخدم تجريبي', province: 'بغداد', address: 'منطقة الخضراء' });
  g.wallet = 45000;
  g.pricings = [
    { id: 'p1', name: 'مبيت', amount: 5000, type: 'fixed', main: true },
    { id: 'p2', name: 'ساعة', amount: 1000, type: 'hourly' },
  ];
  g.cars = [
    { id: 'c1', plate: '45210', letter: 'ب', pid: 'p1', status: 'in', inAt: n - 2 * H, by: 'تجريبي' },
    { id: 'c2', plate: '18733', letter: 'ج', pid: 'p2', status: 'in', inAt: n - 3 * H, by: 'تجريبي' },
    { id: 'c3', plate: '90321', letter: 'أ', pid: 'p1', status: 'out', inAt: n - 6 * H, outAt: n - H, price: 5000, by: 'تجريبي', outBy: 'تجريبي' },
  ];
  g.expenses = [{ id: 'e1', cat: 'كهرباء', title: '', amount: 15000, at: n - 5 * H }];
  return g;
}

async function auth(req, res, next) {
  try {
    const t = (req.headers.authorization || '').replace(/^Bearer\s*/i, '');
    if (!t) return fail(res, 401, 'غير مصرح');
    const { uid } = jwt.verify(t, SECRET);
    const { rows } = await pool.query('SELECT * FROM users WHERE id=$1', [uid]);
    if (!rows[0] || !rows[0].active) return fail(res, 401, 'غير مصرح');
    req.user = rows[0];
    next();
  } catch (e) {
    fail(res, 401, 'غير مصرح');
  }
}

/* simple per-IP limiter for demo creation */
const hits = new Map();
function demoLimit(req, res, next) {
  const k = req.ip, now = Date.now();
  const list = (hits.get(k) || []).filter(t => now - t < H);
  if (list.length >= 20) return fail(res, 429, 'محاولات كثيرة، حاول لاحقاً');
  list.push(now);
  hits.set(k, list);
  next();
}

/* ---------- auth routes ---------- */
const pending = new Map(); // phone -> { reg, code, exp }

app.post('/api/register', wrap(async (req, res) => {
  const b = req.body || {};
  const phone = String(b.phone || '').trim();
  if (!b.first || !phone || !b.password || !b.garage) return fail(res, 400, 'املأ الحقول المطلوبة');
  if (String(b.password).length < 6) return fail(res, 400, 'كلمة السر يجب ألا تقل عن 6 أحرف');
  const ex = await pool.query('SELECT 1 FROM users WHERE phone=$1', [phone]);
  if (ex.rowCount) return fail(res, 400, 'رقم الهاتف مسجل مسبقاً');
  const code = String(crypto.randomInt(100000, 1000000));
  pending.set(phone, { reg: b, code, exp: Date.now() + 10 * 60e3 });
  // لا يوجد مزود واتساب بعد: الكود يُعاد في الاستجابة (وضع تجريبي)
  res.json({ ok: 1, demoCode: code });
}));

app.post('/api/verify', wrap(async (req, res) => {
  const phone = String((req.body || {}).phone || '').trim();
  const p = pending.get(phone);
  if (!p || p.exp < Date.now() || p.code !== String((req.body || {}).code || '').trim()) {
    return fail(res, 400, 'الكود غير صحيح');
  }
  pending.delete(phone);
  const b = p.reg;
  const name = [b.first, b.last].filter(Boolean).join(' ');
  const hash = await bcrypt.hash(String(b.password), 10);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const g = await client.query('INSERT INTO garages(data) VALUES($1) RETURNING id', [
      newGarage(b.garage, { owner: name, province: b.province || '', address: b.address || b.area || '' }),
    ]);
    const u = await client.query(
      "INSERT INTO users(garage_id,phone,pass_hash,name,role) VALUES($1,$2,$3,$4,'owner') RETURNING id",
      [g.rows[0].id, phone, hash, name]
    );
    await client.query('COMMIT');
    res.json({ token: sign(u.rows[0].id, 24 * 30) });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

app.post('/api/login', wrap(async (req, res) => {
  const { phone, password } = req.body || {};
  const { rows } = await pool.query('SELECT * FROM users WHERE phone=$1', [String(phone || '').trim()]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(String(password || ''), u.pass_hash))) return fail(res, 401, 'رقم الهاتف أو كلمة السر غير صحيحة');
  if (!u.active) return fail(res, 401, 'الحساب غير مفعل');
  res.json({ token: sign(u.id, 24 * 30) });
}));

/* isolated demo garage for every visitor */
app.post('/api/demo', demoLimit, wrap(async (req, res) => {
  const hash = await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 4);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const g = await client.query('INSERT INTO garages(data,demo) VALUES($1,TRUE) RETURNING id', [demoGarage()]);
    const u = await client.query(
      "INSERT INTO users(garage_id,phone,pass_hash,name,role) VALUES($1,$2,$3,'تجريبي','owner') RETURNING id",
      [g.rows[0].id, 'demo-' + crypto.randomBytes(6).toString('hex'), hash]
    );
    await client.query('COMMIT');
    res.json({ token: sign(u.rows[0].id, DEMO_HOURS) });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

/* ---------- data ---------- */
app.get('/api/data', auth, wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT data FROM garages WHERE id=$1', [req.user.garage_id]);
  const data = rows[0].data;
  // لا نرسل أي كلمات سر
  data.accountants = (data.accountants || []).map(a => ({ ...a, pass: undefined }));
  res.json({ data, role: req.user.role, perms: req.user.perms, name: req.user.name });
}));

app.post('/api/data', auth, wrap(async (req, res) => {
  const incoming = (req.body || {}).data;
  if (!incoming || typeof incoming !== 'object') return fail(res, 400, 'بيانات غير صالحة');
  const u = req.user;
  const cur = (await pool.query('SELECT data FROM garages WHERE id=$1', [u.garage_id])).rows[0].data;

  // المعلومات الحساسة يتحكم بها الخادم فقط
  incoming.info = cur.info;

  if (u.role !== 'owner') {
    // المحاسب لا يغيّر قائمة المحاسبين
    incoming.accountants = cur.accountants || [];
    await pool.query('UPDATE garages SET data=$1 WHERE id=$2', [incoming, u.garage_id]);
    return res.json({ ok: 1 });
  }

  // المالك: مزامنة المحاسبين مع جدول المستخدمين، وعدم تخزين كلمات السر داخل data
  const list = Array.isArray(incoming.accountants) ? incoming.accountants : [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const keep = [];
    for (const a of list) {
      const phone = String(a.phone || '').trim();
      if (!phone || !a.name) continue;
      keep.push(phone);
      const ex = (await client.query('SELECT id, garage_id FROM users WHERE phone=$1', [phone])).rows[0];
      if (ex && ex.garage_id !== u.garage_id) continue; // الرقم مستخدم في كراج آخر
      if (ex) {
        await client.query('UPDATE users SET name=$1, perms=$2, active=$3 WHERE id=$4', [
          a.name, a.perms || {}, a.active !== false, ex.id,
        ]);
        if (a.pass) {
          await client.query('UPDATE users SET pass_hash=$1 WHERE id=$2', [await bcrypt.hash(String(a.pass), 10), ex.id]);
        }
      } else if (a.pass) {
        await client.query(
          "INSERT INTO users(garage_id,phone,pass_hash,name,role,perms,active) VALUES($1,$2,$3,$4,'accountant',$5,$6)",
          [u.garage_id, phone, await bcrypt.hash(String(a.pass), 10), a.name, a.perms || {}, a.active !== false]
        );
      }
      delete a.pass;
    }
    await client.query("DELETE FROM users WHERE garage_id=$1 AND role='accountant' AND NOT (phone = ANY($2))", [u.garage_id, keep]);
    incoming.accountants = list.filter(a => keep.includes(String(a.phone || '').trim()));
    await client.query('UPDATE garages SET data=$1 WHERE id=$2', [incoming, u.garage_id]);
    await client.query('COMMIT');
    res.json({ ok: 1 });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

/* ---------- static (PWA + assetlinks) ---------- */
app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'allow' }));

/* ---------- boot ---------- */
async function purgeDemos() {
  await pool.query(
    "DELETE FROM garages WHERE demo AND created_at < now() - ($1 || ' hours')::interval",
    [String(DEMO_HOURS)]
  );
}

(async () => {
  await pool.query(SCHEMA);
  await purgeDemos();
  setInterval(() => purgeDemos().catch(console.error), H);
  app.listen(PORT, () => console.log('karaji on ' + PORT));
})().catch(e => { console.error(e); process.exit(1); });
