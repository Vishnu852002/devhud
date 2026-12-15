import { useEffect, useRef } from "react";
import { HudTextureCapture } from "./hudSnapshot";

export interface GenieMeshCanvasProps {
  /** Snapshot texture + geometry anchor captured from the live HUD panel. */
  capture: HudTextureCapture | null;
  /** Target state: 0 = fully expanded, 1 = collapsed into the top notch. */
  targetProgress: 0 | 1;
  /** Duration in milliseconds for a full 0 <-> 1 travel. */
  durationMs: number;
  /** Live telemetry callback (progress, frameMs, phaseLabel) for diagnostics. */
  onTelemetry?: (progress: number, fps: number) => void;
  /** Called once progress reaches targetProgress. */
  onComplete: (reached: 0 | 1) => void;
  className?: string;
}

const GRID_COLS = 24;
const GRID_ROWS = 48;

const VERT_SHADER = `
precision mediump float;
attribute vec2 a_uv;
uniform float u_progress;
uniform float u_anchorLeft;
uniform float u_anchorRight;

varying vec2 v_uv;
varying float v_screenY;
varying float v_squeeze;

// Cubic smooth S-curve with zero horizontal slope at y=0 and y=1
float sCurve(float t) {
  float c = clamp(t, 0.0, 1.0);
  return c * c * (3.0 - 2.0 * c);
}

void main() {
  v_uv = a_uv;
  float u = a_uv.x;
  float v = a_uv.y; // 0.0 = top (notch seam), 1.0 = bottom

  // Phase 1: Funnel neck cinches inward along S-curve rails
  float bend = smoothstep(0.0, 0.44, u_progress);

  // Phase 2: Vertical suction drains top rows into the notch while stretching lower rows
  float drain = smoothstep(0.10, 1.0, u_progress);
  float drainEase = drain * drain * (2.2 - 1.2 * drain);

  float yTop = mix(0.0, -0.58, smoothstep(0.06, 0.96, u_progress));
  float yBottom = mix(1.0, 0.0, drainEase);

  // Non-linear vertical row distribution creates genuine elastic stretch toward the mouth
  float stretchExp = mix(1.0, 1.55, sin(clamp(u_progress, 0.0, 1.0) * 3.14159265));
  float y = mix(yTop, yBottom, pow(v, stretchExp));
  v_screenY = y;

  // Evaluate cubic S-curve funnel containment rails in screen-space Y
  float flareHeight = mix(0.86, 0.56, drain);
  float railT = sCurve(clamp(y, 0.0, 1.0) / flareHeight);

  float leftRail = mix(0.0, mix(u_anchorLeft, 0.0, railT), bend);
  float rightRail = mix(1.0, mix(u_anchorRight, 1.0, railT), bend);

  float x = mix(leftRail, rightRail, u);
  v_squeeze = 1.0 - (rightRail - leftRail);

  // Map [0, 1] top-down screen space to WebGL clip space [-1, 1] bottom-up
  float clipX = x * 2.0 - 1.0;
  float clipY = 1.0 - y * 2.0;

  gl_Position = vec4(clipX, clipY, 0.0, 1.0);
}
`;

const FRAG_SHADER = `
precision mediump float;
uniform sampler2D u_tex;
uniform float u_progress;

varying vec2 v_uv;
varying float v_screenY;
varying float v_squeeze;

void main() {
  // Clip geometry seamlessly as it pours past the notch bezel at y = 0
  if (v_screenY < 0.0) {
    discard;
  }

  vec4 color = texture2D(u_tex, v_uv);

  // Subtle compression shading inside the narrow funnel throat
  float shade = 1.0 - v_squeeze * 0.14;
  float fadeTail = 1.0 - smoothstep(0.88, 1.0, u_progress);

  // Subtle specular highlight along the curved funnel edges during deformation
  float edgeDist = min(v_uv.x, 1.0 - v_uv.x);
  float rim = smoothstep(0.04, 0.0, edgeDist) * v_squeeze * 0.22;

  vec3 rgb = color.rgb * shade + vec3(rim) * color.a;
  gl_FragColor = vec4(rgb, color.a * fadeTail);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function buildGridVertices(): Float32Array {
  const verts: number[] = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    const v0 = r / GRID_ROWS;
    const v1 = (r + 1) / GRID_ROWS;
    for (let c = 0; c < GRID_COLS; c++) {
      const u0 = c / GRID_COLS;
      const u1 = (c + 1) / GRID_COLS;
      // Two triangles per grid cell
      verts.push(u0, v0, u1, v0, u0, v1);
      verts.push(u1, v0, u1, v1, u0, v1);
    }
  }
  return new Float32Array(verts);
}

export function GenieMeshCanvas({
  capture,
  targetProgress,
  durationMs,
  onTelemetry,
  onComplete,
  className,
}: GenieMeshCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const progressRef = useRef<number>(targetProgress === 0 ? 1 : 0);
  const targetRef = useRef<0 | 1>(targetProgress);
  const durationRef = useRef<number>(durationMs);
  const onCompleteRef = useRef(onComplete);
  const onTelemetryRef = useRef(onTelemetry);
  const glStateRef = useRef<{
    gl: WebGLRenderingContext;
    program: WebGLProgram;
    tex: WebGLTexture;
    vbo: WebGLBuffer;
    vertexCount: number;
    uProgress: WebGLUniformLocation | null;
    uAnchorLeft: WebGLUniformLocation | null;
    uAnchorRight: WebGLUniformLocation | null;
  } | null>(null);
  const rafRef = useRef<number | null>(null);

  targetRef.current = targetProgress;
  durationRef.current = Math.max(80, durationMs);
  onCompleteRef.current = onComplete;
  onTelemetryRef.current = onTelemetry;

  // Initialize WebGL context, shader program, and 24x48 grid mesh once per mount
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: false,
      antialias: true,
      powerPreference: "high-performance",
    });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SHADER);
    if (!vs || !fs) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    const grid = buildGridVertices();
    const vbo = gl.createBuffer();
    if (!vbo) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, grid, gl.STATIC_DRAW);

    const aUv = gl.getAttribLocation(program, "a_uv");
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    if (!tex) return;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    glStateRef.current = {
      gl,
      program,
      tex,
      vbo,
      vertexCount: grid.length / 2,
      uProgress: gl.getUniformLocation(program, "u_progress"),
      uAnchorLeft: gl.getUniformLocation(program, "u_anchorLeft"),
      uAnchorRight: gl.getUniformLocation(program, "u_anchorRight"),
    };

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      gl.deleteTexture(tex);
      gl.deleteBuffer(vbo);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      glStateRef.current = null;
    };
  }, []);

  // Upload latest snapshot texture whenever capture updates
  useEffect(() => {
    const state = glStateRef.current;
    const canvas = canvasRef.current;
    if (!state || !canvas || !capture) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(capture.width * dpr));
    canvas.height = Math.max(1, Math.round(capture.height * dpr));
    canvas.style.width = `${capture.width}px`;
    canvas.style.height = `${capture.height}px`;

    const { gl } = state;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, state.tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      capture.canvas
    );
    gl.uniform1f(state.uAnchorLeft, capture.anchorLeft);
    gl.uniform1f(state.uAnchorRight, capture.anchorRight);
  }, [capture]);

  // Drive continuous progress toward targetProgress, supporting mid-flight reversal
  useEffect(() => {
    const state = glStateRef.current;
    if (!state || !capture) {
      if (!state && capture) {
        onCompleteRef.current(targetProgress);
      }
      return;
    }

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    let lastTime = performance.now();
    let frameCount = 0;
    let fpsAccum = 0;

    const tick = (now: number) => {
      const dt = Math.min(48, Math.max(1, now - lastTime));
      lastTime = now;

      frameCount++;
      fpsAccum += dt;
      if (fpsAccum >= 120) {
        const fps = Math.round((frameCount * 1000) / fpsAccum);
        onTelemetryRef.current?.(progressRef.current, fps);
        frameCount = 0;
        fpsAccum = 0;
      }

      const target = targetRef.current;
      const step = dt / durationRef.current;
      const curr = progressRef.current;
      const next =
        target > curr ? Math.min(target, curr + step) : Math.max(target, curr - step);
      progressRef.current = next;

      const { gl } = state;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(state.uProgress, next);
      gl.drawArrays(gl.TRIANGLES, 0, state.vertexCount);

      if (Math.abs(next - target) < 0.001) {
        progressRef.current = target;
        onTelemetryRef.current?.(target, 60);
        rafRef.current = null;
        onCompleteRef.current(target);
        return;
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    // Draw initial frame synchronously so DOM -> WebGL handoff has zero 1-frame blink
    const { gl } = state;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(state.uProgress, progressRef.current);
    gl.drawArrays(gl.TRIANGLES, 0, state.vertexCount);

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [capture, targetProgress, durationMs]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      aria-hidden="true"
    />
  );
}
