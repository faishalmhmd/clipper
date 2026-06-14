# Shorts AI Studio — Design Document

> Local-first automated short-form (9:16) video production pipeline powered by Whisper.cpp + FFmpeg.

---

## 1. Product Vision

**Shorts AI Studio** mengubah video panjang menjadi konten short-form (YouTube Shorts / TikTok / Reels) secara otomatis tanpa upload ke cloud. Semua proses berjalan **100% lokal** di mesin pengguna.

### Core Goals
- **Speed** — Transkripsi cepat via whisper.cpp (C++ native, bukan JavaScript)
- **Privacy** — Tidak ada data yang keluar dari mesin lokal
- **Quality** — Subtitle animasi profesional (word-pop, karaoke, dynamic positioning)
- **Automation** — AI otomatis menemukan bagian menarik (Smart Topics)

---

## 2. Tech Stack

| Layer | Technology |
|---|---|
| **Framework** | Nuxt 4 (Vue 3 Composition API) |
| **Styling** | Tailwind CSS + Shadcn-Vue |
| **UI Notifications** | vue-sonner |
| **Transcription** | `nodejs-whisper` → `whisper.cpp` (C++ binary) |
| **Model** | `ggml-large-v3-turbo` (1.6GB, multilingual) |
| **Video Processing** | FFmpeg via `fluent-ffmpeg` |
| **Face Detection** | `sharp` (skin-tone heuristic, lightweight) |
| **Topic Extraction** | OpenAI API (GPT) via `openai` SDK |
| **Real-time Progress** | WebSocket (`/api/ws`) |
| **File Upload** | `formidable` (up to 5GB) |

---

## 3. System Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        BROWSER (Vue 3)                       │
│                                                             │
│  ┌─────────┐   XHR Upload   ┌──────────────────────────┐  │
│  │  Upload  │ ─────────────▶ │  /api/transcribe (POST)  │  │
│  │  Panel   │                └──────────┬───────────────┘  │
│  └─────────┘                           │                    │
│                                        │  WAV extract       │
│  ┌──────────────┐  WebSocket          ▼                    │
│  │ Progress Bar │ ◀────────── /api/ws  FFmpeg              │
│  └──────────────┘                     │                    │
│                                        │  whisper-cli       │
│  ┌──────────────┐   JSON Result       ▼                    │
│  │ Smart Topics │ ◀──────────────── whisper.cpp            │
│  │   Panel      │                     │                    │
│  └──────────────┘   $fetch POST       │  Parse JSON        │
│         │           /api/topics       ▼                    │
│         │ ─────────────────▶ GPT (OpenAI API)             │
│         │                                                   │
│  ┌──────────────┐  $fetch POST  ┌──────────────────────┐  │
│  │ Topic Cards  │ ─────────────▶ │  /api/process (POST) │  │
│  │ + B-Roll     │                └──────────┬───────────┘  │
│  └──────────────┘                           │               │
│                                        FFmpeg Complex       │
│  ┌──────────────┐  Download URL        Filter Chain        │
│  │  Download    │ ◀────────────────────────┘               │
│  └──────────────┘                                          │
└─────────────────────────────────────────────────────────────┘
```

---

## 4. Full Processing Pipeline

### Step 1 — Upload & Transcribe (`/api/transcribe`)

1. `formidable` parse multipart upload → save to `tmp/uploads/`
2. `FFmpeg` extract audio: `video → WAV 16kHz mono pcm_s16le`
3. `nodejs-whisper` spawn `whisper-cli` binary:
   - Model: `ggml-large-v3-turbo`
   - Language: Indonesian (`id`)
   - Output: JSON full with word-level timestamps
4. Parse JSON → group words into ~3-word segments
5. Return: `{ transcript, segments[], videoId, musicId, galleryIds[] }`

### Step 2 — Topic Extraction (`/api/topics`)

1. Call GPT with full transcript + timestamps
2. GPT returns structured highlights: `{ title, summary, start, end, tags[], duration }`
3. Return: `{ topics[] }`

### Step 3 — Video Processing (`/api/process`)

FFmpeg Complex Filter Chain (in order):

```
[0:v] → scale=-1:1920
      → crop=1080:1920:{faceX}:0        ← face-aware center crop
      → [trim if action=cut]
      → [drawbox black last 5s if blankLast5]
      → [xfade gallery B-roll inserts]   ← muted, cut-replace style
      → ass=subtitle.ass                 ← burn subtitles
      → [film effect overlay if selected]
      → libx264 output
```

---

## 5. API Contracts

### `POST /api/transcribe`
**Request:** `multipart/form-data`

| Field | Type | Description |
|---|---|---|
| `video` | File | Main video (MP4/MKV/AVI/MOV, max 5GB) |
| `music` | File? | Background music (MP3/WAV/AAC) |
| `gallery` | File[]? | B-roll videos for insertion |
| `taskId` | string | For WebSocket progress tracking |

**Response:**
```ts
{
  success: boolean
  transcript: string
  segments: Segment[]
  videoId: string        // basename of saved file in tmp/uploads/
  musicId: string
  galleryIds: string[]
}
```

### `POST /api/topics`
**Response:**
```ts
{
  success: boolean
  topics: Topic[]
}
```

### `POST /api/process`
**Request:**
```ts
{
  videoId: string
  segments: Segment[]
  action: 'subtitle' | 'cut'
  start?: number
  end?: number
  title?: string
  subtitleSize: number         // 40–150px
  subtitleColor: string        // hex e.g. #FFFFFF
  subtitleStyle: 'karaoke' | 'bottom' | 'dynamic'
  effect: 'none' | 'overlay_roll' | 'overlay_retro' | 'vhs' | 'jitter'
  galleryIds: string[]
  blankLast5: boolean
  taskId: string
}
```

---

## 6. Data Models

```ts
interface Segment {
  text: string
  timestamp: [number, number]  // [start, end] in seconds
  words: Word[]
}

interface Word {
  text: string
  timestamp: [number, number]
}

interface Topic {
  title: string
  summary: string
  start: number
  end: number
  duration: number
  tags: string[]
  galleryIds?: string[]    // local gallery file IDs selected by user
}
```

---

## 7. Subtitle System

### ASS Format
All styles compile to **ASS (Advanced SubStation Alpha)** burned into video via `ffmpeg -vf ass=...`

**Canvas:** `1080 × 1920` px (9:16 portrait)  
**Font:** `Plus Jakarta Sans`

### Subtitle Styles

| Style ID | Name | Behavior |
|---|---|---|
| `karaoke` | Karaoke Center | Words fill per `\kf` timing, scale bounce animation |
| `bottom` | Classic Bottom | Static bottom-aligned subtitles |
| `dynamic` | Dynamic Word Pop | Words appear one-by-one, random position (no rotation), weight variation |

### Dynamic Word Pop Detail
- Each **segment** gets a random X/Y position offset — straight text, **no rotation**
- Word weights cycle: `500`, `700`, `900` based on position
- Last word scale: **140%**, previous words: 100%
- Entry animation: bounce scale `fscx70 → fscx108 → fscx100`
- Exit: randomly `fade` / `blur` / `scale-down` (~40% chance)

### Face-Aware Positioning
`detectFaceCenter()` flow:
1. Extract frame at `start + 1s` via FFmpeg screenshot
2. Resize to 160px wide via `sharp`
3. Skin-tone pixel centroid heuristic (R > G > B thresholds)
4. Subtitle Y = `faceY_in_1920 + 450px` (capped at 1650)

---

## 8. Gallery B-Roll System

Gallery videos **replace** the main video for their duration using `xfade`.

**Insertion timing:**
- Gallery 0: `t = 5s`
- Gallery N: `t = 5 + N × (ceil(galDur) + 2)`
- Max duration: **6 seconds** per clip
- Skipped if insert would be within 2s of video end

### xfade Strategy
```
main_before ──┐
              ├─ xfade ──▶ xfade ──▶ final
gallery_clip ──┘           main_after ┘
```
Transitions: `fade`, `wipeleft`, `slideleft`, `circleopen`  
Duration: `0.6s`

**Audio:** Gallery videos always **muted** — only `[gIdx:v]` used.

---

## 9. Video Effects

| Effect ID | Implementation |
|---|---|
| `none` | No effect |
| `overlay_roll` | `public/overlay_roll.mp4` + `screen` blend |
| `overlay_retro` | `public/overlay_retro.mp4` + `screen` blend |
| `vhs` | `noise + eq + unsharp` filters |
| `jitter` | `vignette + eq` filters |

Effects applied **after** subtitle burn (last in filter chain).

---

## 10. UI Component Map

```
app.vue
│
├── <header>              Brand + tagline
│
├── Upload Card           Drag-drop video, music, gallery grid
│
├── Processing Card       Bouncing dots + WebSocket progress bar
│
└── Results (status=done)
    ├── Result Header     Edit / Reset / Hardcode Subtitle
    ├── Processing Overlay (isProcessing=true)
    ├── Global Settings   Style / Size / Color / Effect / Outro toggle
    ├── Smart Topics Grid (2-col)
    │   └── Topic Card
    │       ├── Editable title
    │       ├── Editable summary
    │       ├── B-Roll selector (toggle gallery clips)
    │       ├── Duration badge + Tags
    │       ├── Edit Subtitle → opens modal
    │       └── Potong Klip → processVideo('cut')
    └── Export Actions    Copy / Download .TXT

Modal: Subtitle Editor
    ├── Scoped to topic or full transcript
    ├── Segment list: [timestamp] [editable textarea]
    └── Simpan Perubahan
```

---

## 11. Real-time Progress

| Range | Phase |
|---|---|
| `0–5%` | Request received |
| `5–20%` | FFmpeg WAV extraction |
| `20–30%` | Whisper starting |
| `30–85%` | Transcription running |
| `85–100%` | JSON parsing + grouping |

WebSocket push format: `{ taskId: string, progress: number }`

---

## 12. File Lifecycle

```
tmp/uploads/
├── upload_xxxxx.mp4              ← original (kept for /api/process)
├── upload_xxxxx_audio.wav        ← deleted after transcription
├── upload_xxxxx_audio.wav.json   ← deleted after parsing
├── upload_xxxxx.ass              ← subtitle (used during render)
├── gallery_xxxxx.mp4             ← b-roll videos
└── cliptitle_timestamp.mp4       ← final output (downloadable)
```

> ⚠️ No automatic cleanup — manual disk management required.

---

## 13. Roadmap

| Priority | Feature |
|---|---|
| 🔴 High | Auto cleanup `tmp/` after download |
| 🔴 High | Async `/api/process` + polling (prevent HTTP timeout) |
| 🟡 Medium | Browser subtitle preview before render |
| 🟡 Medium | Language selector in UI |
| 🟡 Medium | Per-topic subtitle style override |
| 🟢 Low | n8n integration for background rendering |
| 🟢 Low | Batch export all topics at once |
| 🟢 Low | Export to SRT/VTT |
| 🟢 Low | Waveform view in subtitle editor |
