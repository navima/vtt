import type { ActiveLight, Viewer, VisibilityPolygon, Vision } from '@vtt/shared';
import { BufferImageSource, Container, RenderTarget, RenderTexture, State, type WebGLRenderer } from 'pixi.js';
import type { ExploredMap } from './explorationClient';
import {
  compositeShader, lightShader, plainViewerShader, positionMesh, quad, senseUniform, setPositions, viewerShader, type PositionMesh,
} from './shaders';
import type { Viewport } from './tiles';

/** Masks are drawn at half the screen resolution; linear filtering softens the edges. */
const MASK_SCALE = 0.5;

/** Textures the map and masks are drawn into, at one resolution. */
class Targets {
  readonly scene = RenderTexture.create({ width: 1, height: 1, scaleMode: 'linear' });
  readonly light = RenderTexture.create({ width: 1, height: 1 });
  readonly vision = RenderTexture.create({ width: 1, height: 1, scaleMode: 'linear' });
  readonly visionTarget = new RenderTarget({ colorTextures: [this.vision.source], depth: true });
  /** Texture pixels per screen pixel. */
  scale = 1;

  resize(width: number, height: number, scale: number) {
    this.scale = scale;
    this.scene.resize(Math.ceil(width * scale), Math.ceil(height * scale));
    const w = Math.ceil(width * scale * MASK_SCALE), h = Math.ceil(height * scale * MASK_SCALE);
    this.light.resize(w, h);
    this.vision.resize(w, h);
    this.visionTarget.resize(w, h, 1);
  }
}

interface Fan {
  mesh: PositionMesh;
  polygon: VisibilityPolygon | null;
}

function onScreen(v: Viewport, { x, y }: VisibilityPolygon, reach: number): boolean {
  return x + reach > v.x && y + reach > v.y && x - reach < v.x + v.width && y - reach < v.y + v.height;
}

function triangles(p: VisibilityPolygon): Float32Array {
  const out = new Float32Array(p.count * 6);
  for (let i = 0, o = 0; i < p.count; i++) {
    const j = i + 1 === p.count ? 0 : i + 1;
    out[o++] = p.x; out[o++] = p.y;
    out[o++] = p.points[i * 2]!; out[o++] = p.points[i * 2 + 1]!;
    out[o++] = p.points[j * 2]!; out[o++] = p.points[j * 2 + 1]!;
  }
  return out;
}

/** Combines light, sight and exploration with the rendered map. */
export class FogRenderer {
  // Both sets always exist, because resizing textures whenever the camera starts or stops would stutter.
  private readonly full = new Targets();
  private readonly reduced = new Targets();
  private targets = this.full;
  private readonly lightRoot = new Container();
  private readonly visionRoot = new Container();
  private readonly lightWorld = this.lightRoot.addChild(new Container());
  private readonly visionWorld = this.visionRoot.addChild(new Container());
  private readonly lights: Fan[] = [];
  private readonly viewers: Fan[] = [];
  /** Viewers whose result at any pixel is the same, so each pixel needs only one of them. */
  private readonly plainViewers: Fan[] = [];
  private others: readonly Viewer[] = [];
  private explored = new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1 });
  private exploredMap: ExploredMap | null = null;
  private current: Vision | null = null;
  readonly composite: PositionMesh;

  constructor(private readonly renderer: WebGLRenderer) {
    this.composite = positionMesh(compositeShader(this.full.scene.source, this.full.vision.source, this.explored));
  }

  get scene() {
    return this.targets.scene;
  }

  /** Texture pixels per screen pixel in the current targets. */
  get scale() {
    return this.targets.scale;
  }

  /** Switches between full and reduced resolution. The map and masks must be drawn again afterwards. */
  useReduced(reduced: boolean) {
    const next = reduced ? this.reduced : this.full;
    if (next === this.targets) return;
    this.targets = next;
    const composite = this.composite.shader!.resources;
    composite.uScene = next.scene.source;
    composite.uVision = next.vision.source;
    for (const { mesh } of [...this.viewers, ...this.plainViewers]) mesh.shader!.resources.uLight = next.light.source;
  }

  resize(width: number, height: number, reducedScale: number) {
    this.full.resize(width, height, 1);
    this.reduced.resize(width, height, reducedScale);
    setPositions(this.composite, quad(width, height));
    this.composite.shader!.resources.view.uniforms.uScreen.set([width, height]);
  }

  setVision(v: Vision) {
    this.current = v;
    this.sync(this.lights, this.lightWorld, v.lights, lightShader, (shader, l) => {
      const u = shader.resources.light.uniforms;
      u.uOrigin.set([l.polygon.x, l.polygon.y]);
      u.uRadii.set([l.bright, l.low]);
    });
    // Without darkvision, viewers with unlimited sight and the same base sense see any pixel
    // alike. Darkvision is then added separately, only as far as it reaches.
    const simple = v.viewers.filter((w) => w.polygon.radius === Infinity);
    const plain = simple.filter((w) => v.ambient === 2 || w.base.every((l, i) => l === simple[0]!.base[i]));
    this.others = v.viewers.filter((w) => !plain.includes(w) || (v.ambient < 2 && w.darkRadius > 0));
    const reach = (w: Viewer) => (plain.includes(w) ? w.darkRadius : w.polygon.radius);
    this.sync(this.plainViewers, this.visionWorld, plain, () => plainViewerShader(this.targets.light.source), (shader, w) => {
      shader.resources.viewer.uniforms.uBase.set(senseUniform(w.base));
    }, true);
    this.sync(this.viewers, this.visionWorld, this.others, () => viewerShader(this.targets.light.source), (shader, w) => {
      const u = shader.resources.viewer.uniforms;
      u.uOrigin.set([w.polygon.x, w.polygon.y]);
      u.uRadii.set([Math.min(reach(w), 1e6), Math.min(w.darkRadius, 1e6)]);
      u.uBase.set(senseUniform(w.base));
      u.uDark.set(senseUniform(w.dark));
    });
  }

  setExplored(map: ExploredMap) {
    const old = this.exploredMap;
    if (old === map) return;
    this.exploredMap = map;
    if (old?.width === map.width && old.height === map.height) {
      this.explored.resource = map.data;
      this.explored.update();
      return;
    }
    const texture = this.explored;
    this.explored = new BufferImageSource({
      resource: map.data, width: map.width, height: map.height, format: 'r8unorm', alphaMode: 'no-premultiply-alpha', scaleMode: 'linear',
    });
    this.composite.shader!.resources.uExplored = this.explored;
    texture.destroy();
  }

  renderMasks(view: Viewport) {
    const v = this.current!;
    // A light matters only if it reaches the screen and can exceed the ambient level.
    this.cull(this.lights, v.lights, (l: ActiveLight) => {
      const reach = v.ambient === 2 ? 0 : v.ambient === 1 ? l.bright : l.low;
      return reach > 0 && onScreen(view, l.polygon, reach);
    });
    this.cull(this.viewers, this.others, (w) => onScreen(view, w.polygon, w.polygon.radius));
    for (const world of [this.lightWorld, this.visionWorld]) {
      const scale = view.scale * this.targets.scale * MASK_SCALE;
      world.scale.set(scale);
      world.position.set(-view.x * scale, -view.y * scale);
    }
    this.renderer.render({ container: this.lightRoot, target: this.targets.light, clear: true, clearColor: [v.ambient / 2, 0, 0, 1] });
    this.renderer.render({ container: this.visionRoot, target: this.targets.visionTarget, clear: true, clearColor: [0, 0, 0, 1] });
  }

  setView(view: Viewport, cols: number, rows: number, strength: number) {
    const u = this.composite.shader!.resources.view.uniforms;
    u.uCamera.set([view.x, view.y, view.scale]);
    u.uMap.set([cols, rows]);
    u.uFog = strength;
  }

  private cull<T>(fans: Fan[], items: readonly T[], needed: (item: T) => boolean) {
    fans.forEach((fan, i) => (fan.mesh.visible = i < items.length && needed(items[i]!)));
  }

  private sync<T extends { polygon: VisibilityPolygon }>(
    fans: Fan[], parent: Container, items: readonly T[], create: () => PositionMesh['shader'], update: (shader: any, item: T) => void,
    drawOnce = false,
  ) {
    while (fans.length < items.length) {
      const mesh = positionMesh(create()!);
      if (drawOnce) {
        // All lie at the same depth, so a pixel that is already covered fails the test.
        mesh.state = State.for2d();
        mesh.state.depthTest = true;
        mesh.state.depthMask = true;
      }
      mesh.blendMode = 'max';
      parent.addChild(mesh);
      fans.push({ mesh, polygon: null });
    }
    fans.forEach((fan, i) => {
      const item = items[i];
      if (!item) return;
      if (fan.polygon !== item.polygon) {
        setPositions(fan.mesh, triangles(item.polygon));
        fan.polygon = item.polygon;
      }
      update(fan.mesh.shader, item);
    });
  }
}
