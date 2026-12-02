# LatihSNBT — Tryout SNBT Adaptif

> **SLAY HACKS 2026** — fork of LatihSNBT (the #BuildHybridAI 2026 entry),
> reworked for SLAY: direct Groq + Gemini APIs instead of Firebase AI Logic.
> Web app latihan soal SNBT adaptif untuk pelajar Indonesia, dibangun dengan
> **Groq dan Gemini** (API langsung, dengan validator + bank soal terverifikasi
> sebagai cadangan).

**English summary:** LatihSNBT is an adaptive SNBT practice web app for
Indonesian students. SNBT (Seleksi Nasional Berdasarkan Tes) is Indonesia's
state-university entrance exam. The app generates original SNBT-style
questions live with Groq first, then Gemini, runs timed tryouts,
maps the student's weaknesses per subtopic, and builds a 7-day drill plan.
Free, no login, text-only.

## Yang bisa dilakukan app ini

1. **Pilih subtes** — 7 subtes SNBT: Penalaran Umum, Pengetahuan dan
   Pemahaman Umum, Pemahaman Bacaan dan Menulis, Pengetahuan Kuantitatif,
   Literasi Bahasa Indonesia, Literasi dalam Bahasa Inggris, dan Penalaran
   Matematika.
2. **Pilih mode** — Drill Cepat (5 soal, tanpa timer) atau Tryout (15 soal
   yang dibuat AI, atau 14 soal contoh untuk 5 subtes baru; berwaktu ~75
   detik/soal seperti ujian asli).
3. **Soal dibuat AI secara live** — Groq (`gpt-oss-20b`, default) dulu,
   kalau gagal baru Gemini (`gemini-4-hydrogen`); setiap soal lolos
   validasi otomatis dulu, dan kalau kedua AI gagal, soal diambil dari
   bank soal terverifikasi (170 soal orisinal gaya SNBT).
4. **Hasil** — skor, pembahasan per soal, **peta kelemahan** per subtopik
   (misal "Statistika 40%, Peluang 80%"), dan **rencana latihan 7 hari** yang
   menargetkan topik terlemah, plus tombol tryout ulang / drill per topik.
5. **Laporkan soal salah** — setiap soal punya tombol laporan; laporan
   tersimpan di localStorage.
6. **Progres tersimpan** — skor terbaik dan riwayat sesi tersimpan di
   localStorage (tanpa login).

Ini **bukan chatbot**: tidak ada kolom chat bebas. AI bekerja di dalam sistem
terstruktur — generate soal, menilai, mendiagnosis kelemahan, menyusun rencana.

## AI: Groq → Gemini → bank soal terverifikasi

Soal dibuat lewat dua server route, bukan lewat Firebase:

- `/api/generate-questions-groq` — Groq (`gpt-oss-20b`, default), kunci
  `GROQ_API_KEY`.
- `/api/generate-questions` — Gemini Developer API (`gemini-4-hydrogen`),
  kunci `GEMINI_API_KEY`.

Rantai fallback per batch soal: **Groq dulu, lalu Gemini, lalu bank soal
terverifikasi** — dengan total budget 10 detik. Setiap kaki cuma dicoba
sekali; kalau keduanya gagal, bank yang mengisi. Semua soal (dari AI
maupun bank) melewati **validator** yang sama: soal yang tidak sesuai
format ditolak dan diganti dari bank.

- **Catatan jujur:** tingkat valid AI bervariasi (pengukuran live 1–2 Des
  2026: Groq ~26–60%, Gemini flash ~40% saat tidak overload, sering 503).
  Karena itu validator + bank itu penting — app tidak pernah menampilkan
  soal yang tidak lolos validasi, dan UI selalu menampilkan sumber soal
  yang benar-benar dipakai (tidak pernah dipalsukan).

## Menjalankan

```bash
npm install
npm run dev      # http://localhost:3000
npm test         # Vitest (logika murni: skor, peta kelemahan, rencana, timer, validasi JSON)
npm run type-check
npm run build
```

## Menghubungkan AI (langkah pemilik project)

1. Buat API key Groq gratis di [Groq console](https://console.groq.com/)
   (tanpa kartu) dan API key Google AI Studio gratis di
   [AI Studio](https://aistudio.google.com/) (tanpa kartu, tanpa billing).
2. Salin `.env.example` ke `.env.local` dan isi `GROQ_API_KEY` dan
   `GEMINI_API_KEY`. **Jangan pakai prefix `NEXT_PUBLIC_`** — kedua key ini
   server-side saja, tidak boleh sampai ke browser.
3. Deploy ke Vercel dengan env var yang sama (Production).

**Tanpa kedua key itu**, app tetap jalan dalam **mode contoh**: memakai
170 soal contoh terverifikasi (diberi label "Soal contoh"), semuanya dicek
tangan, dan menampilkan banner "AI belum dikonfigurasi". App tidak pernah
berpura-pura panggilan AI berhasil.

## Struktur

```
src/
  app/            Next.js App Router (page.tsx = orkestrator alur)
  components/     HomeScreen, QuizScreen, ResultsScreen
  lib/
    types.ts          tipe + metadata 7 subtes
    logic.ts          logika murni (skor, peta kelemahan, rencana, timer, validasi JSON)
    logic.test.ts     Vitest
    sample-questions.ts  100 soal contoh orisinal, dicek tangan (bukan salinan soal SNBT)
    storage.ts        localStorage (progres + laporan)
    ai.ts             rantai fallback Groq → Gemini → bank + validator
    groq.ts           panggilan API Groq (gpt-oss-20b)
    gemini.ts         panggilan API Gemini (hydrogen)
    validation.ts     validator soal (gate sebelum soal ditampilkan)
    verified-bank.ts  170 soal terverifikasi (cadangan kalau AI gagal)
```

## Catatan kejujuran

- Soal dibuat AI secara live dan **orisinal** — bukan salinan soal SNBT asli.
  Soal asli milik SNPMB dan tidak dipublikasi bebas.
- AI bisa membuat soal yang kunci jawabannya salah atau formatnya meleset —
  karena itu ada tombol "Laporkan soal salah" di setiap soal dan hasil.
- App ini gratis, tanpa login, tanpa paywall, text-only (tanpa image
  generation / TTS — tidak butuh kuota tambahan).

## Lisensi

MIT — lihat `LICENSE`.
