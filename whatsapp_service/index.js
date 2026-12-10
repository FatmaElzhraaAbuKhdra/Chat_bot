'use strict';

/**
 * JustClick WhatsApp Gateway — Duet Edition
 * ──────────────────────────────────────────
 * Channels WhatsApp ↔ FastAPI pipeline via Baileys.
 *
 * Duet-inspired features:
 *   • Smart suggestions  — 3 related questions after every answer
 *   • Commands           — /help, /مساعدة, /تنبيهات, /alerts
 *   • WhatsApp markdown  — bold numbers for quick scanning
 *   • Voice notes        — optional OGG audio reply via edge-tts
 *
 * ENV (docker-compose.override.yml / .env):
 *   FASTAPI_URL       FastAPI internal URL  (default: http://app:8000)
 *   WA_SERVICE_JWT    Pre-generated JWT for /api/chat   (required)
 *   WA_SECRET         Shared secret for /api/tts        (required)
 *   TTS_ENABLED       "true" to send voice notes        (default: false)
 *   TTS_VOICE         ar | ar-f | en                    (default: ar)
 *   QR_PORT           HTTP port for QR viewer           (default: 3001)
 *   COMPANY_CODE      Default company                   (default: "1")
 *   FISCAL_YEAR       Default fiscal year               (default: "2024")
 */

const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');
const express = require('express');
const qrcode  = require('qrcode');
const axios   = require('axios');
const pino    = require('pino');

// ── Config ────────────────────────────────────────────────────────────────────
const FASTAPI_URL  = process.env.FASTAPI_URL   || 'http://app:8000';
const SERVICE_JWT  = process.env.WA_SERVICE_JWT || '';
const WA_SECRET    = process.env.WA_SECRET      || '';
const TTS_ENABLED  = process.env.TTS_ENABLED    === 'true';
const TTS_VOICE    = process.env.TTS_VOICE      || 'ar';
const QR_PORT      = parseInt(process.env.QR_PORT || '3001', 10);
const COMPANY_CODE = process.env.COMPANY_CODE   || '1';
const FISCAL_YEAR  = process.env.FISCAL_YEAR    || '2024';
const SESSION_DIR  = './wa_session';

// ── State ─────────────────────────────────────────────────────────────────────
let currentQR   = null;
let isConnected = false;

// ── QR HTTP Server ────────────────────────────────────────────────────────────
const qrApp = express();

qrApp.get('/qr', async (_req, res) => {
  res.set('Content-Type', 'text/html; charset=utf-8');
  if (isConnected) {
    return res.send(`<html><body style="text-align:center;font-family:Arial;padding:40px">
      <h2 style="color:#22c55e">✅ WhatsApp متصل بنجاح!</h2>
      <p>البوت شغال ويستقبل الرسائل.</p>
    </body></html>`);
  }
  if (!currentQR) {
    return res.send(`<html><body style="text-align:center;font-family:Arial;padding:40px">
      <h2>⏳ جاري توليد QR Code...</h2>
      <script>setTimeout(()=>location.reload(), 4000)</script>
    </body></html>`);
  }
  const qrImg = await qrcode.toDataURL(currentQR, { width: 320 });
  res.send(`<html><head><meta charset="utf-8"></head>
  <body style="text-align:center;font-family:Arial;padding:40px;background:#f9fafb">
    <h2 style="color:#1e3a5f">📱 امسح QR Code لتوصيل WhatsApp</h2>
    <p>افتح WhatsApp ← الأجهزة المرتبطة ← ربط جهاز</p>
    <img src="${qrImg}" style="border:4px solid #e5e7eb;border-radius:12px;padding:12px;background:#fff">
    <p style="color:#9ca3af;font-size:13px">يتجدد تلقائياً كل 30 ثانية</p>
    <script>setTimeout(()=>location.reload(), 30000)</script>
  </body></html>`);
});

qrApp.get('/health', (_req, res) => res.json({ connected: isConnected }));
qrApp.listen(QR_PORT, '0.0.0.0', () =>
  console.log(`[WA-QR] Server → http://localhost:${QR_PORT}/qr`));

// ── FastAPI Helpers ───────────────────────────────────────────────────────────
async function askPipeline(question, sessionId) {
  const resp = await axios.post(
    `${FASTAPI_URL}/api/chat`,
    {
      question,
      session_id: sessionId,
      company_code: COMPANY_CODE,
      fiscal_year: FISCAL_YEAR,
      user_id: sessionId,
    },
    {
      headers: { Authorization: `Bearer ${SERVICE_JWT}`, 'Content-Type': 'application/json' },
      timeout: 90_000,
    },
  );
  return {
    answer:      resp.data?.answer      || 'عذراً، لم أستطع معالجة السؤال',
    suggestions: resp.data?.suggestions || [],
  };
}

async function fetchTTS(text) {
  const resp = await axios.post(
    `${FASTAPI_URL}/api/tts`,
    { text, voice: TTS_VOICE },
    {
      headers: { 'X-Service-Secret': WA_SECRET, 'Content-Type': 'application/json' },
      responseType: 'arraybuffer',
      timeout: 30_000,
    },
  );
  return Buffer.from(resp.data);
}

// ── Duet Features ─────────────────────────────────────────────────────────────

/** Bold numbers in the answer so key figures stand out in WhatsApp. */
function formatForWhatsApp(text) {
  return text
    .replace(/\b(\d[\d,\.]+)\b/g, '*$1*')
    .trim();
}

/** Append up to 3 AI-suggested follow-up questions after the answer. */
function buildSuggestionsFooter(suggestions = []) {
  if (!suggestions.length) return '';
  const lines = suggestions.slice(0, 3)
    .map((s, i) => `  ${i + 1}. ${s}`)
    .join('\n');
  return `\n\n📌 *اسأل أيضاً:*\n${lines}`;
}

// Commands
async function handleHelp(sock, jid) {
  await sock.sendMessage(jid, {
    text: [
      '*🤖 JustClick AI — المساعد الذكي*',
      '',
      'اكتب سؤالك مباشرة أو استخدم أحد الأوامر:',
      '',
      '• /مساعدة — هذه القائمة',
      '• /تنبيهات — التنبيهات النشطة',
      '',
      '*أمثلة على الأسئلة:*',
      '• ما إجمالي المبيعات هذا الشهر؟',
      '• أعطني تقرير الفروع',
      '• كم عدد الفواتير المفتوحة؟',
      '• مقارنة المبيعات بالشهر الماضي',
    ].join('\n'),
  });
}

async function handleAlerts(sock, jid) {
  try {
    const resp = await axios.get(`${FASTAPI_URL}/api/proactive/alerts`, {
      headers: { Authorization: `Bearer ${SERVICE_JWT}` },
      timeout: 15_000,
    });
    const alerts = resp.data?.alerts || [];
    if (!alerts.length) {
      await sock.sendMessage(jid, { text: '✅ لا توجد تنبيهات نشطة حالياً' });
      return;
    }
    const lines = alerts
      .slice(0, 5)
      .map(a => `⚠️ ${a.message || a.title || JSON.stringify(a)}`);
    await sock.sendMessage(jid, {
      text: `*🔔 التنبيهات النشطة (${alerts.length}):*\n\n${lines.join('\n')}`,
    });
  } catch (err) {
    console.warn('[WA] Alerts fetch error:', err.message);
    await sock.sendMessage(jid, { text: '⚠️ تعذّر جلب التنبيهات' });
  }
}

const COMMAND_MAP = {
  '/help':    handleHelp,
  '/مساعدة':  handleHelp,
  '/alerts':  handleAlerts,
  '/تنبيهات': handleAlerts,
};

// ── WhatsApp Bot ──────────────────────────────────────────────────────────────
async function startBot() {
  const { state, saveCreds }  = await useMultiFileAuthState(SESSION_DIR);
  const { version }           = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: true,
    browser: ['JustClick AI', 'Chrome', '1.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      currentQR = qr;
      console.log(`[WA] QR ready → http://localhost:${QR_PORT}/qr`);
    }
    if (connection === 'open') {
      isConnected = true;
      currentQR   = null;
      console.log('[WA] ✅ Connected to WhatsApp!');
    }
    if (connection === 'close') {
      isConnected = false;
      const code  = lastDisconnect?.error?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut) {
        console.log('[WA] Reconnecting in 5s...');
        setTimeout(startBot, 5_000);
      } else {
        console.error('[WA] Logged out — delete wa_session/ and restart to re-link');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (msg.key.fromMe || !msg.message) continue;

      const jid  = msg.key.remoteJid;
      const text = (
        msg.message?.conversation
        || msg.message?.extendedTextMessage?.text
        || ''
      ).trim();

      if (!text) continue;

      const sessionId = `wa_${jid.replace(/[@.]/g, '_')}`;
      console.log(`[WA] ← ${jid.split('@')[0]} | ${text.substring(0, 80)}`);

      // ── Command routing ──────────────────────────────────────────────────
      const cmd = text.split(' ')[0].toLowerCase();
      if (COMMAND_MAP[cmd]) {
        try {
          await COMMAND_MAP[cmd](sock, jid);
        } catch (e) {
          console.error('[WA] Command error:', e.message);
        }
        continue;
      }

      // ── Pipeline ─────────────────────────────────────────────────────────
      try {
        await sock.sendPresenceUpdate('composing', jid);

        const { answer, suggestions } = await askPipeline(text, sessionId);

        const formatted = formatForWhatsApp(answer) + buildSuggestionsFooter(suggestions);
        await sock.sendMessage(jid, { text: formatted });
        console.log(`[WA] → ${jid.split('@')[0]} | ${answer.substring(0, 80)}`);

        // ── Voice note (Duet: respond naturally) ─────────────────────────
        if (TTS_ENABLED && answer.length > 0) {
          try {
            const audioBuffer = await fetchTTS(answer);
            await sock.sendMessage(jid, {
              audio: audioBuffer,
              mimetype: 'audio/ogg; codecs=opus',
              ptt: true,
            });
            console.log(`[WA] 🔊 Voice note sent (${(audioBuffer.length / 1024).toFixed(1)} KB)`);
          } catch (ttsErr) {
            console.warn('[WA] TTS skipped:', ttsErr.message);
          }
        }

      } catch (err) {
        console.error('[WA] Pipeline error:', err.message);
        await sock.sendMessage(jid, { text: '⚠️ حدث خطأ، يرجى المحاولة مرة أخرى' });
      }
    }
  });
}

// ── Startup ───────────────────────────────────────────────────────────────────
if (!SERVICE_JWT) {
  console.error('[WA] FATAL: WA_SERVICE_JWT not set. Run: docker compose exec app python3 scripts/gen_wa_token.py');
  process.exit(1);
}

startBot().catch(err => {
  console.error('[WA] Startup failed:', err);
  process.exit(1);
});
