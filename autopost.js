#!/usr/bin/env node
/**
 * Silent Reflections — WhatsApp Channel Auto Poster
 * -------------------------------------------------
 * Logs in with WhatsApp (Baileys, same engine as CypherX) and posts text
 * to a WhatsApp Channel (@newsletter) on a daily schedule.
 *
 * Usage:
 *   node autopost.js            -> run scheduler (keeps running)
 *   node autopost.js --jid      -> print the channel JID and exit
 *   node autopost.js --now      -> post the next unsent post right now
 *   node autopost.js --test     -> send the next post to your own number (safe test)
 *   node autopost.js --status   -> show queue + last sends
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const pino = require('pino');

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'posts.json');
const STATE_PATH = path.join(ROOT, 'state.json');
const AUTH_DIR = path.join(ROOT, 'auth');

const ARGS = process.argv.slice(2);
const FLAG = (n) => ARGS.includes(`--${n}`);

const log = (...a) => console.log(`[${new Date().toISOString().slice(0, 19).replace('T', ' ')}]`, ...a);
const die = (m) => { console.error('ERROR:', m); process.exit(1); };

/* ----------------------------- config / state ---------------------------- */

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) die('posts.json nahi mila');
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  cfg.channelInvite = process.env.CHANNEL_INVITE || cfg.channelInvite;
  cfg.timezone = process.env.TZ_NAME || cfg.timezone || 'Asia/Karachi';
  cfg.times = (cfg.times || ['08:00']).filter(Boolean);
  cfg.catchUpMinutes = Number(cfg.catchUpMinutes ?? 180);
  cfg.posts = Array.isArray(cfg.posts) ? cfg.posts : [];
  if (!cfg.channelInvite) die('posts.json mein channelInvite (channel link ka code) daalein');
  return cfg;
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) return { slots: {}, sent: {} };
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    s.slots = s.slots || {};
    s.sent = s.sent || {};
    return s;
  } catch {
    return { slots: {}, sent: {} };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

/* --------------------------------- time --------------------------------- */

function tzNow(tz) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
  const hour = p.hour === '24' ? '00' : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}` };
}

const toMin = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** which slot (if any) is due right now */
function dueSlot(cfg, state) {
  const { date, time } = tzNow(cfg.timezone);
  const now = toMin(time);
  for (const slot of cfg.times) {
    const key = `${date} ${slot}`;
    if (state.slots[key]) continue;
    const start = toMin(slot);
    if (now >= start && now <= start + cfg.catchUpMinutes) return key;
  }
  return null;
}

function nextPost(cfg, state) {
  return cfg.posts.find((p) => p && p.text && !state.sent[p.id]);
}

/* -------------------------------- whatsapp ------------------------------- */

async function connect({ quiet = false } = {}) {
  const baileys = require('@whiskeysockets/baileys');
  const makeWASocket = baileys.default || baileys.makeWASocket;
  const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = baileys;

  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: quiet ? 'silent' : 'warn' }),
    browser: Browsers ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '120.0.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  sock.ev.on('creds.update', saveCreds);

  await new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; fn(v); } };

    sock.ev.on('connection.update', async (u) => {
      const { connection, lastDisconnect, qr } = u;

      if (qr && !process.env.PAIRING_NUMBER) {
        const QR = require('qrcode-terminal');
        log('QR code: WhatsApp > Settings > Linked devices > Link a device');
        QR.generate(qr, { small: true });
      }

      if (connection === 'open') {
        log('WhatsApp connected as', sock.user?.id);
        finish(resolve, sock);
      }

      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          log('Session logged out. auth/ folder delete kar ke dobara chalayein.');
          finish(reject, new Error('logged out'));
          process.exit(1);
        }
        log('Connection closed (' + code + '), 5s mein reconnect...');
        finish(reject, new Error('closed'));
      }
    });

    // pairing-code route (optional)
    if (process.env.PAIRING_NUMBER && !sock.authState.creds.registered) {
      const num = String(process.env.PAIRING_NUMBER).replace(/\D/g, '');
      setTimeout(async () => {
        try {
          const code = await sock.requestPairingCode(num);
          log('Pairing code:', code, '— WhatsApp > Linked devices > Link with phone number');
        } catch (e) { log('pairing code fail:', e.message); }
      }, 3000);
    }
  });

  return sock;
}

async function resolveJid(sock, invite, cfg) {
  // 1) explicit JID (env or posts.json) is the most reliable route
  const explicit = process.env.CHANNEL_JID || (cfg && cfg.channelJid);
  if (explicit) {
    log('Channel JID (config):', explicit);
    return explicit;
  }

  // 2) cached JID from an earlier successful lookup
  const cachePath = path.join(ROOT, 'channel-jid.txt');
  if (fs.existsSync(cachePath)) {
    const cached = fs.readFileSync(cachePath, 'utf8').trim();
    if (cached.endsWith('@newsletter')) {
      log('Channel JID (cache):', cached);
      return cached;
    }
  }

  // 3) lookup by invite code, retried because WhatsApp sometimes rejects the
  //    first query right after pairing
  const code = String(invite).trim().replace(/^.*channel\//, '').replace(/[/?#].*$/, '');
  let lastErr;
  for (let i = 1; i <= 4; i++) {
    try {
      const meta = await sock.newsletterMetadata('invite', code);
      if (meta && meta.id) {
        log('Channel:', (meta.name || meta.thread_metadata?.name?.text || '(no name)'), '->', meta.id);
        fs.writeFileSync(cachePath, meta.id);
        return meta.id;
      }
      lastErr = new Error('empty metadata');
    } catch (e) {
      lastErr = e;
    }
    log('Channel lookup try ' + i + ' fail:', lastErr.message, '- retry in ' + (i * 4) + 's');
    await new Promise((r) => setTimeout(r, i * 4000));
  }

  console.error('\n====================================================');
  console.error('Channel JID invite code se nahi mil saka (' + (lastErr && lastErr.message) + ').');
  console.error('Hal: channel ka JID khud daalein.');
  console.error('1) Apne channel mein koi bhi post forward/share karein ya');
  console.error('   "node autopost.js --list" chalayein (aap ke followed channels dikhata hai)');
  console.error('2) JID ko .env mein CHANNEL_JID=1203...@newsletter likh dein');
  console.error('====================================================\n');
  process.exit(1);
}


async function listChannels(sock) {
  // Different Baileys builds expose different helpers; try what exists.
  const tried = [];
  for (const fn of ['newsletterSubscribed', 'newsletterGetSubscribed', 'getSubscribedNewsletters']) {
    if (typeof sock[fn] === 'function') {
      try {
        const res = await sock[fn]();
        const arr = Array.isArray(res) ? res : (res && res.newsletters) || [];
        if (arr.length) {
          console.log('\nAap ke channels:');
          arr.forEach((n) => console.log(' -', n.name || n.thread_metadata?.name?.text || '(no name)', '=>', n.id));
          return;
        }
      } catch (e) { tried.push(fn + ': ' + e.message); }
    }
  }
  console.log('Channels list is Baileys build se nahi mili.', tried.join(' | '));
  console.log('Channel ka JID kisi bhi tareeqe se (e.g. whatsapp.com/channel link + web inspector) hasil karke');
  console.log('.env mein CHANNEL_JID=...@newsletter likh dein.');
}

/* --------------------------------- send --------------------------------- */

async function sendPost(sock, jid, text) {
  await sock.sendMessage(jid, { text });
}

/* --------------------------------- main --------------------------------- */

async function main() {
  const cfg = loadConfig();
  const state = loadState();

  if (FLAG('status')) {
    const pending = cfg.posts.filter((p) => p && p.text && !state.sent[p.id]);
    console.log('Channel invite :', cfg.channelInvite);
    console.log('Timezone       :', cfg.timezone);
    console.log('Daily slots    :', cfg.times.join(', '));
    console.log('Queue total    :', cfg.posts.length, '| pending:', pending.length);
    const last = Object.entries(state.sent).sort((a, b) => String(b[1]).localeCompare(String(a[1]))).slice(0, 5);
    console.log('Last sends     :', last.length ? '' : 'none');
    last.forEach(([id, at]) => console.log('  -', id, at));
    return;
  }

  const sock = await connect();
  if (FLAG('list')) {
    await listChannels(sock);
    process.exit(0);
  }
  const jid = FLAG('test') ? null : await resolveJid(sock, cfg.channelInvite, cfg);

  if (FLAG('jid')) {
    log('Channel JID mil gaya. Ab isay .env mein CHANNEL_JID ke tor par rakh sakte hain.');
    process.exit(0);
  }

  const postOnce = async (reason) => {
    const post = nextPost(cfg, state);
    if (!post) { log('Queue khali hai — posts.json mein naye posts daalein.'); return false; }
    if (FLAG('test')) {
      const self = sock.user.id.split(':')[0].split('@')[0] + '@s.whatsapp.net';
      await sendPost(sock, self, post.text);
      log('TEST: apne number par bhej diya ->', post.id);
      return true;
    }
    if (cfg.dryRun) { log('DRY RUN:', post.id, '(' + reason + ')'); return true; }
    await sendPost(sock, jid, post.text);
    state.sent[post.id] = new Date().toISOString();
    if (reason && reason !== 'manual') state.slots[reason] = { postId: post.id, at: new Date().toISOString() };
    saveState(state);
    log('POSTED to channel ->', post.id, '(' + reason + ')');
    return true;
  };

  if (FLAG('test')) { await postOnce('test'); process.exit(0); }
  if (FLAG('now')) { await postOnce('manual'); process.exit(0); }

  log('Scheduler chalu. Slots:', cfg.times.join(', '), '| TZ:', cfg.timezone);

  const tick = async () => {
    try {
      const slot = dueSlot(cfg, state);
      if (slot) await postOnce(slot);
    } catch (e) {
      log('send error:', e.message);
    }
  };

  await tick();
  setInterval(tick, 60 * 1000);
}

if (require.main === module) {
  main().catch((e) => {
    log('fatal:', e.message);
    process.exit(1);
  });
}

module.exports = { tzNow, toMin, dueSlot, nextPost, loadConfig, loadState };
