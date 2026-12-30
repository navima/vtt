import type { Exploration, VisibilityPolygon, Vision } from '@vtt/shared';
import { BufferImageSource, Container, RenderTexture, type WebGLRenderer } from 'pixi.js';
import {
  compositeShader, lightShader, positionMesh, quad, senseUniform, setPositions, viewerShader, type PositionMesh,
} from './shaders';
import type { Viewport } from './tiles';

/** Masks are drawn at half the screen resolution; linear filtering softens the edges. */
const MASK_SCALE = 0.5;

interface Fan {
  mesh: PositionMesh;
  polygon: VisibilityPolygon | null;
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
  readonly scene = RenderTexture.create({ width: 1, height: 1 });
  private readonly light = RenderTexture.create({ width: 1, height: 1 });
  private readonly vision = RenderTexture.create({ width: 1, height: 1, scaleMode: 'linear' });
  private readonly lightRoot = new Container();
  private readonly visionRoot = new Container();
  private readonly lightWorld = this.lightRoot.addChild(new Container());
  private readonly visionWorld = this.visionRoot.addChild(new Container());
  private readonly lights: Fan[] = [];
  private readonly viewers: Fan[] = [];
  private explored = new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1 });
  private exploration: Exploration | null = null;
  private exploredVersion = -1;
  private ambient = 0;
  readonly composite: PositionMesh;

  constructor(private readonly renderer: WebGLRenderer) {
    this.composite = positionMesh(compositeShader(this.scene.source, this.vision.source, this.explored));
  }

  resize(width: number, height: number) {
    this.scene.resize(width, height);
    this.light.resize(Math.ceil(width * MASK_SCALE), Math.ceil(height * MASK_SCALE));
    this.vision.resize(Math.ceil(width * MASK_SCALE), Math.ceil(height * MASK_SCALE));
    setPositions(this.composite, quad(width, height));
    this.composite.shader!.resources.view.uniforms.uScreen.set([width, height]);
  }

  setVision(v: Vision) {
    this.ambient = v.ambient / 2;
    this.sync(this.lights, this.lightWorld, v.lights, lightShader, (shader, l) => {
      const u = shader.resources.light.uniforms;
      u.uOrigin.set([l.polygon.x, l.polygon.y]);
      u.uRadii.set([l.bright, l.low]);
    });
    this.sync(this.viewers, this.visionWorld, v.viewers, () => viewerShader(this.light.source), (shader, w) => {
      const u = shader.resources.viewer.uniforms;
      u.uOrigin.set([w.polygon.x, w.polygon.y]);
      u.uRadii.set([Math.min(w.polygon.radius, 1e6), Math.min(w.darkRadius, 1e6)]);
      u.uBase.set(senseUniform(w.base));
      u.uDark.set(senseUniform(w.dark));
    });
  }

  setExploration(e: Exploration) {
    if (this.exploration !== e) {
      this.exploration = e;
      const old = this.explored;
      this.explored = new BufferImageSource({
        resource: e.data, width: e.width, height: e.height, format: 'r8unorm', alphaMode: 'no-premultiply-alpha', scaleMode: 'linear',
      });
      this.composite.shader!.resources.uExplored = this.explored;
      old.destroy();
      this.exploredVersion = e.version;
    } else if (this.exploredVersion !== e.version) {
      this.exploredVersion = e.version;
      this.explored.update();
    }
  }

  renderMasks(view: Viewport) {
    for (const world of [this.lightWorld, this.visionWorld]) {
      world.scale.set(view.scale * MASK_SCALE);
      world.position.set(-view.x * view.scale * MASK_SCALE, -view.y * view.scale * MASK_SCALE);
    }
    this.renderer.render({ container: this.lightRoot, target: this.light, clear: true, clearColor: [this.ambient, 0, 0, 1] });
    this.renderer.render({ container: this.visionRoot, target: this.vision, clear: true, clearColor: [0, 0, 0, 1] });
  }

  setView(view: Viewport, cols: number, rows: number, strength: number) {
    const u = this.composite.shader!.resources.view.uniforms;
    u.uCamera.set([view.x, view.y, view.scale]);
    u.uMap.set([cols, rows]);
    u.uFog = strength;
  }

  private sync<T extends { polygon: VisibilityPolygon }>(
    fans: Fan[], parent: Container, items: readonly T[], create: () => PositionMesh['shader'], update: (shader: any, item: T) => void,
  ) {
    while (fans.length < items.length) {
      const mesh = positionMesh(create()!);
      mesh.blendMode = 'max';
      parent.addChild(mesh);
      fans.push({ mesh, polygon: null });
    }
    fans.forEach((fan, i) => {
      const item = items[i];
      fan.mesh.visible = !!item;
      if (!item) return;
      if (fan.polygon !== item.polygon) {
        setPositions(fan.mesh, triangles(item.polygon));
        fan.polygon = item.polygon;
      }
      update(fan.mesh.shader, item);
    });
  }
}
