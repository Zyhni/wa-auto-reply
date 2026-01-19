// server.js
require('dotenv').config();
const fs = require('fs');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const qrcode = require('qrcode');
const path = require('path');
const session = require('express-session');
const bcrypt = require('bcrypt');

const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// ----- Config: environment overrides -----
const SESSION_SECRET = process.env.SESSION_SECRET;
const SESSION_NAME = process.env.SESSION_NAME;
const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASS = process.env.ADMIN_PASS;
const ADMIN_HASH = process.env.ADMIN_HASH || null;

// ----- Middleware -----
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// express-session (memory store OK for small single-admin app)
app.use(session({
  name: SESSION_NAME,
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    // secure: true, // enable when using HTTPS
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000 // 1 day
  }
}));

// ----- Auth middleware: protect dashboard + static except /login routes -----
const publicPrefixes = [
  '/login', '/login.html', '/login.css', '/login.js', '/favicon.ico', '/assets/', '/dokumen/'
];
function isPublicPath(urlPath) {
  if (!urlPath) return false;
  for (const p of publicPrefixes) {
    if (urlPath === p || urlPath.startsWith(p)) return true;
  }
  return false;
}
app.use((req, res, next) => {
  const url = req.path;
  if (url === '/logout' || url.startsWith('/api/') || url.startsWith('/socket.io')) {
    return next();
  }
  if (isPublicPath(url)) return next();
  const wantsIndex = (url === '/' || url === '/index.html' || url === '/dashboard' || url === '/dashboard.html');
  if (wantsIndex) {
    if (req.session && req.session.authenticated) return next();
    return res.redirect('/login.html');
  }
  if (req.session && req.session.authenticated) return next();
  if (url.endsWith('.html')) return res.redirect('/login.html');
  next();
});

// serve static public files
app.use(express.static(path.join(__dirname, 'public')));
app.use('/dokumen', express.static(path.join(__dirname, 'dokumen')));

// ----- Simple API to check session (optional) -----
app.get('/session-status', (req, res) => {
  res.json({ authenticated: !!(req.session && req.session.authenticated), user: req.session && req.session.user });
});

// ----- Login endpoint (POST) -----
app.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ ok: false, error: 'Missing credentials' });

    if (username !== ADMIN_USER) {
      return res.status(401).json({ ok: false, error: 'Invalid username or password' });
    }

    let ok = false;
    if (ADMIN_HASH) {
      ok = await bcrypt.compare(password, ADMIN_HASH);
    } else {
      ok = (password === ADMIN_PASS);
    }

    if (!ok) return res.status(401).json({ ok: false, error: 'Invalid username or password' });

    req.session.authenticated = true;
    req.session.user = ADMIN_USER;
    return res.json({ ok: true, redirect: '/' });
  } catch (err) {
    console.error('login error', err);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ----- Auth logout (destroy web session) -----
app.post('/auth/logout', (req, res) => {
  try {
    req.session.destroy(err => {
      if (err) {
        console.warn('session destroy failed', err);
        return res.status(500).json({ ok: false, error: 'Failed to destroy session' });
      }
      res.clearCookie(SESSION_NAME);
      return res.json({ ok: true });
    });
  } catch (err) {
    console.error('auth logout error', err);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// ======= Whatsapp client setup (LocalAuth untuk persistence) =======
const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: { headless: true }
});

// helper delay
const delay = ms => new Promise(res => setTimeout(res, ms));

// load media (sesuaikan path dokumen kamu)
const loadMedia = filename => {
  try { return MessageMedia.fromFilePath(path.join(__dirname, filename)); }
  catch (e) { console.warn('media not found', filename); return null; }
};
const fotoSalam = loadMedia('/dokumen/lpk2.png');
const fotoreguler = loadMedia('/dokumen/reguler.png');
const fotoonline = loadMedia('/dokumen/online.png');
const dokumendetail = loadMedia('/dokumen/detail lpk mitsu.pdf');
const dokumenonline = loadMedia('/dokumen/RINCIAN BIAYA PENDIDIKAN ONLINE LPK MITSU GAKUEN.pdf');
const dokumenreguler = loadMedia('/dokumen/RINCIAN BIAYA PENDIDIKAN REGULER LPK MITSU GAKUEN.pdf');

// keywords
const keywords = {
  kelas: ['kelas', 'kelasnya', 'class', 'paket'],
  informasi: ['informasi', 'info', 'tentang', 'detail'],
  salam: ['hai', 'halo', 'hallo', 'assalamualaikum', 'permisi'],
  reguler: ['kelas reguler', 'reguler', 'offline', 'tatap muka'],
  online: ['kelas online', 'online', 'kelas daring', 'zoom', 'onlen'],
  syarat: ['syarat', 'persyaratan', 'ketentuan', 'dokumen'],
  register: ['register', 'daftar', 'registrasi', 'regis', 'join', 'gabung', 'pendaftaran', 'daftarnya', 'masuk'],
  lokasi: ['lokasi', 'alamat', 'maps', 'tempat'],
  sosmed: ['media sosial', 'sosmed', 'instagram', 'ig', 'tiktok', 'medsos'],
  biaya: ['biaya', 'harga', 'cost', 'bayar']
};
const containsKeyword = (text, arr) => {
  const lowerText = text.toLowerCase();
  const normalizedText = lowerText
    .split(/\s+/)
    .map(word => {
      let cleanWord = word.replace(/(nya|nyo|mu|ku)$/i, '');
      cleanWord = cleanWord.replace(/[.,!?;:]$/g, '');
      return cleanWord;
    })
    .join(' ');
    
  return arr.some(k => {
    const lowerK = k.toLowerCase();
    if (lowerText.includes(lowerK)) return true;
    if (normalizedText.includes(lowerK)) return true;

    const normalizedWords = normalizedText.split(/\s+/);
    if (normalizedWords.includes(lowerK)) return true;
    if (lowerK === 'lokasi' && (lowerText.includes('dimana') || normalizedText.includes('dimana'))) {
      return true;
    }
    return false;
  });
};

// per-user state for onboarding
const users = new Map();
const userTimers = new Map();
// server snapshot state
let currentStatus = 'server_ready';
let lastQr = null;
let lastEvent = null;
let lastMessagesBuffer = [];

// NEW: whether client is authenticated/ready
let clientReady = false;

// contacts and messages store (in-memory)
const contacts = new Map();
const messagesByContact = new Map();

function ensureContact(id, name) {
  if (!contacts.has(id)) {
    contacts.set(id, { id, name: name || id.replace('@c.us',''), active: true, unread: 0, lastMsg: '' });
  } else if (name) {
    const c = contacts.get(id);
    c.name = name;
    contacts.set(id, c);
  }
  if (!messagesByContact.has(id)) messagesByContact.set(id, []);
}

function emitContactsToAll() {
  const arr = Array.from(contacts.values()).map(c => (({
    id: c.id, name: c.name, active: c.active, unread: c.unread, lastMsg: c.lastMsg
  })));
  arr.sort((a,b) => {
    const ma = messagesByContact.get(a.id) || []; const mb = messagesByContact.get(b.id) || [];
    const ta = ma.length ? (ma[ma.length-1].ts || 0) : 0;
    const tb = mb.length ? (mb[mb.length-1].ts || 0) : 0;
    return tb - ta;
  });
  io.emit('contacts', arr);
}

// ------------------------ SAFE SEND HELPERS ------------------------
async function safeSend(to, content, options = {}) {
  const page = client.pupPage || client.page || null;
  if (page) {
    try {
      await page.evaluate(() => {
        try {
          if (window.WWebJS && window.WWebJS.sendSeen && !window.__wwebjs_sendSeen_overridden) {
            window.__wwebjs_sendSeen_backup = window.WWebJS.sendSeen.toString();
            window.WWebJS.sendSeen = async () => {};
            window.__wwebjs_sendSeen_overridden = true;
          }
        } catch (e) {
          // ignore
        }
      });
    } catch (e) {
      // ignore errors overriding page
      console.warn('safeSend: override sendSeen failed (ignored)', e && e.message);
    }
  }

  try {
    const finalOptions = Object.assign({}, options, { sendSeen: false });
    // if content is MessageMedia, send as media
    if (content && typeof content === 'object' && content.constructor && content.constructor.name === 'MessageMedia') {
      await client.sendMessage(to, content, finalOptions);
    } else {
      // treat as text
      await client.sendMessage(to, content || '', finalOptions);
    }
    return true;
  } catch (e) {
    console.warn('safeSend: client.sendMessage failed', e && e.message);
    return false;
  } finally {
    // restore original sendSeen (best-effort)
    if (page) {
      try {
        await page.evaluate(() => {
          try {
            if (window.__wwebjs_sendSeen_overridden && window.__wwebjs_sendSeen_backup) {
              try {
                window.WWebJS.sendSeen = eval('(' + window.__wwebjs_sendSeen_backup + ')');
              } catch (err) {
                window.WWebJS.sendSeen = async () => {};
              }
              window.__wwebjs_sendSeen_backup = undefined;
              window.__wwebjs_sendSeen_overridden = false;
            }
          } catch (e) {
          }
        });
      } catch (e) {
        console.warn('safeSend: restore sendSeen failed (ignored)', e && e.message);
      }
    }
  }
}
// -----------------------------------------------------------------

// socket connection
io.on('connection', socket => {

  // send snapshot
  socket.emit('status', currentStatus);
  if (lastQr) {
    socket.emit('qr', { url: lastQr, expiresIn: 20 });
  }
  if (lastEvent) socket.emit('lastEvent', lastEvent);
  if (client.info) socket.emit('session_info', client.info);

  lastMessagesBuffer.slice(-100).forEach(m => socket.emit('message', m));

  emitContactsToAll();

  socket.on('get_messages', async contactId => {
    try {
      let msgs = messagesByContact.get(contactId) || [];
      if (!msgs.length) {
        try {
          const chat = await client.getChatById(contactId);
          const fetched = await chat.fetchMessages({ limit: 200 });
          msgs = fetched.reverse().map(m => ({ from: m.from, body: m.body || '', ts: m.timestamp || Date.now() }));
          messagesByContact.set(contactId, msgs);
          if (msgs.length) {
            const c = contacts.get(contactId) || {};
            c.lastMsg = msgs[msgs.length-1].body || '';
            contacts.set(contactId, c);
            emitContactsToAll();
          }
        } catch (e) {
          console.warn('fetch messages failed for', contactId, e && e.message);
        }
      }
      socket.emit('messages_for', { id: contactId, messages: msgs });
      if (contacts.has(contactId)) {
        const c = contacts.get(contactId);
        c.unread = 0;
        contacts.set(contactId, c);
        emitContactsToAll();
      }
    } catch (err) {
      console.error('get_messages error', err);
    }
  });

  socket.on('toggle_contact', ({ id, active }) => {
    if (!contacts.has(id)) return;
    const c = contacts.get(id);
    c.active = !!active;
    contacts.set(id, c);
    emitContactsToAll();
    socket.emit('toggled', { id, active: c.active });
  });
});

// whatsapp events
client.on('qr', qr => {
  qrcode.toDataURL(qr).then(url => {
    lastQr = url;
    currentStatus = 'qr';
    lastEvent = 'qr';
    const expiresIn = 20;
    io.emit('qr', { url, expiresIn });
    io.emit('status', 'qr');
  }).catch(e => console.error(e));
});

client.on('authenticated', () => {
  clientReady = true;
  currentStatus = 'authenticated'; lastEvent = 'authenticated';
  io.emit('status', 'authenticated'); io.emit('lastEvent', lastEvent);
  lastQr = null;
  io.emit('clear_qr');
});

client.on('ready', async () => {
  clientReady = true;
  currentStatus = 'ready'; lastEvent = 'ready';
  io.emit('status', 'ready'); io.emit('lastEvent', lastEvent);
  lastQr = null;
  io.emit('clear_qr');
  if (client.info) io.emit('session_info', client.info);

  try {
    const chats = await client.getChats();
    for (const chat of chats) {
      try {
        const id = chat.id._serialized;
        const name = (chat.contact && (chat.contact.pushname || chat.contact.number)) || chat.name || id;
        ensureContact(id, name);

        const fetched = await chat.fetchMessages({ limit: 30 });
        const mapped = fetched.reverse().map(m => ({ from: m.from, body: m.body || '', ts: m.timestamp || Date.now() }));
        const arr = (messagesByContact.get(id) || []).concat(mapped);
        messagesByContact.set(id, arr.slice(-500));
        if (mapped.length) {
          const c = contacts.get(id);
          c.lastMsg = mapped[mapped.length-1].body || '';
          contacts.set(id, c);
        }
      } catch (e) { /* ignore per-chat error */ }
    }
    emitContactsToAll();
  } catch (err) {
    console.error('ready: fetch chats error', err && err.message);
  }
});

client.on('auth_failure', msg => {
  clientReady = false;
  currentStatus = 'auth_failure'; lastEvent = 'auth_failure';
  io.emit('status', 'auth_failure:' + msg);
});

client.on('disconnected', reason => {
  clientReady = false;
  currentStatus = 'disconnected'; lastEvent = 'disconnected';
  io.emit('status', 'disconnected');
  client.destroy().then(() => {
    setTimeout(() => {
      try { client.initialize(); } catch (e) { console.warn('re-init after disconnect failed', e && e.message); }
    }, 600);
  }).catch(e => {
    console.warn('destroy after disconnected failed', e && e.message);
    setTimeout(() => {
      try { client.initialize(); } catch (err) { console.warn('re-init after destroy fail', err && err.message); }
    }, 800);
  });
});

// main message handler
client.on('message', async msg => {
  try {
    if (msg.fromMe) return;

    const id = msg.from;
    const body = msg.body || '';
    const ts = msg.timestamp || Date.now();

    setUserTimer(id);

    // Try to fetch contact/chat metadata but DON'T fail the whole flow if it errors.
    let pushname = null;
    try {
      const cobj = await client.getContactById(id).catch(() => null);
      if (cobj) pushname = cobj.pushname || cobj.name || cobj.number || null;
      else {
        const chatObj = await client.getChatById(id).catch(() => null);
        if (chatObj && chatObj.contact) pushname = chatObj.contact.pushname || chatObj.contact.number || null;
      }
    } catch (e) {
      console.warn('contact/chat lookup failed for', id, e && e.message);
    }

    ensureContact(id, pushname);

    const arr = messagesByContact.get(id) || [];
    arr.push({ from: id, body, ts });
    if (arr.length > 1000) arr.shift();
    messagesByContact.set(id, arr);

    const c = contacts.get(id) || {};
    c.lastMsg = body;
    if (!c.active) {
      c.unread = (c.unread || 0) + 1;
      contacts.set(id, c);
      emitContactsToAll();

      const payload = { from: id, body, ts };
      io.emit('message', payload);
      const key = `${id}-${ts}`;
      if (!lastMessagesBuffer.find(x => x._key === key)) {
        lastMessagesBuffer.push(Object.assign({ _key: key }, payload));
        if (lastMessagesBuffer.length > 1000) lastMessagesBuffer.shift();
      }
      return;
    }

    const payload = { from: id, body, ts };
    io.emit('message', payload);
    const key = `${id}-${ts}`;
    if (!lastMessagesBuffer.find(x => x._key === key)) {
      lastMessagesBuffer.push(Object.assign({ _key: key }, payload));
      if (lastMessagesBuffer.length > 1000) lastMessagesBuffer.shift();
    }

    contacts.set(id, c);
    emitContactsToAll();

    // per-user onboarding flow
    let user = users.get(id);
    if (!user) {
      users.set(id, { step: 'ASK_NAME_EMAIL' });
      setUserTimer(id);
      
      if (fotoSalam) {
        await replyTyping(msg,
          'Halo Kak 😊\nSaya *Hana* dari *LPK Mitsu Gakuen*\n\n' +
          'Sebelum lanjut, mohon sebutkan nama Kakak ya',
          fotoSalam);
      } else {
        await replyTyping(msg,
          'Halo Kak 😊\nSaya *Hana* dari *LPK Mitsu Gakuen*\n\n' +
          'Sebelum lanjut, mohon sebutkan nama Kakak ya');
      }
      return;
    }

    // if waiting name
    if (user.step === 'ASK_NAME_EMAIL') {
      const namaMatch = body.match(/nama\s*:\s*(.+)/i);
      if (!namaMatch) {
        if (/^[A-Za-z\s]{2,30}$/.test(body)) {
          user.name = body.trim();
          user.step = 'DONE';
          users.set(id, user);
          await replyTyping(msg, `Terima kasih Kak *${user.name}* 😊\n\nSilakan pilih informasi berikut:\nℹ️ Informasi\n📘 Kelas\n📄 Syarat\n📝 Register\n📍 Lokasi\n📱 Media Sosial LPK\n💰 Biaya`);
          return;
        }
        return replyTyping(msg, '❗ Format belum sesuai ya Kak\n\nGunakan format:\nNama: Nama Lengkap\nContoh: Nama: Bagas');
      }
      user.name = namaMatch[1].trim();
      user.step = 'DONE';
      users.set(id, user);
      await replyTyping(msg, `Terima kasih Kak *${user.name}* 😊\n\nSilakan pilih informasi berikut:\nℹ️ Informasi\n📘 Kelas\n📄 Syarat\n📝 Register\n📍 Lokasi\n📱 Media Sosial LPK\n💰 Biaya`);
      return;
    }

    // after onboarding: intents
    const text = (body || '').toLowerCase();
    if (containsKeyword(text, keywords.informasi)) {
      await replyTyping(msg,
        '✨ *LPK Mitsu Gakuen* ✨\n\n' +
        'LPK Mitsu Gakuen adalah lembaga pendidikan bahasa asing, khususnya *Bahasa Jepang* yang mempersiapkan peserta untuk *magang, kerja, atau kuliah di Jepang*.\n\n' +
        '📌 *Apa saja yang kamu dapatkan?*\n' +
        '• Pelatihan bahasa Jepang intensif\n' +
        '• Pembinaan attitude & budaya kerja Jepang\n' +
        '• Pendampingan hingga lulus dan penempatan\n\n' +
        '📄 Untuk detail fasilitas lengkap & pilihan bidang kerja,\n' +
        'silakan cek PDF ya kak 😊\n'
      );
      await delay(2000);
      if (dokumendetail) {
        try {
          await safeSend(msg.from, dokumendetail, { caption: '📄 *Detail Program LPK Mitsu Gakuen*' });
        } catch (pdfError) {
          console.error('Gagal mengirim PDF:', pdfError);
          await safeSend(msg.from, 'Maaf, PDF detail tidak dapat dikirim. Silakan hubungi admin untuk info lebih lanjut.');
        }
      }
      return;
    }

    if (containsKeyword(text, keywords.kelas)) {
      const userObj = users.get(id) || {};
      const name = userObj.name ? `Kak *${userObj.name}*` : 'Kak';
      return replyTyping(msg,
        'Tersedia 2 kelas yaitu Reguler dan Online\n' +
        `Kak ${name} pilih yang mana?\n\n` +
        '👉 Reguler\n' +
        '👉 Online'
      );
    }

    if (containsKeyword(text, keywords.reguler)) {
      return replyTyping(msg,
        '✨ *Kelas Reguler LPK Mitsu Gakuen* ✨\n' + 
        'Solusi Terbaik Menuju Karier di Jepang 🇯🇵\n\n' + 
        '🚀 *Ingin Bekerja ke Jepang? Mulai dari Sini!*\n' + 
        'LPK Mitsu Gakuen membuka *Pendaftaran Kelas Reguler*.\n\n' + 
        '✅ Durasi 6 bulan (Senin–Jumat)\n' + 
        '✅ Gratis asrama & makan siang\n' + 
        '✅ Gratis pra MCU\n' +
        '✅ Bimbingan kerja & job matching sampai lulus\n' + 
        '✅ Sensei bersertifikat minimal JLPT N4\n\n' + 
        '🎯 Bidang kerja:\n' + 
        'Kaigo • Konstruksi • Otomotif • Pertanian • Perhotelan dan lain-lain\n\n' + 
        '📌 *KUASAI BAHASA JEPANG, KUASAI PELUANG!*', fotoreguler
      );
    }

    if (containsKeyword(text, keywords.online)) {
      return replyTyping(msg,
        '🔥 LPK Mitsu Gakuen: Kelas Online N5 & N3 Dibuka! 🔥\n' + 
        '🇯🇵 Upgrade Level Jepang-mu Sampai N3 dari Rumah!\n\n' + 
        'LPK Mitsu Gakuen menghadirkan Kelas Online N5 dan N3 untuk pendaftaran sekarang!Kenapa harus Kelas Online Mitsu Gakuen?\n' + 
        '1. Kualitas Sensei Terjamin: Semua Sensei Kelas Online kami memiliki kualifikasi minimal JLPT N3.• Dibimbing langsung oleh Sudarta Sensei (Sertifikat JLPT N3) dan Arifin Sensei (Sertifikat JLPT N2)!.\n\n' + 
        '2. Materi Intensif: Total 24 kali pertemuan selama 3 bulan untuk kelas N5 dan N3.\n\n' + 
        '3. Solusi Karir: Cocok untuk kamu yang ingin kerja TG/Magang atau belajar sambil bekerja.', fotoonline
      );
    }

    if (containsKeyword(text, keywords.syarat)) {
      return replyTyping(msg,
        '📄 *SYARAT PENDAFTARAN*\n\n' + 
        '📁 *DOKUMEN YANG WAJIB DISIAPKAN:*\n' + 
        '• Ijazah SD, SMP, SMA/SMK\n' + 
        '• KTP\n' + '• Kartu Keluarga (KK)\n' + 
        '• Akta Kelahiran\n' + 
        '• CV / Daftar Riwayat Hidup\n' + 
        '• Pengalaman Kerja (jika ada)\n' + 
        '• Pas Foto 3x4 & 4x6 (masing-masing 3 lembar)\n' + 
        '• Surat Persetujuan Orang Tua\n\n' + 
        '👤 *PERSYARATAN UMUM:*\n' + 
        '• Pria / Wanita\n' + 
        '• Usia 18 – 28 tahun\n' + 
        '• Tinggi badan:\n' + 
        ' - Pria min. 160 cm\n' + 
        ' - Wanita min. 150 cm\n' + 
        '• Berat badan ideal\n' + 
        '• Sehat jasmani & rohani\n' + 
        '• Tidak cacat fisik & tidak buta warna\n' + 
        '• Bebas alkohol, narkotika & zat adiktif lainnya\n' + 
        '• Tidak bertato & bertindik (khusus pria)\n' + 
        '• Memiliki motivasi tinggi, pekerja keras & komitmen\n' + 
        '• Bersedia mengikuti seluruh mekanisme pendaftaran & administrasi'
      );
    }

    if (containsKeyword(text, keywords.lokasi)) {
      return replyTyping(msg, 'https://maps.app.goo.gl/inrjb1fMithkc3AS8\n\n' + 'Dukuh lokojoyo Desa Banyuputih Kecamatan Banyuputih, Batang, Jawa Tengah, Indonesia');
    }

    if (containsKeyword(text, keywords.sosmed)) {
      return replyTyping(msg, 'IG: https://www.instagram.com/lpk_mitsugakuen/\n\n ' + 
        'Tiktok: https://www.tiktok.com/@marketing_mitsugakuen'
      );
    }

    if (containsKeyword(text, keywords.register)) {
      return replyTyping(msg, 
        'Berikut *Link* pendaftaran LPK MITSU GAKUEN:\n\n ' + 
        '📚 Reguler :\n' +
        'https://forms.gle/MwAvg4uCja7KnJLs5\n\n' +
        '🌐 Online :\n' +
        'https://forms.gle/hSZXoGTCuss6w2sS9'
      );
    }

    if (containsKeyword(text, keywords.biaya)) {
      await replyTyping(msg,
        'Berikut biaya dari *LPK MITSU GAKUEN* 🎌\n\n' +
        'Pendidikan Online :\n' +
        'Biaya Pendaftran Admin: Rp 250.000,- (Dua ratus Lima Puluh Ribu Rupiah)\nBiaya Pendidikan Kelas N3: Rp 3.000.000,- (Tiga Juta Rupiah)\nBiaya Pendidikan Kelas N5: Rp 2.500.000,- (Dua Juta Lima Ratus Ribu Rupiah)\n\n' +
        'Pendidikan Reguler :\n' +
        'Biaya Pendaftaran Admin: Rp 500.000,- (Lima Ratus Ribu Rupiah) \nTotal Biaya Pendidikan: Rp 7.500.000,- (Tujuh Juta Lima Ratus Ribu Rupiah)\n\n' +
        'Rincian biaya cek PDF terlampir ya kak 😊'
      );
      await delay(2000);
      if (dokumenreguler) {
        await safeSend(msg.from, dokumenreguler, { caption: 'Rincian biaya reguler' });
        await delay(1000);
      }
      if (dokumenonline) {
        await safeSend(msg.from, dokumenonline, { caption: 'Rincian biaya online' });
      }
      return;
    }

    // fallback
    await replyTyping(msg, 'Team Hana akan menjawab pertanyaan Kakak 🙏');

  } catch (err) {
    console.error('message handler error', err && err.stack ? err.stack : err);
  }
});

// replyTyping helper (gunakan safeSend untuk fallback)
async function replyTyping(msg, text, media = null) {
  try {
    let chat = null;
    try {
      chat = await msg.getChat();
    } catch (e) {
      console.warn('replyTyping: msg.getChat() failed -> will fallback', e && e.message);
    }

    if (chat && typeof chat.sendStateTyping === 'function') {
      try {
        await chat.sendStateTyping();
        await delay(Math.floor(Math.random() * 4000) + 3000);
      } catch (e) {
        console.warn('replyTyping: chat.sendStateTyping() failed (ignored)', e && e.message);
      }
    } else {
      await delay(500 + Math.floor(Math.random() * 3000));
    }

    if (media) {
      try {
        // try chat.sendMessage first (with sendSeen:false)
        if (chat && typeof chat.sendMessage === 'function') {
          try {
            await chat.sendMessage(media, { caption: text, sendSeen: false });
            return;
          } catch (err) {
            console.warn('replyTyping: chat.sendMessage media failed -> will try safeSend', err && err.message);
          }
        }
        // fallback to safeSend (safe override)
        const ok = await safeSend(msg.from, media, { caption: text });
        if (ok) return;
      } catch (e) {
        console.warn('replyTyping: sending media failed, trying text fallback', e && e.message);
      }
    }

    // try msg.reply text
    try {
      await msg.reply(text, undefined, { sendSeen: false });
      return;
    } catch (e) {
      console.warn('replyTyping: msg.reply() failed, fallback to safeSend()', e && e.message);
      try {
        await safeSend(msg.from, text);
        return;
      } catch (err) {
        console.error('replyTyping: final fallback failed (will ignore)', err && err.message);
      }
    }
  } catch (e) {
    console.error('replyTyping error (unexpected):', e && e.stack ? e.stack : e);
  }
}

function setUserTimer(userId) {
  if (userTimers.has(userId)) {
    clearTimeout(userTimers.get(userId));
  }
  
  const timer = setTimeout(async () => {
    try {
      const contact = contacts.get(userId);
      if (contact && !contact.active) {
        users.delete(userId);
        userTimers.delete(userId);
        return;
      }

      // use safeSend for timeout message
      await safeSend(userId, 
        'Terimakasih telah menghubungi LPK Mitsu Gakuen 🎌. Silahkan tanya pertanyaan terkait kami.'
      );

      users.delete(userId);
    } catch (e) {
      console.error('Gagal mengirim pesan timeout ke', userId, e);
    } finally {
      userTimers.delete(userId);
    }
  }, 600000); // 10 menit

  userTimers.set(userId, timer);
}

// safer logout route: avoid calling puppeteer methods when already destroyed
app.post('/logout', async (req, res) => {
  try {
    console.log('Logout requested from frontend');
    io.emit('status', 'logging_out');
    lastEvent = 'logging_out';
    currentStatus = 'logging_out';

    if (!clientReady && !(client && client.info)) {
      console.log('Logout requested but client already not authenticated / not ready.');
      const authDir = path.join(__dirname, '.wwebjs_auth');
      try {
        if (fs.existsSync(authDir)) {
          fs.rmSync(authDir, { recursive: true, force: true });
          console.log('.wwebjs_auth removed (already logged out)');
        }
      } catch (e) {
        console.warn('Failed to remove .wwebjs_auth:', e && e.message);
      }
      try { await client.destroy(); console.log('client.destroy() ok (already logged out)'); } catch(e){ /* ignore */ }
      clientReady = false;
      await delay(400);
      try {
        client.initialize();
        currentStatus = 'server_ready';
        lastEvent = 'server_ready';
        io.emit('status', 'server_ready');
        io.emit('lastEvent', lastEvent);
      } catch (e) {
        console.warn('Re-init after already-logged-out failed:', e && e.message);
      }
      return res.json({ ok: true, status: 'already_logged_out' });
    }

    try {
      if (client && client.info && clientReady) {
        await client.logout();
        console.log('client.logout() ok');
      } else {
        console.log('client not ready or no session info; skipping client.logout()');
      }
    } catch (e) {
      console.warn('client.logout() failed (ignored):', e && e.message || e);
    }

    try {
      await client.destroy();
      console.log('client.destroy() ok');
    } catch (e) {
      console.warn('client.destroy() failed (ignored):', e && e.message);
    }

    const authDir = path.join(__dirname, '.wwebjs_auth');
    try {
      if (fs.existsSync(authDir)) {
        fs.rmSync(authDir, { recursive: true, force: true });
        console.log('.wwebjs_auth removed');
      }
    } catch (e) {
      console.warn('Failed to remove .wwebjs_auth:', e && e.message);
    }

    await delay(600);

    try {
      client.initialize();
      clientReady = false;
      currentStatus = 'server_ready';
      lastEvent = 'server_ready';
      io.emit('status', 'server_ready');
      io.emit('lastEvent', lastEvent);
      lastQr = null;
      io.emit('clear_qr');
    } catch (e) {
      console.error('Re-initialize client failed (ignored):', e && e.message);
    }

    return res.json({ ok: true, status: 'logged_out' });
  } catch (err) {
    console.error('Logout endpoint error:', err && err.stack ? err.stack : err);
    return res.status(500).json({ ok: false, error: String(err) });
  }
});

// start
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  client.initialize();
});
