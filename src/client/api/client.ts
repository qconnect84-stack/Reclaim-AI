import type {
  ClaimantAnswerItem,
  ItemCategory,
  ItemPublicView,
  ItemStatus,
  ItemType,
  MatchPublicView,
  NotificationItem,
  UserPublic,
} from '../../shared/schemas.js';

export interface HealthResponse {
  ok: boolean;
  service: string;
  aiConfigured: boolean;
  reasoningModel: string;
  embeddingModel: string;
  storageMode: 'local' | 'gcp';
  demoUsersEnabled: boolean;
  timestamp: string;
}

export interface AuthMeResponse {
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
  }) => {
    const sp = new URLSearchParams();
    if (params?.type) sp.set('type', params.type);
    if (params?.category) sp.set('category', params.category);
    if (params?.status) sp.set('status', params.status);
    if (params?.q) sp.set('q', params.q);
    if (params?.mine) sp.set('mine', 'true');
    const qs = sp.toString();
    return requestJson<{ items: ItemPublicView[] }>(`/api/items${qs ? `?${qs}` : ''}`);
  },

  createItem: (formData: FormData) =>
    requestJson<{ item: ItemPublicView; matchesCreated: MatchPublicView[] }>('/api/items', {
      method: 'POST',
      body: formData,
    }),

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

  reviewMatch: (
    matchId: string,
    payload: { approve: boolean; safeMeetupSuggestion?: string },
  ) =>
    requestJson<{ match: MatchPublicView }>(
      `/api/matches/${encodeURIComponent(matchId)}/review`,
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

  markNotificationRead: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
    }),
};
