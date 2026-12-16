/**
 * Synchronous DOM-measured Canvas2D rasterizer for the HUD panel.
 * Captures the exact layout, wrapped multi-line typography, reply input, and
 * action pills at devicePixelRatio in <1ms so WebGL Genie deformation starts
 * on frame 0 without async decode flicker.
 */

export interface HudTextureCapture {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  anchorLeft: number;
  anchorRight: number;
}

const FONT_SANS =
  '"Inter", "Segoe UI Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  tl: number,
  tr: number,
  br: number,
  bl: number
) {
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

function drawTruncatedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number
) {
  if (maxWidth <= 4) return;
  if (ctx.measureText(text).width <= maxWidth) {
    ctx.fillText(text, x, y);
    return;
  }
  const ellipsis = "…";
  const ellipsisW = ctx.measureText(ellipsis).width;
  let end = text.length;
  while (
    end > 0 &&
    ctx.measureText(text.slice(0, end)).width + ellipsisW > maxWidth
  ) {
    end--;
  }
  ctx.fillText(text.slice(0, end) + ellipsis, x, y);
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  startY: number,
  maxWidth: number,
  lineHeight: number,
  maxHeight: number
) {
  if (maxWidth <= 8 || !text) return;
  const words = text.split(/(\s+)/);
  const lines: string[] = [];
  let current = "";

  const pushWrappedToken = (token: string) => {
    if (ctx.measureText(current + token).width <= maxWidth) {
      current += token;
      return;
    }
    if (current.trimEnd()) {
      lines.push(current.trimEnd());
      current = "";
    }
    const trimmed = token.trimStart();
    if (ctx.measureText(trimmed).width <= maxWidth) {
      current = trimmed;
      return;
    }
    // Break unspaced long tokens (file paths, URLs, repo names) character by character
    let chunk = "";
    for (const ch of trimmed) {
      if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    current = chunk;
  };

  for (const part of words) {
    pushWrappedToken(part);
  }
  if (current.trimEnd()) {
    lines.push(current.trimEnd());
  }

  const maxLines = Math.max(1, Math.floor((maxHeight + 2) / lineHeight));
  for (let i = 0; i < Math.min(lines.length, maxLines); i++) {
    ctx.fillText(lines[i], x, startY + i * lineHeight);
  }
}

function drawGlyphIcon(
  ctx: CanvasRenderingContext2D,
  kind: "ci" | "pr" | "agent",
  x: number,
  y: number
) {
  ctx.save();
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (kind === "ci") {
    ctx.strokeStyle = "#ff453a";
    ctx.beginPath();
    ctx.arc(x + 6.5, y + 6.5, 5, 0, Math.PI * 2);
    ctx.moveTo(x + 6.5, y + 4);
    ctx.lineTo(x + 6.5, y + 7);
    ctx.moveTo(x + 6.5, y + 9);
    ctx.lineTo(x + 6.5, y + 9.2);
    ctx.stroke();
  } else if (kind === "pr") {
    ctx.strokeStyle = "#64d2ff";
    ctx.beginPath();
    ctx.arc(x + 4, y + 3.5, 1.8, 0, Math.PI * 2);
    ctx.arc(x + 4, y + 10, 1.8, 0, Math.PI * 2);
    ctx.arc(x + 9.5, y + 10, 1.8, 0, Math.PI * 2);
    ctx.moveTo(x + 4, y + 5.3);
    ctx.lineTo(x + 4, y + 8.2);
    ctx.moveTo(x + 6.2, y + 3.5);
    ctx.quadraticCurveTo(x + 9.5, y + 3.5, x + 9.5, y + 8.2);
    ctx.stroke();
  } else {
    ctx.strokeStyle = "#ff9f0a";
    ctx.beginPath();
    ctx.roundRect(x + 2, y + 4, 9, 6.5, 2);
    ctx.moveTo(x + 6.5, y + 1.8);
    ctx.lineTo(x + 6.5, y + 4);
    ctx.moveTo(x + 4.8, y + 7);
    ctx.lineTo(x + 4.8, y + 7.4);
    ctx.moveTo(x + 8.2, y + 7);
    ctx.lineTo(x + 8.2, y + 7.4);
    ctx.stroke();
  }
  ctx.restore();
}

export function captureHudPanelTexture(
  panelEl: HTMLElement,
  triggerEl: HTMLElement | null
): HudTextureCapture | null {
  const panelRect = panelEl.getBoundingClientRect();
  if (panelRect.width < 10 || panelRect.height < 10) return null;

  const width = Math.round(panelRect.width);
  const height = Math.round(panelRect.height);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  // Measure notch anchor horizontally relative to the panel
  let anchorLeft = 0.34;
  let anchorRight = 0.66;
  if (triggerEl) {
    const tRect = triggerEl.getBoundingClientRect();
    if (tRect.width > 10) {
      anchorLeft = Math.max(
        0.1,
        Math.min(0.45, (tRect.left - panelRect.left) / width)
      );
      anchorRight = Math.min(
        0.9,
        Math.max(0.55, (tRect.right - panelRect.left) / width)
      );
    }
  }

  const visorEl = panelEl.querySelector(".hud-visor") as HTMLElement | null;
  const vRect = visorEl ? visorEl.getBoundingClientRect() : panelRect;
  const vx = vRect.left - panelRect.left;
  const vy = vRect.top - panelRect.top;
  const vw = vRect.width;
  const vh = vRect.height;

  ctx.save();
  roundRectPath(ctx, vx + 0.5, vy + 0.5, vw - 1, vh - 1, 10, 10, 12, 12);
  ctx.fillStyle = "#090a0d";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
  ctx.stroke();
  ctx.clip();

  // Optional quick reply row
  const replyEl = panelEl.querySelector(".hud-reply") as HTMLElement | null;
  if (replyEl) {
    const rRect = replyEl.getBoundingClientRect();
    const rx = rRect.left - panelRect.left;
    const ry = rRect.top - panelRect.top;

    ctx.beginPath();
    ctx.moveTo(rx, ry + rRect.height - 0.5);
    ctx.lineTo(rx + rRect.width, ry + rRect.height - 0.5);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.stroke();

    const inputEl = replyEl.querySelector(
      ".hud-reply-input"
    ) as HTMLInputElement | null;
    if (inputEl) {
      const iRect = inputEl.getBoundingClientRect();
      const ix = iRect.left - panelRect.left;
      const iy = iRect.top - panelRect.top + iRect.height / 2 + 4;
      const value = inputEl.value;
      ctx.font = `400 12.5px ${FONT_SANS}`;
      ctx.fillStyle = value ? "#f3f4f6" : "#585d66";
      drawTruncatedText(
        ctx,
        value || inputEl.placeholder || "Message active agent...",
        ix,
        iy,
        iRect.width
      );
    }

    const iconBtns = replyEl.querySelectorAll(".hud-icon-btn");
    iconBtns.forEach((btn, idx) => {
      const bRect = btn.getBoundingClientRect();
      const bx = bRect.left - panelRect.left + bRect.width / 2;
      const by = bRect.top - panelRect.top + bRect.height / 2;
      const isRec = btn.classList.contains("is-recording");
      ctx.strokeStyle = isRec ? "#ff453a" : "#8b909a";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      if (idx === 0) {
        ctx.roundRect(bx - 2.2, by - 5, 4.4, 7, 2.2);
        ctx.moveTo(bx - 4.5, by);
        ctx.arc(bx, by, 4.5, Math.PI, 0, true);
        ctx.moveTo(bx, by + 4.5);
        ctx.lineTo(bx, by + 6.5);
      } else {
        ctx.moveTo(bx - 4.5, by + 4.5);
        ctx.lineTo(bx + 4.5, by);
        ctx.lineTo(bx - 4.5, by - 4.5);
        ctx.lineTo(bx - 2.5, by);
        ctx.closePath();
      }
      ctx.stroke();
    });
  }

  // Feed items
  const items = panelEl.querySelectorAll(".feed-item");
  items.forEach((item, index) => {
    const fRect = item.getBoundingClientRect();
    if (fRect.bottom < vRect.top || fRect.top > vRect.bottom) return;
    const fx = fRect.left - panelRect.left;
    const fy = fRect.top - panelRect.top;

    if (index < items.length - 1) {
      ctx.beginPath();
      ctx.moveTo(fx + 12, fy + fRect.height - 0.5);
      ctx.lineTo(fx + fRect.width - 12, fy + fRect.height - 0.5);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
      ctx.stroke();
    }

    const kindAttr = item.getAttribute("data-kind");
    const kind: "ci" | "pr" | "agent" =
      kindAttr === "ci" || kindAttr === "pr" ? kindAttr : "agent";
    const glyphEl = item.querySelector(".feed-glyph") as HTMLElement | null;
    if (glyphEl) {
      const gRect = glyphEl.getBoundingClientRect();
      drawGlyphIcon(
        ctx,
        kind,
        gRect.left - panelRect.left,
        gRect.top - panelRect.top
      );
    }

    const titleEl = item.querySelector(".feed-title") as HTMLElement | null;
    if (titleEl) {
      const tRect = titleEl.getBoundingClientRect();
      ctx.font = `500 13px ${FONT_SANS}`;
      ctx.fillStyle = "#f3f4f6";
      drawWrappedText(
        ctx,
        titleEl.textContent || "",
        tRect.left - panelRect.left,
        tRect.top - panelRect.top + 13,
        tRect.width,
        17.5,
        tRect.height
      );
    }

    const metaEl = item.querySelector(".feed-meta") as HTMLElement | null;
    if (metaEl) {
      const mRect = metaEl.getBoundingClientRect();
      ctx.font = `400 11.5px ${FONT_SANS}`;
      ctx.fillStyle = "#8b909a";
      drawWrappedText(
        ctx,
        metaEl.textContent || "",
        mRect.left - panelRect.left,
        mRect.top - panelRect.top + 11.5,
        mRect.width,
        15.5,
        mRect.height
      );
    }

    const btns = item.querySelectorAll(".feed-btn");
    btns.forEach((btn) => {
      const bRect = btn.getBoundingClientRect();
      const bx = bRect.left - panelRect.left;
      const by = bRect.top - panelRect.top;
      const isApprove = btn.classList.contains("feed-btn-approve");
      roundRectPath(
        ctx,
        bx + 0.5,
        by + 0.5,
        bRect.width - 1,
        bRect.height - 1,
        6,
        6,
        6,
        6
      );
      ctx.fillStyle = isApprove
        ? "rgba(48, 209, 88, 0.14)"
        : "rgba(255, 255, 255, 0.05)";
      ctx.fill();
      ctx.strokeStyle = isApprove
        ? "rgba(48, 209, 88, 0.30)"
        : "rgba(255, 255, 255, 0.10)";
      ctx.stroke();

      ctx.font = `500 11.5px ${FONT_SANS}`;
      ctx.fillStyle = isApprove ? "#5de07e" : "#d1d5db";
      const label = btn.textContent || "";
      const tw = ctx.measureText(label).width;
      ctx.fillText(
        label,
        bx + (bRect.width - tw) / 2,
        by + bRect.height / 2 + 4
      );
    });
  });

  panelEl.querySelectorAll(".hud-section-label").forEach((label) => {
    const lRect = label.getBoundingClientRect();
    if (lRect.bottom < vRect.top || lRect.top > vRect.bottom) return;
    ctx.font = `500 10.5px ${FONT_SANS}`;
    ctx.fillStyle = "#5b606b";
    ctx.fillText(
      label.textContent || "",
      lRect.left - panelRect.left + 12,
      lRect.top - panelRect.top + lRect.height / 2 + 4
    );
  });

  panelEl.querySelectorAll(".hud-foot-btn").forEach((btn) => {
    const bRect = btn.getBoundingClientRect();
    if (bRect.bottom < vRect.top || bRect.top > vRect.bottom) return;
    ctx.font = `500 10.8px ${FONT_SANS}`;
    ctx.fillStyle = "#8b909a";
    ctx.fillText(
      btn.textContent || "",
      bRect.left - panelRect.left + 6,
      bRect.top - panelRect.top + bRect.height / 2 + 4
    );
  });

  ctx.restore();
  return { canvas, width, height, anchorLeft, anchorRight };
}
