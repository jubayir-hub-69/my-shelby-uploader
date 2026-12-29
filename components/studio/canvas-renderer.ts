export type CanvasAspect = "square" | "wide";
export type BackgroundMode = "sample" | "local" | "bucket" | "gradient";
export type GradientPresetId =
  | "shelby-obsidian"
  | "warm-paper"
  | "dusk-coral"
  | "deep-slate";
export type TextAlignMode = "left" | "center" | "right";
export type StampCorner =
  | "bottom-right"
  | "bottom-left"
  | "top-right"
  | "top-left";
export type ExportFormat = "image/webp" | "image/png";

export interface CanvasRenderState {
  aspect: CanvasAspect;
  backgroundMode: BackgroundMode;
  gradientPreset: GradientPresetId;
  scrimOpacity: number; // 0..60
  topText: string;
  topYPercent: number; // 6..48
  bottomText: string;
  bottomYPercent: number; // 52..94
  fontSize: number; // 28..96
  strokeWidth: number; // 0..12
  textAlign: TextAlignMode;
  textColor: string;
  strokeColor: string;
  stampEnabled: boolean;
  stampLabel: string;
  stampOpacity: number; // 15..100
  stampCorner: StampCorner;
}

export interface GradientPresetSpec {
  id: GradientPresetId;
  label: string;
  previewCss: string;
  isLight: boolean;
}

export const GRADIENT_PRESETS: GradientPresetSpec[] = [
  {
    id: "shelby-obsidian",
    label: "Shelby Obsidian",
    previewCss:
      "linear-gradient(135deg, #151112 0%, #2a1822 58%, #3c1f2c 100%)",
    isLight: false,
  },
  {
    id: "warm-paper",
    label: "Warm Paper",
    previewCss:
      "linear-gradient(135deg, #fcfaf8 0%, #f7f1e9 55%, #ffdfef 100%)",
    isLight: true,
  },
  {
    id: "dusk-coral",
    label: "Dusk Coral",
    previewCss:
      "linear-gradient(135deg, #281117 0%, #7d2c28 55%, #fd8565 100%)",
    isLight: false,
  },
  {
    id: "deep-slate",
    label: "Deep Slate",
    previewCss:
      "linear-gradient(135deg, #0b1120 0%, #1e293b 58%, #334155 100%)",
    isLight: false,
  },
];

export function getCanvasDimensions(aspect: CanvasAspect): {
  width: number;
  height: number;
} {
  return aspect === "square"
    ? { width: 1200, height: 1200 }
    : { width: 1200, height: 675 };
}

function drawGradientBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  preset: GradientPresetId,
): void {
  const grad = ctx.createLinearGradient(0, 0, width, height);

  if (preset === "shelby-obsidian") {
    grad.addColorStop(0, "#151112");
    grad.addColorStop(0.58, "#25181e");
    grad.addColorStop(1, "#381e2c");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Subtle radial Shelby pink & coral architectural glow
    const glowPink = ctx.createRadialGradient(
      width * 0.22,
      height * 0.16,
      20,
      width * 0.22,
      height * 0.16,
      width * 0.58,
    );
    glowPink.addColorStop(0, "rgba(255, 119, 201, 0.22)");
    glowPink.addColorStop(1, "rgba(255, 119, 201, 0)");
    ctx.fillStyle = glowPink;
    ctx.fillRect(0, 0, width, height);

    const glowCoral = ctx.createRadialGradient(
      width * 0.85,
      height * 0.82,
      20,
      width * 0.85,
      height * 0.82,
      width * 0.52,
    );
    glowCoral.addColorStop(0, "rgba(253, 133, 101, 0.18)");
    glowCoral.addColorStop(1, "rgba(253, 133, 101, 0)");
    ctx.fillStyle = glowCoral;
    ctx.fillRect(0, 0, width, height);
  } else if (preset === "warm-paper") {
    grad.addColorStop(0, "#fcfaf8");
    grad.addColorStop(0.55, "#f7f1e9");
    grad.addColorStop(1, "#ffdfef");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    const wash = ctx.createRadialGradient(
      width * 0.8,
      height * 0.2,
      20,
      width * 0.8,
      height * 0.2,
      width * 0.55,
    );
    wash.addColorStop(0, "rgba(253, 133, 101, 0.14)");
    wash.addColorStop(1, "rgba(253, 133, 101, 0)");
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
  } else if (preset === "dusk-coral") {
    grad.addColorStop(0, "#241016");
    grad.addColorStop(0.52, "#752a26");
    grad.addColorStop(1, "#fd8565");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else {
    grad.addColorStop(0, "#0b1120");
    grad.addColorStop(0.55, "#1e293b");
    grad.addColorStop(1, "#334155");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  // Subtle architectural dot grid for tactile editorial finish
  const dotColor =
    preset === "warm-paper"
      ? "rgba(46, 13, 24, 0.06)"
      : "rgba(247, 241, 233, 0.06)";
  ctx.fillStyle = dotColor;
  const step = 48;
  for (let y = 24; y < height; y += step) {
    for (let x = 24; x < width; x += step) {
      ctx.fillRect(x, y, 2, 2);
    }
  }
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  width: number,
  height: number,
): void {
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  if (!iw || !ih) return;

  const scale = Math.max(width / iw, height / ih);
  const drawW = iw * scale;
  const drawH = ih * scale;
  const offsetX = (width - drawW) / 2;
  const offsetY = (height - drawH) / 2;

  ctx.drawImage(image, offsetX, offsetY, drawW, drawH);
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/);
    let current = words[0] ?? "";

    for (let i = 1; i < words.length; i += 1) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function resolveComputedFontFamily(cssVar: string, fallback: string): string {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return fallback;
  }
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(cssVar)
    .trim();
  return value ? `${value}, ${fallback}` : fallback;
}

function drawStyledTextBlock(
  ctx: CanvasRenderingContext2D,
  text: string,
  yPercent: number,
  width: number,
  height: number,
  state: CanvasRenderState,
): void {
  const clean = text.trim();
  if (!clean) return;

  const padX = Math.round(width * 0.075);
  const maxWidth = width - padX * 2;
  const fontSize = state.fontSize;
  const lineHeight = Math.round(fontSize * 1.16);
  const sansFamily = resolveComputedFontFamily(
    "--font-geist-sans",
    'system-ui, -apple-system, sans-serif',
  );

  ctx.save();
  ctx.font = `800 ${fontSize}px ${sansFamily}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = state.textAlign;
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;

  const x =
    state.textAlign === "left"
      ? padX
      : state.textAlign === "right"
        ? width - padX
        : width / 2;

  const lines = wrapLines(ctx, clean, maxWidth);
  const totalHeight = lines.length * lineHeight;
  const anchorY = (yPercent / 100) * height;
  const startY = anchorY - totalHeight / 2 + lineHeight / 2;

  ctx.shadowColor = "rgba(0, 0, 0, 0.38)";
  ctx.shadowBlur = Math.max(8, Math.round(fontSize * 0.2));
  ctx.shadowOffsetY = 3;

  for (let i = 0; i < lines.length; i += 1) {
    const lineY = startY + i * lineHeight;
    if (state.strokeWidth > 0) {
      ctx.strokeStyle = state.strokeColor;
      ctx.lineWidth = state.strokeWidth * 2;
      ctx.strokeText(lines[i], x, lineY, maxWidth);
    }
    ctx.fillStyle = state.textColor;
    ctx.fillText(lines[i], x, lineY, maxWidth);
  }
  ctx.restore();
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawAttributionStamp(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: CanvasRenderState,
): void {
  const label = state.stampLabel.trim();
  if (!state.stampEnabled || !label) return;

  const monoFamily = resolveComputedFontFamily(
    "--font-jetbrains-mono",
    'ui-monospace, SFMono-Regular, Menlo, monospace',
  );

  ctx.save();
  ctx.globalAlpha = Math.max(0.15, Math.min(1, state.stampOpacity / 100));
  ctx.font = `600 22px ${monoFamily}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  const textWidth = ctx.measureText(label).width;
  const dotSize = 12;
  const padX = 20;
  const gap = 12;
  const pillW = Math.min(width - 64, padX * 2 + dotSize + gap + textWidth);
  const pillH = 48;
  const margin = 32;

  const isRight =
    state.stampCorner === "bottom-right" || state.stampCorner === "top-right";
  const isBottom =
    state.stampCorner === "bottom-right" || state.stampCorner === "bottom-left";

  const x = isRight ? width - margin - pillW : margin;
  const y = isBottom ? height - margin - pillH : margin;

  // Pill backdrop
  drawRoundedRectPath(ctx, x, y, pillW, pillH, 999);
  ctx.fillStyle = "rgba(21, 17, 18, 0.78)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 119, 201, 0.55)";
  ctx.stroke();

  // Geometric Shelby accent mark inside pill
  ctx.beginPath();
  ctx.arc(x + padX + dotSize / 2, y + pillH / 2, dotSize / 2, 0, Math.PI * 2);
  ctx.fillStyle = "#ff77c9";
  ctx.fill();

  // Stamp text
  ctx.fillStyle = "#f7f1e9";
  ctx.fillText(
    label,
    x + padX + dotSize + gap,
    y + pillH / 2 + 0.5,
    pillW - padX * 2 - dotSize - gap,
  );
  ctx.restore();
}

export function renderStudioCanvas(
  canvas: HTMLCanvasElement,
  state: CanvasRenderState,
  backgroundImage: HTMLImageElement | null,
): void {
  const { width, height } = getCanvasDimensions(state.aspect);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);

  // 1. Background (Gradient or same-origin Image)
  if (state.backgroundMode !== "gradient" && backgroundImage) {
    drawCoverImage(ctx, backgroundImage, width, height);
  } else {
    drawGradientBackground(ctx, width, height, state.gradientPreset);
  }

  // 2. Optional subtle readability scrim
  if (state.scrimOpacity > 0) {
    ctx.fillStyle = `rgba(21, 17, 18, ${(state.scrimOpacity / 100).toFixed(2)})`;
    ctx.fillRect(0, 0, width, height);
  }

  // 3. Top & Bottom Typography
  drawStyledTextBlock(ctx, state.topText, state.topYPercent, width, height, state);
  drawStyledTextBlock(
    ctx,
    state.bottomText,
    state.bottomYPercent,
    width,
    height,
    state,
  );

  // 4. Honest Visible Attribution Stamp
  drawAttributionStamp(ctx, width, height, state);
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: ExportFormat,
  quality = 0.92,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(
            new Error(
              "Canvas export returned empty image data. Try selecting another background source.",
            ),
          );
          return;
        }
        resolve(blob);
      },
      mimeType,
      mimeType === "image/webp" ? quality : undefined,
    );
  });
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function encodeBase64UrlJson(obj: Record<string, string>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  return uint8ToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
