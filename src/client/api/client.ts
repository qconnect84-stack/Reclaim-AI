import type {
  AgentDecisionRecord,
  ClaimantAnswerItem,
  ItemCategory,
  ItemPublicView,
  ItemStatus,
  ItemType,
  LocationSearchResult,
  MatchPublicView,
  NotificationItem,
  RecoveryLocation,
  UserPublic,
} from '../../shared/schemas.js';

export interface HealthResponse {
  ok: boolean;
  service: string;
  aiConfigured: boolean;
  reasoningModel: string;
  embeddingModel: string;
  storageMode: 'local' | 'supabase' | 'gcp';
  signedUploadsEnabled?: boolean;
  realtimeMode?: 'sse' | 'polling';
  demoUsersEnabled: boolean;
  locationIntelligence?: {
    provider: string;
    geocodingEnabled: boolean;
    spatialDatabaseQueries: boolean;
  };
  timestamp: string;
}

export interface AuthMeResponse {
  googleLoginEnabled?: boolean;
  supabaseLoginEnabled?: boolean;
  supabaseProviders?: Array<'google' | 'github'>;
  user: UserPublic | null;
  demoUsers: UserPublic[];
  demoUsersEnabled: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }
  if (!res.ok) {
    const errMsg =
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new ApiError(errMsg, res.status);
  }
  return data as T;
}

export const api = {
  getHealth: () => requestJson<HealthResponse>('/api/health'),

  getMe: () => requestJson<AuthMeResponse>('/api/auth/me'),

  register: (body: { name: string; email: string; password: string }) =>
    requestJson<{ user: UserPublic }>('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  login: (body: { email: string; password: string }) =>
    requestJson<{ user: UserPublic }>('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  demoLogin: (userId: string) =>
    requestJson<{ user: UserPublic }>('/api/auth/demo-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
    }),

  logout: () =>
    requestJson<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  listItems: (params?: {
    type?: ItemType;
    category?: ItemCategory;
    status?: ItemStatus;
    q?: string;
    mine?: boolean;
    lat?: number;
    lng?: number;
    radiusKm?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.type) sp.set('type', params.type);
    if (params?.category) sp.set('category', params.category);
    if (params?.status) sp.set('status', params.status);
    if (params?.q) sp.set('q', params.q);
    if (params?.mine) sp.set('mine', 'true');
    if (typeof params?.lat === 'number' && Number.isFinite(params.lat)) {
      sp.set('lat', String(params.lat));
    }
    if (typeof params?.lng === 'number' && Number.isFinite(params.lng)) {
      sp.set('lng', String(params.lng));
    }
    if (typeof params?.radiusKm === 'number' && Number.isFinite(params.radiusKm)) {
      sp.set('radiusKm', String(params.radiusKm));
    }
    const qs = sp.toString();
    return requestJson<{ items: ItemPublicView[] }>(`/api/items${qs ? `?${qs}` : ''}`);
  },

  searchLocations: (q: string, limit = 5) => {
    const sp = new URLSearchParams({ q, limit: String(limit) });
    return requestJson<{
      results: LocationSearchResult[];
      geocoderAvailable: boolean;
      attribution: string;
    }>(`/api/locations/search?${sp.toString()}`);
  },

  reverseGeocode: (lat: number, lng: number) => {
    const sp = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    return requestJson<{
      placeName: string | null;
      zone: string | null;
      displayName: string | null;
      geocoderAvailable: boolean;
      attribution: string;
    }>(`/api/locations/reverse?${sp.toString()}`);
  },

  requestSignedUpload: (payload: {
    mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
    sizeBytes: number;
  }) =>
    requestJson<
      | {
          mode: 'signed';
          signedUrl: string;
          objectPath: string;
          bucket: string;
          expiresInSeconds: number;
          maxBytes: number;
        }
      | {
          mode: 'multipart';
          maxBytes: number;
        }
    >('/api/uploads/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  createItem: (formData: FormData, idempotencyKey?: string) =>
    requestJson<{
      item: ItemPublicView;
      matchesCreated: MatchPublicView[];
      deduplicated?: boolean;
    }>('/api/items', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: formData,
    }),

  retryItemDetective: (itemId: string) =>
    requestJson<{ item: ItemPublicView; matchesCreated: MatchPublicView[] }>(
      `/api/items/${encodeURIComponent(itemId)}/retry-detective`,
      {
        method: 'POST',
      },
    ),

  claimFoundItem: (
    itemId: string,
    payload: {
      description: string;
      privateSerialNumber?: string;
      serialIsTailOnly?: boolean;
      privateNotes?: string;
    },
  ) =>
    requestJson<{ match: MatchPublicView }>(
      `/api/items/${encodeURIComponent(itemId)}/claim`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),

  closeItem: (itemId: string) =>
    requestJson<{ item: ItemPublicView }>(`/api/items/${encodeURIComponent(itemId)}/close`, {
      method: 'PATCH',
    }),

  listMatches: () => requestJson<{ matches: MatchPublicView[] }>('/api/matches'),

  submitVerification: (matchId: string, answers: ClaimantAnswerItem[]) =>
    requestJson<{ match: MatchPublicView }>(
      `/api/matches/${encodeURIComponent(matchId)}/verify`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers }),
      },
    ),

  submitAdditionalEvidence: (
    matchId: string,
    payload: { evidenceText: string; serialLast4?: string },
  ) =>
    requestJson<{ match: MatchPublicView }>(
      `/api/matches/${encodeURIComponent(matchId)}/evidence`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),

  reviewMatch: (
    matchId: string,
    payload: {
      approve: boolean;
      safeMeetupSuggestion?: string;
      privateRecoveryLocation?: RecoveryLocation;
      reviewerNotes?: string;
      requestMoreEvidencePrompt?: string;
    },
  ) =>
    requestJson<{ match: MatchPublicView }>(
      `/api/matches/${encodeURIComponent(matchId)}/review`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),

  renewHandoverCode: (
    matchId: string,
    payload?: { safeMeetupSuggestion?: string; privateRecoveryLocation?: RecoveryLocation },
  ) =>
    requestJson<{ match: MatchPublicView }>(
      `/api/matches/${encodeURIComponent(matchId)}/renew-code`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
      },
    ),

  getAuditTimeline: () =>
    requestJson<{ decisions: AgentDecisionRecord[] }>('/api/audit'),

  getAdminReviewQueue: () =>
    requestJson<{ queue: MatchPublicView[]; recentDecisions: AgentDecisionRecord[] }>(
      '/api/admin/review-queue',
    ),

  submitAdminDecision: (
    matchId: string,
    payload: {
      decision: 'approve' | 'reject' | 'request_evidence';
      notes: string;
      safeMeetupSuggestion?: string;
      privateRecoveryLocation?: RecoveryLocation;
      evidencePrompt?: string;
    },
  ) =>
    requestJson<{ match: MatchPublicView }>(
      `/api/admin/matches/${encodeURIComponent(matchId)}/decision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),

  completeRecovery: (matchId: string, payload: { pin: string; token?: string }) =>
    requestJson<{ match: MatchPublicView }>(
      `/api/matches/${encodeURIComponent(matchId)}/complete-recovery`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),

  listNotifications: () =>
    requestJson<{ notifications: NotificationItem[] }>('/api/notifications'),

  syncNotifications: (since?: string) => {
    const qs = since ? `?since=${encodeURIComponent(since)}` : '';
    return requestJson<{
      notifications: NotificationItem[];
      newNotifications: NotificationItem[];
      unreadCount: number;
      realtimeMode: 'sse' | 'polling';
      serverTime: string;
    }>(`/api/notifications/sync${qs}`);
  },

  markNotificationRead: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
    }),
};
