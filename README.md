# NaLis — Buku Kas

Aplikasi buku kas berbasis web statis. Frontend dapat di-host di GitHub Pages; autentikasi dan penyimpanan data menggunakan Supabase.

## Fitur

- Login dengan nama pengguna atau email. Admin membuat akun nama pengguna dan password; password dikelola Supabase Auth dan tidak disimpan sebagai teks biasa di tabel aplikasi.
- Peran admin, pencatat, dan viewer.
- Banyak kas dengan saldo awal dan saldo berjalan.
- Menu samping menampilkan Ringkasan lalu tiap buku kas sesuai urutan pendaftaran. Pada layar lebar ikon hamburger hanya terlihat saat menu disembunyikan.
- Memilih buku kas menampilkan saldo kas terpilih dalam bar ringkas, total seluruh kas, dan aksi Masuk/Keluar/Transfer. Saldo kas terpilih bisa disembunyikan atau ditampilkan dengan tombol mata; pilihan terakhir diingat per pengguna.
- Riwayat buku kas menampilkan satu bulan, dapat diganti dengan tombol bulan sebelumnya/berikutnya, dan dimuat bertahap maksimal 30 baris setiap kali.
- Di ponsel, tabel transaksi tetap satu baris per transaksi tanpa geser horizontal; tanggal dan jam ditumpuk, kolom jenis disembunyikan, warna baris membedakan masuk/keluar/transfer, dan buku kas terpilih menampilkan saldo berjalan di bawah nominal.
- Kategori pemasukan dan pengeluaran yang bisa dikelola admin, termasuk impor beberapa nama sekaligus dengan satu baris per kategori. Kategori yang digunakan dapat dihapus setelah catatan terkait dipindahkan ke kategori aktif sejenis.
- Impor riwayat kas dari satu sheet Excel `.xlsx` ke kas yang sedang dibuka; pemeriksaan duplikasi mencegah sheet identik diimpor dua kali ke kas yang sama.
- Utang dan piutang dapat dicatat mandiri tanpa memengaruhi saldo kas. Pokok dan setiap cicilan dapat dihubungkan secara terpisah ke kas; jika dihubungkan, kas dan kategori yang sesuai wajib dipilih.
- Pencatatan transaksi dengan waktu lokal saat ini sebagai nilai awal.
- Format rupiah bulat atau dua angka desimal dapat diatur bersama oleh admin melalui menu **Pengaturan**.
- Transfer antar kas tercatat sebagai transaksi berpasangan; pembatalan transfer membatalkan kedua sisinya.
- Transaksi biasa dapat diubah atau dihapus permanen. Menghapus transfer menghapus kedua sisinya; transaksi utang/piutang yang terhubung ke kas dikelola dari menu Utang Piutang.
- Laporan berdasarkan tanggal, kas, dan kategori, beserta grafik dan ekspor Excel/PDF. Filter tanggal dan pilihan lain langsung memperbarui laporan.
- Buku kas yang sedang dibuka dapat diekspor ke Excel atau PDF untuk bulan yang dipilih.
- Bisa dipasang sebagai PWA; shell aplikasi tetap dapat dibuka offline, tetapi data kas dan semua perubahan membutuhkan koneksi Supabase.
- Sesi login disimpan di browser dan diperbarui otomatis oleh Supabase.
- Data kas tidak disimpan atau diantrekan secara lokal. Jika tidak ada jaringan, aplikasi menampilkan pemberitahuan dan perubahan tidak disimpan.
- Selain sesi login, yang disimpan di browser hanya preferensi tampilan (saldo terlihat/tersembunyi dan halaman terakhir); nilai transaksi, kategori, dan saldo tidak disimpan lokal.
- RLS aktif dan operasi sensitif dijalankan melalui fungsi database.
- Library grafik, Excel, dan PDF dimuat saat fiturnya digunakan agar halaman awal lebih ringan.

## Menyiapkan Supabase

1. Buat project di Supabase.
2. Buka **SQL Editor**, lalu jalankan seluruh isi `supabase/schema.sql`.
   Jika project sudah memakai skema versi sebelumnya, jalankan kembali file ini agar fungsi terbaru tersedia, catatan utang/piutang dapat berdiri sendiri, dan pengaturan format nominal bersama tersimpan.
3. Di **Authentication → URL Configuration**, masukkan URL GitHub Pages sebagai Site URL setelah situs diterbitkan. Tambahkan URL lokal `http://127.0.0.1:8765/**` dan URL GitHub Pages (misalnya `https://USERNAME.github.io/NAMA-REPOSITORY/**`) ke Redirect URLs untuk akun email yang sudah ada.
4. Di pengaturan provider Email, nonaktifkan pendaftaran publik (**Allow new users to sign up**) agar akun baru hanya dibuat admin.
5. Untuk membuat admin pertama, tambahkan akun email/password dari **Authentication → Users → Add user**. Trigger skema membuat profilnya. Lalu jalankan perintah berikut di SQL Editor dengan UUID akun:

   ```sql
   update public.profiles
   set role = 'admin', is_active = true
   where id = 'UUID-AKUN-ADMIN';
   ```

6. Salin **Project URL** dan **publishable key** (atau legacy `anon` key) dari **Project Settings → API** ke `config.js`. Kedua nilai ini memang digunakan frontend. Jangan pernah menaruh `service_role` key di file frontend.

## Membuat pengguna

Pembuatan pengguna memakai Supabase Edge Function sehingga service-role key tidak pernah dikirim ke browser. Akun dibuat dengan username dan password sementara; username dipetakan ke identitas internal Supabase Auth dan tidak memerlukan alamat email sungguhan.

1. Deploy function:

   ```sh
   supabase functions deploy create-user
   ```

2. Atur secret `SUPABASE_SERVICE_ROLE_KEY` untuk Edge Function melalui Supabase CLI atau Dashboard. URL dan anon key tersedia otomatis di lingkungan function Supabase.
3. Admin dapat membuat akun dan menentukan peran dari menu **Pengguna**. Sampaikan username dan password sementara kepada pengguna secara pribadi.

Password tidak disimpan di `profiles` atau tabel aplikasi lain; Supabase Auth mengelola kredensial tersebut. Pengguna lama yang login dengan email tetap dapat masuk.

## Deploy ke GitHub Pages

1. Masukkan file project ke repository GitHub.
2. Isi `config.js` dengan Project URL dan publishable/anon key.
3. Di repository, buka **Settings → Pages**, pilih branch dan folder root (`/`), lalu simpan.
4. Atur URL Pages yang muncul sebagai Site URL dan Redirect URL di Supabase **Authentication → URL Configuration**.

File frontend bersifat publik. Keamanan akses data bergantung pada RLS di `schema.sql`; jangan menonaktifkannya.

## Mengimpor buku kas Excel lama

1. Pastikan admin telah menjalankan versi terbaru `supabase/schema.sql`.
2. Buka **Kelola kas**, pilih **Impor Excel** pada kas tujuan, lalu unggah file `.xlsx` dan pilih satu sheet.
3. Sheet harus memiliki kolom tanggal, keterangan, kategori, masuk, dan keluar. Kolom saldo serta baris saldo awal diabaikan; saldo awal yang tersimpan di NaLis tidak diubah.
4. Periksa ringkasan, masalah baris, kategori baru, dan contoh transaksi sebelum menekan **Impor transaksi**. Sheet dengan masalah tidak dapat diimpor; admin dapat membuat kategori yang belum ada secara otomatis.
5. Semua transaksi dalam satu sheet disimpan atomik. Sheet yang sama tidak dapat diimpor ulang ke kas yang sama; maksimal 2.000 transaksi per impor.
6. Baris berkategori **Transfer Saldo** dipasangkan dengan kas aktif yang dipilih saat impor. Kolom Masuk/Keluar menentukan arah. Jika baris cermin yang sama ada di sheet kas pasangan, impor mencocokkannya berdasarkan arah, tanggal, dan jumlah agar tidak menggandakan transfer; nomor baris tidak perlu sama. Kategori tersebut tidak dibuat sebagai kategori transaksi biasa.

File dibaca dan diproses di browser. Aplikasi hanya mengirim transaksi yang sudah diparse ke Supabase; workbook tidak diunggah ke layanan pihak ketiga.

## PWA dan sesi login

- Deploy melalui HTTPS (GitHub Pages sudah menggunakan HTTPS), lalu buka aplikasi di Chrome/Edge dan pilih **Pasang aplikasi**. Pada iPhone/iPad, gunakan menu Share → **Add to Home Screen**.
- Service worker hanya menyimpan file shell aplikasi untuk mendukung pembukaan halaman saat offline. Data Supabase dan respons API tidak disimpan di cache service worker; pencatatan dan pemuatan data tetap memerlukan internet.
- Data transaksi, saldo, dan kategori tidak disalin ke penyimpanan lokal. Saat offline, aplikasi memberi tahu pengguna; perubahan tidak disimpan atau dikirim belakangan secara otomatis.
- Supabase Auth menyimpan sesi di penyimpanan lokal browser dan memperbarui token secara otomatis. Pengguna tetap login setelah menutup atau membuka ulang aplikasi, kecuali menekan **Keluar**, sesi dicabut, storage browser dibersihkan, atau kebijakan sesi Supabase mengakhirinya. Ini menjaga sesi tetap awet tanpa menjanjikan login permanen yang melewati kontrol keamanan.
- Halaman terakhir yang dibuka dan buku kas terpilih disimpan per pengguna pada browser yang sama, lalu dipulihkan setelah aplikasi dibuka kembali.
