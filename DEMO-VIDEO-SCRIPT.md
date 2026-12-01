# Demo Video Script — LatihSNBT (≤3 min, #BuildHybridAI 2026)

> Rules: public YouTube, ≤3 min, English or English subtitles. The first 30
> seconds must show the idea, who it's for, the problem, and how Firebase AI
> Logic makes it work. Record the screen (OBS), add English TTS voiceover in
> CapCut (same pattern as the KiroPay video), keep the app UI in Indonesian —
> the narration explains it. Gate update 29 Nov 2026 ~09:53 WIB: GATE PASSED
> — reCAPTCHA Enterprise is live (key "LatihSNBT web", App Check Registered,
> Vercel env var set + redeploy Ready) and a live-site drill returned real
> AI questions for the first time, badge "AI-generated · passed automatic
> validation" (sample hand-verified correct). Recording is now GO — the old
> 28 Nov "DO NOT record" block (401 App Check) no longer applies.
> Show the source badge honestly on camera; if a session falls back to
> the verified bank, say so in the narration instead of hiding it.
> Update 29 Nov 2026 ~12:33 WIB live check: AI is NOT dead — a live drill
> still returned some validator-passed AI questions, the rest filled from
> the bank (thin ~1-in-3 validator pass rate). The limit that matters is
> 5 AI calls/minute (resets every minute), NOT 24 hours; the daily limit
> is still unknown. Recording moved to tomorrow (Sun 30 Nov) by the user's
> call — record the drill segment FIRST tomorrow morning while quota is
> fresh, and do NOT drill repeatedly today (save quota for the recording).

## Total runtime target: ~2 min 30 s

### 0:00–0:30 — The idea (must land here)
- **Visual:** home screen of LatihSNBT (seven subtests, two modes visible).
- **Narration:** "Meet LatihSNBT — an adaptive SNBT tryout app for Indonesian
  students. Every year, hundreds of thousands of students take SNBT, the
  university entrance exam — but the best prep apps charge for tryouts, and a
  chatbot can't time you, score you, or tell you what to fix. LatihSNBT
  generates its own questions with Gemini through Firebase AI Logic, finds
  your weak topics, and builds your 7-day drill plan. Free, no login."
- **On-screen text:** "LatihSNBT — adaptive SNBT tryouts • free • no login"

### 0:30–1:00 — Quick Drill (on-device)
- **Visual:** pick Penalaran Matematika → Drill Cepat → answer 2 questions
  (one right, one wrong). Point at the inference-source badge when it shows.
- **Narration:** "A quick drill uses on-device inference when it's available
  — Gemini Nano on the device, falling back to the cloud. The app shows the
  real source of every generation, right here."
- **Record this segment FIRST tomorrow morning** (before any other drill):
  quota is freshest at the start of the day. If the badge shows the bank
  instead of AI, say so honestly in the narration — do not re-drill over
  and over to chase an AI badge (5 calls/minute limit, unknown daily cap).

### 1:00–1:40 — Timed Tryout (cloud)
- **Visual:** start a Tryout (15 questions, timer counting down ~75 s per
  question). Answer a few, let the timer be visible. Jump-cut to the results
  screen (do not play all 15 on camera).
- **Narration:** "The full tryout runs timed, like the real exam — fifteen
  questions, seventy-five seconds each — and uses cloud inference for the
  deeper generation and analysis."

### 1:40–2:15 — Results: weakness map + 7-day plan
- **Visual:** results screen — score, per-question explanations, weakness
  map per subtopic ("Aljabar 40%, Geometri 80%"), then the 7-day drill plan
  with "Mulai drill" per day. Click one drill day.
- **Narration:** "Then it diagnoses you: a weakness map per subtopic, and a
  seven-day drill plan that targets your weakest topics — then you retest and
  measure the improvement. And if a question is wrong, you can report it
  right here."

### 2:15–2:30 — Close
- **Visual:** home screen again; repo link on screen.
- **Narration:** "LatihSNBT — practice that adapts to you. Built with
  Firebase AI Logic, hybrid on-device and cloud."
- **On-screen text:** app URL + github.com/zukinex/latihsnbt

## Checklist before recording
- [ ] Firebase project live, real config in `.env.local`, App Check working
- [ ] One full live drill + one live tryout completed without errors
- [ ] Browser in Chrome with the Prompt API flag on if showing on-device
      (otherwise the badge will honestly show IN_CLOUD — fine, show it)
- [ ] Screen recording 1600×900, app in Indonesian, TTS narration in English
- [ ] YouTube title: "LatihSNBT — adaptive SNBT tryouts with Firebase AI Logic (#BuildHybridAI 2026)"
- [ ] Description: one-line pitch + app URL + repo URL (FREECOIN channel
      needs phone verification before links become clickable — same as KiroPay)
