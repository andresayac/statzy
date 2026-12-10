import { createHash } from 'node:crypto';
import type { Db } from '../db.js';
import { UserError } from '../errors.js';
import { ASSET_ID, MAX_ASSET_BYTES, MAX_ASSETS, MAX_DASHBOARD_ASSET_BYTES } from '../shared/assets.js';
import type { AssetInfo } from '../shared/api/dashboards.js';

/**
 * Images uploaded to a dashboard: a logo, a picture, shown by pt-image. They
 * are kept in the platform's database (so a backup has them), read by their
 * bytes (PNG, JPEG, WebP or GIF; never SVG, which can carry code), and sent to
 * the frame inside the page's message as data: addresses, since the frame may
 * load nothing from anywhere.
 */

export type { AssetInfo };

/** What an image is, by its first bytes: never by its name or what the browser says. */
export function imageType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | null {
  const at = (i: number, ...values: number[]) => values.every((v, k) => bytes[i + k] === v);
  const text = (i: number, s: string) => at(i, ...Array.from(s, (ch) => ch.charCodeAt(0)));
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (text(0, 'RIFF') && text(8, 'WEBP')) return 'image/webp';
  if (text(0, 'GIF87a') || text(0, 'GIF89a')) return 'image/gif';
  return null;
}

/** The images a page shows: each pt-image's src that names one, once. */
export function assetIdsIn(html: string): string[] {
  const out = new Set<string>();
  for (const tag of html.matchAll(/<pt-image\b[^>]*>/gi)) {
    const src = /\ssrc\s*=\s*(["'])([^"']*)\1/i.exec(tag[0])?.[2];
    if (src && ASSET_ID.test(src)) out.add(src);
  }
  return [...out];
}

/** A file's name as people see it: its last part, without what a name cannot hold, at most 120 characters. */
const cleanName = (name: string) =>
  (name.split(/[\\/]/).pop() ?? '')
    .replace(/[\u0000-\u001f<>"]/g, '')
    .trim()
    .slice(0, 120) || 'image';

export async function listAssets(db: Db, dashboardId: string): Promise<AssetInfo[]> {
  const rows = await db.query<{ id: string; name: string; mime: string; size: number; created_at: Date | string }>(
    'SELECT id, name, mime, size, created_at FROM dashboard_assets WHERE dashboard_id = $1 ORDER BY created_at, id',
    [dashboardId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, mime: r.mime, size: Number(r.size), created_at: new Date(r.created_at).toISOString() }));
}

/** Keeps an image for a dashboard. The same image again is the one kept already. */
export async function addAsset(db: Db, dashboardId: string, userId: string, fileName: string, bytes: Uint8Array): Promise<AssetInfo> {
  const mime = imageType(bytes);
  if (!mime) throw new UserError('Upload a PNG, JPEG, WebP or GIF image.', 'invalid', 'asset.type');
  if (bytes.length > MAX_ASSET_BYTES) {
    throw new UserError(`An image may be at most ${MAX_ASSET_BYTES / 1024 / 1024} MB. Make it smaller first.`, 'invalid', 'asset.too_large', { p1: MAX_ASSET_BYTES / 1024 / 1024 });
  }
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  const have = await listAssets(db, dashboardId);
  const same = have.find((a) => a.id === id);
  if (same) return same;
  if (have.length >= MAX_ASSETS) throw new UserError(`A dashboard holds at most ${MAX_ASSETS} images. Remove one it no longer uses.`, 'invalid', 'asset.too_many', { p1: MAX_ASSETS });
  if (have.reduce((sum, a) => sum + a.size, 0) + bytes.length > MAX_DASHBOARD_ASSET_BYTES) {
    throw new UserError(`A dashboard's images may add up to ${MAX_DASHBOARD_ASSET_BYTES / 1024 / 1024} MB. Remove one it no longer uses.`, 'invalid', 'asset.full', {
      p1: MAX_DASHBOARD_ASSET_BYTES / 1024 / 1024,
    });
  }
  await db.query(
    `INSERT INTO dashboard_assets (dashboard_id, id, name, mime, size, content, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (dashboard_id, id) DO NOTHING`,
    [dashboardId, id, cleanName(fileName), mime, bytes.length, Buffer.from(bytes), userId],
  );
  return (await listAssets(db, dashboardId)).find((a) => a.id === id)!;
}

export async function removeAsset(db: Db, dashboardId: string, id: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>('DELETE FROM dashboard_assets WHERE dashboard_id = $1 AND id = $2 RETURNING id', [dashboardId, id]);
  return rows.length > 0;
}

/** The images a page shows, as data: addresses by their id; an id the dashboard does not hold is left out. */
export async function assetUrls(db: Db, dashboardId: string, ids: readonly string[]): Promise<Record<string, string>> {
  const wanted = ids.filter((id) => ASSET_ID.test(id));
  if (!wanted.length) return {};
  const rows = await db.query<{ id: string; mime: string; content: Uint8Array }>(
    'SELECT id, mime, content FROM dashboard_assets WHERE dashboard_id = $1 AND id = ANY($2::text[])',
    [dashboardId, wanted],
  );
  const out: Record<string, string> = Object.create(null);
  for (const r of rows) out[r.id] = `data:${r.mime};base64,${Buffer.from(r.content).toString('base64')}`;
  return out;
}

/** A copy of a dashboard keeps its images, under the same ids its page names. */
export async function copyAssets(db: Db, fromId: string, toId: string): Promise<void> {
  await db.query(
    `INSERT INTO dashboard_assets (dashboard_id, id, name, mime, size, content, created_by, created_at)
     SELECT $2, id, name, mime, size, content, created_by, created_at FROM dashboard_assets WHERE dashboard_id = $1
     ON CONFLICT (dashboard_id, id) DO NOTHING`,
    [fromId, toId],
  );
}
