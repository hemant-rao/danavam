# Danavam Video — Quick Reference for Editor

## ⚡ TL;DR
- **26 audio files** in `video_audio/` — all ready
- **Total runtime**: ~7 minutes (bilingual: English + Hindi each segment)
- **Style**: Tech launch, excited/cheerful, professional animations
- **Colors**: Danavam Orange (#FF6B35) + Dark Slate (#0F172A) + Cyan (#06B6D4)

---

## 🎵 Audio Track Order (Drag into timeline in this order)

```
01_hook_en.wav          → 0:00
01_hook_hi.wav          → 0:12
01_hook_detail_en.wav   → 0:23
01_hook_detail_hi.wav   → 0:38
02_problem_en.wav       → 0:51   (Edge TTS fallback)
02_problem_hi.wav       → 0:59
03_solution_en.wav      → 1:10
03_solution_hi.wav      → 1:34
03_providers_en.wav     → 1:55
03_providers_hi.wav     → 2:11
04_everyday_en.wav      → 2:25
04_everyday_hi.wav      → 2:41
05_autonomous_en.wav    → 3:00
05_autonomous_hi.wav    → 3:24
05_autopilot_en.wav     → 3:45
05_autopilot_hi.wav     → 4:05
06_safety_en.wav        → 4:30
06_safety_hi.wav        → 4:42
07_features_en.wav      → 4:58
07_features_hi.wav      → 5:21
08_faq_en.wav           → 5:44
08_faq_hi.wav           → 5:57
09_cta_en.wav           → 6:10
09_cta_hi.wav           → 6:30   (Edge TTS fallback)
09_outro_en.wav         → 6:43   (Edge TTS fallback)
09_outro_hi.wav         → 6:53   (Edge TTS fallback)
```

---

## 🎯 Key Visual Beats (Must Include)

| Timestamp | Must-Have Visual |
|-----------|-----------------|
| 0:00 | Danavam logo particle burst |
| 0:23 | 4 AI agents (Groq, NVIDIA, Google, Cloudflare) voting |
| 1:10 | Realistic terminal typing `npm install...` + `danavam setup` |
| 1:55 | 8 provider logos orbiting, FREE badges on 4 |
| 2:25 | 3 cards: `ask`, `chat`, `claude danavam` |
| 3:00 | 12-agent pipeline animation |
| 3:45 | Score meter 45%→72%→89%→100% |
| 4:30 | Red "DELETE" dialog (2-step) + sandbox boundary |
| 4:58 | Fast 9-icon feature montage |
| 5:44 | 5 flipping FAQ cards |
| 6:10 | Commands typing + GitHub stars animation |
| 6:43 | Final logo + "One Danavam. Infinite Execution." |

---

## 🎨 Color Codes (Copy-Paste Ready)

```css
/* Primary Brand */
--orange: #FF6B35;
--orange-light: #FF9F7A;
--orange-dark: #E85528;

/* Dark Theme */
--bg: #0F172A;
--bg-elevated: #1E293B;
--border: #334155;

/* Accents */
--cyan: #06B6D4;
--green: #10B981;
--amber: #F59E0B;
--red: #EF4444;

/* Text */
--text: #F8FAFC;
--text-dim: #94A3B8;
```

---

## 🔤 Fonts Needed

| Use | Font | Fallback |
|-----|------|----------|
| Code/Terminal | `JetBrains Mono` | `Fira Code`, `Cascadia Code` |
| UI/English | `Inter` | `DM Sans`, `Plus Jakarta Sans` |
| Hindi | `Noto Sans Devanagari` | `Poppins` |

---

## 🎬 Scene Durations (Approximate)

| Scene | Duration | Segments |
|-------|----------|----------|
| Hook | 51s | 4 |
| Problem | 19s | 2 + transition |
| Solution | 120s | 4 |
| Everyday | 35s | 2 + transition |
| Autonomous | 90s | 4 + dashboard |
| Safety | 28s | 2 |
| Features | 46s | 2 |
| FAQ | 26s | 2 |
| CTA + Outro | 55s | 4 |
| **TOTAL** | **~7:10** | **26** |

---

## 🎵 Audio Notes for Editor

- **Normalize to -14 LUFS** (YouTube loudness standard)
- **Crossfade 100ms** between EN/HI pairs
- **Background music**: Upbeat electronic, -24dB under voice
- **SFX suggestions**:
  - Terminal: mechanical keyboard clicks
  - Transitions: whoosh (80ms)
  - Success: soft chime (checkmarks, 100%)
  - Particles: subtle sparkle
  - Notifications: pop

---

## 📤 Export Settings

```
Resolution:  1920×1080 (Full HD)
Frame Rate:  30 fps
Video:       H.264 High Profile, 15-20 Mbps VBR 2-pass
Audio:       AAC-LC 128kbps stereo
Container:   MP4
Color:       Rec.709 (standard)
```

---

## 🔗 Links to Include in End Screen / Description

| Link | URL |
|------|-----|
| GitHub Repo | `https://github.com/hemant-rao/danavam` |
| npm Package | `https://www.npmjs.com/package/danavam` |
| Odio Book (Sponsor) | `https://odiobook.com` |
| Author | `https://github.com/hemant-rao` |
| Issues/Support | `https://github.com/hemant-rao/danavam/issues` |

---

## ✅ Pre-Publish Checklist

- [ ] All 26 audio synced correctly
- [ ] Hindi text renders (test Devanagari: "दानवम्")
- [ ] Danavam logo visible in corner (watermark, 15% opacity)
- [ ] Color contrast passes (white on orange = 4.5:1 ✓)
- [ ] Terminal text readable (min 18px at 1080p)
- [ ] End screen: Subscribe + GitHub + Odio Book
- [ ] Thumbnails created (3 variants)
- [ ] Description with timestamps written
- [ ] Tags added: danavam, claude code, ai coding, free ai, nvidia nim, groq, autonomous agents

---

## 🆘 Troubleshooting

| Issue | Fix |
|-------|-----|
| Hindi text broken | Use `Noto Sans Devanagari`, enable OpenType features |
| Audio out of sync | Check sample rate (all 24kHz mono WAV), re-align |
| Colors wrong on export | Set project to Rec.709, not Rec.2020 |
| Terminal font jagged | Increase comp resolution, use vector text |
| File too large | Use 2-pass VBR, target 18 Mbps |

---

**Files Location**: `F:\Project\danavam\`
- `video_audio/` — 26 WAV files
- `video_script.md` — Full script with directions
- `VIDEO_PRODUCTION_GUIDE.md` — Complete production guide
- `VIDEO_TIMELINE.csv` — Importable timeline
- `QUICK_REFERENCE.md` — This file

**Generated**: Dec 8, 2026 | **TTS**: Gemini (Kore/Puck) + Edge TTS fallbacks