// ==UserScript==
// @name         FB Group WTS Monitor -> Telegram
// @namespace    fb-wts-monitor
// @version      1.2.0
// @description  Auto-pantau postingan WTS (0 - 1jt & cek manual) di grup Facebook dan kirim notif + link ke Telegram
// @match        https://www.facebook.com/groups/954011812858853*
// @match        https://web.facebook.com/groups/954011812858853*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      api.telegram.org
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
    GROUP_ID: '954011812858853',
    // Bisa diisi langsung di sini ATAU lewat menu Tampermonkey/Violentmonkey: "Set Token & Chat ID Telegram"
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',

    MIN_PRICE: 0,
    MAX_PRICE: 1_000_000,
    MIN_REAL_PRICE: 10_000, // Angka di bawah ini (misal Rp0, Rp1, Rp123) dianggap placeholder -> [Harga cek manual]
    ALLOW_MANUAL_PRICE_CHECK: true,

    // Jeda auto-reload acak ~10 menit (570-630 detik) agar pola tidak robotik dan aman untuk akun utama
    RELOAD_MIN_SEC: 570,
    RELOAD_MAX_SEC: 630,

    MAX_SEEN_IDS: 500,
    SNIPPET_MAX_LEN: 450,
  };

  // --- Pure Filter & Parser Logic ---

  const SELL_RE = /\b(wts|sell|selling|for\s+sale|fs|jual|dijual|djual|lepas|mahar|buka\s+harga|open\s+price|turun\s+harga)\b/i;
  const EXPLICIT_WTS_RE = /\b(wts|for\s+sale)\b/i;
  const BUY_OR_NON_SELL_RE = /\b(wtb|want\s+to\s+buy|dicari|nyari|mencari|minta\s+saran|rekomendasi|rekomen)\b/i;
  const FULL_SOLD_RE = /\b(all\s+sold|sold\s+out|sudah\s+terjual|sudah\s+laku)\b/i;
  const SOLD_TOKEN_RE = /\b(sold|terjual|laku)\b/i;
  const PLACEHOLDER_PRICES = new Set([0, 1, 12, 123, 1234, 12345, 123456, 1234567, 12345678, 123456789, 111111, 999999]);
  const UNIT_FOLLOW_RE = /^\s*(?:mm|cm|m|hz|khz|mhz|ghz|ohm|db|mw|mah|gb|mb|tb|kb|%|x|pin|jam|menit|detik|hari|bulan|tahun)\b/i;

  function isPlaceholderValue(n) {
    return PLACEHOLDER_PRICES.has(n) || n < CONFIG.MIN_REAL_PRICE;
  }

  function formatRupiah(n) {
    return 'Rp ' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  /**
   * Ekstrak semua angka harga Rupiah dari teks postingan.
   * Mengabaikan angka teknis seperti 3.5mm, 0.78mm, 20kHz, 2pin, nomor HP, tahun.
   */
  function extractPrices(rawText) {
    const text = String(rawText || '');
    const prices = [];
    let hasPlaceholder = false;

    // Mask span yang sudah cocok supaya "1jt 200rb" tidak terpecah jadi 1jt + 200rb
    const taken = [];
    const isTaken = (start, end) => taken.some(([s, e]) => start < e && end > s);
    const markTaken = (start, end) => taken.push([start, end]);

    const addCandidate = (value, start, end) => {
      if (!Number.isFinite(value) || value < 0) return;
      const rounded = Math.round(value);
      if (isPlaceholderValue(rounded)) {
        hasPlaceholder = true;
      } else if (rounded <= 500_000_000) {
        prices.push(rounded);
      }
      markTaken(start, end);
    };

    // 1. Format campuran juta + ribuan: "1jt 200rb", "1 jt 500", "1jt200" (hanya spasi/tab agar tidak melompat ke baris berikutnya)
    for (const m of text.matchAll(/(?:(?:rp\.?|idr)[ \t]*)?(\d{1,2})[ \t]*(?:jt|juta)[ \t]*(\d{1,3})(?:[ \t]*(rb|ribu|k))?(?![a-z0-9.])/gi)) {
      const start = m.index;
      const end = start + m[0].length;
      if (isTaken(start, end)) continue;
      const jt = parseInt(m[1], 10);
      const subStr = m[2];
      const hasSubUnit = Boolean(m[3]);
      let subVal = 0;
      if (hasSubUnit || subStr.length === 3) {
        subVal = parseInt(subStr, 10) * 1_000;
      } else if (subStr.length === 1) {
        subVal = parseInt(subStr, 10) * 100_000;
      } else if (subStr.length === 2) {
        subVal = parseInt(subStr, 10) * 10_000;
      }
      addCandidate(jt * 1_000_000 + subVal, start, end);
    }

    // 2. Format juta: "0,8jt", "1.5 jt", "1jt", "Rp 2juta"
    for (const m of text.matchAll(/(?:(?:rp\.?|idr)[ \t]*)?(\d{1,2}(?:[.,]\d{1,2})?)[ \t]*(?:jt|juta)(?![a-z0-9])/gi)) {
      const start = m.index;
      const end = start + m[0].length;
      if (isTaken(start, end)) continue;
      const num = parseFloat(m[1].replace(',', '.'));
      addCandidate(num * 1_000_000, start, end);
    }

    // 3. Format ribuan: "350rb", "350k", "1200k", "1.200rb", "Rp 450ribu" (bukan "20kHz")
    for (const m of text.matchAll(/(?:(?:rp\.?|idr)[ \t]*)?(\d{1,4}(?:\.\d{3})?)[ \t]*(?:rb|ribu|k)(?![a-z0-9])/gi)) {
      const start = m.index;
      const end = start + m[0].length;
      if (isTaken(start, end)) continue;
      // Hindari cocok di tengah angka seperti "0.78k" atau "2025k" aneh
      if (start > 0 && /[a-z0-9.]/i.test(text[start - 1])) continue;
      const num = parseInt(m[1].replace(/\./g, ''), 10);
      addCandidate(num * 1_000, start, end);
    }

    // 4. Prefix eksplisit Rp / IDR: "Rp 350.000", "Rp1.250.000,-", "Rp0", "Rp123.456", "IDR 450000"
    for (const m of text.matchAll(/\b(?:rp\.?|idr)[ \t]*(\d{1,3}(?:[.,]\d{3})+|\d+)(?:,-|,00)?(?![a-z0-9])/gi)) {
      const start = m.index;
      const end = start + m[0].length;
      if (isTaken(start, end)) continue;
      const cleaned = m[1].replace(/[.,]/g, '');
      const num = parseInt(cleaned, 10);
      addCandidate(num, start, end);
    }

    // 5. Angka berformat ribuan tanpa Rp: "350.000", "1.200.000", "450,000"
    for (const m of text.matchAll(/(?<![a-z0-9.,])([1-9]\d{0,2}(?:[.,]\d{3})+)(?:,-|,00)?(?![a-z0-9.,])/gi)) {
      const start = m.index;
      const end = start + m[0].length;
      if (isTaken(start, end)) continue;
      if (UNIT_FOLLOW_RE.test(text.slice(end, end + 12))) continue;
      const num = parseInt(m[1].replace(/[.,]/g, ''), 10);
      addCandidate(num, start, end);
    }

    // 6. Angka polos 5-7 digit setelah kata konteks harga: "mahar 350000", "harga 1200000"
    for (const m of text.matchAll(/\b(?:harga|mahar|price|nett?|nego|jual|lepas|open)\s*[:=@-]?\s*([1-9]\d{4,7})\b/gi)) {
      const start = m.index;
      const end = start + m[0].length;
      if (isTaken(start, end)) continue;
      if (UNIT_FOLLOW_RE.test(text.slice(end, end + 12))) continue;
      const num = parseInt(m[1], 10);
      addCandidate(num, start, end);
    }

    // Cek kata GRATIS / FREE berdiri sendiri (bukan "gratis ongkir" / "free eartips")
    if (/\b(gratis|free)\b(?!\s+(?:ongkir|kirim|cod|case|pouch|tips|eartips|kabel|cable|bonus|rekber))/i.test(text)) {
      hasPlaceholder = true;
    }

    return { prices, hasPlaceholder };
  }

  function isSoldOutPost(text, priceCount) {
    if (FULL_SOLD_RE.test(text)) return true;
    const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
    if (/^[\s\[\(❌✅🔥⚠️-]*\b(sold|terjual|laku)\b[\s\]\)❌✅🔥⚠️!-]*$/i.test(firstLine)) return true;
    if (priceCount <= 1 && SOLD_TOKEN_RE.test(text)) {
      if (!/\b(belum|bukan|blm)\s+(sold|terjual|laku)\b/i.test(text)) return true;
    }
    return false;
  }

  function isSellingPost(text, { isCommerceListing = false } = {}) {
    const clean = String(text || '').trim();
    if (!clean) return false;

    const hasExplicitWts = EXPLICIT_WTS_RE.test(clean);
    const hasSellKeyword = SELL_RE.test(clean);
    const hasBuyKeyword = BUY_OR_NON_SELL_RE.test(clean);

    // "WTB ... barangkali ada yg mau jual" -> tetap dianggap WTB kecuali ada kata eksplisit WTS
    if (hasBuyKeyword && !hasExplicitWts) return false;

    return hasSellKeyword || isCommerceListing;
  }

  /**
   * Analisis lengkap 1 postingan:
   * - Harus postingan jual (WTS/Sell/Jual/dll. atau kartu Buy & Sell FB) dan belum SOLD
   * - Lolos jika ada harga dalam [MIN_PRICE, MAX_PRICE], ATAU tidak ada harga valid -> [Harga cek manual]
   * - Ditolak jika semua harga valid > MAX_PRICE
   */
  function analyzePost(text, { isCommerceListing = false, minPrice = CONFIG.MIN_PRICE, maxPrice = CONFIG.MAX_PRICE } = {}) {
    const clean = String(text || '').trim();
    if (!isSellingPost(clean, { isCommerceListing })) {
      return { match: false, reason: 'not_selling' };
    }

    const { prices, hasPlaceholder } = extractPrices(clean);
    if (isSoldOutPost(clean, prices.length)) {
      return { match: false, reason: 'sold' };
    }

    if (prices.length > 0) {
      const inRange = prices.filter((p) => p >= minPrice && p <= maxPrice);
      if (inRange.length === 0) {
        return { match: false, reason: 'price_out_of_range', prices };
      }
      const uniqueSorted = [...new Set(inRange)].sort((a, b) => a - b);
      const priceLabel = uniqueSorted.length === 1
        ? formatRupiah(uniqueSorted[0])
        : `${formatRupiah(uniqueSorted[0])} – ${formatRupiah(uniqueSorted[uniqueSorted.length - 1])}`;
      return { match: true, priceLabel, prices: uniqueSorted, manualPrice: false };
    }

    if (CONFIG.ALLOW_MANUAL_PRICE_CHECK) {
      return { match: true, priceLabel: '[Harga cek manual]', prices: [], manualPrice: true, hasPlaceholder };
    }

    return { match: false, reason: 'no_price' };
  }

  /**
   * Ekstrak URL postingan langsung yang bersih (tanpa parameter tracking) dari daftar href.
   */
  function extractPostUrl(hrefs, groupId = CONFIG.GROUP_ID) {
    const list = Array.isArray(hrefs) ? hrefs : [];
    let photoFallbackId = null;

    for (const raw of list) {
      if (!raw || typeof raw !== 'string') continue;
      let url;
      try {
        url = new URL(raw, 'https://www.facebook.com');
      } catch {
        continue;
      }

      const path = url.pathname;
      const directPost = path.match(/\/groups\/[^/]+\/(?:posts|permalink)\/(\d+)/i);
      if (directPost) {
        return {
          postId: directPost[1],
          url: `https://www.facebook.com/groups/${groupId}/posts/${directPost[1]}/`,
          isCommerce: false,
        };
      }

      const commerce = path.match(/\/commerce\/listing\/(\d+)/i);
      if (commerce) {
        return {
          postId: `commerce_${commerce[1]}`,
          url: `https://www.facebook.com/commerce/listing/${commerce[1]}/`,
          isCommerce: true,
        };
      }

      const multi = url.searchParams.get('multi_permalinks');
      if (multi && /^\d+$/.test(multi)) {
        return {
          postId: multi,
          url: `https://www.facebook.com/groups/${groupId}/posts/${multi}/`,
          isCommerce: false,
        };
      }

      const storyFbid = url.searchParams.get('story_fbid');
      if (storyFbid && /^\d+$/.test(storyFbid)) {
        return {
          postId: storyFbid,
          url: `https://www.facebook.com/groups/${groupId}/posts/${storyFbid}/`,
          isCommerce: false,
        };
      }

      const setParam = url.searchParams.get('set');
      if (setParam && !photoFallbackId) {
        const gm = setParam.match(/^(?:gm|pcb)\.(\d+)$/i);
        if (gm) photoFallbackId = gm[1];
      }
    }

    if (photoFallbackId) {
      return {
        postId: photoFallbackId,
        url: `https://www.facebook.com/groups/${groupId}/posts/${photoFallbackId}/`,
        isCommerce: false,
      };
    }

    return null;
  }

  const NOISE_LINE_RE = /^(?:facebook|suka|like|komentari|comment|bagikan|share|kirim|send|ikuti|follow|bergabung|join|lihat selengkapnya|see more|lihat lebih sedikit|see less|lihat terjemahan|see translation|tulis komentar.*|write a comment.*|semua tanggapan:?|all reactions:?|kontributor teratas|top contributor|admin|moderator|[\s·•.,|]+)$/i;

  function cleanPostText(rawText) {
    const lines = String(rawText || '').split('\n');
    const kept = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t || NOISE_LINE_RE.test(t)) continue;
      // Hindari baris duplikat identik berturut-turut (misal nama/badge berulang)
      if (kept.length > 0 && kept[kept.length - 1] === t) continue;
      kept.push(t);
    }
    return kept.join('\n').trim();
  }

  function normalizeForHash(author, text) {
    const cleaned = `${author || ''}|${cleanPostText(text)}`
      .toLowerCase()
      // Buang timestamp relatif agar "2 menit" -> "5 menit" tidak dianggap postingan baru
      .replace(/\b\d+\s*(?:d|m|j|h|dtk|detik|mnt|menit|jam|hari|minggu|bln|bulan|min|mins|hr|hrs|sec|secs|day|days)\b/gi, '')
      .replace(/\b(baru\s+saja|just\s+now|kemarin|yesterday)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);

    // FNV-1a 32-bit ringkas untuk kunci dedup lokal
    let h = 0x811c9dc5;
    for (let i = 0; i < cleaned.length; i++) {
      h ^= cleaned.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `hash_${(h >>> 0).toString(16)}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function formatTelegramMessage({ priceLabel, author, text, url, isFallbackUrl }) {
    let cleanText = cleanPostText(text).replace(/\n{3,}/g, '\n\n').trim();
    if (author && cleanText.startsWith(author)) {
      cleanText = cleanText.slice(author.length).replace(/^\s+/, '');
    }
    const snippet = cleanText.length > CONFIG.SNIPPET_MAX_LEN
      ? cleanText.slice(0, CONFIG.SNIPPET_MAX_LEN).trimEnd() + '…'
      : cleanText;

    const lines = [
      `🔔 <b>WTS Baru — ${escapeHtml(priceLabel)}</b>`,
    ];
    if (author) {
      lines.push(`👤 ${escapeHtml(author)}`);
    }
    lines.push('', escapeHtml(snippet), '');
    lines.push(
      isFallbackUrl
        ? `🔗 ${escapeHtml(url)} (link langsung post tidak terbaca, cek teratas grup)`
        : `🔗 ${escapeHtml(url)}`
    );
    return lines.join('\n');
  }

  function isGroupFeedLocation(loc, groupId = CONFIG.GROUP_ID) {
    const pathname = (loc && loc.pathname) || '';
    const search = (loc && loc.search) || '';
    const feedRe = new RegExp(`^/groups/${groupId}/?(?:buy_sell_discussion/?)?$`, 'i');
    if (!feedRe.test(pathname)) return false;
    const params = new URLSearchParams(search);
    if (params.has('multi_permalinks')) return false;
    return true;
  }

  // Export untuk unit test via Node.js tanpa build step
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      CONFIG,
      extractPrices,
      isSellingPost,
      analyzePost,
      extractPostUrl,
      cleanPostText,
      normalizeForHash,
      escapeHtml,
      formatTelegramMessage,
      isGroupFeedLocation,
    };
    return;
  }

  // --- Browser Userscript Runtime ---
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const LOG_PREFIX = '[FB-WTS-Monitor]';
  const STORE_KEYS = {
    BOT_TOKEN: 'tg_bot_token',
    CHAT_ID: 'tg_chat_id',
    SEEN: 'seen_post_ids',
    PAUSED: 'monitor_paused',
    SEEDED: 'initial_seeded',
    LAST_RELOAD: 'last_reload_at',
  };

  const inFlightKeys = new Set();
  const processedArticles = new Set();
  let scanTimer = null;
  let reloadHeartbeat = null;
  let nextReloadAt = 0;
  let badgeEl = null;
  let authAlerted = false;

  const getBotToken = () => (GM_getValue(STORE_KEYS.BOT_TOKEN, '') || CONFIG.TELEGRAM_BOT_TOKEN).trim();
  const getChatId = () => String(GM_getValue(STORE_KEYS.CHAT_ID, '') || CONFIG.TELEGRAM_CHAT_ID).trim();
  const isPaused = () => Boolean(GM_getValue(STORE_KEYS.PAUSED, false));

  function getSeenList() {
    const raw = GM_getValue(STORE_KEYS.SEEN, []);
    return Array.isArray(raw) ? raw : [];
  }

  function markSeen(keys) {
    const list = getSeenList();
    const set = new Set(list);
    for (const k of keys) {
      if (!k || set.has(k)) continue;
      list.push(k);
      set.add(k);
    }
    const trimmed = list.slice(-CONFIG.MAX_SEEN_IDS);
    GM_setValue(STORE_KEYS.SEEN, trimmed);
  }

  function hasSeen(key) {
    return getSeenList().includes(key);
  }

  function sendTelegram(htmlText) {
    return new Promise((resolve, reject) => {
      const token = getBotToken();
      const chatId = getChatId();
      if (!token || !chatId) {
        reject(new Error('Token atau Chat ID Telegram belum diisi'));
        return;
      }

      GM_xmlhttpRequest({
        method: 'POST',
        url: `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify({
          chat_id: chatId,
          text: htmlText,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        timeout: 15000,
        onload(res) {
          if (res.status >= 200 && res.status < 300) {
            resolve(res.responseText);
          } else {
            reject(new Error(`Telegram HTTP ${res.status}: ${res.responseText}`));
          }
        },
        onerror(err) {
          reject(new Error(`Telegram network error: ${err?.error || 'unknown'}`));
        },
        ontimeout() {
          reject(new Error('Telegram request timeout'));
        },
      });
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function checkCheckpointOrLogin() {
    const path = location.pathname.toLowerCase();
    const isAuthPath = /^\/(login|checkpoint|recover|two_step_verification)/.test(path);
    const hasLoginForm = Boolean(document.querySelector('form[action*="login"] input[name="pass"]'));
    if (!isAuthPath && !hasLoginForm) return false;

    GM_setValue(STORE_KEYS.PAUSED, true);
    stopReloadTimer();
    updateBadge();

    if (!authAlerted) {
      authAlerted = true;
      console.warn(LOG_PREFIX, 'Terdeteksi halaman login/checkpoint. Monitor dijeda otomatis.');
      sendTelegram('⚠️ <b>FB WTS Monitor dijeda otomatis</b>\nFacebook meminta login atau verifikasi keamanan. Silakan cek tab browser secara manual.').catch(() => {});
    }
    return true;
  }

  function ensureChronologicalSort() {
    if (!isGroupFeedLocation(location, CONFIG.GROUP_ID)) return false;
    const url = new URL(location.href);
    if (url.searchParams.get('sorting_setting') === 'CHRONOLOGICAL') return false;

    // Cegah redirect loop jika Facebook menghapus parameter
    const lastRedirect = Number(sessionStorage.getItem('fb_wts_chrono_ts') || '0');
    if (Date.now() - lastRedirect < 30_000) return false;

    sessionStorage.setItem('fb_wts_chrono_ts', String(Date.now()));
    url.searchParams.set('sorting_setting', 'CHRONOLOGICAL');
    console.info(LOG_PREFIX, 'Mengalihkan ke urutan postingan terbaru (CHRONOLOGICAL)...');
    location.replace(url.toString());
    return true;
  }

  function isCommentNode(el) {
    if (!el || !el.matches) return false;
    const aria = el.getAttribute('aria-label') || '';
    if (/^(comment|komentar|reply|balasan)\b/i.test(aria)) return true;
    // Komentar FB memakai role="article" yang bersarang di dalam role="article" post utama
    if (el.matches('[role="article"]') && el.parentElement && el.parentElement.closest('[role="article"]')) {
      return true;
    }
    return false;
  }

  function isLoadingSkeleton(el) {
    const aria = el.getAttribute('aria-label') || '';
    if (/^(loading|memuat)/i.test(aria)) return true;
    const textLen = (el.innerText || '').trim().length;
    if (textLen < 15) return true;
    if (textLen < 30 && el.querySelector('[data-visualcompletion="loading-state"], [role="progressbar"]')) {
      return true;
    }
    return false;
  }

  function getTopLevelArticles() {
    // Facebook Web terbaru sering tidak memakai role="article" pada post utama;
    // setiap post adalah anak langsung dari [role="feed"]
    const feed = document.querySelector('[role="feed"]');
    if (feed) {
      const directPosts = Array.from(feed.children).filter((el) => {
        if (el.offsetHeight < 40 || isLoadingSkeleton(el)) return false;
        return Boolean(
          el.querySelector(
            '[data-ad-rendering-role], [data-ad-preview="message"], [data-ad-comet-preview="message"], h2, h3, h4, a[href*="/posts/"], a[href*="/permalink/"], a[href*="/commerce/listing/"]'
          )
        );
      });
      if (directPosts.length > 0) return directPosts;
    }

    // Fallback untuk layout lama yang masih memakai [role="article"] di post utama
    return Array.from(document.querySelectorAll('[role="article"]')).filter((el) => {
      if (isCommentNode(el) || isLoadingSkeleton(el)) return false;
      return true;
    });
  }

  function isInsideExcludedSubtree(el, article) {
    let cur = el;
    while (cur && cur !== article) {
      if (isCommentNode(cur) || cur.matches('form, script, style, svg')) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function extractArticleAuthor(article) {
    const candidates = article.querySelectorAll('h2, h3, h4, strong');
    for (const el of candidates) {
      if (isInsideExcludedSubtree(el, article)) continue;
      if (el.offsetHeight === 0) continue;
      const t = (el.innerText || '').trim();
      if (t && t.length <= 80 && !/^facebook$/i.test(t)) return t;
    }
    return '';
  }

  function extractArticleText(article) {
    // Ambil elemen [dir="auto"] terluar di luar komentar & form agar tidak kehilangan teks parent dan tidak tercampur komentar
    const nodes = Array.from(article.querySelectorAll('[dir="auto"]'));
    const parts = [];
    for (const node of nodes) {
      if (isInsideExcludedSubtree(node, article)) continue;
      if (node.closest('[role="button"]')) continue;
      if (node.offsetHeight === 0) continue;
      const parentDir = node.parentElement && node.parentElement.closest('[dir="auto"]');
      if (parentDir && article.contains(parentDir) && !parentDir.querySelector('form, [role="article"]')) {
        continue;
      }
      const txt = (node.innerText || '').trim();
      if (txt) parts.push(txt);
    }

    const joined = cleanPostText(parts.join('\n'));
    if (joined.length >= 6) {
      return joined;
    }

    // Fallback jika struktur DOM FB tidak memakai dir="auto" pada isi post
    return cleanPostText(article.innerText || '');
  }

  function collectArticleHrefs(article) {
    const anchors = Array.from(article.querySelectorAll('a[href]'));
    const hrefs = [];
    for (const a of anchors) {
      if (isInsideExcludedSubtree(a, article)) continue;
      const href = a.getAttribute('href');
      if (href && href !== '#') hrefs.push(href);
    }
    return hrefs;
  }

  async function tryExpandSeeMore(article) {
    const buttons = Array.from(article.querySelectorAll('[role="button"]'));
    for (const btn of buttons) {
      if (isInsideExcludedSubtree(btn, article)) continue;
      const label = (btn.innerText || '').trim();
      if (/^(lihat selengkapnya|see more)$/i.test(label)) {
        btn.click();
        await sleep(300);
        return true;
      }
    }
    return false;
  }

  // shortcut: Facebook kadang baru mengisi href permalink setelah hover/focus; jika tetap tersembunyi, fallback ke URL grup
  async function revealPostUrl(article) {
    let found = extractPostUrl(collectArticleHrefs(article), CONFIG.GROUP_ID);
    if (found) return found;

    const candidates = Array.from(article.querySelectorAll('a[href="#"], a[role="link"]'))
      .filter((a) => !isInsideExcludedSubtree(a, article))
      .slice(0, 8);

    for (const a of candidates) {
      a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      a.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
      a.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    }
    await sleep(250);
    return extractPostUrl(collectArticleHrefs(article), CONFIG.GROUP_ID);
  }

  async function processArticle(article, { seedOnly = false, ignoreCache = false } = {}) {
    if (!ignoreCache && processedArticles.has(article)) return 'cached';

    let text = extractArticleText(article);
    if (text.length < 6) return 'empty';

    const author = extractArticleAuthor(article);
    let linkInfo = extractPostUrl(collectArticleHrefs(article), CONFIG.GROUP_ID);

    const dedupKey = linkInfo ? `post_${linkInfo.postId}` : normalizeForHash(author, text);
    if (hasSeen(dedupKey) || inFlightKeys.has(dedupKey)) {
      processedArticles.add(article);
      return 'seen';
    }

    if (seedOnly) {
      markSeen([dedupKey]);
      processedArticles.add(article);
      return 'seeded';
    }

    // Cek awal sebelum klik "Lihat selengkapnya" agar tidak menyentuh post non-jualan
    let analysis = analyzePost(text, { isCommerceListing: Boolean(linkInfo?.isCommerce) });
    if (analysis.match && analysis.manualPrice) {
      // Mungkin harga ada di balik tombol "Lihat selengkapnya"
      const expanded = await tryExpandSeeMore(article);
      if (expanded) {
        text = extractArticleText(article);
        analysis = analyzePost(text, { isCommerceListing: Boolean(linkInfo?.isCommerce) });
      }
    }

    if (!analysis.match) {
      processedArticles.add(article);
      return 'filtered';
    }

    // Post cocok -> pastikan dapat URL langsung sebelum kirim Telegram
    if (!linkInfo) {
      linkInfo = await revealPostUrl(article);
    }

    const finalKey = linkInfo ? `post_${linkInfo.postId}` : dedupKey;
    if (hasSeen(finalKey) || inFlightKeys.has(finalKey)) {
      processedArticles.add(article);
      return 'seen';
    }

    inFlightKeys.add(finalKey);
    const fallbackUrl = `https://www.facebook.com/groups/${CONFIG.GROUP_ID}/?sorting_setting=CHRONOLOGICAL`;
    const msg = formatTelegramMessage({
      priceLabel: analysis.priceLabel,
      author,
      text,
      url: linkInfo ? linkInfo.url : fallbackUrl,
      isFallbackUrl: !linkInfo,
    });

    try {
      await sendTelegram(msg);
      markSeen([dedupKey, finalKey]);
      processedArticles.add(article);
      console.info(LOG_PREFIX, 'Terkirim ke Telegram:', analysis.priceLabel, linkInfo?.url || '(fallback URL)');
      await sleep(500);
      return 'sent';
    } catch (err) {
      console.error(LOG_PREFIX, 'Gagal kirim Telegram:', err.message);
      return 'error';
    } finally {
      inFlightKeys.delete(finalKey);
    }
  }

  let scanning = false;
  async function scanFeed({ forceNoSeed = false, manual = false } = {}) {
    if (scanning) {
      if (manual) alert('Scan sedang berjalan, tunggu sebentar...');
      return;
    }
    if (isPaused() && !manual) return;
    if (checkCheckpointOrLogin()) return;
    if (!isGroupFeedLocation(location, CONFIG.GROUP_ID)) {
      if (manual) alert(`Script hanya jalan di halaman utama feed grup.\nURL saat ini: ${location.pathname}`);
      return;
    }

    if (!getBotToken() || !getChatId()) {
      const msg = 'Token/Chat ID Telegram belum diset. Klik ikon ekstensi -> "Set Token & Chat ID Telegram".';
      console.warn(LOG_PREFIX, msg);
      if (manual) alert(msg);
      return;
    }

    scanning = true;
    try {
      const articles = getTopLevelArticles();
      if (articles.length === 0) {
        if (manual) alert('0 postingan terdeteksi di layar. Coba scroll sedikit atau pastikan halaman grup sudah selesai dimuat.');
        return;
      }

      const needsSeed = !forceNoSeed && !GM_getValue(STORE_KEYS.SEEDED, false);
      if (needsSeed) {
        let seededCount = 0;
        for (const art of articles) {
          if ((await processArticle(art, { seedOnly: true })) === 'seeded') seededCount++;
        }
        if (seededCount > 0) {
          GM_setValue(STORE_KEYS.SEEDED, true);
          console.info(LOG_PREFIX, `Inisialisasi selesai (${seededCount} post lama dilewati). Mulai memantau post baru.`);
          await sendTelegram(
            `✅ <b>FB WTS Monitor Aktif</b>\nGrup: <code>${CONFIG.GROUP_ID}</code>\nFilter: WTS/Sell/Jual • Rp 0 – Rp 1.000.000 (+ cek manual)\n${seededCount} postingan lama dilewati, mulai memantau postingan baru.`
          ).catch((e) => console.error(LOG_PREFIX, e.message));
        }
        return;
      }

      const stats = { sent: 0, seen: 0, filtered: 0, empty: 0, error: 0 };
      for (const art of articles) {
        const res = await processArticle(art, { seedOnly: false, ignoreCache: manual });
        if (res in stats) stats[res]++;
        if (manual) {
          console.info(LOG_PREFIX, `Manual scan [${res}]:`, extractArticleText(art).slice(0, 100).replace(/\s+/g, ' '));
        }
      }
      if (forceNoSeed) {
        GM_setValue(STORE_KEYS.SEEDED, true);
      }
      if (manual) {
        alert(
          `Scan selesai (${articles.length} post di layar):\n` +
          `• Terkirim ke Telegram: ${stats.sent}\n` +
          `• Sudah pernah terbaca: ${stats.seen}\n` +
          `• Tidak lolos filter WTS/harga: ${stats.filtered}` +
          (stats.empty ? `\n• Teks kosong/belum termuat: ${stats.empty}` : '') +
          (stats.error ? `\n• Gagal kirim Telegram: ${stats.error}` : '')
        );
      }
    } finally {
      scanning = false;
    }
  }

  function scheduleScan() {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanFeed();
    }, 1000);
  }

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function updateBadge() {
    if (!document.body) return;
    if (!badgeEl) {
      badgeEl = document.createElement('div');
      badgeEl.style.cssText =
        'position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:4px 9px;' +
        'border-radius:999px;font:600 11px/1.3 system-ui,sans-serif;color:#fff;' +
        'background:rgba(20,24,33,0.82);backdrop-filter:blur(4px);cursor:pointer;' +
        'box-shadow:0 2px 8px rgba(0,0,0,0.25);user-select:none;';
      badgeEl.title = 'Klik untuk cek status auto-refresh FB WTS Monitor';
      badgeEl.addEventListener('click', showStatusPopup);
      document.body.appendChild(badgeEl);
    }

    if (!isGroupFeedLocation(location, CONFIG.GROUP_ID)) {
      badgeEl.style.display = 'none';
      return;
    }
    badgeEl.style.display = 'block';
    if (isPaused()) {
      badgeEl.textContent = '⏸ WTS Paused';
      return;
    }
    const rem = nextReloadAt ? formatCountdown(nextReloadAt - Date.now()) : '--:--';
    badgeEl.textContent = `🔄 WTS ${rem}`;
  }

  function stopReloadTimer() {
    if (reloadHeartbeat) clearInterval(reloadHeartbeat);
    reloadHeartbeat = null;
    nextReloadAt = 0;
  }

  function triggerFeedReload() {
    if (isPaused() || checkCheckpointOrLogin()) return;
    if (!isGroupFeedLocation(location, CONFIG.GROUP_ID)) {
      scheduleNextReload();
      return;
    }
    GM_setValue(STORE_KEYS.LAST_RELOAD, Date.now());
    stopReloadTimer();
    window.scrollTo(0, 0);
    location.reload();
  }

  function scheduleNextReload() {
    stopReloadTimer();
    if (isPaused()) {
      updateBadge();
      return;
    }

    const minMs = CONFIG.RELOAD_MIN_SEC * 1000;
    const maxMs = CONFIG.RELOAD_MAX_SEC * 1000;
    const delayMs = Math.floor(minMs + Math.random() * (maxMs - minMs));
    nextReloadAt = Date.now() + delayMs;
    console.info(LOG_PREFIX, `Auto-refresh berikutnya dalam ${Math.round(delayMs / 1000)} detik.`);
    updateBadge();

    // Heartbeat per detik agar countdown akurat dan tahan terhadap throttling timer background tab
    reloadHeartbeat = setInterval(() => {
      if (isPaused()) {
        stopReloadTimer();
        updateBadge();
        return;
      }
      updateBadge();
      if (nextReloadAt && Date.now() >= nextReloadAt) {
        triggerFeedReload();
      }
    }, 1000);
  }

  function showStatusPopup() {
    const lastTs = Number(GM_getValue(STORE_KEYS.LAST_RELOAD, 0));
    const lastStr = lastTs ? new Date(lastTs).toLocaleTimeString('id-ID') : 'Belum pernah';
    const nextStr = nextReloadAt && !isPaused()
      ? `${formatCountdown(nextReloadAt - Date.now())} (pukul ${new Date(nextReloadAt).toLocaleTimeString('id-ID')})`
      : '-';
    alert(
      `Status FB WTS Monitor (v1.2.0)\n` +
      `• Status: ${isPaused() ? 'PAUSED' : 'AKTIF'}\n` +
      `• Refresh otomatis terakhir: ${lastStr}\n` +
      `• Auto-refresh berikutnya: ${nextStr}\n` +
      `• Riwayat post tersimpan: ${getSeenList().length}`
    );
  }

  function registerMenu() {
    if (typeof GM_registerMenuCommand !== 'function') return;

    GM_registerMenuCommand('⚙️ Set Token & Chat ID Telegram', () => {
      const curToken = getBotToken();
      const token = prompt('Masukkan Telegram Bot Token (dari @BotFather):', curToken);
      if (token === null) return;
      const curChat = getChatId();
      const chatId = prompt('Masukkan Telegram Chat ID tujuan:', curChat);
      if (chatId === null) return;

      GM_setValue(STORE_KEYS.BOT_TOKEN, token.trim());
      GM_setValue(STORE_KEYS.CHAT_ID, chatId.trim());
      alert('Token & Chat ID Telegram tersimpan. Klik "Test Kirim Notif Telegram" untuk uji coba.');
      scanFeed();
    });

    GM_registerMenuCommand('📨 Test Kirim Notif Telegram', async () => {
      try {
        await sendTelegram(`🧪 <b>Test Notif Berhasil</b>\nFB WTS Monitor terhubung ke grup <code>${CONFIG.GROUP_ID}</code>.`);
        alert('Sukses! Cek Telegram kamu.');
      } catch (err) {
        alert(`Gagal kirim Telegram:\n${err.message}`);
      }
    });

    GM_registerMenuCommand('🔍 Scan Postingan di Layar Sekarang', () => {
      scanFeed({ forceNoSeed: true, manual: true });
    });

    GM_registerMenuCommand('⏱️ Cek Status & Sisa Waktu Refresh', showStatusPopup);

    GM_registerMenuCommand('⏸️ Pause / ▶️ Resume Monitor', () => {
      const next = !isPaused();
      GM_setValue(STORE_KEYS.PAUSED, next);
      if (!next) {
        scheduleScan();
        scheduleNextReload();
        alert('Monitor dilanjutkan.');
      } else {
        stopReloadTimer();
        updateBadge();
        alert('Monitor dijeda.');
      }
    });

    GM_registerMenuCommand('🗑️ Reset Riwayat Post Terbaca', () => {
      GM_setValue(STORE_KEYS.SEEN, []);
      GM_setValue(STORE_KEYS.SEEDED, false);
      processedArticles.clear();
      alert('Riwayat post terbaca & seed telah direset.');
    });
  }

  // --- Bootstrap ---
  registerMenu();
  if (checkCheckpointOrLogin()) return;
  if (ensureChronologicalSort()) return;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !isPaused() && nextReloadAt && Date.now() >= nextReloadAt) {
      triggerFeedReload();
    }
  });

  const observer = new MutationObserver(() => {
    if (!isPaused() && isGroupFeedLocation(location, CONFIG.GROUP_ID)) {
      scheduleScan();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Scan awal setelah feed selesai render + mulai timer auto-refresh background
  setTimeout(() => {
    scanFeed();
    scheduleNextReload();
  }, 2500);
})();
