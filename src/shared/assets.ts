/**
 * Images uploaded to a dashboard (src/dashboards/assets.ts), as the server, the
 * frame and the web app name and limit them.
 */

/** An image's id: the first 16 hex characters of its SHA-256. */
export const ASSET_ID = /^[a-f0-9]{16}$/;

/** Largest image, in bytes. */
export const MAX_ASSET_BYTES = 1024 * 1024;

/** What a dashboard's images may add up to, in bytes: they travel with the page each time it is drawn. */
export const MAX_DASHBOARD_ASSET_BYTES = 10 * 1024 * 1024;

/** Most images a dashboard holds. */
export const MAX_ASSETS = 50;

/** The image types an upload may be, as a file picker's accept says them. */
export const ASSET_TYPES = 'image/png,image/jpeg,image/webp,image/gif';
