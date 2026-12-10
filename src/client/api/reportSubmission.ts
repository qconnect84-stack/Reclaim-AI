import { UPLOAD_LIMITS } from '../../shared/constants.js';
import type {
  GeoLocation,
  ItemCategory,
  ItemPublicView,
  ItemType,
  MatchPublicView,
} from '../../shared/schemas.js';
import { api, ApiError } from './client.js';

export interface SubmitItemReportInput {
  type: ItemType;
  title: string;
  category: ItemCategory;
  description: string;
  privateNotes: string;
  privateSerialNumber: string;
  serialIsTailOnly: boolean;
  confidentialEvidence: string;
  occurredAtIso: string;
  location: GeoLocation;
  privateLocationDetails: string;
  imageFile: File | null;
  signedUploadsEnabled: boolean;
  idempotencyKey: string;
}

export function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idemp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function validateImageUploadFile(file: File): string | null {
  if (file.size > UPLOAD_LIMITS.maxBytes) {
    return 'Image exceeds 5 MB limit.';
  }
  if (
    !UPLOAD_LIMITS.allowedMimeTypes.includes(
      file.type as (typeof UPLOAD_LIMITS.allowedMimeTypes)[number],
    )
  ) {
    return 'Unsupported image format. Please choose a JPEG, PNG, or WebP photo.';
  }
  return null;
}

export async function submitItemReport(input: SubmitItemReportInput): Promise<{
  item: ItemPublicView;
  matchesCreated: MatchPublicView[];
  deduplicated?: boolean;
}> {
  const fd = new FormData();
  fd.append('type', input.type);
  fd.append('title', input.title.trim());
  fd.append('category', input.category);
  fd.append('description', input.description.trim());
  fd.append('privateNotes', input.privateNotes.trim());
  fd.append('privateSerialNumber', input.privateSerialNumber.trim());
  fd.append('serialIsTailOnly', String(input.serialIsTailOnly));
  fd.append('confidentialEvidence', input.confidentialEvidence.trim());
  fd.append('idempotencyKey', input.idempotencyKey);
  fd.append('occurredAt', input.occurredAtIso);
  fd.append('placeName', input.location.placeName.trim());
  fd.append('zone', (input.location.zone || '').trim());
  fd.append('lat', String(input.location.lat));
  fd.append('lng', String(input.location.lng));
  fd.append('radiusMeters', String(input.location.radiusMeters ?? 250));
  fd.append('isPrivateAddress', String(Boolean(input.location.isPrivateAddress)));
  fd.append('privateLocationDetails', input.privateLocationDetails.trim());

  if (input.imageFile) {
    if (input.signedUploadsEnabled && input.imageFile.size > 3.5 * 1024 * 1024) {
      const mimeType = input.imageFile.type as 'image/jpeg' | 'image/png' | 'image/webp';
      const ticket = await api.requestSignedUpload({
        mimeType,
        sizeBytes: input.imageFile.size,
      });
      if (ticket.mode === 'signed') {
        const putRes = await fetch(ticket.signedUrl, {
          method: 'PUT',
          headers: { 'Content-Type': mimeType },
          body: input.imageFile,
        });
        if (!putRes.ok) {
          throw new ApiError(
            'Direct private photo upload failed. Please try a smaller image or retry.',
            putRes.status,
          );
        }
        fd.append('uploadedImagePath', ticket.objectPath);
      } else {
        fd.append('image', input.imageFile);
      }
    } else {
      fd.append('image', input.imageFile);
    }
  }

  return api.createItem(fd, input.idempotencyKey);
}
