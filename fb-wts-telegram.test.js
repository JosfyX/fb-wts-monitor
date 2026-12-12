'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  analyzePost,
  extractPrices,
  extractPostUrl,
  cleanPostText,
  normalizeForHash,
  formatTelegramMessage,
  isGroupFeedLocation,
} = require('./fb-wts-telegram.user.js');

test('menerima postingan WTS/Sell/Jual apa saja dalam rentang 0 - 1jt', () => {
  const cases = [
    ['WTS Moondrop Chu 2 220rb fullset', 'Rp 220.000'],
    ['Jual DAC Fiio KA11 380k mulus', 'Rp 380.000'],
    ['Sell Headphone Samson SR850 Rp 450.000,-', 'Rp 450.000'],
    ['Dijual kabel upgrade 4.4mm 0.78mm 2pin harga 0,8jt', 'Rp 800.000'],
    ['WTS/WTT Tangzu Waner 150ribu', 'Rp 150.000'],
    ['Lepas keyboard mechanical 1jt pas\n2. Bonus keycap', 'Rp 1.000.000'],
    ['Mahar 650000 nego tipis', 'Rp 650.000'],
    ['WTS Simgot EW200\nFrekuensi 20Hz - 20kHz\nHarga 420.000', 'Rp 420.000'],
  ];

  for (const [text, expectedPrice] of cases) {
    const res = analyzePost(text);
    assert.equal(res.match, true, `harus match: ${text}`);
    assert.equal(res.priceLabel, expectedPrice, `harga salah untuk: ${text}`);
    assert.equal(res.manualPrice, false);
  }
});

test('menolak postingan WTS yang semua harganya di atas 1jt', () => {
  const cases = [
    'WTS Moondrop Blessing 3 harga 3.5jt',
    'Jual IEM Aful Performer 5 Rp 2.500.000',
    'WTS Sennheiser HD600 1,2jt',
    'WTS IEM X harga 1jt 200rb',
    'WTS DAP Sony 1200k',
    'WTS DAC Fiio K7 1.500rb',
    'Rp123.456\nWTS Blessing 3 mahar 3,5jt',
    'WTS Monitor 4k harga 2.5jt',
    'WTS IEM gratis ongkir 1.5jt',
  ];

  for (const text of cases) {
    const res = analyzePost(text);
    assert.equal(res.match, false, `harus ditolak (>1jt): ${text}`);
    assert.equal(res.reason, 'price_out_of_range', `alasan salah untuk: ${text}`);
  }
});

test('lolos dengan label [Harga cek manual] untuk harga kosong atau placeholder', () => {
  const cases = [
    'WTS Moondrop Chu 2 minat DM / japri',
    'Rp123.456\nWTS beberapa koleksi, harga di komentar',
    'Rp0\nJual cepat earphone mulus, PM aja',
    'Rp1\nWTS kabel IEM 3.5mm',
    'GRATIS\nWTS Simgot EW200 nego japri',
  ];

  for (const text of cases) {
    const res = analyzePost(text);
    assert.equal(res.match, true, `harus lolos cek manual: ${text}`);
    assert.equal(res.priceLabel, '[Harga cek manual]');
    assert.equal(res.manualPrice, true);
  }
});

test('menolak WTB, pertanyaan, dan postingan SOLD', () => {
  const cases = [
    ['WTB IEM budget 500rb, barangkali ada yg mau jual', 'not_selling'],
    ['Nyari earphone 300rb, yang mau lepas kabari', 'not_selling'],
    ['Minta rekomendasi IEM 500rb dong', 'not_selling'],
    ['Review Moondrop Chu 2 harga 220rb bagus banget', 'not_selling'],
    ['WTS Chu 2 200rb SOLD', 'sold'],
    ['TERJUAL\nWTS:\n- Chu 2 200rb\n- EW200 450rb', 'sold'],
    ['WTS Simgot EW200 450rb sudah terjual', 'sold'],
  ];

  for (const [text, expectedReason] of cases) {
    const res = analyzePost(text);
    assert.equal(res.match, false, `harus ditolak: ${text}`);
    assert.equal(res.reason, expectedReason, `reason salah untuk: ${text}`);
  }
});

test('multi-item borongan dengan 1 item sold tetap lolos selama ada harga <= 1jt', () => {
  const text = 'WTS Borongan:\n- Chu 2 200rb (SOLD)\n- EW200 450rb ready\n- Blessing 3 3.5jt';
  const res = analyzePost(text);
  assert.equal(res.match, true);
  assert.equal(res.priceLabel, 'Rp 200.000 – Rp 450.000');
});

test('kartu Buy & Sell bawaan FB tanpa kata WTS tetap ditangkap', () => {
  const res = analyzePost('Moondrop Chu 2 Fullset\nRp 210.000', { isCommerceListing: true });
  assert.equal(res.match, true);
  assert.equal(res.priceLabel, 'Rp 210.000');
});

test('parser harga tidak salah membaca angka teknis & nomor HP', () => {
  const { prices } = extractPrices('WTS kabel 3.5mm 4.4mm 0.78mm 2pin 20Hz-20kHz 32ohm 100% WA 0812.345.678 tahun 2026');
  assert.deepEqual(prices, []);
});

test('ekstraksi URL postingan langsung bersih tanpa tracking params', () => {
  assert.deepEqual(
    extractPostUrl([
      '/groups/954011812858853/user/10001/',
      '/groups/954011812858853/posts/1122334455/?__cft__[0]=abc&__tn__=xyz',
    ]),
    {
      postId: '1122334455',
      url: 'https://www.facebook.com/groups/954011812858853/posts/1122334455/',
      isCommerce: false,
    }
  );

  assert.deepEqual(
    extractPostUrl(['/commerce/listing/99887766/?ref=group']),
    {
      postId: 'commerce_99887766',
      url: 'https://www.facebook.com/commerce/listing/99887766/',
      isCommerce: true,
    }
  );

  assert.deepEqual(
    extractPostUrl(['/photo/?fbid=555&set=gm.44332211&idorvanity=954011812858853']),
    {
      postId: '44332211',
      url: 'https://www.facebook.com/groups/954011812858853/posts/44332211/',
      isCommerce: false,
    }
  );
});

test('dedup hash stabil meski timestamp berubah & pesan Telegram aman dari HTML injection', () => {
  const h1 = normalizeForHash('Budi', '2 menit lalu\nWTS Chu 2 220rb fullset');
  const h2 = normalizeForHash('Budi', '15 menit lalu\nWTS Chu 2 220rb fullset');
  assert.equal(h1, h2);

  const msg = formatTelegramMessage({
    priceLabel: 'Rp 220.000',
    author: 'Budi <Audio>',
    text: 'WTS Chu 2 <mulus> & fullset',
    url: 'https://www.facebook.com/groups/954011812858853/posts/123/',
    isFallbackUrl: false,
  });
  assert.match(msg, /Budi &lt;Audio&gt;/);
  assert.match(msg, /&lt;mulus&gt; &amp; fullset/);
  assert.match(msg, /https:\/\/www\.facebook\.com\/groups\/954011812858853\/posts\/123\//);
});

test('isGroupFeedLocation hanya aktif di feed grup dan tidak mengganggu halaman detail post', () => {
  assert.equal(isGroupFeedLocation({ pathname: '/groups/954011812858853', search: '' }), true);
  assert.equal(isGroupFeedLocation({ pathname: '/groups/954011812858853/', search: '?sorting_setting=CHRONOLOGICAL' }), true);
  assert.equal(isGroupFeedLocation({ pathname: '/groups/954011812858853/buy_sell_discussion/', search: '' }), true);
  assert.equal(isGroupFeedLocation({ pathname: '/groups/954011812858853/posts/12345/', search: '' }), false);
  assert.equal(isGroupFeedLocation({ pathname: '/groups/954011812858853/permalink/12345/', search: '' }), false);
  assert.equal(isGroupFeedLocation({ pathname: '/groups/954011812858853/', search: '?multi_permalinks=12345' }), false);
});

test('cleanPostText membuang spam teks umpan "Facebook" dan label UI berulang', () => {
  const noisy = `${'Facebook\n'.repeat(25)}#WTS QoA Misty Blue 500rb\nKondisi like new\nSuka\nKomentari\nBagikan`;
  assert.equal(cleanPostText(noisy), '#WTS QoA Misty Blue 500rb\nKondisi like new');

  const msg = formatTelegramMessage({
    priceLabel: 'Rp 500.000',
    author: 'Andi',
    text: noisy,
    url: 'https://www.facebook.com/groups/954011812858853/posts/1665221325071228/',
    isFallbackUrl: false,
  });
  assert.doesNotMatch(msg, /^Facebook$/m);
  assert.match(msg, /#WTS QoA Misty Blue 500rb/);
});
