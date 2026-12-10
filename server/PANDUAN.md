# Panduan Server Sendiri — Materi AKPOL

Panduan ini untuk memasang web Materi AKPOL di **komputer sendiri**, tanpa Google Drive.
Setelah terpasang:

- Taruna membuka web dari HP/laptop seperti biasa, **tanpa login**.
- Hanya **admin** yang bisa upload, membuat folder, memindahkan, dan menghapus.
- Upload jauh lebih cepat (file dikirim apa adanya) dan **bisa dilanjutkan** jika Wi‑Fi putus.
- Video otomatis dibuat versi **1080p / 720p / 480p / 360p**. Pemutar memilih kualitas sendiri sesuai kecepatan internet (seperti YouTube), dan penonton juga bisa memilih manual (⚙️ → Kualitas).
- Word, PowerPoint, Excel, dan PDF bisa dibaca langsung di web, termasuk di HP.

---

## 1. Yang dibutuhkan

| Komponen | Saran |
|---|---|
| Prosesor | Intel Core i3/i5 **generasi 7 ke atas** (punya Quick Sync untuk memproses video dengan cepat), atau prosesor apa pun + kartu grafis NVIDIA |
| RAM | 8 GB |
| Penyimpanan | SSD untuk sistem + harddisk **1–2 TB** untuk materi |
| Jaringan | **Kabel LAN** ke router (jangan Wi‑Fi) |
| Listrik | **UPS**, supaya tidak mati mendadak saat listrik padam |
| Sistem operasi | **Ubuntu Server 24.04 LTS** (gratis) |
| Cadangan | Harddisk eksternal (disarankan) |

Tanpa GPU tetap bisa jalan, hanya proses video lebih lama (video 10 menit ±10–20 menit diproses). Selama diproses, video sudah bisa ditonton dalam kualitas aslinya.

## 2. Pasang Ubuntu Server

1. Unduh **Ubuntu Server 24.04 LTS** dari ubuntu.com, tulis ke flashdisk (pakai balenaEtcher/Rufus), lalu instal di komputer server.
2. Saat instalasi, centang **Install OpenSSH server** agar bisa diatur dari laptop lain.
3. Jika materi akan disimpan di harddisk kedua, pasang (mount) harddisk itu, mis. ke `/mnt/materi`. Minta bantuan teknisi jika belum terbiasa.
4. Di **router**, buat *DHCP reservation* / IP tetap untuk server ini (mis. `192.168.1.10`), supaya alamatnya tidak berubah-ubah.
   **Tidak bisa membuka pengaturan router/Wi‑Fi?** Tidak masalah — lewati langkah ini dan ikuti [bagian 6](#6-tanpa-akses-ke-pengaturan-router--wifi).

## 3. Pasang aplikasi

Masuk ke server (langsung atau lewat `ssh`), lalu jalankan:

```bash
git clone https://github.com/rivaldianggarapurwadi-gif/Materiakpol1.git
```

```bash
cd Materiakpol1/server
```

```bash
sudo ./install.sh
```

Pemasang akan bertanya:

- **Folder penyimpanan materi** — isi folder di harddisk besar, mis. `/mnt/materi/data`.
- **Domain** — kosongkan dulu jika belum punya (lihat bagian 5).
- **Nama dan kata sandi admin** — kata sandi minimal 8 karakter. Simpan baik-baik.

Pemasang juga otomatis: memasang Docker, mendeteksi GPU, menjalankan server, dan menjadwalkan cadangan setiap malam.
Server **otomatis menyala lagi** setelah komputer restart atau listrik padam.

Setelah selesai, buka **`http://<IP-server>/`** dari HP yang tersambung ke Wi‑Fi yang sama (mis. `http://192.168.1.10/`).
Alamat IP server bisa dilihat dengan perintah `hostname -I` (angka pertama).
Klik **Masuk admin** (di laptop ada di kanan atas; di HP ada di bar bawah, tab **Admin**), lalu buka **Upload** untuk menambah materi.

Jika halaman **tidak terbuka** dari HP padahal sudah satu Wi‑Fi, kemungkinan jaringan memblokir antarperangkat — lihat [bagian 6](#6-tanpa-akses-ke-pengaturan-router--wifi).

## 4. Pindahkan materi dari Google Drive

Semua folder, file, dan link YouTube dipindah dengan nama, folder, dan tanggal yang sama. Link video yang pernah dibagikan (`#v=...`) tetap berfungsi.

1. Cek dulu berapa banyak yang akan dipindah (tidak mengubah apa pun):

   ```bash
   docker compose exec app node src/cli.js migrate-drive --dry-run
   ```

2. Mulai pindahkan:

   ```bash
   docker compose exec app node src/cli.js migrate-drive
   ```

   Jika berhenti di tengah jalan (internet putus, dll.), **jalankan perintah yang sama lagi** — file yang sudah pindah dilewati.
   Jika ada file gagal karena "kuota download habis", tunggu 24 jam lalu jalankan lagi.

3. Setelah semua file pindah, video diproses di latar belakang. Lihat kemajuannya:

   ```bash
   docker compose logs -f worker
   ```

   (tekan `Ctrl+C` untuk keluar dari tampilan log; server tetap jalan)

4. Setelah semua beres dan taruna sudah memakai alamat baru, Google Drive tidak dipakai lagi. File di Drive boleh dibiarkan sebagai arsip.

## 5. Agar bisa dibuka dari luar kampus

Di jaringan kampus/asrama, web langsung bisa dibuka lewat `http://<IP-server>/`. Agar taruna juga bisa membuka dari rumah / data seluler, pilih salah satu:

### Pilihan A — IP publik + domain (terbaik untuk banyak penonton)

> Pilihan ini **butuh akses ke pengaturan router** (untuk port forwarding). Jika tidak bisa membuka pengaturan router, pakai Pilihan B.

1. **Cek apakah internet server punya IP publik.** Buka halaman status router dan catat "WAN IP". Lalu di server jalankan:

   ```bash
   curl -4 ifconfig.me
   ```

   Jika kedua angka **sama**, berarti punya IP publik. Jika **berbeda** (sering terjadi di IndiHome dan ISP lain — disebut *CGNAT*), minta IP publik ke ISP (kadang berbayar) atau pakai Pilihan B.
2. Beli domain (mis. di registrar lokal, ±Rp150 ribu/tahun) dan arahkan *A record* ke IP publik tersebut.
3. Di router, buat **port forwarding** port **80** dan **443** ke IP server.
4. Di server, edit file `.env`:

   ```bash
   nano .env
   ```

   ubah baris `SITE_ADDRESS` menjadi (ganti dengan domainmu):

   ```
   SITE_ADDRESS=materi.domainmu.id, :80
   ```

   lalu jalankan ulang:

   ```bash
   docker compose up -d
   ```

   Sertifikat HTTPS dibuat otomatis. Web bisa dibuka di `https://materi.domainmu.id/` dari mana saja, dan tetap bisa lewat `http://<IP-server>/` di jaringan lokal.

**Perkiraan kapasitas:** jumlah penonton 720p bersamaan dari luar ≈ kecepatan **upload** internet server (Mbps) ÷ 3. Contoh: upload 30 Mbps ≈ 10 penonton 720p sekaligus. Jika lebih banyak, pemutar otomatis turun ke 480p/360p agar tidak tersendat.

### Pilihan B — Tailscale Funnel (gratis, tanpa IP publik)

Cocok untuk pemakaian ringan. Kecepatannya terbatas, jadi tidak cocok untuk banyak orang menonton video sekaligus.

1. Daftar di tailscale.com, lalu di server:

   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   ```

   ```bash
   sudo tailscale up
   ```

   ```bash
   sudo tailscale funnel --bg 80
   ```

   Saat pertama kali, akan muncul link untuk masuk ke akun Tailscale dan link untuk **mengaktifkan Funnel** — buka link itu di browser lalu setujui.
2. Alamat publik `https://<nama-server>.<nama-tailnet>.ts.net/` akan ditampilkan. Bagikan alamat ini ke taruna.
   Funnel tetap aktif setelah server restart. Untuk melihat alamatnya lagi: `tailscale funnel status`.

> Jangan memakai **Cloudflare Tunnel versi gratis** untuk web ini: aturannya melarang dipakai untuk streaming video.

### Pilihan D — VPS kecil sebagai "pintu depan" domain (yang dipakai sekarang: manggalasatya60.com)

Pengunjung membuka **https://manggalasatya60.com**. Domain itu mengarah ke VPS IDCloudHost (`kentung`, IP `103.171.84.193`), dan Caddy di VPS meneruskan semua permintaan ke server kampus lewat Tailscale (`100.66.161.4`). Video tetap dikirim dari server kampus.

| Bagian | Isi |
|---|---|
| DNS GoDaddy | A `@` → `103.171.84.193`, A `www` → `103.171.84.193`, A `kampus` → `10.4.128.65` |
| Firewall IDCloudHost (`web`) | Masuk: TCP 22, 80, 443 dan UDP 41641. Keluar: semua |
| VPS | Tailscale (akun yang sama dengan server kampus) + Caddy |

Isi `/etc/caddy/Caddyfile` di VPS:

```
manggalasatya60.com, www.manggalasatya60.com {
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 100.66.161.4:80
}
```

Setelah mengubahnya: `sudo systemctl reload caddy`. Untuk masuk ke VPS: `ssh kentung@103.171.84.193`. Wi‑Fi kampus memblokir port 22, jadi pakai hotspot HP atau **Console** di dasbor IDCloudHost. Pastikan saldo IDCloudHost tidak habis, karena kalau VPS mati, domain ikut tidak bisa dibuka.

#### Cache di VPS (supaya web tidak lag)

WiFi server kampus sempit, jadi VPS menyimpan salinan file yang sama untuk semua orang (halaman, tampilan, gambar, potongan video, file materi). Taruna kedua dan seterusnya mengambilnya langsung dari VPS; bila kampus sedang tidak terjangkau, halaman dan video yang sudah tersimpan tetap terbuka. API, admin yang sedang masuk, upload, dan Materi Admin **tidak pernah** disimpan.

Pasang sekali, di VPS:

```bash
curl -fsSL https://raw.githubusercontent.com/rivaldianggarapurwadi-gif/Materiakpol1/main/server/vps/setup-cache.sh -o setup-cache.sh
sudo bash setup-cache.sh
```

Pembaruan tampilan (`git pull` di server kampus) muncul di VPS paling lambat 30 detik. Untuk mengosongkan cache: `sudo rm -rf /var/cache/nginx/akpol/* && sudo systemctl reload nginx`. Untuk membatalkan: `sudo cp /etc/caddy/Caddyfile.sebelum-cache /etc/caddy/Caddyfile && sudo systemctl reload caddy`.

#### Keamanan VPS (lakukan sekali)

1. **Login SSH pakai kunci, bukan kata sandi.** Di Mac: `ssh-keygen -t ed25519` (tekan Enter terus), lalu `ssh-copy-id kentung@103.171.84.193`. Coba `ssh kentung@103.171.84.193`. Kalau sudah **tidak** ditanya kata sandi VPS, matikan login dengan kata sandi:
   ```bash
   printf "PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n" | sudo tee /etc/ssh/sshd_config.d/00-keamanan.conf
   sudo systemctl reload ssh
   ```
   Kalau Mac hilang atau rusak, masuk lewat **Console** IDCloudHost lalu hapus file itu: `sudo rm /etc/ssh/sshd_config.d/00-keamanan.conf`.
2. **Blokir penebak kata sandi otomatis:** `sudo apt install -y fail2ban`.
3. **Pembaruan keamanan otomatis** sudah aktif di Ubuntu. Sebulan sekali: `sudo apt update && sudo apt upgrade -y`.
4. Setelah domain jalan, **matikan Funnel** di server kampus supaya hanya ada satu pintu masuk dari internet: `sudo tailscale funnel reset`.

### Pilihan C — Link YouTube untuk video penting

Untuk video yang sangat sering ditonton dari luar, upload ke YouTube (*unlisted*/tidak publik) lalu tambahkan lewat **Upload → Tambah video / link YouTube → Dari YouTube**. Tidak memakai internet server sama sekali.

## 6. Tanpa akses ke pengaturan router / Wi‑Fi

Server tetap bisa dipakai walaupun halaman pengaturan router/modem (mis. `192.168.1.1`) tidak bisa dibuka — misalnya kata sandinya dipegang ISP atau jaringan milik kampus.
Yang berubah hanya tiga hal:

| Biasanya lewat router | Penggantinya |
|---|---|
| IP tetap untuk server | Pakai **nama** server: `http://materi-akpol.local/` (langkah 6.1) |
| Port forwarding untuk akses dari luar | **Tailscale Funnel** (langkah 6.3) — tidak perlu router sama sekali |
| Cek IP publik / CGNAT | Tidak perlu — Tailscale Funnel tetap jalan walaupun ISP memakai CGNAT |

### 6.1 Buka web lewat nama, bukan angka IP

Tanpa router, IP server bisa berubah setelah restart. Supaya taruna tidak perlu tahu angka IP-nya, beri server sebuah nama:

```bash
sudo hostnamectl set-hostname materi-akpol
```

```bash
sudo apt install -y avahi-daemon
```

Sekarang web bisa dibuka di **`http://materi-akpol.local/`** dari perangkat di Wi‑Fi yang sama.

- Bisa di iPhone/iPad, laptop Windows 10/11, Mac, dan Linux.
- **Sebagian HP Android tidak mengenali alamat `.local`.** Untuk HP tersebut pakai angka IP (`hostname -I` di server), atau alamat Tailscale dari langkah 6.3 yang bisa dibuka di semua HP.

### 6.2 Cek apakah HP bisa menjangkau server

Banyak Wi‑Fi kampus/asrama/kantor menyalakan **isolasi perangkat** (*client isolation*): HP bisa internetan, tetapi tidak bisa membuka perangkat lain di Wi‑Fi yang sama.
Cara cek: sambungkan HP ke Wi‑Fi yang sama dengan server, lalu buka `http://<IP-server>/`.

- **Halaman terbuka** → aman, jaringan lokal bisa dipakai (cepat dan tidak memakai kuota internet).
- **Tidak terbuka / loading terus** → jaringan memblokir antarperangkat. Pakai alamat **Tailscale Funnel** (langkah 6.3) untuk semua orang, termasuk yang di kampus.
  Server yang tersambung dengan **kabel LAN** biasanya tetap bisa dijangkau dari Wi‑Fi; jika server memakai Wi‑Fi, coba pindah ke kabel dulu.

### 6.3 Akses dari mana saja dengan Tailscale Funnel

Ikuti **Pilihan B** di [bagian 5](#pilihan-b--tailscale-funnel-gratis-tanpa-ip-publik). Hasilnya alamat `https://materi-akpol.<nama-tailnet>.ts.net/` yang bisa dibuka dari HP mana pun, di mana pun, tanpa mengubah pengaturan router.
Admin bisa login dan upload lewat alamat ini juga.

Batasannya: kecepatan Funnel terbatas. Untuk dokumen dan video sesekali cukup, tetapi jika banyak taruna menonton video bersamaan bisa tersendat (pemutar akan otomatis turun ke 480p/360p).
Untuk video yang paling sering ditonton, tambahkan juga sebagai **link YouTube** (Pilihan C di bagian 5).

### 6.4 Jika nanti ingin akses router lagi

- Nama pengguna dan kata sandi router sering tertulis di **stiker di bawah/belakang modem**.
- Pelanggan IndiHome dan ISP lain: kata sandi admin penuh biasanya dipegang ISP. Hubungi layanan pelanggan ISP untuk meminta **port forwarding 80 dan 443** atau **IP publik**, lalu pakai Pilihan A di bagian 5.
- Jaringan milik kampus: minta bagian IT kampus memberi server IP tetap dan, jika boleh, membuka akses dari luar.

## 7. Mengelola admin

Semua perintah dijalankan dari folder `Materiakpol1/server`.

| Tugas | Perintah |
|---|---|
| Tambah admin (mis. untuk pengajar) | `docker compose exec app node src/cli.js add-admin budi` |
| Ganti kata sandi admin | perintah yang sama dengan nama admin yang sudah ada |
| Hapus admin | `docker compose exec app node src/cli.js remove-admin budi` |
| Daftar admin | `docker compose exec app node src/cli.js list-admins` |

Mengganti kata sandi otomatis mengeluarkan admin itu dari semua perangkat.

## 7a. Kuis buatan AI (Claude)

Tombol **📝 Kuis** di tiap mapel memakai soal yang disusun Claude dari materi di folder itu. Soal dibuat **sekali per file**
atas permintaan admin, disimpan di database server, lalu dipakai semua taruna (taruna tidak memicu biaya apa pun).
File yang belum punya soal AI tetap mendapat soal otomatis biasa.

1. Buat kunci API di <https://platform.claude.com> → *Settings → API keys* (perlu saldo / metode pembayaran).
2. Di server, isi `server/.env`:
   ```
   ANTHROPIC_API_KEY=sk-ant-...
   QUIZ_MODEL=claude-haiku-5-5
   ```
3. Bangun ulang dan jalankan ulang server (paket Claude ikut terpasang):
   ```bash
   cd ~/Materiakpol1/server && docker compose build app && docker compose up -d
   ```
4. Cek server bisa menjangkau Claude:
   ```bash
   docker compose exec app node -e "fetch('https://api.anthropic.com').then(r=>console.log('OK',r.status),e=>console.log('GAGAL',e.message))"
   ```
5. Masuk sebagai admin → buka mapel → **📝 Kuis** → **Buat soal AI**. Biarkan halaman terbuka; ± 1 menit per file.

Perkiraan biaya dengan `claude-haiku-5-5` (bawaan, termurah): ± Rp100–250 per file materi setiap kali dibuatkan ± 20 soal.
Dengan `claude-opus-5-5` soalnya lebih tajam tetapi ± 40× lebih mahal (± Rp2.000–4.000 per file). File hasil scan (tanpa teks) dan blangko kosong
tidak dikirim / tidak menghasilkan soal. Hapus file = soal AI-nya ikut terhapus.

### Kuis dengan NotebookLM (dipakai sejak 10 Des 2026)

Soal pilihan ganda sekarang dibuat **NotebookLM** lewat useapi.net (`USEAPI_TOKEN` di `server/.env`, akun Google khusus
`anggarapurwadi1@gmail.com`, paket Google gratis). Soal essay tetap memakai Claude (`ANTHROPIC_API_KEY`).
Buat soal untuk semua mapel sekaligus: masuk admin → buka mapel → **📝 Kuis** → **🔄 Semua mapel**.

**Cadangan soal lama (buatan Claude), dihapus 10 Des 2026:**
`/data/backups/quiz-ai-2026-12-10T18-55-31-936Z.json` (di dalam container `app`; di laptop server:
`~/Materiakpol1/server/data/backups/quiz-ai-2026-12-10T18-55-31-936Z.json`).

Mengembalikan soal lama (soal dengan file yang sama ditimpa):
```bash
cd ~/Materiakpol1/server && docker compose exec app node src/quiz-reset.js --restore /data/backups/quiz-ai-2026-12-10T18-55-31-936Z.json
```
Menghapus semua soal lagi (cadangan baru dibuat otomatis): `docker compose exec app node src/quiz-reset.js`

## 8. Cadangan dan pemulihan

**Otomatis setiap malam pukul 02:30**: database disalin ke `<folder data>/backups/` (14 hari terakhir disimpan).

**Sangat disarankan: salin juga ke harddisk eksternal.**

1. Colok dan pasang harddisk eksternal, mis. di `/mnt/cadangan` (pastikan otomatis terpasang saat boot lewat `/etc/fstab`).
2. Tambahkan ke `.env`:

   ```
   BACKUP_DEST=/mnt/cadangan
   ```

Mulai malam itu, database **dan semua file asli** ikut disalin ke `/mnt/cadangan/materi-akpol/`. File yang dihapus di web tidak ikut terhapus dari cadangan.
Cadangan manual kapan saja:

```bash
sudo ./scripts/backup.sh
```

**File terhapus tidak sengaja?** File yang dihapus di web masuk ke `<folder data>/trash/` selama 30 hari. Hubungi teknisi untuk mengembalikannya.

**Memulihkan ke komputer baru:**

1. Pasang Ubuntu dan aplikasi seperti bagian 2–3 (folder data boleh kosong).
2. Hentikan server:

   ```bash
   docker compose down
   ```

3. Salin file asli dan database dari cadangan (ganti `/mnt/materi/data` dengan folder data, dan `TANGGAL` dengan cadangan terbaru):

   ```bash
   sudo rsync -a /mnt/cadangan/materi-akpol/files/ /mnt/materi/data/media/files/
   ```

   ```bash
   sudo cp /mnt/cadangan/materi-akpol/backups/akpol-TANGGAL.sqlite /mnt/materi/data/db/akpol.sqlite
   ```

   ```bash
   sudo rm -f /mnt/materi/data/db/akpol.sqlite-wal /mnt/materi/data/db/akpol.sqlite-shm
   ```

   ```bash
   sudo chown -R 1000:1000 /mnt/materi/data
   ```

4. Nyalakan lagi dan buat ulang versi video/thumbnail/pratinjau:

   ```bash
   docker compose up -d
   ```

   ```bash
   docker compose exec app node src/cli.js reprocess --missing
   ```

## 9. Perawatan rutin

| Tugas | Perintah |
|---|---|
| Ringkasan (jumlah materi, sisa disk) | `docker compose exec app node src/cli.js status` |
| Memperbarui aplikasi | `git pull` lalu `docker compose up -d --build` |
| Memperbarui tampilan saja | `git pull` (langsung tampil; muat ulang halaman di browser) |
| Melihat statistik pengunjung | Masuk admin → menu **📊 Statistik** (pengunjung per hari, materi & video terpopuler, kampus/internet, perangkat, jam ramai). Tidak mencatat nama atau IP; kunjungan admin tidak dihitung |
| Mencatat tugas kuliah (sub-web **Tugas**) | Buka `manggalasatya60.com/?page=tugas` → masuk admin → **＋ Catat tugas** (mapel, instruksi, tenggat). Sub-web Tugas **tertutup untuk taruna sampai admin menekan “Terbitkan untuk taruna”** (bisa ditutup lagi kapan saja); setelah terbit, tugas tampil di portal, beranda Bahan Pelajaran, dan folder mapelnya. **🔔 Ingatkan** menyalin teks untuk grup WhatsApp dan mencatat pengingat di riwayat tugas; **🖨 Rekap** mencetak daftar tugas + riwayat pengingat untuk dosen |
| Melihat log | `docker compose logs -f` |
| Restart server | `docker compose restart` |
| Proses ulang file yang gagal | `docker compose exec app node src/cli.js reprocess --failed` |
| Rapikan materi ke folder per mapel, masing-masing dengan tepat 4 subfolder MATERI DOSEN / TENTIR PDF / TENTIR PPT / VIDEO; folder lama digabung lalu dihapus (lihat rencana dulu) | `docker compose exec app node src/cli.js organize-mapel`, lalu tambahkan `--apply` untuk menjalankan |
| Setelah memasang GPU baru | `sudo ./install.sh` lalu `docker compose exec app node src/cli.js reprocess --all-videos` |

Di web, admin akan melihat peringatan jika **disk hampir penuh** (sisa < 10 GB) atau ada **file gagal diproses** (tanda ⚠️ di halaman **Upload**; klik ikon ↻ untuk mencoba lagi).

Ubuntu memasang pembaruan keamanan otomatis. Sesekali (mis. sebulan sekali) jalankan `sudo apt update && sudo apt upgrade` lalu restart komputer.

## 10. Masalah umum

| Gejala | Penyebab / solusi |
|---|---|
| Web tidak bisa dibuka dari HP | Pastikan HP di Wi‑Fi yang sama, alamat diketik `http://` (bukan `https://`) untuk IP lokal, dan server menyala: `docker compose ps`. Jika tetap tidak bisa, Wi‑Fi kemungkinan memblokir antarperangkat — pakai Tailscale Funnel (bagian 6) |
| `materi-akpol.local` tidak bisa dibuka | Sebagian HP Android tidak mendukung alamat `.local`. Pakai angka IP (`hostname -I` di server) atau alamat Tailscale |
| Alamat IP server berubah | Terjadi jika tidak ada IP tetap di router. Pakai `http://materi-akpol.local/` atau alamat Tailscale (bagian 6) |
| Tidak bisa membuka pengaturan router | Tidak wajib. Lihat bagian 6 |
| Video "sedang diproses" lama sekali | Normal tanpa GPU untuk video panjang. Lihat kemajuan: `docker compose logs -f worker` |
| Upload terhenti "Koneksi terputus" | Akan dilanjutkan otomatis saat koneksi kembali. Jika halaman tertutup, pilih file yang sama lagi di folder yang sama — upload melanjutkan dari posisi terakhir |
| Lupa kata sandi admin | `docker compose exec app node src/cli.js add-admin <nama>` untuk membuat kata sandi baru |
| "Terlalu banyak percobaan" saat login | Tunggu 15 menit |
| HTTPS domain tidak jalan | Cek port forwarding 80 & 443 di router dan A record domain. Log: `docker compose logs caddy` |
| Disk penuh | Hapus materi yang tidak dipakai, kosongkan sampah lebih cepat: `docker compose exec app node src/cli.js purge-trash 0`, atau pindah ke harddisk lebih besar |

---

*Catatan teknis untuk pengembang ada di `HANDOFF-self-hosted-server.md` dan kode di folder `server/`.*
