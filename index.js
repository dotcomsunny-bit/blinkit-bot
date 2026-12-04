const express = require('express');
const admin = require('firebase-admin');
const app = express();
app.use(express.json());

let configs = [];
let apps = {};

try { configs = JSON.parse(process.env.FIREBASE_RTDB_CONFIGS || '[]'); } catch (e) { console.log("JSON Error"); }

configs.forEach(cfg => {
  if (!cfg.id || !cfg.databaseURL) return;
  try {
    apps[cfg.id] = admin.initializeApp(
      { credential: admin.credential.cert(cfg.serviceAccount), databaseURL: cfg.databaseURL },
      `rtdb_${cfg.id}`
    );
  } catch (e) { console.log(`❌ Error: ${e.message}`); }
});

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOWED = (process.env.ALLOWED_CHAT_IDS || '').split(',').map(s => s.trim()).filter(Boolean);

async function tg(method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  return res.json();
}

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const fmtMoney = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const normalizePhone = (input) => {
  let p = String(input || '').trim().replace(/[^\d+]/g, '');
  if (p.startsWith('+')) return p;
  if (p.startsWith('91') && p.length === 12) return '+' + p;
  if (p.length === 10) return '+91' + p;
  return '+' + p;
}

async function lookupOne(cfg, app, keys) {
  const db = app.database(cfg.databaseURL);
  let userData = null;
  for (const k of keys) { const snap = await db.ref(`users/${k}`).once('value'); if (snap.exists()) { userData = snap.val(); break; } }
  if (!userData) return { databaseName: cfg.name || cfg.id, registered: false, orders: [], totalSpent: 0 };
  let ordersData = null;
  for (const k of keys) { const snap = await db.ref(`orders/${k}`).once('value'); if (snap.exists()) { ordersData = snap.val(); break; } }
  const orders = ordersData ? Object.entries(ordersData).map(([id, v]) => ({ id, order_desc: v.order_desc || 'Blanket Order', amount: Number(v.amount || 0), is_delivered: v.is_delivered === true })) : [];
  return { databaseName: cfg.name || cfg.id, registered: true, name: userData.name || null, orders, totalSpent: orders.reduce((s, o) => s + o.amount, 0) };
}

async function checkAll(phone) {
  const normalized = normalizePhone(phone); const keys = [normalized, normalized.replace('+', '')];
  const results = await Promise.all(configs.map(async cfg => {
    const app = apps[cfg.id]; if (!app) return { databaseName: cfg.name || cfg.id, error: 'Not init' };
    try { return await lookupOne(cfg, app, keys); } catch (e) { return { databaseName: cfg.name || cfg.id, error: e.message }; }
  }));
  const reg = results.filter(r => r.registered);
  return { phoneNumber: normalized, databases: results, summary: { totalDatabases: results.length, registeredIn: reg.length, totalOrders: reg.reduce((s, r) => s + (r.orders?.length || 0), 0), totalSpent: reg.reduce((s, r) => s + (r.totalSpent || 0), 0) } };
}

app.post(`/webhook`, async (req, res) => {
  const msg = req.body.message || req.body.edited_message;
  if (!msg || !msg.text) return res.sendStatus(200);
  const chatId = msg.chat.id; const text = String(msg.text).trim();

  if (text === '/chatid') { await tg('sendMessage', { chat_id: chatId, text: `🆔 Chat ID: <code>${chatId}</code>`, parse_mode: 'HTML' }); return res.sendStatus(200); }
  if (ALLOWED.length === 0) { await tg('sendMessage', { chat_id: chatId, text: `⚙️ Chat ID: <code>${chatId}</code>`, parse_mode: 'HTML' }); return res.sendStatus(200); }
  if (!ALLOWED.includes(String(chatId))) { await tg('sendMessage', { chat_id: chatId, text: `⛔ Unauthorized`, parse_mode: 'HTML' }); return res.sendStatus(200); }
  if (text === '/start' || text === '/help') { await tg('sendMessage', { chat_id: chatId, text: `🧣 <b>Blinkit Bot</b>\n\nNumber bhejein.`, parse_mode: 'HTML' }); return res.sendStatus(200); }

  let phone = text.startsWith('/check') ? text.slice(6).trim() : text;
  await tg('sendChatAction', { chat_id: chatId, action: 'typing' });
  const result = await checkAll(phone);
  
  let reply = `📱 <b>${result.phoneNumber}</b>\n━━━━━━━━━━━━━━━━━━\n`;
  result.databases.forEach(db => {
    if (!db.registered) { reply += `❌ <b>${db.databaseName}</b>\nNot registered\n\n`; return; }
    reply += `✅ <b>${db.databaseName}</b>\n👤 ${db.name || 'Unknown'}\n📦 ${db.orders.length} orders · 💰 ${fmtMoney(db.totalSpent)}\n\n`;
  });
  reply += `📊 <b>Summary:</b> ${result.summary.registeredIn}/${result.summary.totalDatabases} databases`;

  await tg('sendMessage', { chat_id: chatId, text: reply, parse_mode: 'HTML' });
  res.sendStatus(200);
});

app.get('/', (req, res) => res.send('Bot is running!'));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running`));
