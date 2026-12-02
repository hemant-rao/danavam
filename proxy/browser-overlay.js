/**
 * "Danavam is controlling this tab" overlay for visible (headed) browsers.
 *
 * Every page the executor drives gets:
 * - a glowing frame around the tab,
 * - a badge at the top right saying Danavam is in control (plus the current action),
 * - an animated pointer that glides to each element before it is clicked,
 *   typed into, hovered or selected, with a ripple on click.
 *
 * The overlay lives in a closed shadow root on a <danavam-overlay> element,
 * ignores the mouse (pointer-events: none), is left out of page text that the
 * tools read, and is hidden from screenshots.
 */

// Runs inside every page (top frame only) through context.addInitScript.
// It must be self-contained: it is serialised and has no access to Node.
function overlayMain() {
  if (window.top !== window || window.__danavamOverlay) return;

  const ACCENT = '#D97757';
  const CSS = `
    :host { all: initial; }
    .frame {
      position: fixed; inset: 0; pointer-events: none;
      box-shadow:
        inset 0 0 0 2px rgba(217, 119, 87, .95),
        inset 0 0 16px 3px rgba(217, 119, 87, .55),
        inset 0 0 56px 8px rgba(217, 119, 87, .18);
      animation: danavam-glow 2.4s ease-in-out infinite;
    }
    @keyframes danavam-glow { 0%, 100% { opacity: .7 } 50% { opacity: 1 } }
    .badge {
      position: fixed; top: 12px; right: 12px;
      display: flex; align-items: center; gap: 8px;
      padding: 7px 13px 7px 11px; border-radius: 999px;
      background: rgba(28, 25, 23, .93); color: #fafaf9;
      font: 500 12.5px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      box-shadow: 0 6px 20px rgba(0, 0, 0, .28), 0 0 0 1px rgba(217, 119, 87, .65);
      transition: opacity .2s ease;
    }
    .badge.faded { opacity: .12; }
    .badge b { color: #f2a68a; font-weight: 650; }
    .dot {
      width: 8px; height: 8px; border-radius: 50%; background: ${ACCENT}; flex: none;
      animation: danavam-dot 1.6s ease-out infinite;
    }
    @keyframes danavam-dot {
      0% { box-shadow: 0 0 0 0 rgba(217, 119, 87, .75) }
      70%, 100% { box-shadow: 0 0 0 8px rgba(217, 119, 87, 0) }
    }
    .status { color: #d6d3d1; font-weight: 400; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .status:empty { display: none; }
    .status::before { content: "\\00B7"; margin-right: 7px; color: #a8a29e; }
    .cursor {
      position: fixed; left: 0; top: 0; opacity: 0;
      transform: translate(-200px, -200px);
      transition: transform .55s cubic-bezier(.22, .8, .26, 1), opacity .2s ease;
      will-change: transform;
    }
    .cursor.on { opacity: 1; }
    .cursor.jump { transition: none; }
    .cursor svg { display: block; filter: drop-shadow(0 2px 3px rgba(0, 0, 0, .35)); }
    .tag {
      position: absolute; left: 17px; top: 21px; padding: 2px 7px; border-radius: 6px;
      background: ${ACCENT}; color: #fff; font: 600 10.5px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      box-shadow: 0 2px 6px rgba(0, 0, 0, .25); white-space: nowrap;
    }
    .ripple {
      position: absolute; left: -13px; top: -13px; width: 26px; height: 26px;
      border-radius: 50%; border: 2px solid ${ACCENT}; opacity: 0;
    }
    .ripple.go { animation: danavam-ripple .5s ease-out; }
    @keyframes danavam-ripple { 0% { transform: scale(.3); opacity: .95 } 100% { transform: scale(1.7); opacity: 0 } }
    @media (prefers-reduced-motion: reduce) {
      .frame, .dot { animation: none; }
      .cursor { transition: opacity .2s ease; }
    }
  `;

  let host = null;
  let cursor = null;
  let ripple = null;
  let badge = null;
  let statusEl = null;
  let statusTimer = null;
  let shown = false;

  const el = (tag, className, parent) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (parent) parent.appendChild(node);
    return node;
  };

  function build() {
    host = document.createElement('danavam-overlay');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; display: block;';
    const root = host.attachShadow({ mode: 'closed' });

    // Constructable stylesheets are not blocked by a page's style-src CSP.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch {
      el('style', '', root).textContent = CSS;
    }

    el('div', 'frame', root);

    badge = el('div', 'badge', root);
    el('span', 'dot', badge);
    const text = el('span', '', badge);
    el('b', '', text).textContent = 'Danavam';
    text.appendChild(document.createTextNode(' is controlling this tab'));
    statusEl = el('span', 'status', badge);

    cursor = el('div', 'cursor', root);
    ripple = el('span', 'ripple', cursor);
    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '24');
    svg.setAttribute('viewBox', '0 0 22 24');
    const arrow = document.createElementNS(svgNs, 'path');
    arrow.setAttribute('d', 'M2 1.5 L2 19.5 L6.8 15 L10 22 L13.2 20.6 L10.1 13.8 L16.6 13.6 Z');
    arrow.setAttribute('fill', ACCENT);
    arrow.setAttribute('stroke', '#fff');
    arrow.setAttribute('stroke-width', '1.6');
    arrow.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(arrow);
    cursor.appendChild(svg);
    el('span', 'tag', cursor).textContent = 'Danavam';

    // Fade the badge while the real mouse is over it, so it never hides content.
    document.addEventListener('mousemove', event => {
      if (!badge || !badge.isConnected) return;
      const r = badge.getBoundingClientRect();
      const near = event.clientX >= r.left - 12 && event.clientX <= r.right + 12 &&
        event.clientY >= r.top - 12 && event.clientY <= r.bottom + 12;
      badge.classList.toggle('faded', near);
    }, { passive: true, capture: true });
  }

  function attach() {
    if (!document.documentElement) return false;
    if (!host) build();
    if (!host.isConnected) document.documentElement.appendChild(host);
    return true;
  }

  // The SVG arrow tip is at (2, 1.5).
  const place = (x, y) => { cursor.style.transform = `translate(${x - 2}px, ${y - 1.5}px)`; };

  const api = {
    move(x, y, from) {
      if (!attach()) return false;
      if (!shown) {
        const start = from && Number.isFinite(from.x) ? from : { x: innerWidth / 2, y: innerHeight - 40 };
        cursor.classList.add('jump');
        place(start.x, start.y);
        void cursor.offsetWidth; // apply the start position before animating
        cursor.classList.remove('jump');
        cursor.classList.add('on');
        shown = true;
      }
      place(x, y);
      return true;
    },
    click() {
      if (!attach() || !ripple) return;
      ripple.classList.remove('go');
      void ripple.offsetWidth;
      ripple.classList.add('go');
    },
    status(text) {
      if (!attach()) return;
      statusEl.textContent = String(text || '').slice(0, 60);
      clearTimeout(statusTimer);
      if (text) statusTimer = setTimeout(() => { statusEl.textContent = ''; }, 4000);
    }
  };
  Object.defineProperty(window, '__danavamOverlay', { value: Object.freeze(api), enumerable: false });

  // Attach once the page has loaded (not while frameworks hydrate the DOM),
  // and put it back if a page script removes it.
  const start = () => {
    attach();
    setInterval(() => { if (host && !host.isConnected) attach(); }, 1000);
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

// CSS for page.screenshot({ style }) so screenshots show the page, not the overlay.
const SCREENSHOT_STYLE = 'danavam-overlay { display: none !important; }';
const MOVE_MS = 600;

async function installOverlay(browserContext) {
  await browserContext.addInitScript(overlayMain);
}

/**
 * Glide the pointer to `selector` (a CSS/Playwright selector or a Locator)
 * and show `label` in the badge. Best effort: any failure is ignored so the
 * real action still runs (and reports its own error if the element is missing).
 */
async function pointAt(session, page, selector, label, { click = false } = {}) {
  if (!session.overlay || !selector) return;
  try {
    const target = typeof selector === 'string' ? page.locator(selector).first() : selector;
    await target.scrollIntoViewIfNeeded({ timeout: 3000 });
    const box = await target.boundingBox({ timeout: 1000 });
    if (!box) return;
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    const moved = await page.evaluate(([px, py, from, text]) => {
      const overlay = window.__danavamOverlay;
      if (!overlay) return false;
      overlay.status(text);
      return overlay.move(px, py, from);
    }, [x, y, session.pointer || null, label]);
    session.pointer = { x, y };
    if (moved) {
      await page.waitForTimeout(MOVE_MS);
      if (click) await page.evaluate(() => window.__danavamOverlay && window.__danavamOverlay.click()).catch(() => {});
    }
  } catch {
    // The overlay is cosmetic; never let it break an action.
  }
}

async function showStatus(session, page, label) {
  if (!session.overlay) return;
  await page.evaluate(text => window.__danavamOverlay && window.__danavamOverlay.status(text), label).catch(() => {});
}

module.exports = { overlayMain, installOverlay, pointAt, showStatus, SCREENSHOT_STYLE };
