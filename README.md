# FB Group WTS Monitor → Telegram

Userscript untuk memantau postingan jualan (**WTS / Sell / Jual / dll.**) di grup Facebook secara otomatis dan mengirim notifikasi beserta **link langsung postingan** ke Telegram.

## Fitur

- **Auto-sort terbaru:** Otomatis membuka feed grup dengan urutan `CHRONOLOGICAL` (*Postingan baru*) tanpa mengganggu saat kamu membuka detail postingan.
- **Filter jualan & harga (`Rp 0 – Rp 1.000.000`):**
  - Menangkap postingan `WTS`, `Sell`, `Jual`, `Dijual`, `Lepas`, `Mahar`, `FS`, `For Sale`, `Open Price`, `Turun Harga`, dan kartu *Buy & Sell* bawaan Facebook.
  - Menolak postingan `WTB`, *nyari/rekomendasi*, dan postingan yang sudah `SOLD` / `TERJUAL`.
  - Harga tidak ditulis (*"PM/japri"*) atau placeholder (`Rp0`, `Rp1`, `Rp123.456`) tetap lolos dengan label **`[Harga cek manual]`**.
  - Menolak postingan yang semua harga aslinya di atas batas maksimal (`> Rp 1.000.000`).
- **Link langsung bersih:** Setiap notifikasi Telegram menyertakan URL langsung ke postingan tanpa parameter tracking.
- **Auto-refresh ~10 menit:** Reload otomatis tiap `570–630` detik (acak agar aman untuk akun utama) lengkap dengan badge countdown kecil (`🔄 WTS mm:ss`) di pojok kiri bawah.
- **Anti-duplikat & proteksi akun:** Menyimpan riwayat post yang sudah terkirim, melewati post lama pada jalan pertama (*first-run seeding*), dan otomatis *pause* + kirim peringatan Telegram jika Facebook meminta login/verifikasi.

---

## Cara Instalasi

### 1. Siapkan Bot Telegram & Chat ID
1. Buka Telegram, cari **[@BotFather](https://t.me/BotFather)** → kirim `/newbot` → ikuti instruksi sampai mendapat **HTTP API Token**.
2. Klik link bot barumu (`t.me/...`) lalu klik **Start** *(wajib agar bot diizinkan mengirim pesan ke akunmu)*.
3. Ambil **Chat ID** akunmu:
   - Cara cepat: buka `https://api.telegram.org/bot<TOKEN_KAMU>/getUpdates` di browser lalu salin angka pada `"chat":{"id": ...}`.
   - Atau chat **[@userinfobot](https://t.me/userinfobot)** → klik **Start** → salin angka `Id`.

### 2. Pasang Ekstensi Userscript
Install **Violentmonkey** (disarankan) atau **Tampermonkey** di browser:
- **Firefox:** https://addons.mozilla.org/en-US/firefox/addon/violentmonkey/
- **Chrome / Brave / Edge:** https://chromewebstore.google.com/detail/violentmonkey/jinjaccalgkegednnccohejagnlnfdag

### 3. Pasang Script
1. Klik ikon **Violentmonkey** di toolbar browser → klik **`+`** (*Create a new script*).
2. **Hapus seluruh template bawaan**, lalu copy-paste semua isi file [`fb-wts-telegram.user.js`](./fb-wts-telegram.user.js).
3. Klik **Save & Close**.

### 4. Konfigurasi & Jalankan
1. Buka halaman grup Facebook target (pastikan sudah login):
   `https://www.facebook.com/groups/954011812858853`
2. Refresh halaman (`F5`), lalu klik ikon **Violentmonkey** → pilih **⚙️ Set Token & Chat ID Telegram** → masukkan **Bot Token** dan **Chat ID**.
3. Klik **📨 Test Kirim Notif Telegram** untuk memastikan bot terhubung.
4. Klik kanan tab grup Facebook → pilih **Pin Tab**.
   - *(Khusus Chrome/Brave/Edge)*: tambahkan `facebook.com` ke daftar pengecualian **Memory Saver** (*Always keep these sites active*) agar tab tidak ditidurkan browser.

---

## Menu Kontrol (via Ikon Violentmonkey)

- **⚙️ Set Token & Chat ID Telegram** — simpan/ubah kredensial bot (disimpan lokal di storage ekstensi, bukan di kode).
- **📨 Test Kirim Notif Telegram** — kirim pesan uji coba ke Telegram.
- **🔍 Scan Postingan di Layar Sekarang** — pindai manual post yang sedang tampil di layar beserta ringkasannya.
- **⏱️ Cek Status & Sisa Waktu Refresh** — lihat status aktif/pause, waktu refresh terakhir, dan jadwal refresh berikutnya.
- **⏸️ Pause / ▶️ Resume Monitor** — jeda atau lanjutkan pemantauan.
- **🗑️ Reset Riwayat Post Terbaca** — hapus cache riwayat post untuk scan ulang dari awal.

---

## Kustomisasi & Unit Test

Ubah bagian `CONFIG` di bagian atas [`fb-wts-telegram.user.js`](./fb-wts-telegram.user.js) jika ingin menyesuaikan:
- `GROUP_ID` (serta baris `@match` di header) untuk mengganti grup target.
- `MIN_PRICE` / `MAX_PRICE` untuk mengubah rentang harga.
- `RELOAD_MIN_SEC` / `RELOAD_MAX_SEC` untuk mengubah interval auto-refresh.

Menjalankan unit test filter & parser harga (butuh Node.js >= 18):
```bash
node --test fb-wts-telegram.test.js
```

## Catatan Penting

- Karena berjalan sebagai Userscript di browser, **browser harus tetap terbuka dan laptop tidak boleh dalam kondisi mati atau *sleep*** agar pemantauan terus berjalan (layar dimatikan / *screen blank* tidak masalah selama sistem tidak *sleep*).
- **Jangan pernah menyimpan Bot Token di dalam repository publik.** Simpan token hanya melalui menu ekstensi Violentmonkey/Tampermonkey.
