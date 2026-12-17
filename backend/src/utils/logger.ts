export function redactSensitiveText(input: string): string {
  return input
    .replace(/\/(s|d)\/[A-Za-z0-9_-]{6,}/g, '/$1/[REDACTED_TOKEN]')
    .replace(/(\/api\/(?:shares|downloads)\/)([A-Za-z0-9_-]{6,})/g, '$1[REDACTED_TOKEN]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/(X-Amz-Signature=)[A-Za-z0-9]+/gi, '$1[REDACTED]')
    .replace(/(pugyo_guest=)[^;\s]+/gi, '$1[REDACTED]');
}

export const logger = {
  info(message: string, meta?: Record<string, unknown>) {
    const safeMsg = redactSensitiveText(message);
    if (meta) {
      console.log(safeMsg, redactMeta(meta));
    } else {
      console.log(safeMsg);
    }
  },
  warn(message: string, meta?: Record<string, unknown>) {
    const safeMsg = redactSensitiveText(message);
    if (meta) {
      console.warn(safeMsg, redactMeta(meta));
    } else {
      console.warn(safeMsg);
    }
  },
  error(message: string, meta?: Record<string, unknown>) {
    const safeMsg = redactSensitiveText(message);
    if (meta) {
      console.error(safeMsg, redactMeta(meta));
    } else {
      console.error(safeMsg);
    }
  },
};

function redactMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(meta)) {
    const lower = key.toLowerCase();
    if (
      lower.includes('token') ||
      lower.includes('password') ||
      lower.includes('secret') ||
      lower.includes('cookie') ||
      lower.includes('authorization') ||
      lower.includes('url')
    ) {
      copy[key] = '[REDACTED]';
    } else if (typeof val === 'string') {
      copy[key] = redactSensitiveText(val);
    } else {
      copy[key] = val;
    }
  }
  return copy;
}
