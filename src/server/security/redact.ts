const SECRET_PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  { re: /AIza[0-9A-Za-z_-]{20,}/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  { re: /\bGOCSPX-[0-9A-Za-z_-]{12,}/g, replacement: '[REDACTED_GOOGLE_OAUTH_SECRET]' },
  { re: /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: 'Bearer [REDACTED]' },
  { re: /postgres(?:ql)?:\/\/[^\s"'`]+/gi, replacement: 'postgresql://[REDACTED]' },
  { re: /\bsb_(?:secret|publishable)_[0-9A-Za-z_-]+/g, replacement: '[REDACTED_SUPABASE_KEY]' },
  { re: /\bsbp_[0-9A-Za-z_-]+/g, replacement: '[REDACTED_SUPABASE_TOKEN]' },
  {
    re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
];

export function redactSensitiveText(
  raw: string,
  extraSecrets: Array<string | null | undefined> = [],
): string {
  let clean = raw;
  for (const secret of extraSecrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 6) {
      clean = clean.split(trimmed).join('[REDACTED]');
    }
  }
  for (const { re, replacement } of SECRET_PATTERNS) {
    clean = clean.replace(re, replacement);
  }
  return clean;
}

export function sanitizeErrorForLog(
  err: unknown,
  isProduction: boolean,
  extraSecrets: Array<string | null | undefined> = [],
): string {
  if (!(err instanceof Error)) {
    return 'UnknownError';
  }
  if (isProduction) {
    const safeMsg = redactSensitiveText(err.message || '', extraSecrets).slice(0, 180);
    return `${err.name}: ${safeMsg}`;
  }
  return redactSensitiveText(err.stack || err.message || err.name, extraSecrets);
}
