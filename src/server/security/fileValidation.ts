import crypto from 'node:crypto';
import { UPLOAD_LIMITS } from '../../shared/constants.js';

export type AllowedImageMime = (typeof UPLOAD_LIMITS.allowedMimeTypes)[number];

export interface ValidatedImageUpload {
  buffer: Buffer;
  mimeType: AllowedImageMime;
  extension: 'jpg' | 'png' | 'webp';
  safeFilename: string;
  sha256: string;
}

export class InvalidImageError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'InvalidImageError';
    this.statusCode = statusCode;
  }
}

export function detectImageMimeFromMagicBytes(buffer: Buffer): AllowedImageMime | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" .... "WEBP"
  const riff = buffer.subarray(0, 4).toString('ascii');
  const webp = buffer.subarray(8, 12).toString('ascii');
  if (riff === 'RIFF' && webp === 'WEBP') {
    return 'image/webp';
  }

  return null;
}

export function validateImageUpload(
  buffer: Buffer,
  declaredMimeType?: string,
): ValidatedImageUpload {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new InvalidImageError('Uploaded image file is empty.', 400);
  }

  if (buffer.length > UPLOAD_LIMITS.maxBytes) {
    throw new InvalidImageError(
      `Image exceeds maximum allowed size of ${Math.round(UPLOAD_LIMITS.maxBytes / (1024 * 1024))} MB.`,
      413,
    );
  }

  const detectedMime = detectImageMimeFromMagicBytes(buffer);
  if (!detectedMime) {
    throw new InvalidImageError(
      'Unsupported or invalid image format. Only valid JPEG, PNG, and WebP images are accepted.',
      415,
    );
  }

  if (
    declaredMimeType &&
    declaredMimeType !== 'application/octet-stream' &&
    declaredMimeType.toLowerCase() !== detectedMime
  ) {
    throw new InvalidImageError(
      `Declared MIME type (${declaredMimeType}) does not match detected image signature (${detectedMime}).`,
      415,
    );
  }

  const extension =
    detectedMime === 'image/jpeg' ? 'jpg' : detectedMime === 'image/png' ? 'png' : 'webp';

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const safeFilename = `${crypto.randomUUID()}.${extension}`;

  return {
    buffer,
    mimeType: detectedMime,
    extension,
    safeFilename,
    sha256,
  };
}
