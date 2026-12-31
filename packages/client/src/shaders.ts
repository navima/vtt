import { GROUND_STEP, RULES, type SenseTable } from '@vtt/shared';
import { Buffer, BufferUsage, Geometry, GlProgram, Mesh, Shader, type TextureSource } from 'pixi.js';

const vertex = `#version 300 es
in vec2 aPosition;
out vec2 vPos;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  vPos = aPosition;
  gl_Position = vec4((uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
}`;

const program = (name: string, fragment: string) =>
  GlProgram.from({ name, vertex, fragment: `#version 300 es\nprecision highp float;\nin vec2 vPos;\nout vec4 finalColor;\n${fragment}` });

/** Writes 0.5 for low light and 1.0 for bright light. */
const lightProgram = program('light', `
uniform vec2 uOrigin;
uniform vec2 uRadii;
void main() {
  float d = distance(vPos, uOrigin);
  float level = 1.0 - 0.5 * smoothstep(uRadii.x - 0.2, uRadii.x + 0.2, d);
  level *= 1.0 - smoothstep(uRadii.y - 0.25, uRadii.y, d);
  finalColor = vec4(level, 0.0, 0.0, 1.0);
}`);

/** Red: perceived level. Green: the same without darkvision, which decides where colour is lost. */
const viewerProgram = program('viewer', `
uniform sampler2D uLight;
uniform vec2 uOrigin;
uniform vec2 uRadii;
uniform vec3 uBase;
uniform vec3 uDark;
float sense(vec3 t, float l) {
  return l < 0.5 ? mix(t.x, t.y, l * 2.0) : mix(t.y, t.z, l * 2.0 - 1.0);
}
void main() {
  float d = distance(vPos, uOrigin);
  if (d > uRadii.x) discard;
  float light = texelFetch(uLight, ivec2(gl_FragCoord.xy), 0).r;
  float natural = sense(uBase, light);
  float dark = sense(uDark, light) * (1.0 - smoothstep(uRadii.y - 0.25, uRadii.y, d));
  finalColor = vec4(max(natural, dark), natural, 0.0, 1.0);
}`);

/** For viewers with unlimited sight and no darkvision. Without discard, the GPU can reject hidden pixels early. */
const plainViewerProgram = program('plain-viewer', `
uniform sampler2D uLight;
uniform vec3 uBase;
void main() {
  float light = texelFetch(uLight, ivec2(gl_FragCoord.xy), 0).r;
  float level = light < 0.5 ? mix(uBase.x, uBase.y, light * 2.0) : mix(uBase.y, uBase.z, light * 2.0 - 1.0);
  finalColor = vec4(level, level, 0.0, 1.0);
}`);

const compositeProgram = program('composite', `
uniform sampler2D uScene;
uniform sampler2D uVision;
uniform sampler2D uExplored;
uniform vec2 uScreen;
uniform vec3 uCamera;
uniform vec2 uMap;
uniform float uFog;
void main() {
  vec2 uv = vPos / uScreen;
  vec3 scene = texture(uScene, uv).rgb;
  vec2 vision = texture(uVision, uv).rg;
  vec2 map = (vPos / uCamera.z + uCamera.xy) / uMap;
  float inside = step(0.0, min(min(map.x, map.y), min(1.0 - map.x, 1.0 - map.y)));
  float explored = texture(uExplored, map).r * inside;
  float lum = dot(scene, vec3(0.299, 0.587, 0.114));
  float brightness = vision.r < 0.5 ? vision.r * 1.1 : 0.55 + (vision.r - 0.5) * 0.9;
  vec3 seen = mix(vec3(lum), scene, smoothstep(0.05, 0.3, vision.g)) * brightness;
  vec3 remembered = lum * vec3(0.16, 0.22, 0.38) * explored;
  vec3 fogged = mix(remembered, seen, smoothstep(0.08, 0.4, vision.r) * inside);
  finalColor = vec4(mix(scene, fogged, uFog), 1.0);
}`);

const gridProgram = program('grid', `
uniform float uStrength;
void main() {
  vec2 g = abs(fract(vPos - 0.5) - 0.5) / fwidth(vPos);
  float line = 1.0 - min(min(g.x, g.y), 1.0);
  finalColor = vec4(0.0, 0.0, 0.0, line * uStrength);
}`);

/** Hatching that shows on any map: single for difficult terrain, crossed for greater difficult terrain. The texture has one texel per cell. */
const terrainProgram = program('terrain', `
uniform sampler2D uTerrain;
int levelAt(ivec2 c) {
  if (any(lessThan(c, ivec2(0))) || any(greaterThanEqual(c, textureSize(uTerrain, 0)))) return 0;
  return int(texelFetch(uTerrain, c, 0).r * 255.0 + 0.5);
}
float hatch(float v) {
  float px = fwidth(v);
  float line = 1.0 - smoothstep(0.09 - px * 0.5, 0.09 + px * 0.5, abs(fract(v) - 0.5));
  // Seen from far away, lines would only flicker.
  return mix(line, 0.18, smoothstep(0.25, 0.6, px));
}
void main() {
  // Before any branch, because derivatives are undefined inside.
  float down = hatch((vPos.x + vPos.y) * 2.0), up = hatch((vPos.x - vPos.y) * 2.0);
  vec2 px = fwidth(vPos);
  ivec2 cell = ivec2(floor(vPos));
  int level = levelAt(cell);
  if (level == 0) discard;
  vec2 f = fract(vPos), edge = max(px * 1.5, 0.05);
  bool border = (f.x < edge.x && levelAt(cell - ivec2(1, 0)) != level) || (f.x > 1.0 - edge.x && levelAt(cell + ivec2(1, 0)) != level)
    || (f.y < edge.y && levelAt(cell - ivec2(0, 1)) != level) || (f.y > 1.0 - edge.y && levelAt(cell + ivec2(0, 1)) != level);
  float line = border ? 1.0 : level == 2 ? max(down, up) : down;
  float alpha = mix(0.16, 0.6, line);
  finalColor = vec4((level == 2 ? vec3(0.95, 0.35, 0.2) : vec3(0.95, 0.72, 0.25)) * alpha, alpha);
}`);

/** One texel per cell holds its height, see groundByte(). Higher ground gets a bright rim and throws a shadow on what lies below. */
const groundProgram = program('ground', `
uniform sampler2D uGround;
uniform vec2 uCells;
uniform float uTint;
float heightAt(ivec2 c) {
  // The map does not end in a cliff.
  c = clamp(c, ivec2(0), ivec2(uCells) - 1);
  return floor(texelFetch(uGround, c, 0).r * 255.0 + 0.5) - 128.0;
}
void main() {
  vec2 px = fwidth(vPos);
  ivec2 cell = ivec2(floor(vPos));
  vec2 f = fract(vPos), rim = max(px * 1.5, 0.05);
  float here = heightAt(cell), shadow = 0.0, edge = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 to = i == 0 ? ivec2(-1, 0) : i == 1 ? ivec2(1, 0) : i == 2 ? ivec2(0, -1) : ivec2(0, 1);
    float d = i == 0 ? f.x : i == 1 ? 1.0 - f.x : i == 2 ? f.y : 1.0 - f.y;
    float step = heightAt(cell + to) - here;
    // Taller cliffs throw longer shadows.
    if (step > 0.0) shadow = max(shadow, 1.0 - smoothstep(0.0, min(0.2 + step * 0.05, 0.6), d));
    if (step < 0.0 && d < (i < 2 ? rim.x : rim.y)) edge = 1.0;
  }
  float tint = here == 0.0 ? 0.0 : uTint * (0.2 + 0.4 * min(abs(here) / 12.0, 1.0));
  vec4 colour = vec4((here > 0.0 ? vec3(1.0, 0.62, 0.2) : vec3(0.2, 0.5, 1.0)) * tint, tint);
  colour = mix(colour, vec4(0.0, 0.0, 0.0, 1.0), shadow * 0.6);
  finalColor = mix(colour, vec4(1.0, 0.95, 0.8, 1.0), edge * 0.7);
}`);

const vec2 = () => ({ value: new Float32Array(2), type: 'vec2<f32>' as const });
const vec3 = () => ({ value: new Float32Array(3), type: 'vec3<f32>' as const });
const f32 = (value: number) => ({ value, type: 'f32' as const });

export type PositionMesh = Mesh<Geometry, Shader>;

export function positionMesh(shader: Shader, positions = new Float32Array(6)): PositionMesh {
  const buffer = new Buffer({ data: positions, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, shrinkToFit: false });
  const geometry = new Geometry({ attributes: { aPosition: { buffer, format: 'float32x2', stride: 8, offset: 0 } }, topology: 'triangle-list' });
  return new Mesh({ geometry, shader });
}

export function setPositions(mesh: PositionMesh, positions: Float32Array) {
  mesh.geometry.getBuffer('aPosition').data = positions;
}

export const quad = (w: number, h: number) => new Float32Array([0, 0, w, 0, w, h, 0, 0, w, h, 0, h]);

export const lightShader = () => new Shader({ glProgram: lightProgram, resources: { light: { uOrigin: vec2(), uRadii: vec2() } } });

export const viewerShader = (light: TextureSource) =>
  new Shader({
    glProgram: viewerProgram,
    resources: { uLight: light, viewer: { uOrigin: vec2(), uRadii: vec2(), uBase: vec3(), uDark: vec3() } },
  });

export const plainViewerShader = (light: TextureSource) =>
  new Shader({ glProgram: plainViewerProgram, resources: { uLight: light, viewer: { uBase: vec3() } } });

export const compositeShader = (scene: TextureSource, vision: TextureSource, explored: TextureSource) =>
  new Shader({
    glProgram: compositeProgram,
    resources: {
      uScene: scene, uVision: vision, uExplored: explored,
      view: { uScreen: vec2(), uCamera: vec3(), uMap: vec2(), uFog: f32(1) },
    },
  });

export const gridShader = () => new Shader({ glProgram: gridProgram, resources: { grid: { uStrength: f32(0.35) } } });

export const terrainShader = (terrain: TextureSource) => new Shader({ glProgram: terrainProgram, resources: { uTerrain: terrain } });

export const groundShader = (ground: TextureSource) =>
  new Shader({ glProgram: groundProgram, resources: { uGround: ground, ground: { uCells: vec2(), uTint: f32(0) } } });

/** Height of the ground as stored in its texture. */
export const groundByte = (height: number) => 128 + Math.round(height / GROUND_STEP);

/** Levels 0, 1, 2 as mask values. */
export const senseUniform = (t: SenseTable = RULES.dnd5e.normal) => new Float32Array(t.map((l) => l / 2));
