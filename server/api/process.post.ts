
import sharp from 'sharp';
import ffmpeg from 'fluent-ffmpeg';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { exec } from 'child_process';

const writeFile = promisify(fs.writeFile);

/** Convert seconds to ASS timestamp format (H:MM:SS.cc) */
function formatASSTime(seconds: number): string {
  const date = new Date(0);
  date.setMilliseconds(seconds * 1000);
  const time = date.toISOString().substring(11, 22).replace('.', '.');
  return time.substring(1); // Remove leading 0 for ASS (H:MM:SS.cc)
}

const effectsMap: Record<string, string> = {
  none: '',
  vintage: 'unsharp=3:3:1.5,eq=saturation=1.2:contrast=1.1,noise=c0s=7:c0f=t+u',
  retro: 'rgbashift=rh=-3:gh=3,noise=alls=10:allf=t+u,hue=s=0.8',
  vhs: 'noise=alls=10:allf=t+u,rgbashift=rh=-2:bh=2,eq=brightness=0.02:contrast=1.1:saturation=1.2,unsharp=3:3:0.5',
  darker_vhs: 'noise=alls=10:allf=t+u,rgbashift=rh=-2:bh=2,eq=brightness=-0.1:contrast=1.2:saturation=1.1,unsharp=3:3:0.5',
  jitter: 'vignette=angle=0.3,eq=contrast=1.2:brightness=-0.05'
};

const TEMPLATES: Record<string, any> = {
  vhs_glitch: {
    name: 'VHS Glitch',
    subStyle: 'dynamic',
    subSize: 150,
    subColor: '#FFFFFF',
    font: 'Montserrat',
    effect: 'darker_vhs',
    overlay: 'overlay_retro'
  },
  old_film: {
    name: 'Old Film',
    subStyle: 'bottom',
    subSize: 150,
    subColor: '#FFFFFF',
    font: 'Plus Jakarta Sans',
    effect: 'vintage',
    overlay: null
  }
};

/** Create ASS content with custom styles and animations */
function createASS(segments: any[], size: number = 150, color: string = '#FFFFFF', subStyle: string = 'karaoke', targetY: number = 960, fontName: string = 'Plus Jakarta Sans'): string {
  // Convert hex color #RRGGBB to ASS BGR format &HBBGGRR
  const r = color.substring(1, 3);
  const g = color.substring(3, 5);
  const b = color.substring(5, 7);
  const assColor = `&H00${b}${g}${r}`;

  // Alignment: 5=Center, 2=Bottom Center
  const isBottom = subStyle === 'bottom' || subStyle === 'karaoke';
  const alignment = isBottom ? 2 : 5;
  const styleMarginV = isBottom ? 150 : targetY;

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, Strikeout, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${size},${assColor},&H0000FFFF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,3,0,${alignment},50,50,${styleMarginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  let events = '';
  
  if (subStyle === 'dynamic') {
    // 2-Line Accumulation Style (Warga Sipil Sekalian)
    events = segments.map((s) => {
      let segmentEvents = '';
      if (s.words && s.words.length > 0) {
        const N = s.words.length;
        const splitIdx = N === 3 ? 1 : Math.ceil(N / 2); // 1 top, 2 bottom for 3 words
        
        const topY = targetY - 40;
        const botY = targetY + 60;

        for (let i = 0; i < N; i++) {
          const w = s.words[i];
          const wStart = w.timestamp[0];
          const segEnd = s.timestamp[1] || s.timestamp[0] + 2;
          
          const nextStart = (i < N - 1) ? s.words[i+1].timestamp[0] : segEnd;
          let wEnd = nextStart;
          if (wEnd <= wStart) wEnd = wStart + 0.1;
          
          const startStr = formatASSTime(wStart);
          const endStr = formatASSTime(wEnd);
          
          let topText = '';
          for (let j = 0; j < splitIdx; j++) {
             const pastWord = s.words[j].text.trim();
             if (j > i) {
               topText += `{\\alpha&HFF&}${pastWord} `; // Invisible future word (keeps layout stable)
             } else if (j === i) {
               // Current word: highlight color, big pop
               topText += `{\\alpha&H00&\\1c${assColor}\\b900\\fscx120\\fscy120\\t(0,100,\\fscx100\\fscy100)}${pastWord} `;
             } else {
               // Past word: white, normal scale
               topText += `{\\alpha&H00&\\1c&HFFFFFF&\\b700\\fscx100\\fscy100}${pastWord} `;
             }
          }

          let botText = '';
          for (let j = splitIdx; j < N; j++) {
             const pastWord = s.words[j].text.trim();
             if (j > i) {
               botText += `{\\alpha&HFF&}${pastWord} `;
             } else if (j === i) {
               // Current bottom word: highlight, bold but slightly smaller (90%), pops
               botText += `{\\alpha&H00&\\1c${assColor}\\b900\\fscx110\\fscy110\\t(0,100,\\fscx90\\fscy90)}${pastWord} `;
             } else {
               botText += `{\\alpha&H00&\\1c&HFFFFFF&\\b700\\fscx90\\fscy90}${pastWord} `;
             }
          }

          if (topText.trim()) {
            segmentEvents += `Dialogue: 0,${startStr},${endStr},Default,,0,0,0,,{\\an2\\pos(540,${topY})}${topText.trim()}\n`;
          }

          if (botText.trim() && i >= splitIdx) {
            let botAnim = `\\pos(540,${botY})`;
            if (i === splitIdx) {
              // Fade from below animation ONLY when the bottom line first appears
              botAnim = `\\move(540,${botY+40},540,${botY},0,200)\\fad(150,0)`;
            }
            segmentEvents += `Dialogue: 0,${startStr},${endStr},Default,,0,0,0,,{\\an2${botAnim}}${botText.trim()}\n`;
          }
        }
        return segmentEvents.trim();
      } else {
        // Fallback for segments without word-level timestamps
        const startStr = formatASSTime(s.timestamp[0]);
        const endStr = formatASSTime(s.timestamp[1] || s.timestamp[0] + 2);
        const styleTags = `\\b800\\1c${assColor}\\shad0\\3c&H000000&`;
        const wordFx = `{${styleTags}\\an5\\pos(540,${targetY})\\alpha&HFF&\\fscx80\\fscy80\\t(0,150,\\alpha&H00&\\fscx100\\fscy100)}`;
        return `Dialogue: 0,${startStr},${endStr},Default,,0,0,0,,${wordFx}${s.text.trim()}`;
      }
    }).join('\n') + '\n';
  } else {
    // Karaoke or Bottom
    events = segments.map((s) => {
      const start = formatASSTime(s.timestamp[0]);
      const end = formatASSTime(s.timestamp[1] || s.timestamp[0] + 2);
      
      let text = '';
      if (subStyle === 'karaoke' && s.words && s.words.length > 0) {
        s.words.forEach((w: any) => {
          const duration = Math.max(1, Math.round(((w.timestamp[1] || w.timestamp[0] + 0.5) - w.timestamp[0]) * 100));
          text += `{\\kf${duration}}${w.text.trim()} `;
        });
      } else {
        text = s.text.trim();
      }

      const animation = subStyle === 'karaoke' ? '{\\t(0,250,\\fscx110\\fscy110)\\t(250,500,\\fscx100\\fscy100)}' : '{\\fad(200,200)}';
      return `Dialogue: 0,${start},${end},Default,,0,0,0,,${animation}${text.trim()}`;
    }).join('\n');
  }

  return header + events;
}

// Face detection removed (no longer using transformers.js)
// Subtitle position is estimated from video dimensions

/** Extract a frame from video at specific time */
function extractFrame(videoPath: string, time: number, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(videoPath)
      .screenshots({
        timestamps: [time],
        filename: path.basename(outputPath),
        folder: path.dirname(outputPath),
        size: '640x?'
      })
      .on('end', () => resolve())
      .on('error', reject);
  });
}

/** Detect face using OpenCV Haar Cascades (via Python to bypass node-gyp build issues) */
async function detectSmartFace(videoPath: string, time: number): Promise<{x: number, y: number} | null> {
  const framePath = videoPath + '.f1.jpg';
  
  try {
    await extractFrame(videoPath, time, framePath);

    const scriptPath = path.join(process.cwd(), 'server/utils/opencv_face.py');
    
    const result = await new Promise<any>((resolve, reject) => {
      exec(`python3 "${scriptPath}" "${framePath}"`, (error, stdout, stderr) => {
        if (error) return reject(error);
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch (e) {
          reject(new Error('Failed to parse OpenCV output: ' + stdout));
        }
      });
    });

    if (result && result.x !== undefined && result.y !== undefined) {
      return { x: result.x, y: result.y };
    }
    
    return null;

  } catch (e) {
    console.error('[OpenCV Detect Error]:', e);
    return null;
  } finally {
    if (fs.existsSync(framePath)) fs.unlinkSync(framePath);
  }
}

/** Get video dimensions */
function getVideoDimensions(path: string): Promise<{ w: number, h: number }> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(path, (err, metadata) => {
      if (err) return reject(err);
      const stream = metadata.streams.find(s => s.codec_type === 'video');
      resolve({ w: stream?.width || 1920, h: stream?.height || 1080 });
    });
  });
}

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  let { videoId, musicId, segments, action, start, end, title, subtitleSize, subtitleColor, subtitleStyle, effect, taskId, galleryIds, blankLast5, template } = body;
  
  // Apply template overrides
  let fontName = 'Plus Jakarta Sans';
  let useGlow = false;
  let overlayFromTemplate = null;

  if (template && TEMPLATES[template]) {
    const t = TEMPLATES[template];
    subtitleStyle = t.subStyle;
    subtitleSize = t.subSize;
    subtitleColor = t.subColor;
    effect = t.effect;
    fontName = t.font || fontName;
    useGlow = t.glow || false;
    overlayFromTemplate = t.overlay;
  }

  // Ensure default size is 150
  subtitleSize = subtitleSize || 150;
  
  // Sync edited segment text with word-level timings
  if (segments && Array.isArray(segments)) {
    segments.forEach((s: any) => {
      if (s.words && s.words.length > 0 && s.text) {
        const originalText = s.words.map((w: any) => w.text.trim()).join(' ').replace(/\s+/g, ' ');
        const currentText = s.text.trim().replace(/\s+/g, ' ');
        
        if (originalText !== currentText) {
          const newWords = currentText.split(' ');
          if (newWords.length === s.words.length) {
            newWords.forEach((nw: string, i: number) => { s.words[i].text = nw; });
          } else {
            const segStart = s.timestamp[0];
            const segEnd = s.timestamp[1] || segStart + 2;
            const duration = segEnd - segStart;
            const timePerWord = duration / newWords.length;
            
            s.words = newWords.map((nw: string, i: number) => ({
              text: nw,
              timestamp: [segStart + i * timePerWord, segStart + (i + 1) * timePerWord]
            }));
          }
        }
      }
    });
  }

  const progressId = taskId || videoId;

  if (!videoId) {
    throw createError({ statusCode: 400, statusMessage: 'videoId is required' });
  }

  const uploadDir = path.join(process.cwd(), 'tmp/uploads');
  const videoPath = path.join(uploadDir, videoId);
  const musicPath = musicId ? path.join(uploadDir, musicId) : null;

  if (!fs.existsSync(videoPath)) {
    throw createError({ statusCode: 404, statusMessage: 'Video file not found' });
  }

  const safeTitle = title ? title.toLowerCase().replace(/[^a-z0-9]/g, '_').substring(0, 30) : 'processed';
  const outputFilename = `${safeTitle}_${Date.now()}.mp4`;
  const outputPath = path.join(uploadDir, outputFilename);
  const assPath = videoPath + '.ass';

  try {
    // 1. Get Dimensions & Detect Face
    const dims = await getVideoDimensions(videoPath);
    console.log('[Process] Dimensions:', dims);

    const detectTime = start ? start + 1 : 2;
    const faceInfo = await detectSmartFace(videoPath, detectTime);
    const centerX = faceInfo ? faceInfo.x : 0.5;
    
    // Position Subtitles based on Face Y
    const faceYIn1920 = faceInfo ? (faceInfo.y * 1920) : 600;
    // Place subtitle roughly 450px below the face to avoid covering it, ensuring it stays on screen
    const subtitleY = Math.min(1650, faceYIn1920 + 450);
    
    // Calculate static crop X in JS
    // scaled_h = 1920
    // scaled_w = (dims.w / dims.h) * 1920
    const scaledW = Math.round((dims.w / dims.h) * 1920);
    const faceXInScaled = centerX * scaledW;
    const targetCropX = Math.max(0, Math.min(scaledW - 1080, Math.round(faceXInScaled - 540)));

    // Adaptive Color Detection: Check brightness of the subtitle area
    let adaptiveColor = subtitleColor || '#FFFFFF';
    if (!subtitleColor || subtitleColor === '#FFFFFF') {
      const framePathForBrightness = videoPath + '.frame.jpg';
      if (fs.existsSync(framePathForBrightness)) {
        try {
          const { data, info } = await sharp(framePathForBrightness)
            .resize(100, 100)
            .extract({ left: 25, top: 60, width: 50, height: 30 }) // Bottom area
            .greyscale()
            .raw()
            .toBuffer({ resolveWithObject: true });
          
          let sum = 0;
          const b = data;
          if (b) {
            for (const val of b) {
              sum += val;
            }
            const avgBrightness = sum / b.length / 255;
            console.log('[Process] Detected brightness:', avgBrightness);
            
            if (avgBrightness > 0.65) {
              adaptiveColor = '#000000';
              console.log('[Process] Background is bright, switching to black text.');
            }
          }
        } catch (e) {
          console.error('[Brightness Detection Error]:', e);
        }
      }
    }
    subtitleColor = adaptiveColor;
    
    let command = ffmpeg(videoPath);
    let inputIndex = 1;
    
    let musicInputIndex = -1;
    if (musicPath && fs.existsSync(musicPath)) {
      command = command.input(musicPath).inputOptions(['-stream_loop', '-1']);
      musicInputIndex = inputIndex++;
    }

    let overlayInputIndex = -1;
    const activeOverlay: string | null = overlayFromTemplate || (effect === 'overlay_roll' ? 'overlay_roll.mp4' : (effect === 'overlay_retro' ? 'overlay_retro.mp4' : null));
    if (activeOverlay && typeof activeOverlay === 'string') {
      const overlayFile = activeOverlay.endsWith('.mp4') ? activeOverlay : activeOverlay + '.mp4';
      const overlayPath = path.join(process.cwd(), 'public', overlayFile);
      if (fs.existsSync(overlayPath)) {
        command = command.input(overlayPath).inputOptions(['-stream_loop', '-1']);
        overlayInputIndex = inputIndex++;
      }
    }

    // Load multiple gallery videos
    const galleryInputIndices: number[] = [];
    const validGalleryIds: string[] = [];
    if (galleryIds && Array.isArray(galleryIds)) {
      for (const gid of galleryIds) {
        const gPath = path.join(uploadDir, gid);
        if (fs.existsSync(gPath)) {
          command = command.input(gPath);
          galleryInputIndices.push(inputIndex++);
          validGalleryIds.push(gid);
        }
      }
    }

    // --- Filter Chain Construction ---
    const vFilters: string[] = [];
    const aFilters: string[] = [];
    let currentV = '[0:v]';
    let currentA = '[0:a]';
    // A. Initial Crop & Scale (Full 9:16 for YouTube Shorts)
    vFilters.push(`${currentV}fps=30,scale=-1:1920[vscaled]`);
    vFilters.push(`[vscaled]crop=1080:1920:${targetCropX}:0,format=yuv420p[vcropped]`);
    currentV = '[vcropped]';

    // B. Trim (if cut)
    if (action === 'cut' && start !== undefined && end !== undefined) {
      vFilters.push(`${currentV}trim=start=${start}:end=${end},setpts=PTS-STARTPTS[vtrimmed]`);
      currentV = '[vtrimmed]';
      
      aFilters.push(`${currentA}atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS[atrimmed]`);
      currentA = '[atrimmed]';
    }

    // C. Blank Out Last 5 Seconds (Layered: Only Main Video)
    if (blankLast5 && action === 'cut' && start !== undefined && end !== undefined) {
      const totalDur = end - start;
      const blankStart = Math.max(0, totalDur - 5);
      vFilters.push(`${currentV}drawbox=y=0:color=black:width=iw:height=ih:t=fill:enable='gt(t,${blankStart})'[vblanked]`);
      currentV = '[vblanked]';
    }

    // D. Gallery B-Roll Insertion (Optimized: Full Frame 9:16)
    if (galleryInputIndices.length > 0 && action === 'cut') {
      for (let i = 0; i < galleryInputIndices.length; i++) {
        const gIdx = galleryInputIndices[i];
        const gid = validGalleryIds[i]!;
        const galleryPath = path.join(uploadDir, gid);
        const galleryMeta: any = await new Promise((res) => ffmpeg.ffprobe(galleryPath, (err, m) => res(m)));
        const galDur = Math.min(galleryMeta?.format?.duration || 3, 6);
        
        const startTime = 5 + (i * (Math.ceil(galDur) + 2));
        const galLabel = `v_gal_${i}`;
        const galFadeLabel = `v_gal_fade_${i}`;
        
        // Fill Frame: Scale to fill 1080x1920 and crop from CENTER (no stretch)
        vFilters.push(`[${gIdx}:v]fps=30,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:(iw-1080)/2:(ih-1920)/2,trim=duration=${galDur},setpts=PTS-STARTPTS+${startTime}/TB,format=yuv420p,fade=t=in:st=${startTime}:d=0.5,fade=t=out:st=${startTime+galDur-0.5}:d=0.5[${galFadeLabel}]`);
        
        const nextV = `v_ovl_${i}`;
        vFilters.push(`${currentV}[${galFadeLabel}]overlay=enable='between(t,${startTime},${startTime+galDur})':shortest=0[${nextV}]`);
        currentV = `[${nextV}]`;
      }
    }

    // E. Burn Subtitles
    if (segments && Array.isArray(segments)) {
      let filteredSegments = segments;
      if (action === 'cut' && start !== undefined) {
        const padding = 0.5;
        filteredSegments = segments
          .filter((s: any) => s.timestamp[1] >= start - padding && s.timestamp[0] <= (end || 99999) + padding)
          .map((s: any) => {
            const offset = start;
            return {
              ...s,
              timestamp: [Math.max(0, s.timestamp[0] - offset), s.timestamp[1] - offset],
              words: s.words ? s.words.map((w: any) => ({
                ...w,
                timestamp: [Math.max(0, w.timestamp[0] - offset), w.timestamp[1] - offset]
              })) : []
            };
          });
      }

      const assContent = createASS(filteredSegments, subtitleSize, subtitleColor, subtitleStyle, subtitleY, fontName);
      await writeFile(assPath, assContent);
      const escapedAssPath = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "'\\''");
      vFilters.push(`${currentV}ass='${escapedAssPath}'[vburnt]`);
      currentV = '[vburnt]';
    }

    // F. Apply Film Effects (Retro/Roll) - VERY LAST so it covers the blank screen too
    if (overlayInputIndex !== -1) {
      vFilters.push(`[${overlayInputIndex}:v]scale=1080:1920[ovl_s]`);
      vFilters.push(`${currentV}format=gbrp[v_gbrp]`);
      vFilters.push(`[ovl_s]format=gbrp[ovl_gbrp]`);
      vFilters.push(`[v_gbrp][ovl_gbrp]blend=all_mode=screen:shortest=1,format=yuv420p[veffect]`);
      currentV = '[veffect]';
    } else if (effect && effectsMap[effect]) {
      vFilters.push(`${currentV}${effectsMap[effect]}[veffect]`);
      currentV = '[veffect]';
    }

    const vFinal = currentV;
    let aFinal = currentA;

    // 6. Audio Mix (with background music)
    // We boost the volume here because amix reduces volume of all inputs to avoid clipping
    if (musicInputIndex !== -1) {
      aFilters.push(`[${musicInputIndex}:a]volume=0.2[music_vol]`);
      aFilters.push(`${currentA}[music_vol]amix=inputs=2:duration=first:dropout_transition=0,volume=1.8[afinal]`);
      aFinal = '[afinal]';
    } else {
      // Ensure we have a label for audio if no music
      aFilters.push(`${currentA}volume=1.0[afinal]`);
      aFinal = '[afinal]';
    }

    const filterComplex = [...vFilters, ...aFilters].join(';');
    command = command.complexFilter(filterComplex);
    
    command = command.outputOptions([
      `-map ${vFinal}`,
      `-map ${aFinal}`,
      '-c:v libx264',
      '-preset fast',
      '-crf 28',
      '-pix_fmt yuv420p',
      '-c:a aac',
      '-b:a 128k'
    ]);

    // We no longer setStartTime/setDuration on the command itself if we use trim in complex filter
    // to avoid double trimming or conflicts.

    return new Promise((resolve, reject) => {
      command
        .on('start', (cmd) => console.log('[FFmpeg] Executing:', cmd))
        .on('progress', (p) => {
          if (p.percent) setProgress(progressId, p.percent);
        })
        .on('end', () => {
          console.log('[FFmpeg] Complete.');
          setProgress(progressId, 100);
          resolve({ success: true, downloadUrl: `/api/download?file=${outputFilename}` });
        })
        .on('error', (err) => {
          console.error('[FFmpeg] Error:', err.message);
          reject(createError({ statusCode: 500, statusMessage: 'FFmpeg error: ' + err.message }));
        })
        .save(outputPath);
    });

  } catch (error: any) {
    throw createError({ statusCode: 500, statusMessage: error.message });
  }
});




