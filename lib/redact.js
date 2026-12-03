/**
 * Secret redaction for everything Danavam writes down: task events, logs,
 * reports, progress streams and error messages.
 *
 * Three layers:
 *   1. Exact secrets Danavam knows about (loaded API keys, proxy tokens) are
 *      registered with registerSecret() and replaced wherever they appear.
 *   2. Well-known key formats (nvapi-, sk-, sk-ant-, ghp_, AKIA..., bearer
 *      tokens, private key blocks, key=value assignments) are masked.
 *   3. Object fields whose name says "password", "token", "secret"... are
 *      replaced as a whole.
 */

const MASK = '[redacted]';
const knownSecrets = new Set();

const SECRET_FIELD = /(^|[_-])(pass(word|wd)?|secret|token|api[_-]?key|apikey|authorization|cookie|credentials?|private[_-]?key|access[_-]?key)($|[_-])/i;

const VALUE_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bnvapi-[A-Za-z0-9_-]{8,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bsk-or-[A-Za-z0-9_-]{8,}/g,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g
];

// Keep the label, mask the value: "Bearer abc...", "api_key=abc", "token: abc"
const LABELLED_PATTERNS = [
  /(\bbearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  /(\b(?:x-api-key|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|secret|password|passwd|token)\b["']?\s*[=:]\s*["']?)[^\s"'&,;]{6,}/gi
];

function registerSecret(value) {
  if (typeof value === 'string' && value.trim().length >= 8) knownSecrets.add(value.trim());
}

function forgetSecrets() {
  knownSecrets.clear();
}

/** Is this exact value a secret Danavam registered (an API key, a token)? */
function isKnownSecret(value) {
  return typeof value === 'string' && value.trim().length >= 8 && knownSecrets.has(value.trim());
}

function redactText(input, extraSecrets = []) {
  if (input === null || input === undefined) return input;
  let text = typeof input === 'string' ? input : String(input);
  for (const secret of [...knownSecrets, ...extraSecrets]) {
    if (typeof secret === 'string' && secret.length >= 8 && text.includes(secret)) {
      text = text.split(secret).join(MASK);
    }
  }
  for (const pattern of VALUE_PATTERNS) text = text.replace(pattern, MASK);
  for (const pattern of LABELLED_PATTERNS) text = text.replace(pattern, (_, label) => label + MASK);
  return text;
}

/**
 * Deep copy with secrets removed. Cycles and very deep structures are cut
 * off rather than followed.
 */
function redactValue(value, { depth = 0, seen = new WeakSet(), extraSecrets = [] } = {}) {
  if (typeof value === 'string') return redactText(value, extraSecrets);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 12) return '[too deep]';
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Buffer.isBuffer(value)) return `[binary ${value.length} bytes]`;
  if (Array.isArray(value)) return value.map(item => redactValue(item, { depth: depth + 1, seen, extraSecrets }));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_FIELD.test(key) && item !== null && item !== undefined && item !== '' && typeof item !== 'boolean') {
      out[key] = MASK;
    } else {
      out[key] = redactValue(item, { depth: depth + 1, seen, extraSecrets });
    }
  }
  // composite.fill_form fields: { selector: '#password', value: 'x' }
  if (typeof out.selector === 'string' && /pass|secret|token|card|cvv|cvc/i.test(out.selector) && 'value' in out) out.value = MASK;
  return out;
}

module.exports = { redactText, redactValue, registerSecret, forgetSecrets, isKnownSecret, MASK, SECRET_FIELD };
