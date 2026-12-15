// Flight video (logbook/flight-video.js): reading the logbook's video (its frame rate, size and
// the loudness of its sound) and making the MP4 with the gauges drawn on every frame, all in the
// browser (Mediabunny over WebCodecs: the video is not sent anywhere to be made).
import {
  ALL_FORMATS, AudioSampleSink, BlobSource, BufferTarget, Conversion, ConversionCanceledError, Input, Mp4OutputFormat, Output,
  QUALITY_HIGH, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec,
} from 'mediabunny';
import { loudness } from './flight.js';

const CODECS = {
  avc: 'H.264', hevc: 'H.265 (HEVC)', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', prores: 'ProRes', mjpeg: 'Motion JPEG',
};

/** Whether this browser can make videos at all (WebCodecs). */
export const canMakeVideos = () => typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined' && typeof OffscreenCanvas !== 'undefined';

/**
 * What the video is: { width, height (as shown, turned upright), fps, duration, rotation, codec,
 * readable (this browser can decode it), audio: { codec, readable } | null }.
 */
export async function readVideo(blob) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    let video;
    try {
      video = await input.getPrimaryVideoTrack();
    } catch {
      throw new Error('This file\'s format cannot be read here. MP4, MOV, WebM and MKV videos can.');
    }
    if (!video) throw new Error('This file has no video in it.');
    const audio = await input.getPrimaryAudioTrack().catch(() => null);
    const metrics = await video.computeFrameRateMetrics({ targetPacketCount: 300 }).catch(() => null);
    const fps = metrics?.bestGuessFrameRate;
    return {
      width: await video.getDisplayWidth(),
      height: await video.getDisplayHeight(),
      rotation: await video.getRotation().catch(() => 0),
      fps: Number.isFinite(fps) && fps > 1 && fps < 2000 ? fps : 30,
      variable: metrics ? !metrics.frameRateIsConstant : false,
      duration: await input.computeDuration(),
      codec: CODECS[video.codec] ?? video.codec ?? 'unknown',
      readable: await video.canDecode().catch(() => false),
      audio: audio ? { codec: audio.codec ?? 'unknown', readable: await audio.canDecode().catch(() => false) } : null,
    };
  } finally {
    input.dispose?.();
  }
}

/**
 * The loudness of the video's sound, every 10 ms: { env (RMS), bin } or null without sound.
 * Read with WebCodecs, or the Web Audio API where that cannot decode it.
 */
export async function soundOf(blob, { onProgress } = {}) {
  const bin = 0.01;
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack().catch(() => null);
    if (!track) return null;
    if (await track.canDecode().catch(() => false)) {
      const duration = (await track.computeDuration().catch(() => 0)) || 1;
      const sink = new AudioSampleSink(track);
      const chunks = [];
      let rate = 0;
      let start = null;
      for await (const sample of sink.samples()) {
        try {
          rate = sample.sampleRate;
          start ??= sample.timestamp;
          const n = sample.numberOfFrames;
          const ch = sample.numberOfChannels;
          const mono = new Float32Array(n);
          const plane = new Float32Array(n);
          for (let c = 0; c < ch; c++) {
            sample.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
            for (let i = 0; i < n; i++) mono[i] += plane[i] / ch;
          }
          chunks.push(mono);
          onProgress?.(Math.min(1, (sample.timestamp + sample.duration) / duration));
        } finally {
          sample.close();
        }
      }
      if (!rate) return null;
      const all = new Float32Array(chunks.reduce((a, c) => a + c.length, 0));
      let at = 0;
      for (const c of chunks) {
        all.set(c, at);
        at += c.length;
      }
      // The sound's first sample may start after the video's: padded so times match.
      const lead = Math.max(0, Math.round((start ?? 0) / bin));
      const env = loudness(all, rate, bin);
      const out = new Float32Array(lead + env.length);
      out.set(env, lead);
      return { env: out, bin };
    }
  } finally {
    input.dispose?.();
  }
  // The Web Audio API reads some sound WebCodecs does not.
  const Ctx = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
  if (!Ctx) return null;
  try {
    const ac = new Ctx(1, 1, 44100);
    const buf = await ac.decodeAudioData(await blob.arrayBuffer());
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels;
    }
    return { env: loudness(mono, buf.sampleRate, bin), bin };
  } catch {
    return null;
  }
}

/** Even pixel sizes (H.264 needs them) no larger than `max` on the longer side. */
export function outputSize(width, height, max) {
  const s = Math.min(1, max / Math.max(width, height));
  const even = (x) => Math.max(2, Math.round((x * s) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/**
 * Makes the MP4: every frame of the video from `start` to `end` (s) with `draw(ctx, w, h, time)`
 * on top (time: the frame's time in the original video). Returns { blob, width, height, codec,
 * sound (kept or why not) }. `signal` cancels it; `onProgress(0..1)`.
 */
export async function makeVideo(blob, { start = 0, end = null, maxSize = 1920, draw, onProgress, signal }) {
  if (!canMakeVideos()) throw new Error('This browser cannot make videos. Use a recent Chrome, Edge, Safari or Firefox.');
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('This file has no video in it.');
    if (!(await track.canDecode())) throw new Error(`This browser cannot read this video (${CODECS[track.codec] ?? track.codec}). Try Chrome, or convert it to MP4 (H.264).`);
    const size = outputSize(await track.getDisplayWidth(), await track.getDisplayHeight(), maxSize);
    const metrics = await track.computeFrameRateMetrics({ targetPacketCount: 120 }).catch(() => null);
    const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { ...size, quality: QUALITY_HIGH, frameRate: metrics?.bestGuessFrameRate });
    if (!codec) throw new Error('This browser cannot make MP4 videos of this size. Try a smaller size, or Chrome.');
    const audio = await input.getPrimaryAudioTrack().catch(() => null);
    const audioCodec = audio ? await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: Math.min(2, audio.numberOfChannels || 2), sampleRate: audio.sampleRate || 48000 }) : null;
    const canvas = new OffscreenCanvas(size.width, size.height);
    const ctx = canvas.getContext('2d');
    // Frames' times in the output start at the trim's start; the overlay needs the video's own.
    let offset = null;
    const duration = await input.computeDuration();
    const from = Math.max(0, Math.min(start ?? 0, duration));
    const to = Math.min(duration, end ?? duration);
    if (to - from < 0.1) throw new Error('Choose a longer part of the video.');
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      trim: { start: from, end: to },
      showWarnings: false,
      video: {
        codec,
        quality: QUALITY_HIGH,
        forceTranscode: true,
        allowTransformationMetadata: false,
        processedWidth: size.width,
        processedHeight: size.height,
        process: (sample) => {
          offset ??= sample.timestamp < from - 0.5 ? from : 0;
          ctx.fillStyle = '#000';
          ctx.fillRect(0, 0, size.width, size.height);
          sample.drawWithFit(ctx, { fit: 'contain' });
          draw(ctx, size.width, size.height, sample.timestamp + offset);
          return canvas;
        },
      },
      audio: audioCodec ? { codec: audioCodec } : { discard: true },
    });
    if (!conversion.isValid) {
      const why = conversion.discardedTracks.find((d) => d.track.isVideoTrack?.() ?? d.track.type === 'video')?.reason;
      throw new Error(why === 'undecodable_source_codec' ? 'This browser cannot read this video. Try Chrome, or convert it to MP4 (H.264).' : 'This browser cannot make this video.');
    }
    const kept = conversion.utilizedTracks.some((t) => t.isAudioTrack?.() ?? t.type === 'audio');
    conversion.onProgress = (p) => onProgress?.(p);
    const abort = () => conversion.cancel();
    signal?.addEventListener('abort', abort);
    try {
      await conversion.execute();
    } catch (e) {
      if (e instanceof ConversionCanceledError || signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      throw e;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
    const out = new Blob([output.target.buffer], { type: 'video/mp4' });
    return {
      blob: out,
      ...size,
      codec: CODECS[codec] ?? codec,
      sound: !audio ? 'none' : kept ? 'kept' : 'dropped',
      audioCodec,
    };
  } finally {
    input.dispose?.();
  }
}
