import type { Adjustment, CreatureInfo, CreatureLibrary, Membership, Token, UploadedImage } from '@vtt/shared';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new Error('The server cannot be reached');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error ?? `The server answered with error ${response.status}`);
  return body as T;
}

export const join = (secret: string) =>
  call<{ campaign: string }>('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret }) });
export const dmLoginEnabled = () => call<{ enabled: boolean }>('/api/dm-login').then((r) => r.enabled);
export const dmLogin = (password: string) =>
  call<{ campaigns: string[] }>('/api/dm-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
export const memberships = () => call<Membership[]>('/api/me');
export const listImages = (campaign: string) => call<UploadedImage[]>(`/api/campaigns/${campaign}/assets`);
export const upload = (campaign: string, kind: UploadedImage['kind'], file: File) =>
  call<UploadedImage>(`/api/campaigns/${campaign}/assets?kind=${kind}&name=${encodeURIComponent(baseName(file.name))}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  });

export function findCreatures(campaign: string, text: string, min: number | null, max: number | null, adjustment: Adjustment | null) {
  const query = new URLSearchParams({ text, ...(min != null && { min: String(min) }), ...(max != null && { max: String(max) }), ...(adjustment && { adjustment }) });
  return call<{ library: CreatureLibrary; creatures: CreatureInfo[]; found: number }>(`/api/campaigns/${campaign}/creatures?${query}`);
}
export const creature = (campaign: string, id: string, adjustment: Adjustment | null) => call<Omit<Token, 'id' | 'x' | 'y'>>(`/api/campaigns/${campaign}/creatures/${encodeURIComponent(id)}${adjustment ? `?adjustment=${adjustment}` : ''}`);
/** Null if the server has not downloaded it. */
export async function actionFont(campaign: string): Promise<ArrayBuffer | null> {
  const response = await fetch(`/api/campaigns/${campaign}/action-font`);
  return response.status === 200 ? response.arrayBuffer() : null;
}
/** Starts the download, and does not wait for its end. */
export const updateCreatures = (campaign: string) => call<CreatureLibrary>(`/api/campaigns/${campaign}/creatures`, { method: 'POST' });

export const exportUrl = (campaign: string) => `/api/campaigns/${campaign}/export`;
export const importCampaign = (file: File) =>
  call<{ campaign: string }>('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });

export const baseName = (file: string) => file.replace(/\.[^.]*$/, '').slice(0, 80) || 'Untitled';

/** Small version of an uploaded image. */
export const thumbnail = (image: UploadedImage) => (image.kind === 'map' ? `/assets/${image.id}/0/0_0.webp` : `/assets/${image.id}.webp`);
