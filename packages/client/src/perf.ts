export interface Summary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export function summarize(values: readonly number[]): Summary {
  const s = values.toSorted((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? NaN;
  return { count: s.length, p50: at(0.5), p95: at(0.95), max: s.at(-1) ?? NaN };
}

/** Named rolling samples in milliseconds. */
export class Perf {
  private samples = new Map<string, number[]>();

  constructor(public limit = 300) {}

  record(name: string, ms: number) {
    let list = this.samples.get(name);
    if (!list) this.samples.set(name, (list = []));
    list.push(ms);
    if (list.length > this.limit) list.shift();
  }

  measure<T>(name: string, run: () => T): T {
    const start = performance.now();
    const result = run();
    this.record(name, performance.now() - start);
    return result;
  }

  values(name: string): readonly number[] {
    return this.samples.get(name) ?? [];
  }

  clear() {
    this.samples.clear();
  }

  report(): Record<string, Summary> {
    return Object.fromEntries([...this.samples].map(([k, v]) => [k, summarize(v)]));
  }
}

/** GPU time through timer queries. Results arrive some frames later. */
export class GpuTimer {
  private readonly ext: any;
  private pending: { query: WebGLQuery; name: string; done?: (ms: number) => void }[] = [];
  private running = false;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly perf: Perf) {
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }

  get available() {
    return !!this.ext;
  }

  time(name: string, enabled: boolean, run: () => void, done?: (ms: number) => void) {
    if (!enabled || !this.ext || this.running || this.pending.length > 8) return run();
    const { gl, ext } = this;
    const query = gl.createQuery()!;
    this.running = true;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    run();
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    this.running = false;
    this.pending.push({ query, name, done });
  }

  poll() {
    const { gl, ext } = this;
    if (!ext || !this.pending.length) return;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
    while (this.pending.length) {
      const { query, name, done } = this.pending[0]!;
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      if (!disjoint) {
        const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
        this.perf.record(name, ms);
        done?.(ms);
      }
      gl.deleteQuery(query);
      this.pending.shift();
    }
  }
}
