# Aplikasi Android Portal Pelanggan (BillingNet)

APK ini adalah "shell" WebView yang memuat **portal pelanggan** dari server
BillingNet (`https://<domain>/billingnet/portal`). Pelanggan login memakai akun
role **pelanggan** yang dibuat admin di form Pelanggan Baru / panel Akun User
Portal, lalu bisa:

- cek tagihan & riwayat pembayaran,
- membayar online (link invoice/gateway),
- lapor gangguan (dengan “Bagikan lokasi”),
- melihat status gangguan & data isolir.

## Build tanpa Gradle

```bash
cd billingnet/android
ANDROID_HOME=/path/ke/android-sdk ./build.sh
# hasil: billingnet-portal.apk
```

Skrip memakai `aapt2` → `javac` → `d8` → `zipalign` → `apksigner` dari
build-tools 35.0.0 (tidak perlu Gradle/AGP). Ubah `START_URL` di
`src/id/vibecoder/billingnet/MainActivity.java` bila domain berbeda.

APK hasil build disalin ke `public/apk/billingnet-portal.apk` supaya bisa
diunduh pelanggan dari halaman `/portal/app`.

## iPhone

Untuk iPhone tidak perlu APK: portal sudah PWA — buka `/portal` di Safari →
**Bagikan** → **Tambah ke Layar Utama**.
