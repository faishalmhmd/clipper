#!/usr/bin/env python3
"""
Cinematic Subtitle Pipeline
- Voice Activity Detection (energy-based VAD, no external dependency)
- Active Speaker Tracking via OpenCV mouth movement estimation
- Multi-interval speaker tracking (lightweight, not per-frame)
- Output: JSON with speaker positions + VAD segments
"""

import cv2
import sys
import json
import os
import numpy as np
import struct
import wave
import math
from typing import Optional, List, Tuple

# ─── VAD: Energy-based (no webrtcvad needed) ─────────────────────────────────

def load_wav_samples(wav_path: str) -> Tuple[List[float], int]:
    """Load WAV file and return normalized samples + sample rate."""
    try:
        with wave.open(wav_path, 'rb') as wf:
            sr = wf.getframerate()
            n_channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            n_frames = wf.getnframes()
            raw = wf.readframes(n_frames)

        if sampwidth == 2:
            samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        elif sampwidth == 1:
            samples = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128) / 128.0
        else:
            samples = np.frombuffer(raw, dtype=np.float32)

        if n_channels > 1:
            samples = samples[::n_channels]  # take first channel

        return samples.tolist(), sr
    except Exception as e:
        return [], 16000


def energy_vad(samples: List[float], sr: int,
               frame_ms: int = 30,
               energy_threshold: float = 0.015,
               min_speech_ms: int = 200,
               min_silence_ms: int = 300,
               pre_speech_ms: int = 100,
               post_speech_ms: int = 150) -> List[dict]:
    """
    Energy-based VAD: detect speech segments from audio samples.
    Returns list of {"start": float, "end": float} in seconds.
    """
    frame_size = int(sr * frame_ms / 1000)
    arr = np.array(samples)

    # Compute RMS energy per frame
    frames = []
    for i in range(0, len(arr) - frame_size, frame_size):
        frame = arr[i:i + frame_size]
        rms = float(np.sqrt(np.mean(frame ** 2)))
        frames.append(rms)

    # Adaptive threshold: use median + factor
    if frames:
        median_e = float(np.median(frames))
        threshold = max(energy_threshold, median_e * 2.5)
    else:
        threshold = energy_threshold

    # Mark each frame as speech/silence
    is_speech = [e > threshold for e in frames]

    # Smooth: apply min_speech and min_silence constraints
    min_speech_frames = max(1, int(min_speech_ms / frame_ms))
    min_silence_frames = max(1, int(min_silence_ms / frame_ms))
    pre_frames = max(1, int(pre_speech_ms / frame_ms))
    post_frames = max(1, int(post_speech_ms / frame_ms))

    # Fill short silences within speech
    i = 0
    smoothed = list(is_speech)
    while i < len(smoothed):
        if not smoothed[i]:
            # Find end of silence
            j = i
            while j < len(smoothed) and not smoothed[j]:
                j += 1
            if (j - i) < min_silence_frames:
                for k in range(i, j):
                    smoothed[k] = True
            i = j
        else:
            i += 1

    # Remove short speech bursts
    i = 0
    while i < len(smoothed):
        if smoothed[i]:
            j = i
            while j < len(smoothed) and smoothed[j]:
                j += 1
            if (j - i) < min_speech_frames:
                for k in range(i, j):
                    smoothed[k] = False
            i = j
        else:
            i += 1

    # Extract segments
    segments = []
    in_speech = False
    seg_start = 0

    for idx, sp in enumerate(smoothed):
        t = idx * frame_ms / 1000.0
        if sp and not in_speech:
            in_speech = True
            seg_start = max(0.0, t - pre_frames * frame_ms / 1000.0)
        elif not sp and in_speech:
            in_speech = False
            seg_end = t + post_frames * frame_ms / 1000.0
            segments.append({"start": round(seg_start, 3), "end": round(seg_end, 3)})

    if in_speech:
        segments.append({
            "start": round(seg_start, 3),
            "end": round(len(frames) * frame_ms / 1000.0, 3)
        })

    return segments


# ─── Speaker Tracking: Mouth Movement via OpenCV ──────────────────────────────

def get_mouth_activity(frame: np.ndarray,
                       face_rect: Tuple[int, int, int, int],
                       mouth_cascade) -> float:
    """
    Estimate mouth activity level for a given face region.
    Returns a score 0.0–1.0 (1.0 = high mouth movement detected).
    """
    fx, fy, fw, fh = face_rect
    # Mouth is roughly in the bottom third of the face
    mouth_y = fy + int(fh * 0.6)
    mouth_h = int(fh * 0.4)
    mouth_x = fx + int(fw * 0.1)
    mouth_w = int(fw * 0.8)

    # Bounds check
    h, w = frame.shape[:2]
    mouth_x = max(0, min(mouth_x, w - 1))
    mouth_y = max(0, min(mouth_y, h - 1))
    mouth_w = max(1, min(mouth_w, w - mouth_x))
    mouth_h = max(1, min(mouth_h, h - mouth_y))

    mouth_roi = frame[mouth_y:mouth_y + mouth_h, mouth_x:mouth_x + mouth_w]
    if mouth_roi.size == 0:
        return 0.0

    gray_mouth = cv2.cvtColor(mouth_roi, cv2.COLOR_BGR2GRAY) if len(mouth_roi.shape) == 3 else mouth_roi

    # Use Laplacian variance as proxy for mouth openness / edge complexity
    lap = cv2.Laplacian(gray_mouth, cv2.CV_64F)
    score = float(np.var(lap))

    # Try cascade detection too
    mouths = mouth_cascade.detectMultiScale(gray_mouth, scaleFactor=1.1, minNeighbors=3, minSize=(10, 5))
    has_mouth = len(mouths) > 0

    # Combine: variance score + mouth detected bonus
    normalized = min(1.0, score / 500.0)
    if has_mouth:
        normalized = min(1.0, normalized + 0.3)

    return normalized


def track_active_speakers(video_path: str,
                           sample_interval: float = 1.0,
                           max_samples: int = 60) -> List[dict]:
    """
    Track active speaker(s) across video at given interval.
    Returns list of {"time": float, "speaker": {"x":, "y":, "w":, "h":, "activity":}}
    """
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        return []

    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    duration = total_frames / fps

    face_cascade = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
    mouth_cascade = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_smile.xml')

    # Build sample timestamps
    if duration <= 0:
        return []

    n_samples = min(max_samples, max(1, int(duration / sample_interval)))
    sample_times = [i * (duration / n_samples) for i in range(n_samples)]

    results = []

    for t in sample_times:
        frame_idx = int(t * fps)
        cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
        ret, frame = cap.read()
        if not ret or frame is None:
            continue

        # Resize for faster processing
        scale = 640 / max(frame.shape[:2])
        if scale < 1.0:
            small = cv2.resize(frame, (int(frame.shape[1] * scale), int(frame.shape[0] * scale)))
        else:
            small = frame.copy()
            scale = 1.0

        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        gray = cv2.equalizeHist(gray)

        faces = face_cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(30, 30))

        if len(faces) == 0:
            results.append({"time": round(t, 3), "speaker": None})
            continue

        # Evaluate mouth activity for each face → pick most active
        best_face = None
        best_activity = -1.0

        for face in faces:
            activity = get_mouth_activity(small, tuple(face), mouth_cascade)
            if activity > best_activity:
                best_activity = activity
                best_face = face

        if best_face is not None:
            fx, fy, fw, fh = best_face
            img_h, img_w = small.shape[:2]
            orig_h, orig_w = frame.shape[:2]

            # Normalize to 0–1 range (relative to original size)
            cx = float(fx + fw / 2) / img_w
            cy = float(fy + fh / 2) / img_h

            results.append({
                "time": round(t, 3),
                "speaker": {
                    "x": round(cx, 4),
                    "y": round(cy, 4),
                    "w": round(fw / img_w, 4),
                    "h": round(fh / img_h, 4),
                    "activity": round(best_activity, 4)
                }
            })
        else:
            results.append({"time": round(t, 3), "speaker": None})

    cap.release()
    return results


def get_video_dimensions(video_path: str) -> dict:
    """Get video width and height."""
    cap = cv2.VideoCapture(video_path)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS)
    dur = cap.get(cv2.CAP_PROP_FRAME_COUNT) / (fps if fps > 0 else 30)
    cap.release()
    return {"w": w, "h": h, "fps": round(fps, 3), "duration": round(dur, 3)}


def get_dominant_speaker(speaker_track: List[dict],
                          at_time: float,
                          window: float = 2.0) -> Optional[dict]:
    """
    Get the dominant speaker at a given time from the speaker track.
    Looks within ±window seconds and finds the face with highest activity.
    """
    candidates = [
        s["speaker"]
        for s in speaker_track
        if s["speaker"] is not None and abs(s["time"] - at_time) <= window
    ]
    if not candidates:
        return None

    # Pick highest activity
    return max(candidates, key=lambda c: c.get("activity", 0))


def interpolate_speaker_position(speaker_track: List[dict], at_time: float) -> Optional[dict]:
    """Interpolate speaker position linearly between known samples."""
    valid = [(s["time"], s["speaker"]) for s in speaker_track if s["speaker"] is not None]
    if not valid:
        return None

    # Find surrounding samples
    before = [(t, sp) for t, sp in valid if t <= at_time]
    after = [(t, sp) for t, sp in valid if t > at_time]

    if not before:
        return after[0][1] if after else None
    if not after:
        return before[-1][1]

    t0, sp0 = before[-1]
    t1, sp1 = after[0]

    # Interpolate
    if t1 == t0:
        return sp0

    alpha = (at_time - t0) / (t1 - t0)
    return {
        "x": sp0["x"] + alpha * (sp1["x"] - sp0["x"]),
        "y": sp0["y"] + alpha * (sp1["y"] - sp0["y"]),
        "w": sp0["w"],
        "h": sp0["h"],
        "activity": sp0["activity"]
    }


# ─── Main Entry Point ─────────────────────────────────────────────────────────

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Usage: cinematic_subtitle.py <video_path> [wav_path]"}))
        sys.exit(1)

    video_path = sys.argv[1]
    wav_path = sys.argv[2] if len(sys.argv) > 2 else None

    if not os.path.exists(video_path):
        print(json.dumps({"error": f"Video not found: {video_path}"}))
        sys.exit(1)

    output = {}

    # 1. Video Dimensions
    dims = get_video_dimensions(video_path)
    output["dimensions"] = dims

    # 2. VAD (if WAV provided)
    if wav_path and os.path.exists(wav_path):
        try:
            samples, sr = load_wav_samples(wav_path)
            if samples:
                vad_segments = energy_vad(samples, sr)
                output["vad_segments"] = vad_segments
            else:
                output["vad_segments"] = []
        except Exception as e:
            output["vad_error"] = str(e)
            output["vad_segments"] = []
    else:
        output["vad_segments"] = []

    # 3. Active Speaker Tracking
    try:
        duration = dims.get("duration", 60)
        # Adaptive interval: ~1 sample/sec, max 90 samples total
        interval = max(0.5, duration / 90)
        speaker_track = track_active_speakers(video_path, sample_interval=interval, max_samples=90)
        output["speaker_track"] = speaker_track

        # Summary: dominant speaker (highest average activity)
        active = [s["speaker"] for s in speaker_track if s["speaker"] is not None]
        if active:
            avg_x = sum(s["x"] for s in active) / len(active)
            avg_y = sum(s["y"] for s in active) / len(active)
            avg_activity = sum(s["activity"] for s in active) / len(active)
            output["dominant_speaker"] = {
                "x": round(avg_x, 4),
                "y": round(avg_y, 4),
                "activity": round(avg_activity, 4),
                "face_count": len(active)
            }
        else:
            output["dominant_speaker"] = None

    except Exception as e:
        output["speaker_error"] = str(e)
        output["speaker_track"] = []
        output["dominant_speaker"] = None

    print(json.dumps(output))


if __name__ == "__main__":
    main()
