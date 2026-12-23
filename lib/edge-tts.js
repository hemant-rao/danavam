/**
 * Edge TTS — Microsoft Edge's online "read aloud" voices, with no extra
 * dependency.
 *
 * Why: the browser's own `speechSynthesis` voices sound flat, and on many
 * Windows machines there is only one usable English voice. Edge's neural
 * voices sound far better and cover ~100 languages, which is what Jarvis
 * Studio needs to answer in the language the user spoke.
 *
 * How: this talks the same WebSocket protocol Edge's "Read aloud" uses, over a
 * handshake this file makes itself with `https`. Node's own global WebSocket
 * cannot be used here: the service answers 403 unless the request carries
 * Edge's `Origin` and `User-Agent`, and those are forbidden header names that
 * the fetch-based client silently drops. The framing needed for one short,
 * one-shot synthesis is small, so it lives in `openSocket` below and no
 * WebSocket library is installed.
 *
 *   1. `secMsGec()` derives the DRM token the service has required since 2024:
 *      SHA-256 of (Windows file-time ticks rounded down to 5 minutes) plus the
 *      public trusted-client token.
 *   2. `synthesize()` opens the socket, sends a `speech.config` frame and an
 *      `ssml` frame, then collects the binary audio frames until `turn.end`.
 *   3. `listVoices()` reads the public voice list and caches it in memory.
 *
 * Nothing here is required: every caller must keep working when the network is
 * down. `synthesize` rejects, the Studio server answers 503, and the page
 * falls back to the browser's own voice.
 *
 * Privacy: the text that is spoken is sent to Microsoft, exactly as Edge's own
 * read-aloud does. Jarvis Studio only calls this when the user chose the Edge
 * voice engine, and the setting says so.
 */

const crypto = require('crypto');
const https = require('https');

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM_FULL_VERSION = '130.0.2849.68';
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0];
const SEC_MS_GEC_VERSION = `1-${CHROMIUM_FULL_VERSION}`;
// Synthesis and the voice list live on different hosts since late 2026:
// `speech.platform.bing.com` still serves the voice list but answers 403 to
// the synthesis handshake, and the new host answers 403 for the voice list.
// The new host also wants the public token as `Ocp-Apim-Subscription-Key`
// rather than `TrustedClientToken`. Both still need the `Sec-MS-GEC` token.
const BASE_WSS = 'wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1';
const BASE_VOICES = 'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list';
const ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
  + `Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`;

// The audio the service returns. 24 kHz mono MP3 plays in every browser and is
// small enough to hold in memory for one answer.
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

/** One spoken answer. Longer text is refused rather than silently cut. */
const MAX_TEXT_CHARS = 3000;
/** A whole synthesis, including the connection. */
const DEFAULT_TIMEOUT_MS = 20000;
/** The voice list changes rarely; six hours is plenty. */
const VOICES_TTL_MS = 6 * 60 * 60 * 1000;
/** One answer's audio. 24 kHz MP3 is ~6 KB/s, so this is minutes of speech. */
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;

// Windows file time starts in 1601; Unix time starts in 1970.
const WIN_EPOCH_SECONDS = 11644473600n;
// One second is 10,000,000 ticks of 100 ns.
const TICKS_PER_SECOND = 10000000n;

/**
 * A small list used when the live voice list cannot be fetched, so the
 * settings panel still offers a usable choice of languages offline. The live
 * list replaces it as soon as one request succeeds.
 */
const BUILTIN_VOICES = [
  { shortName: 'en-IN-PrabhatNeural', locale: 'en-IN', gender: 'Male', friendlyName: 'Prabhat' },
  { shortName: 'en-IN-NeerjaNeural', locale: 'en-IN', gender: 'Female', friendlyName: 'Neerja' },
  { shortName: 'en-US-GuyNeural', locale: 'en-US', gender: 'Male', friendlyName: 'Guy' },
  { shortName: 'en-US-AriaNeural', locale: 'en-US', gender: 'Female', friendlyName: 'Aria' },
  { shortName: 'en-US-ChristopherNeural', locale: 'en-US', gender: 'Male', friendlyName: 'Christopher' },
  { shortName: 'en-GB-RyanNeural', locale: 'en-GB', gender: 'Male', friendlyName: 'Ryan' },
  { shortName: 'en-GB-SoniaNeural', locale: 'en-GB', gender: 'Female', friendlyName: 'Sonia' },
  { shortName: 'en-AU-WilliamNeural', locale: 'en-AU', gender: 'Male', friendlyName: 'William' },
  { shortName: 'hi-IN-MadhurNeural', locale: 'hi-IN', gender: 'Male', friendlyName: 'Madhur' },
  { shortName: 'hi-IN-SwaraNeural', locale: 'hi-IN', gender: 'Female', friendlyName: 'Swara' },
  { shortName: 'mr-IN-ManoharNeural', locale: 'mr-IN', gender: 'Male', friendlyName: 'Manohar' },
  { shortName: 'bn-IN-BashkarNeural', locale: 'bn-IN', gender: 'Male', friendlyName: 'Bashkar' },
  { shortName: 'ta-IN-ValluvarNeural', locale: 'ta-IN', gender: 'Male', friendlyName: 'Valluvar' },
  { shortName: 'te-IN-MohanNeural', locale: 'te-IN', gender: 'Male', friendlyName: 'Mohan' },
  { shortName: 'gu-IN-NiranjanNeural', locale: 'gu-IN', gender: 'Male', friendlyName: 'Niranjan' },
  { shortName: 'kn-IN-GaganNeural', locale: 'kn-IN', gender: 'Male', friendlyName: 'Gagan' },
  { shortName: 'ml-IN-MidhunNeural', locale: 'ml-IN', gender: 'Male', friendlyName: 'Midhun' },
  { shortName: 'ur-IN-SalmanNeural', locale: 'ur-IN', gender: 'Male', friendlyName: 'Salman' },
  { shortName: 'es-ES-AlvaroNeural', locale: 'es-ES', gender: 'Male', friendlyName: 'Alvaro' },
  { shortName: 'fr-FR-HenriNeural', locale: 'fr-FR', gender: 'Male', friendlyName: 'Henri' },
  { shortName: 'de-DE-ConradNeural', locale: 'de-DE', gender: 'Male', friendlyName: 'Conrad' },
  { shortName: 'it-IT-DiegoNeural', locale: 'it-IT', gender: 'Male', friendlyName: 'Diego' },
  { shortName: 'pt-BR-AntonioNeural', locale: 'pt-BR', gender: 'Male', friendlyName: 'Antonio' },
  { shortName: 'ru-RU-DmitryNeural', locale: 'ru-RU', gender: 'Male', friendlyName: 'Dmitry' },
  { shortName: 'ja-JP-KeitaNeural', locale: 'ja-JP', gender: 'Male', friendlyName: 'Keita' },
  { shortName: 'ko-KR-InJoonNeural', locale: 'ko-KR', gender: 'Male', friendlyName: 'InJoon' },
  { shortName: 'zh-CN-YunxiNeural', locale: 'zh-CN', gender: 'Male', friendlyName: 'Yunxi' },
  { shortName: 'ar-SA-HamedNeural', locale: 'ar-SA', gender: 'Male', friendlyName: 'Hamed' },
  { shortName: 'tr-TR-AhmetNeural', locale: 'tr-TR', gender: 'Male', friendlyName: 'Ahmet' },
  { shortName: 'id-ID-ArdiNeural', locale: 'id-ID', gender: 'Male', friendlyName: 'Ardi' },
  { shortName: 'vi-VN-NamMinhNeural', locale: 'vi-VN', gender: 'Male', friendlyName: 'NamMinh' },
  { shortName: 'th-TH-NiwatNeural', locale: 'th-TH', gender: 'Male', friendlyName: 'Niwat' },
  { shortName: 'nl-NL-MaartenNeural', locale: 'nl-NL', gender: 'Male', friendlyName: 'Maarten' }
];

/** The voice used when nothing else matches. */
const DEFAULT_VOICE = 'en-IN-PrabhatNeural';

let voicesCache = { at: 0, voices: null, source: 'builtin' };

/**
 * The `Sec-MS-GEC` token the service requires. It is a SHA-256 of the current
 * Windows file-time ticks, rounded down to a 5-minute boundary, followed by
 * the public trusted-client token. The rounding is what lets the server check
 * it without a shared nonce, and it is why a clock that is minutes out makes
 * every request fail with 401.
 */
function secMsGec(nowMs = Date.now()) {
  const seconds = BigInt(Math.floor(nowMs / 1000)) + WIN_EPOCH_SECONDS;
  const rounded = seconds - (seconds % 300n);
  const ticks = rounded * TICKS_PER_SECOND;
  return crypto.createHash('sha256').update(`${ticks}${TRUSTED_CLIENT_TOKEN}`, 'utf8').digest('hex').toUpperCase();
}

/** The query string every endpoint needs: the client token plus the DRM token. */
function authParams(nowMs = Date.now(), { subscriptionKey = false } = {}) {
  return new URLSearchParams({
    [subscriptionKey ? 'Ocp-Apim-Subscription-Key' : 'TrustedClientToken']: TRUSTED_CLIENT_TOKEN,
    'Sec-MS-GEC': secMsGec(nowMs),
    'Sec-MS-GEC-Version': SEC_MS_GEC_VERSION
  });
}

function browserHeaders() {
  return {
    'Pragma': 'no-cache',
    'Cache-Control': 'no-cache',
    'Origin': ORIGIN,
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': USER_AGENT
  };
}

/** The timestamp format the protocol's text frames use. */
function timestamp(nowMs = Date.now()) {
  return new Date(nowMs).toString().replace(/\(.*\)$/, '(Coordinated Universal Time)');
}

function escapeXml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // Control characters make the service close the socket without a reason.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ');
}

/** A speech rate of 1.0 is "+0%", 1.25 is "+25%", 0.9 is "-10%". */
function ratePercent(rate) {
  const value = Number(rate);
  const safe = Number.isFinite(value) ? Math.min(2, Math.max(0.5, value)) : 1;
  const percent = Math.round((safe - 1) * 100);
  return `${percent >= 0 ? '+' : ''}${percent}%`;
}

function pitchHz(pitch) {
  const value = Number(pitch);
  const safe = Number.isFinite(value) ? Math.min(50, Math.max(-50, value)) : 0;
  return `${safe >= 0 ? '+' : ''}${Math.round(safe)}Hz`;
}

/** The locale part of a voice short name: `hi-IN-MadhurNeural` → `hi-IN`. */
function localeOf(shortName) {
  const parts = String(shortName || '').split('-');
  return parts.length >= 2 ? `${parts[0]}-${parts[1]}` : '';
}

function buildSSML({ text, voice = DEFAULT_VOICE, rate = 1, pitch = 0, volume = '+0%' }) {
  const lang = localeOf(voice) || 'en-US';
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'>`
    + `<voice name='${escapeXml(voice)}'>`
    + `<prosody pitch='${pitchHz(pitch)}' rate='${ratePercent(rate)}' volume='${volume}'>`
    + escapeXml(text)
    + '</prosody></voice></speak>';
}

function configMessage(nowMs = Date.now()) {
  const body = JSON.stringify({
    context: {
      synthesis: {
        audio: {
          metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
          outputFormat: OUTPUT_FORMAT
        }
      }
    }
  });
  return `X-Timestamp:${timestamp(nowMs)}\r\n`
    + 'Content-Type:application/json; charset=utf-8\r\n'
    + 'Path:speech.config\r\n\r\n'
    + body;
}

function ssmlMessage(requestId, ssml, nowMs = Date.now()) {
  return `X-RequestId:${requestId}\r\n`
    + 'Content-Type:application/ssml+xml\r\n'
    + `X-Timestamp:${timestamp(nowMs)}Z\r\n`
    + 'Path:ssml\r\n\r\n'
    + ssml;
}

/**
 * A binary frame is: two big-endian bytes of header length, the header text,
 * then the audio bytes. Only frames whose header says `Path:audio` carry
 * audio; anything else is metadata and is dropped.
 */
function parseBinaryFrame(buffer) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (data.length < 2) return { header: '', audio: Buffer.alloc(0) };
  const headerLength = data.readUInt16BE(0);
  if (headerLength + 2 > data.length) return { header: '', audio: Buffer.alloc(0) };
  const header = data.subarray(2, 2 + headerLength).toString('utf8');
  const audio = /Path:\s*audio/i.test(header) ? data.subarray(2 + headerLength) : Buffer.alloc(0);
  return { header, audio };
}

/**
 * The smallest WebSocket client that can do one synthesis: an HTTPS upgrade
 * with Edge's own headers, then RFC 6455 framing.
 *
 * Only what this protocol needs is implemented: text and binary frames from
 * the server (including continuations), masked text frames to the server, a
 * pong for every ping, and close. There is no permessage-deflate and no
 * reconnect — one answer, then the socket goes away.
 *
 * `handlers` receives `{ onOpen, onText, onBinary, onClose, onError }`.
 * Returns `{ send, close }`.
 */
function openSocket(url, headers, handlers) {
  const target = new URL(url);
  const key = crypto.randomBytes(16).toString('base64');
  const request = https.request({
    host: target.hostname,
    port: target.port || 443,
    path: `${target.pathname}${target.search}`,
    method: 'GET',
    headers: {
      ...headers,
      'Connection': 'Upgrade',
      'Upgrade': 'websocket',
      'Sec-WebSocket-Key': key,
      'Sec-WebSocket-Version': '13'
    }
  });

  let socket = null;
  let closed = false;

  const fail = message => {
    if (closed) return;
    closed = true;
    try { request.destroy(); } catch { /* already gone */ }
    try { socket?.destroy(); } catch { /* already gone */ }
    handlers.onError(new Error(message));
  };

  request.on('error', error => fail(`Edge voice could not connect: ${error.message}`));
  // A non-101 answer arrives as a normal response, which is how a refused
  // token or a changed endpoint shows up.
  request.on('response', response => {
    response.resume();
    fail(`Edge voice refused the connection (HTTP ${response.statusCode})`);
  });

  request.on('upgrade', (response, upgraded, head) => {
    socket = upgraded;
    socket.setNoDelay(true);
    let buffer = Buffer.isBuffer(head) && head.length ? Buffer.from(head) : Buffer.alloc(0);
    // A message may arrive as several frames; `pending` holds the parts.
    let pending = [];
    let pendingOpcode = 0;

    const deliver = (opcode, payload) => {
      if (opcode === 1) handlers.onText(payload.toString('utf8'));
      else if (opcode === 2) handlers.onBinary(payload);
    };

    socket.on('data', chunk => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      // Read as many whole frames as the buffer holds.
      for (;;) {
        if (buffer.length < 2) return;
        const first = buffer[0];
        const fin = (first & 0x80) !== 0;
        const opcode = first & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < offset + 2) return;
          length = buffer.readUInt16BE(offset);
          offset += 2;
        } else if (length === 127) {
          if (buffer.length < offset + 8) return;
          const big = buffer.readBigUInt64BE(offset);
          if (big > BigInt(MAX_AUDIO_BYTES)) return fail('Edge voice sent an oversized frame');
          length = Number(big);
          offset += 8;
        }
        // The server never masks, but handle it rather than mis-read bytes.
        let mask = null;
        if (masked) {
          if (buffer.length < offset + 4) return;
          mask = buffer.subarray(offset, offset + 4);
          offset += 4;
        }
        if (buffer.length < offset + length) return;
        let payload = Buffer.from(buffer.subarray(offset, offset + length));
        buffer = buffer.subarray(offset + length);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];

        if (opcode === 0x8) { // close
          closed = true;
          try { socket.end(); } catch { /* already closing */ }
          handlers.onClose();
          return;
        }
        if (opcode === 0x9) { // ping → pong
          try { socket.write(frame(0xa, payload)); } catch { /* the close will report it */ }
          continue;
        }
        if (opcode === 0xa) continue; // pong
        if (opcode === 0x0) { // continuation
          pending.push(payload);
          if (!fin) continue;
          deliver(pendingOpcode, Buffer.concat(pending));
          pending = [];
          pendingOpcode = 0;
          continue;
        }
        if (!fin) {
          pendingOpcode = opcode;
          pending = [payload];
          continue;
        }
        deliver(opcode, payload);
      }
    });

    socket.on('error', error => fail(`Edge voice connection failed: ${error.message}`));
    socket.on('close', () => {
      if (closed) return;
      closed = true;
      handlers.onClose();
    });

    handlers.onOpen();
  });

  request.end();

  /** One masked client frame. RFC 6455 requires clients to mask. */
  function frame(opcode, payload) {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
    const mask = crypto.randomBytes(4);
    let header;
    if (body.length < 126) {
      header = Buffer.alloc(2);
      header[1] = 0x80 | body.length;
    } else if (body.length < 65536) {
      header = Buffer.alloc(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(body.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(body.length), 2);
    }
    header[0] = 0x80 | opcode;
    const masked = Buffer.from(body);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
    return Buffer.concat([header, mask, masked]);
  }

  return {
    send(text) {
      if (closed || !socket) throw new Error('Edge voice connection is closed');
      socket.write(frame(0x1, text));
    },
    close() {
      if (closed) return;
      closed = true;
      try { socket ? socket.destroy() : request.destroy(); } catch { /* already gone */ }
    }
  };
}

/**
 * Guess the language of a reply from its script, so a Hindi answer is spoken
 * by a Hindi voice without the user changing a setting. Latin text stays with
 * the user's chosen language: Hinglish is written in Latin letters and is read
 * best by an Indian-English voice.
 *
 * Returns a BCP-47 tag, or `fallback` when the script says nothing.
 */
function detectLanguage(text, fallback = 'en-IN') {
  const sample = String(text || '');
  if (!sample.trim()) return fallback;
  const tests = [
    [/[\u0900-\u097f]/, 'hi-IN'],
    [/[\u0980-\u09ff]/, 'bn-IN'],
    [/[\u0a00-\u0a7f]/, 'pa-IN'],
    [/[\u0a80-\u0aff]/, 'gu-IN'],
    [/[\u0b80-\u0bff]/, 'ta-IN'],
    [/[\u0c00-\u0c7f]/, 'te-IN'],
    [/[\u0c80-\u0cff]/, 'kn-IN'],
    [/[\u0d00-\u0d7f]/, 'ml-IN'],
    [/[\u0600-\u06ff]/, 'ar-SA'],
    [/[\u0400-\u04ff]/, 'ru-RU'],
    [/[\u3040-\u30ff]/, 'ja-JP'],
    [/[\uac00-\ud7af]/, 'ko-KR'],
    [/[\u4e00-\u9fff]/, 'zh-CN'],
    [/[\u0e00-\u0e7f]/, 'th-TH'],
    [/[\u05d0-\u05ea]/, 'he-IL'],
    [/[\u0370-\u03ff]/, 'el-GR']
  ];
  // Count the hits so one stray character in a long English answer does not
  // switch the whole voice.
  for (const [pattern, locale] of tests) {
    const matches = sample.match(new RegExp(pattern.source, 'g'));
    if (matches && matches.length >= 2) return locale;
  }
  return fallback;
}

/**
 * Pick the best voice for a language out of a voice list. An exact locale
 * wins; otherwise any voice of the same base language; otherwise null, and the
 * caller keeps its own default.
 */
function pickVoice(voices, lang, { gender = 'Male' } = {}) {
  const list = Array.isArray(voices) && voices.length ? voices : BUILTIN_VOICES;
  const wanted = String(lang || '').trim();
  if (!wanted) return null;
  const base = wanted.split('-')[0].toLowerCase();
  const exact = list.filter(voice => String(voice.locale).toLowerCase() === wanted.toLowerCase());
  const sameLanguage = list.filter(voice => String(voice.locale).toLowerCase().startsWith(`${base}-`));
  for (const group of [exact, sameLanguage]) {
    if (!group.length) continue;
    const match = group.find(voice => String(voice.gender).toLowerCase() === String(gender).toLowerCase());
    return (match || group[0]).shortName;
  }
  return null;
}

function isVoiceName(value) {
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)+$/.test(String(value || ''));
}

function normalizeVoice(entry) {
  const shortName = String(entry.ShortName || entry.shortName || '');
  if (!shortName) return null;
  return {
    shortName,
    locale: String(entry.Locale || entry.locale || localeOf(shortName)),
    gender: String(entry.Gender || entry.gender || ''),
    friendlyName: String(entry.FriendlyName || entry.friendlyName || shortName)
      .replace(/^Microsoft\s+/i, '')
      .replace(/\s*Online\s*\(Natural\)\s*/i, ' ')
      // The API appends the language, e.g. " - English (United States)".
      .replace(/\s*-\s*[^-]+$/, '')
      .trim() || shortName
  };
}

/**
 * The public voice list, cached in memory. Never throws: on any failure the
 * built-in list is returned with `source: 'builtin'`, so the settings panel
 * still works offline.
 */
async function listVoices({ fetchImpl = globalThis.fetch, now = Date.now, force = false } = {}) {
  if (!force && voicesCache.voices && now() - voicesCache.at < VOICES_TTL_MS) {
    return { voices: voicesCache.voices, source: voicesCache.source };
  }
  if (typeof fetchImpl !== 'function') return { voices: BUILTIN_VOICES, source: 'builtin' };
  try {
    const url = `${BASE_VOICES}?${authParams(now()).toString()}`;
    const response = await fetchImpl(url, {
      headers: { ...browserHeaders(), 'Accept': 'application/json' },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`Voice list failed with ${response.status}`);
    const data = await response.json();
    const voices = (Array.isArray(data) ? data : []).map(normalizeVoice).filter(Boolean);
    if (!voices.length) throw new Error('Voice list was empty');
    voicesCache = { at: now(), voices, source: 'edge' };
    return { voices, source: 'edge' };
  } catch {
    // Remember the failure for a short while so a page with the settings panel
    // open does not retry on every keystroke.
    voicesCache = { at: now() - VOICES_TTL_MS + 60000, voices: BUILTIN_VOICES, source: 'builtin' };
    return { voices: BUILTIN_VOICES, source: 'builtin' };
  }
}

/**
 * Speak `text` with an Edge neural voice and resolve the MP3 bytes.
 *
 * Rejects when the text is empty or too long, when the service refuses, and
 * when nothing arrives inside `timeoutMs`. Every caller must have a fallback.
 */
function synthesize({
  text,
  voice = DEFAULT_VOICE,
  rate = 1,
  pitch = 0,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  connect = openSocket,
  now = Date.now
} = {}) {
  const clean = String(text || '').trim();
  if (!clean) return Promise.reject(new Error('Nothing to speak'));
  if (clean.length > MAX_TEXT_CHARS) return Promise.reject(new Error(`Text is longer than ${MAX_TEXT_CHARS} characters`));

  const shortName = isVoiceName(voice) ? String(voice) : DEFAULT_VOICE;
  const startedAt = now();
  const connectionId = crypto.randomUUID().replace(/-/g, '');
  const requestId = crypto.randomUUID().replace(/-/g, '');
  const url = `${BASE_WSS}?${authParams(startedAt, { subscriptionKey: true }).toString()}&ConnectionId=${connectionId}`;

  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    let socket = null;

    const finish = (error, audio) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* already closing */ }
      if (error) reject(error);
      else resolve(audio);
    };

    const timer = setTimeout(() => {
      finish(new Error(`Edge voice timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    try {
      socket = connect(url, browserHeaders(), {
        onOpen() {
          try {
            socket.send(configMessage(now()));
            socket.send(ssmlMessage(requestId, buildSSML({ text: clean, voice: shortName, rate, pitch }), now()));
          } catch (error) {
            finish(new Error(`Edge voice request failed: ${error.message}`));
          }
        },
        onText(message) {
          if (/Path:\s*turn\.end/i.test(message)) {
            if (!chunks.length) return finish(new Error('Edge voice returned no audio'));
            finish(null, Buffer.concat(chunks, bytes));
          }
        },
        onBinary(data) {
          const { audio } = parseBinaryFrame(data);
          if (!audio.length) return;
          bytes += audio.length;
          if (bytes > MAX_AUDIO_BYTES) return finish(new Error('Edge voice sent more audio than Jarvis will hold'));
          chunks.push(audio);
        },
        onClose() {
          if (settled) return;
          if (chunks.length) return finish(null, Buffer.concat(chunks, bytes));
          finish(new Error('Edge voice closed the connection before any audio'));
        },
        onError(error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      });
    } catch (error) {
      finish(new Error(`Edge voice could not start: ${error.message}`));
    }
  });
}

module.exports = {
  synthesize,
  listVoices,
  pickVoice,
  detectLanguage,
  buildSSML,
  parseBinaryFrame,
  openSocket,
  secMsGec,
  localeOf,
  ratePercent,
  pitchHz,
  escapeXml,
  isVoiceName,
  BUILTIN_VOICES,
  DEFAULT_VOICE,
  MAX_TEXT_CHARS,
  OUTPUT_FORMAT
};
