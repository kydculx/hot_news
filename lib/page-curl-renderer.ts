/*
 * 웹 페이지 컬 전환 셰이더.
 * Classic WebVFX page curl transition shader.
 *
 * Copyright (c) 2010 Hewlett-Packard Development Company, L.P. All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are
 * met:
 *
 *     * Redistributions of source code must retain the above copyright
 *       notice, this list of conditions and the following disclaimer.
 *     * Redistributions in binary form must reproduce the above
 *       copyright notice, this list of conditions and the following
 *       disclaimer in the documentation and/or other materials provided
 *       with the distribution.
 *     * Neither the name of Hewlett-Packard nor the names of its
 *       contributors may be used to endorse or promote products derived
 *       from this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 * A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
 * OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
 * SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
 * LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
 * DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
 * THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
 * (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 *
 * WebGL / GLSL ES 1.00 및 타일 스냅샷 텍스처용으로 포팅.
 */
export interface PageCurlRendererOptions {
  width: number;
  height: number;
  dpr: number;
}

const VERTEX_SHADER = `
attribute vec2 aPos;
attribute vec2 aUv;

varying vec2 vUv;

void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D uFromTex;
uniform sampler2D uToTex;
uniform float uProgress;

varying vec2 vUv;

const float MIN_AMOUNT = -0.26;
const float MAX_AMOUNT = 1.15;
const float PI = 3.141592653589793;
const float SCALE = 512.0;
const float SHARPNESS = 3.0;

vec4 getFromColor(vec2 p) {
  return texture2D(uFromTex, clamp(p, 0.0, 1.0));
}

vec4 getToColor(vec2 p) {
  return texture2D(uToTex, clamp(p, 0.0, 1.0));
}

vec3 hitPoint(float hitAngle, vec3 point, mat3 rrotation) {
  float hit = hitAngle / (2.0 * PI);
  point.y = hit;
  return rrotation * point;
}

vec4 antiAlias(vec4 c1, vec4 c2, float distanc) {
  distanc *= SCALE;
  if (distanc < 0.0) return c2;
  if (distanc > 2.0) return c1;
  float dd = pow(1.0 - distanc / 2.0, SHARPNESS);
  return ((c2 - c1) * dd) + c1;
}

float distanceToEdge(vec3 point) {
  float dx = abs(point.x > 0.5 ? 1.0 - point.x : point.x);
  float dy = abs(point.y > 0.5 ? 1.0 - point.y : point.y);
  if (point.x < 0.0) dx = -point.x;
  if (point.x > 1.0) dx = point.x - 1.0;
  if (point.y < 0.0) dy = -point.y;
  if (point.y > 1.0) dy = point.y - 1.0;
  if ((point.x < 0.0 || point.x > 1.0) && (point.y < 0.0 || point.y > 1.0)) {
    return sqrt(dx * dx + dy * dy);
  }
  return min(dx, dy);
}

vec4 seeThrough(
  float yc,
  vec2 p,
  mat3 rotation,
  mat3 rrotation,
  float cylinderAngle,
  float cylinderRadius
) {
  float hitAngle = PI - (acos(yc / cylinderRadius) - cylinderAngle);
  vec3 point = hitPoint(
    hitAngle,
    rotation * vec3(p, 1.0),
    rrotation
  );
  if (
    yc <= 0.0 &&
    (point.x < 0.0 || point.y < 0.0 || point.x > 1.0 || point.y > 1.0)
  ) {
    return getToColor(p);
  }
  if (yc > 0.0) return getFromColor(p);
  vec4 color = getFromColor(point.xy);
  return antiAlias(color, vec4(0.0), distanceToEdge(point));
}

vec4 seeThroughWithShadow(
  float yc,
  vec2 p,
  vec3 point,
  mat3 rotation,
  mat3 rrotation,
  float cylinderAngle,
  float cylinderRadius,
  float amount
) {
  float shadow = (1.0 - distanceToEdge(point) * 30.0) / 3.0;
  if (shadow < 0.0) shadow = 0.0;
  else shadow *= amount;
  vec4 sc = seeThrough(yc, p, rotation, rrotation, cylinderAngle, cylinderRadius);
  sc.rgb -= shadow;
  return sc;
}

vec4 backside(float yc, vec3 point) {
  vec4 color = getFromColor(point.xy);
  float gray = (color.r + color.g + color.b) / 15.0;
  gray += 0.8 * (pow(1.0 - abs(yc / (1.0 / PI / 2.0)), 0.2) * 0.5 + 0.5);
  color.rgb = vec3(gray);
  return color;
}

vec4 behindSurface(
  vec2 p,
  float yc,
  vec3 point,
  mat3 rrotation,
  float cylinderAngle,
  float cylinderRadius,
  float amount
) {
  float shado = (1.0 - ((-cylinderRadius - yc) / amount * 7.0)) / 6.0;
  shado *= 1.0 - abs(point.x - 0.5);
  yc = (-cylinderRadius - cylinderRadius - yc);
  float hitAngle = (acos(yc / cylinderRadius) + cylinderAngle) - PI;
  point = hitPoint(hitAngle, point, rrotation);
  if (
    yc < 0.0 &&
    point.x >= 0.0 &&
    point.y >= 0.0 &&
    point.x <= 1.0 &&
    point.y <= 1.0 &&
    (hitAngle < PI || amount > 0.5)
  ) {
    shado =
      1.0 -
      sqrt(
        (point.x - 0.5) * (point.x - 0.5) +
        (point.y - 0.5) * (point.y - 0.5)
      ) / 0.71;
    shado *= pow(-yc / cylinderRadius, 3.0) * 0.5;
  } else {
    shado = 0.0;
  }
  vec3 base = getToColor(p).rgb;
  return vec4(base - vec3(shado), 1.0);
}

void main() {
  if (uProgress <= 0.0001) {
    gl_FragColor = vec4(getFromColor(vUv).rgb, 1.0);
    return;
  }
  if (uProgress >= 0.9999) {
    gl_FragColor = vec4(getToColor(vUv).rgb, 1.0);
    return;
  }

  vec2 p = vUv;
  float amount = uProgress * (MAX_AMOUNT - MIN_AMOUNT) + MIN_AMOUNT;
  float cylinderCenter = amount;
  float cylinderAngle = 2.0 * PI * amount;
  float cylinderRadius = 1.0 / PI / 2.0;

  float angle = 100.0 * PI / 180.0;
  float c = cos(-angle);
  float s = sin(-angle);
  mat3 rotation = mat3(
    c, s, 0.0,
    -s, c, 0.0,
    -0.801, 0.8900, 1.0
  );
  c = cos(angle);
  s = sin(angle);
  mat3 rrotation = mat3(
    c, s, 0.0,
    -s, c, 0.0,
    0.98500, 0.985, 1.0
  );

  vec3 point = rotation * vec3(p, 1.0);
  float yc = point.y - cylinderCenter;
  vec4 color;

  if (yc < -cylinderRadius) {
    color = behindSurface(
      p, yc, point, rrotation, cylinderAngle, cylinderRadius, amount
    );
  } else if (yc > cylinderRadius) {
    color = getFromColor(p);
  } else {
    float hitAngle = (acos(yc / cylinderRadius) + cylinderAngle) - PI;
    float hitAngleMod = mod(hitAngle, 2.0 * PI);
    if (
      (hitAngleMod > PI && amount < 0.5) ||
      (hitAngleMod > PI / 2.0 && amount < 0.0)
    ) {
      color = seeThrough(
        yc, p, rotation, rrotation, cylinderAngle, cylinderRadius
      );
    } else {
      point = hitPoint(hitAngle, point, rrotation);
      if (
        point.x < 0.0 || point.y < 0.0 ||
        point.x > 1.0 || point.y > 1.0
      ) {
        color = seeThroughWithShadow(
          yc, p, point, rotation, rrotation,
          cylinderAngle, cylinderRadius, amount
        );
      } else {
        color = backside(yc, point);
        vec4 otherColor = yc < 0.0
          ? vec4(
              0.0,
              0.0,
              0.0,
              (1.0 -
                sqrt(
                  (point.x - 0.5) * (point.x - 0.5) +
                  (point.y - 0.5) * (point.y - 0.5)
                ) / 0.71
              ) * pow(-yc / cylinderRadius, 3.0) * 0.5
            )
          : getFromColor(p);
        color = antiAlias(color, otherColor, cylinderRadius - abs(yc));
        vec4 cl = seeThroughWithShadow(
          yc, p, point, rotation, rrotation,
          cylinderAngle, cylinderRadius, amount
        );
        float dist = distanceToEdge(point);
        color = antiAlias(color, cl, dist);
      }
    }
  }

  gl_FragColor = vec4(color.rgb, 1.0);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("WebGL shader creation failed");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "shader compile failed";
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function createProgram(gl: WebGLRenderingContext): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    throw new Error("WebGL program creation failed");
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) || "program link failed";
    gl.deleteProgram(program);
    throw new Error(log);
  }
  return program;
}

function requiredUniform(
  gl: WebGLRenderingContext,
  program: WebGLProgram,
  name: string
): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name);
  if (!location) throw new Error(`Missing WebGL uniform: ${name}`);
  return location;
}

function createTexture(gl: WebGLRenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error("WebGL texture creation failed");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

export class PageCurlRenderer {
  private readonly gl: WebGLRenderingContext;
  private readonly program: WebGLProgram;
  private readonly quadBuffer: WebGLBuffer;
  private readonly fromTexture: WebGLTexture;
  private readonly toTexture: WebGLTexture;
  private readonly posAttr: number;
  private readonly uvAttr: number;
  private readonly fromUniform: WebGLUniformLocation;
  private readonly toUniform: WebGLUniformLocation;
  private readonly progressUniform: WebGLUniformLocation;
  private texturesReady = false;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, options: PageCurlRendererOptions) {
    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error("WebGL is not available");
    this.gl = gl;

    canvas.width = Math.max(1, Math.round(options.width * options.dpr));
    canvas.height = Math.max(1, Math.round(options.height * options.dpr));

    this.program = createProgram(gl);
    const posAttr = gl.getAttribLocation(this.program, "aPos");
    const uvAttr = gl.getAttribLocation(this.program, "aUv");
    if (posAttr < 0 || uvAttr < 0) {
      throw new Error("Missing WebGL attributes");
    }
    this.posAttr = posAttr;
    this.uvAttr = uvAttr;
    this.fromUniform = requiredUniform(gl, this.program, "uFromTex");
    this.toUniform = requiredUniform(gl, this.program, "uToTex");
    this.progressUniform = requiredUniform(gl, this.program, "uProgress");

    const buffer = gl.createBuffer();
    if (!buffer) throw new Error("WebGL buffer creation failed");
    this.quadBuffer = buffer;
    const quad = new Float32Array([
      // x, y, u, v — 화면 위쪽 v=0이 텍스처 첫 행(위쪽)과 맞는다.
      -1, -1, 0, 1,
      1, -1, 1, 1,
      -1, 1, 0, 0,
      1, 1, 1, 0,
    ]);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    this.fromTexture = createTexture(gl);
    this.toTexture = createTexture(gl);
  }

  setTextures(from: TexImageSource, to: TexImageSource): void {
    if (this.disposed) return;
    const gl = this.gl;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fromTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      from
    );

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.toTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, to);

    this.texturesReady = true;
  }

  render(progress: number): void {
    if (this.disposed || !this.texturesReady) return;
    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.program);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fromTexture);
    gl.uniform1i(this.fromUniform, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.toTexture);
    gl.uniform1i(this.toUniform, 1);
    gl.uniform1f(this.progressUniform, Math.max(0, Math.min(1, progress)));

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(this.posAttr);
    gl.vertexAttribPointer(this.posAttr, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(this.uvAttr);
    gl.vertexAttribPointer(this.uvAttr, 2, gl.FLOAT, false, 16, 8);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(this.posAttr);
    gl.disableVertexAttribArray(this.uvAttr);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    try {
      gl.deleteTexture(this.fromTexture);
      gl.deleteTexture(this.toTexture);
      gl.deleteBuffer(this.quadBuffer);
      gl.deleteProgram(this.program);
      const extension = gl.getExtension("WEBGL_lose_context");
      extension?.loseContext();
    } catch {
      // 컨텍스트가 이미 소실된 경우 무시한다.
    }
  }
}
