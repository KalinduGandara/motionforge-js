/**
 * Delivery encode preset (REN-1): one place for the numbers every final MP4 uses.
 * Platforms re-encode uploads, so we give them a high-bitrate source:
 * H.264 High, >= 12 Mbps (target 16, peak 24), a keyframe every half second,
 * BT.709 limited-range colour (converted with the BT.709 matrix and tagged), AAC 384 kbps.
 */
export const DELIVERY = {
  videoBitrate: "16M",
  maxBitrate: "24M",
  bufferSize: "32M",
  keyframeIntervalSec: 0.5,
  audioBitrate: "384k",
} as const;

/** ffmpeg output args for H.264 delivery video (no input or output path). */
export function deliveryVideoArgs(fps: number): string[] {
  return [
    "-c:v", "libx264",
    "-profile:v", "high",
    "-preset", "fast",
    "-b:v", DELIVERY.videoBitrate,
    "-maxrate", DELIVERY.maxBitrate,
    "-bufsize", DELIVERY.bufferSize,
    "-g", String(Math.max(1, Math.round(fps * DELIVERY.keyframeIntervalSec))),
    "-pix_fmt", "yuv420p",
    "-colorspace", "bt709",
    "-color_primaries", "bt709",
    "-color_trc", "bt709",
    "-color_range", "tv",
  ];
}

/** Scale filter that turns RGB frames into BT.709 limited-range YUV at the target size. */
export function bt709ScaleFilter(width: number, height: number): string {
  return (
    `scale=${width}:${height}:flags=lanczos:out_color_matrix=bt709:out_range=tv,` +
    "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv"
  );
}

/** HyperFrames CLI flags for the same preset (HyperFrames sets the BT.709 tags itself). */
export function deliveryHyperFramesArgs(): string[] {
  return [
    "--video-bitrate", DELIVERY.videoBitrate,
    "--max-bitrate", DELIVERY.maxBitrate,
    "--buffer-size", DELIVERY.bufferSize,
    "--keyframe-interval", String(DELIVERY.keyframeIntervalSec),
  ];
}
