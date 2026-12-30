import { WebGLRenderer } from 'pixi.js';
import type { Game } from './game';
import type { Perf } from './perf';
import { MapView } from './view';

/** Puts a map canvas into the element and keeps it at the element's size. */
export async function createView(host: HTMLElement, game: Game, perf: Perf) {
  const renderer = new WebGLRenderer();
  await renderer.init({ antialias: false, resolution: 1, backgroundColor: 0x0c0c0e, powerPreference: 'high-performance' });
  const { gl } = renderer;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  host.append(renderer.canvas);
  const view = new MapView(renderer, game, perf);
  const resize = () => view.resize(Math.max(1, Math.round(host.clientWidth * devicePixelRatio)), Math.max(1, Math.round(host.clientHeight * devicePixelRatio)));
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  return { view, gpu, dispose: () => observer.disconnect() };
}
