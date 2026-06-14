
import ffmpeg from 'fluent-ffmpeg';
import formidable from 'formidable';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { spawn, exec } from 'child_process';

const unlink = promisify(fs.unlink);
const execPromise = promisify(exec);

// ─── Audio Extraction ────────────────────────────────────────────────────────

function extractWAV(videoPath: string, wavPath: string, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(videoPath)
      .audioChannels(1)
      .audioFrequency(16000)
      .audioCodec('pcm_s16le')
      .format('wav')
      .on('progress', (p) => { if (p.percent) setProgress(id, p.percent * 0.15); })
      .on('start', (cmd) => console.log('[FFmpeg] Extracting audio:', cmd))
      .on('end', () => { setProgress(id, 15); console.log('[FFmpeg] Audio extracted.'); resolve(); })
      .on('error', (err) => { console.error('[FFmpeg] Error:', err.message); reject(err); })
      .save(wavPath);
  });
}

// ─── Whisper JSON Parser ─────────────────────────────────────────────────────

/**
 * Parse whisper.cpp output JSON with full word-level timestamps.
 * Handles token merging for sub-word tokens (e.g. BPE pieces).
 */
function parseWhisperJSON(jsonPath: string): any[] {
  try {
    const raw = fs.readFileSync(jsonPath, 'utf-8');
    const data = JSON.parse(raw);
    const transcription: any[] = data.transcription || [];

    return transcription.map((seg: any) => {
      const words: any[] = [];

      if (seg.tokens && Array.isArray(seg.tokens)) {
        for (const tok of seg.tokens) {
          const rawText: string = tok.text || '';
          const cleanText = rawText.trim();

          // Skip special tokens: [BLANK_AUDIO], (music), timestamps etc.
          if (
            !cleanText ||
            cleanText.startsWith('[') ||
            cleanText.startsWith('(') ||
            /^\s*$/.test(cleanText)
          ) continue;

          const tStart = tok.offsets?.from != null ? tok.offsets.from / 1000 : (seg.offsets?.from / 1000 ?? 0);
          const tEnd   = tok.offsets?.to   != null ? tok.offsets.to   / 1000 : (seg.offsets?.to   / 1000 ?? 0);

          // If token doesn't start with space, it's a continuation of the previous word
          if (!rawText.startsWith(' ') && words.length > 0) {
            const lastWord = words[words.length - 1];
            lastWord.text += cleanText;
            lastWord.timestamp[1] = tEnd;
          } else {
            words.push({
              text: cleanText,
              timestamp: [tStart, tEnd]
            });
          }
        }
      } else {
        // Fallback: segment-level only
        const text = seg.text?.trim();
        if (text) {
          words.push({
            text,
            timestamp: [(seg.offsets?.from || 0) / 1000, (seg.offsets?.to || 1000) / 1000]
          });
        }
      }

      // Filter empty words
      const filteredWords = words.filter(w => w.text.trim().length > 0);

      return {
        text: seg.text?.trim() || filteredWords.map((w: any) => w.text).join(' '),
        timestamp: [(seg.offsets?.from || 0) / 1000, (seg.offsets?.to || 1000) / 1000],
        words: filteredWords
      };
    }).filter((s: any) => s.text.length > 0);

  } catch (e) {
    console.error('[parseWhisperJSON] Error:', e);
    return [];
  }
}

// ─── Timing Refinement ───────────────────────────────────────────────────────

/**
 * Refine word-level timestamps using VAD segments as truth.
 * Words that fall within a VAD gap are muted (timing shrunk to boundary).
 */
function refineWithVAD(segments: any[], vadSegments: { start: number; end: number }[]): any[] {
  if (!vadSegments || vadSegments.length === 0) return segments;

  return segments.map((seg: any) => {
    const newWords = (seg.words || []).map((w: any) => {
      const wStart: number = w.timestamp[0];
      const wEnd: number   = w.timestamp[1];

      // Check if word falls within any VAD segment
      const inVAD = vadSegments.some(v => wStart >= v.start - 0.1 && wEnd <= v.end + 0.1);

      if (!inVAD) {
        // Word is in silence – find nearest VAD segment
        const nearest = vadSegments.reduce((best, v) => {
          const dist = Math.min(Math.abs(v.start - wStart), Math.abs(v.end - wStart));
          const bestDist = Math.min(Math.abs(best.start - wStart), Math.abs(best.end - wStart));
          return dist < bestDist ? v : best;
        }, vadSegments[0]);

        if (nearest) {
          // Clamp word into nearest VAD segment
          const clampedStart = Math.max(nearest.start, Math.min(nearest.end - 0.05, wStart));
          const clampedEnd   = Math.max(clampedStart + 0.05, Math.min(nearest.end, wEnd));
          return { ...w, timestamp: [clampedStart, clampedEnd], vad_clamped: true };
        }
      }

      return w;
    });

    return { ...seg, words: newWords };
  });
}

/**
 * Smooth timing: merge words too close together, detect natural pauses,
 * and ensure end timestamps don't bleed into silence.
 */
function smoothTimings(segments: any[], vadSegments: { start: number; end: number }[]): any[] {
  // 1. Fix overlapping word timestamps within each segment
  segments.forEach((seg: any) => {
    const words = seg.words || [];
    for (let i = 0; i < words.length - 1; i++) {
      const curr = words[i];
      const next = words[i + 1];
      if (curr.timestamp[1] > next.timestamp[0]) {
        // Overlap: split the difference
        const mid = (curr.timestamp[1] + next.timestamp[0]) / 2;
        curr.timestamp[1] = mid;
        next.timestamp[0] = mid;
      }
      // Ensure minimum word duration of 50ms
      if (curr.timestamp[1] - curr.timestamp[0] < 0.05) {
        curr.timestamp[1] = curr.timestamp[0] + 0.05;
      }
    }
  });

  // 2. Fix overlapping segments
  for (let i = 0; i < segments.length - 1; i++) {
    const curr = segments[i];
    const next = segments[i + 1];

    if (curr.timestamp[1] > next.timestamp[0]) {
      curr.timestamp[1] = next.timestamp[0];
    }
  }

  // 3. Cinematic persistence: extend segment end toward next segment (max 1.5s gap bridge)
  for (let i = 0; i < segments.length - 1; i++) {
    const curr = segments[i];
    const next = segments[i + 1];
    const gap = next.timestamp[0] - curr.timestamp[1];

    if (gap > 0 && gap <= 2.5) {
      // Extend but leave a natural breath gap (50ms)
      curr.timestamp[1] = Math.min(next.timestamp[0] - 0.05, curr.timestamp[1] + gap * 0.85);
    }
  }

  // 4. Clamp segment ends to VAD boundaries (stop subtitle in silence)
  if (vadSegments.length > 0) {
    segments.forEach((seg: any) => {
      const segEnd = seg.timestamp[1];
      // Find VAD segment that contains the start of this subtitle
      const vadForSeg = vadSegments.find(v =>
        seg.timestamp[0] >= v.start - 0.2 && seg.timestamp[0] <= v.end + 0.2
      );
      if (vadForSeg && segEnd > vadForSeg.end + 0.2) {
        seg.timestamp[1] = Math.min(segEnd, vadForSeg.end + 0.15);
      }
    });
  }

  return segments;
}

// ─── Cinematic Word Grouping ─────────────────────────────────────────────────

/**
 * Group words into cinematic subtitle groups of 3–5 words each.
 * Uses natural speech pauses and VAD gaps as hard split points.
 * Returns new segments with group metadata for the ASS renderer.
 */
function buildCinematicGroups(
  segments: any[],
  vadSegments: { start: number; end: number }[],
  minWords: number = 3,
  maxWords: number = 5,
  pauseThreshold: number = 0.3
): any[] {
  const groups: any[] = [];

  for (const seg of segments) {
    const words: any[] = seg.words || [];
    if (words.length === 0) {
      groups.push(seg);
      continue;
    }

    let currentGroup: any[] = [];
    let groupStart: number | null = null;

    const flushGroup = (endTime: number) => {
      if (currentGroup.length === 0) return;
      const gStart = groupStart ?? currentGroup[0].timestamp[0];
      const gEnd   = endTime;

      groups.push({
        text: currentGroup.map((w: any) => w.text).join(' '),
        timestamp: [gStart, gEnd],
        words: currentGroup.map(w => ({ ...w })),
        cinematic_group: true
      });

      currentGroup = [];
      groupStart = null;
    };

    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const wStart: number = word.timestamp[0];
      const wEnd: number   = word.timestamp[1];
      const nextWord = words[i + 1];

      // Detect natural pause to next word
      const pauseToNext = nextWord
        ? nextWord.timestamp[0] - wEnd
        : 999;

      // Check if next word is after a VAD gap
      const vadGapNext = nextWord
        ? vadSegments.some(v =>
            v.end <= nextWord.timestamp[0] &&
            v.end >= wEnd - 0.1
          )
        : false;

      if (groupStart === null) groupStart = wStart;
      currentGroup.push(word);

      const shouldSplit =
        currentGroup.length >= maxWords ||
        (currentGroup.length >= minWords && (pauseToNext > pauseThreshold || vadGapNext)) ||
        i === words.length - 1;

      if (shouldSplit) {
        const groupEnd = nextWord
          ? Math.min(nextWord.timestamp[0] - 0.03, wEnd + (pauseToNext > 0.5 ? 0.5 : pauseToNext * 0.8))
          : Math.max(wEnd, seg.timestamp[1]);
        flushGroup(groupEnd);
      }
    }
  }

  return groups;
}

// ─── Run cinematic_subtitle.py ───────────────────────────────────────────────

async function runCinematicPipeline(
  videoPath: string,
  wavPath: string
): Promise<{
  dimensions: any;
  vad_segments: any[];
  speaker_track: any[];
  dominant_speaker: any | null;
}> {
  const scriptPath = path.join(process.cwd(), 'server/utils/cinematic_subtitle.py');
  try {
    const { stdout } = await execPromise(
      `python3 "${scriptPath}" "${videoPath}" "${wavPath}"`,
      { timeout: 120_000 }
    );
    const result = JSON.parse(stdout.trim());
    return {
      dimensions: result.dimensions || {},
      vad_segments: result.vad_segments || [],
      speaker_track: result.speaker_track || [],
      dominant_speaker: result.dominant_speaker || null,
    };
  } catch (e: any) {
    console.error('[CinematicPipeline] Error:', e.message);
    return { dimensions: {}, vad_segments: [], speaker_track: [], dominant_speaker: null };
  }
}

// ─── API Handler ─────────────────────────────────────────────────────────────

export default defineEventHandler(async (event) => {
  const uploadDir = path.join(process.cwd(), 'tmp/uploads');
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

  const form = formidable({
    uploadDir,
    keepExtensions: true,
    maxFileSize: 5 * 1024 * 1024 * 1024, // 5GB
  });

  const { fields, files }: any = await new Promise((resolve, reject) => {
    form.parse(event.node.req, (err, fields, files) => {
      if (err) return reject(err);
      resolve({ fields, files });
    });
  });

  const taskId = Array.isArray(fields.taskId) ? fields.taskId[0] : fields.taskId;
  const videoFile = Array.isArray(files.video) ? files.video[0] : files.video;
  const musicFile = Array.isArray(files.music) ? files.music[0] : files.music;

  if (!videoFile) {
    throw createError({ statusCode: 400, statusMessage: 'No video file uploaded' });
  }

  const videoPath = videoFile.filepath;
  const musicPath = musicFile ? musicFile.filepath : null;
  const wavPath   = videoPath + '_audio.wav';
  const jsonPath  = wavPath + '.json';
  const progressId = taskId || path.basename(videoPath);
  setProgress(progressId, 5);

  try {
    // ── Step 1: Extract WAV ──────────────────────────────────────────────────
    setProgress(progressId, 5, 'Extracting audio...');
    await extractWAV(videoPath, wavPath, progressId);
    setProgress(progressId, 18, 'Audio extracted. Running AI analysis...');

    // ── Step 2: Cinematic Pipeline (VAD + Speaker Tracking) ──────────────────
    console.log('[Cinematic] Running VAD + Speaker Tracking...');
    const cinematic = await runCinematicPipeline(videoPath, wavPath);
    const vadSegments    = cinematic.vad_segments;
    const speakerTrack   = cinematic.speaker_track;
    const dominantSpeaker = cinematic.dominant_speaker;
    const videoDimensions = cinematic.dimensions;

    console.log(`[Cinematic] VAD: ${vadSegments.length} speech segments`);
    console.log(`[Cinematic] Speaker: ${speakerTrack.length} samples, dominant:`, dominantSpeaker);
    setProgress(progressId, 28, 'Voice activity detected. Starting transcription...');

    // ── Step 3: Whisper Transcription (accurate mode) ────────────────────────
    const modelRootPath = path.join(process.cwd(), 'node_modules/nodejs-whisper/cpp/whisper.cpp/models');
    const modelPath     = path.join(modelRootPath, 'ggml-large-v3-turbo.bin');
    const execPath      = path.join(process.cwd(), 'node_modules/nodejs-whisper/cpp/whisper.cpp/build/bin/whisper-cli');

    const duration = await new Promise<number>((resolve) => {
      ffmpeg.ffprobe(wavPath, (err, metadata) => {
        resolve(metadata?.format?.duration || 0);
      });
    });

    await new Promise<void>((resolve, reject) => {
      const args = [
        '-m', modelPath,
        '-f', wavPath,
        '-l', 'id',         // Indonesian language
        '-ojf',             // output JSON full (with word timestamps)
        '-of', wavPath,     // output base path
        // Accuracy-first settings:
        '-t', '8',          // 8 threads
        '-bs', '5',         // beam size 5
        '-ml', '25',        // max segment length
        '-sow',             // split on word
        '-wt', '0.01',      // word timestamp probability threshold (very precise)
        '-et', '2.4',       // entropy threshold (prevent hallucination)
        '-lpt', '-1.0',     // logprob threshold
        '-nf',              // no fallback (don't retry with higher temperature)
      ];

      console.log('[Whisper] Args:', args.join(' '));
      const child = spawn(execPath, args);

      child.stdout.on('data', (data: Buffer) => {
        const line = data.toString();
        const match = line.match(/\[(\d{2}):(\d{2}):(\d{2})\.(\d{3})/);
        if (match && duration > 0) {
          const h = parseInt(match[1] || '0');
          const m = parseInt(match[2] || '0');
          const s = parseInt(match[3] || '0');
          const ms = parseInt(match[4] || '0');
          const currentSec = h * 3600 + m * 60 + s + ms / 1000;
          const pct = 28 + (currentSec / duration) * 52; // 28% → 80%
          setProgress(progressId, pct, `Transcribing: ${match[1]}:${match[2]}:${match[3]} / ${Math.round(duration)}s`);
        }
        process.stdout.write(line);
      });

      child.stderr.on('data', (data: Buffer) => process.stderr.write(data.toString()));

      child.on('close', (code: number) => {
        if (code === 0) resolve();
        else reject(new Error(`Whisper exited with code ${code}`));
      });
    });

    setProgress(progressId, 82, 'Transcription done. Refining timing...');

    // ── Step 4: Parse + Refine Timing ────────────────────────────────────────
    let rawSegments = parseWhisperJSON(jsonPath);
    console.log(`[Whisper] Parsed ${rawSegments.length} raw segments`);

    // 4a. Refine with VAD: clamp words to speech regions
    if (vadSegments.length > 0) {
      rawSegments = refineWithVAD(rawSegments, vadSegments);
    }

    // 4b. Smooth timings: fix overlaps, extend for cinematic persistence
    const refinedSegments = smoothTimings(rawSegments, vadSegments);
    console.log(`[Refine] ${refinedSegments.length} refined segments`);

    setProgress(progressId, 88, 'Building cinematic subtitle groups...');

    // ── Step 5: Build Cinematic Groups (3–5 kata per group) ──────────────────
    const cinematicGroups = buildCinematicGroups(refinedSegments, vadSegments, 3, 5, 0.25);
    console.log(`[Cinematic] ${cinematicGroups.length} subtitle groups`);

    const transcript = refinedSegments.map((s: any) => s.text).join(' ').trim();

    const videoId = path.basename(videoPath);
    const musicId = musicPath ? path.basename(musicPath) : '';

    // Process gallery files
    const galleryIds: string[] = [];
    if (files.gallery) {
      const galleryFiles = Array.isArray(files.gallery) ? files.gallery : [files.gallery];
      galleryFiles.forEach((f: any) => galleryIds.push(path.basename(f.filepath)));
    }

    setProgress(progressId, 100, 'Complete!');

    return {
      success: true,
      transcript,
      segments: refinedSegments,
      cinematicGroups,
      vadSegments,
      speakerTrack,
      dominantSpeaker,
      videoDimensions,
      videoId,
      musicId,
      galleryIds,
    };

  } catch (error: any) {
    console.error('[Transcribe] Error:', error.message || error);
    if (fs.existsSync(videoPath)) await unlink(videoPath).catch(() => {});
    throw createError({
      statusCode: 500,
      statusMessage: error.message || 'Failed to process video',
    });
  } finally {
    if (fs.existsSync(wavPath))  await unlink(wavPath).catch(() => {});
    if (fs.existsSync(jsonPath)) await unlink(jsonPath).catch(() => {});
  }
});
