import path from 'path';

const DANGEROUS_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.svgz',
  '.xml',
  '.xsl',
  '.xslt',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.swf',
  '.mht',
  '.mhtml',
]);

const DANGEROUS_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/xml',
  'application/xml',
  'application/javascript',
  'text/javascript',
  'application/x-javascript',
]);

export function sanitizeFilename(rawName: string): string {
  // Strip directory components from Windows/POSIX paths and remove control characters
  const base = rawName.split(/[/\\]/).pop() || '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.\.+/g, '.')
    .replace(/^\.+/, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim();

  if (!cleaned) return 'file';
  if (cleaned.length <= 200) return cleaned;

  const ext = path.extname(cleaned).slice(0, 20);
  const stem = cleaned.slice(0, 200 - ext.length);
  return `${stem}${ext}`;
}

export function sanitizeMimeType(rawMime: string | undefined): string {
  if (!rawMime) return 'application/octet-stream';
  const normalized = rawMime.split(';')[0].trim().toLowerCase();
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(normalized)) {
    return 'application/octet-stream';
  }
  return normalized;
}

export function resolveSafeDownloadContentType(filename: string, storedMimeType: string): string {
  const ext = path.extname(filename).toLowerCase();
  const mime = sanitizeMimeType(storedMimeType);
  if (DANGEROUS_EXTENSIONS.has(ext) || DANGEROUS_MIMES.has(mime)) {
    return 'application/octet-stream';
  }
  return mime;
}

export function buildAttachmentContentDisposition(filename: string): string {
  const safe = sanitizeFilename(filename).replace(/["\\]/g, '_');
  const asciiFallback = safe.replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(safe);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function generateServerStorageKey(ownerType: 'user' | 'guest', ownerId: string, fileId: string): string {
  return `uploads/${ownerType}/${ownerId}/${fileId}`;
}
