import crypto from 'node:crypto';
import path from 'node:path';
import { UPLOAD_LIMITS } from '../../shared/constants.js';
import type { MediaStore } from './repository.js';

export interface SupabaseStorageOptions {
  supabaseUrl: string;
  serviceRoleKey: string;
  bucket?: string;
  fetchImpl?: typeof fetch;
}

export interface SignedUploadTicket {
  signedUrl: string;
  objectPath: string;
  bucket: string;
  expiresInSeconds: number;
  maxBytes: number;
}

const VALID_KEY_PATTERN = /^[a-zA-Z0-9._-]+$/;
const VALID_STAGED_PATH_PATTERN = /^staged\/[a-zA-Z0-9_-]{3,80}\/[a-zA-Z0-9._-]{6,100}$/;

function encodeObjectPath(objectPath: string): string {
  return objectPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Private Supabase Storage implementation of MediaStore.
 * Objects remain strictly private (no public URLs exposed); server endpoints authenticate requests
 * and stream validated bytes or issue owner-scoped signed staging upload URLs.
 */
export class SupabaseMediaStore implements MediaStore {
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;
  private readonly bucket: string;
  private readonly fetchImpl: typeof fetch;
  private bucketReadyPromise: Promise<void> | null = null;

  constructor(options: SupabaseStorageOptions) {
    this.baseUrl = options.supabaseUrl.replace(/\/+$/, '');
    this.serviceRoleKey = options.serviceRoleKey;
    this.bucket = options.bucket?.trim() || 'reclaim-evidence';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Authorization: `Bearer ${this.serviceRoleKey}`,
      apikey: this.serviceRoleKey,
      ...extra,
    };
  }

  private resolveItemObjectPath(key: string): string {
    const clean = path.posix.basename(key);
    if (!clean || clean !== key || !VALID_KEY_PATTERN.test(clean)) {
      throw new Error('Invalid Supabase media key.');
    }
    return `items/${clean}`;
  }

  resolveOwnedStagedPath(userId: string, stagedPath: string): string {
    const normalized = stagedPath.trim().replace(/^\/+/, '');
    if (!VALID_STAGED_PATH_PATTERN.test(normalized) || normalized.includes('..')) {
      throw new Error('Invalid staged image path.');
    }
    if (!normalized.startsWith(`staged/${userId}/`)) {
      throw new Error('Forbidden staged image ownership mismatch.');
    }
    return normalized;
  }

  async ensurePrivateBucket(): Promise<void> {
    if (!this.bucketReadyPromise) {
      this.bucketReadyPromise = (async () => {
        const checkRes = await this.fetchImpl(
          `${this.baseUrl}/storage/v1/bucket/${encodeURIComponent(this.bucket)}`,
          {
            method: 'GET',
            headers: this.authHeaders(),
            signal: AbortSignal.timeout(10_000),
          },
        );
        if (checkRes.ok) return;

        if (checkRes.status !== 404 && checkRes.status !== 400) {
          throw new Error(`Supabase bucket check failed (${checkRes.status}).`);
        }

        const createRes = await this.fetchImpl(`${this.baseUrl}/storage/v1/bucket`, {
          method: 'POST',
          headers: this.authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            id: this.bucket,
            name: this.bucket,
            public: false,
            file_size_limit: UPLOAD_LIMITS.maxBytes,
            allowed_mime_types: [...UPLOAD_LIMITS.allowedMimeTypes],
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!createRes.ok && createRes.status !== 409) {
          throw new Error(`Failed to initialize private Supabase Storage bucket (${createRes.status}).`);
        }
      })().catch((err) => {
        this.bucketReadyPromise = null;
        throw err;
      });
    }
    await this.bucketReadyPromise;
  }

  async createSignedUploadTicket(
    userId: string,
    mimeType: (typeof UPLOAD_LIMITS.allowedMimeTypes)[number],
  ): Promise<SignedUploadTicket> {
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(userId)) {
      throw new Error('Invalid user identifier for signed upload.');
    }
    await this.ensurePrivateBucket();

    const ext =
      mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/png' ? 'png' : 'webp';
    const objectPath = `staged/${userId}/${crypto.randomUUID()}.${ext}`;
    const res = await this.fetchImpl(
      `${this.baseUrl}/storage/v1/object/upload/sign/${encodeURIComponent(this.bucket)}/${encodeObjectPath(objectPath)}`,
      {
        method: 'POST',
        headers: this.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to create Supabase signed upload URL (${res.status}).`);
    }
    const payload = (await res.json()) as { url?: string; signedUrl?: string };
    const relOrAbs = payload.signedUrl || payload.url;
    if (!relOrAbs) {
      throw new Error('Supabase Storage signed upload response omitted URL.');
    }
    const signedUrl = relOrAbs.startsWith('http')
      ? relOrAbs
      : `${this.baseUrl}${relOrAbs.startsWith('/storage/v1') ? '' : '/storage/v1'}${relOrAbs.startsWith('/') ? '' : '/'}${relOrAbs}`;

    return {
      signedUrl,
      objectPath,
      bucket: this.bucket,
      expiresInSeconds: 7200,
      maxBytes: UPLOAD_LIMITS.maxBytes,
    };
  }

  async downloadObject(objectPath: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const cleanPath = objectPath.trim().replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..')) {
      throw new Error('Unsafe Supabase storage object path.');
    }
    const res = await this.fetchImpl(
      `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${encodeObjectPath(cleanPath)}`,
      {
        method: 'GET',
        headers: this.authHeaders(),
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (res.status === 404 || res.status === 400) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`Supabase Storage read failed (${res.status}).`);
    }
    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength > UPLOAD_LIMITS.maxBytes) {
      throw new Error('Stored object exceeds maximum permitted image size.');
    }
    return {
      buffer: Buffer.from(arrayBuffer),
      mimeType: res.headers.get('content-type') || 'application/octet-stream',
    };
  }

  async deleteObject(objectPath: string): Promise<void> {
    const cleanPath = objectPath.trim().replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..')) return;
    await this.fetchImpl(
      `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${encodeObjectPath(cleanPath)}`,
      {
        method: 'DELETE',
        headers: this.authHeaders(),
        signal: AbortSignal.timeout(10_000),
      },
    ).catch(() => undefined);
  }

  async saveImage(key: string, buffer: Buffer, mimeType: string): Promise<void> {
    await this.ensurePrivateBucket();
    const objectPath = this.resolveItemObjectPath(key);
    const res = await this.fetchImpl(
      `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${encodeObjectPath(objectPath)}`,
      {
        method: 'POST',
        headers: this.authHeaders({
          'Content-Type': mimeType,
          'x-upsert': 'true',
          'cache-control': 'private, max-age=86400',
        }),
        body: new Uint8Array(buffer),
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!res.ok) {
      throw new Error(`Supabase Storage upload failed (${res.status}).`);
    }
  }

  async readImage(key: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const objectPath = this.resolveItemObjectPath(key);
    return this.downloadObject(objectPath);
  }

  async deleteImage(key: string): Promise<void> {
    const objectPath = this.resolveItemObjectPath(key);
    await this.deleteObject(objectPath);
  }
}
