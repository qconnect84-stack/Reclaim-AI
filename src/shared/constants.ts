export const ITEM_CATEGORIES = [
  { id: 'electronics', label: 'Electronics & Audio' },
  { id: 'wallet_id', label: 'Wallets, Cards & IDs' },
  { id: 'keys', label: 'Keys & Access Badges' },
  { id: 'bags', label: 'Bags & Backpacks' },
  { id: 'jewelry_watches', label: 'Jewelry & Watches' },
  { id: 'clothing', label: 'Clothing & Eyewear' },
  { id: 'documents_books', label: 'Documents & Notebooks' },
  { id: 'accessories', label: 'Bottles, Umbrellas & Gear' },
  { id: 'other', label: 'Other Items' },
] as const;

export const WORKFLOW_STAGES = [
  {
    key: 'report_submitted',
    stepNumber: 1,
    label: 'User reports lost or found item',
    agent: 'Intake Gateway',
  },
  {
    key: 'characteristics_extracted',
    stepNumber: 2,
    label: 'AI extracts item characteristics',
    agent: 'Vision & Feature Agent',
  },
  {
    key: 'database_searched',
    stepNumber: 3,
    label: 'Matching agent searches database',
    agent: 'Matching Agent',
  },
  {
    key: 'matches_ranked',
    stepNumber: 4,
    label: 'Agent ranks potential matches',
    agent: 'Detective Ranking Agent',
  },
  {
    key: 'questions_generated',
    stepNumber: 5,
    label: 'Verification agent generates private questions',
    agent: 'Verification Agent',
  },
  {
    key: 'users_notified',
    stepNumber: 6,
    label: 'Notification agent alerts users',
    agent: 'Notification Agent',
  },
  {
    key: 'recovery_orchestrated',
    stepNumber: 7,
    label: 'Ownership review and secure recovery',
    agent: 'Recovery Handoff Agent',
  },
] as const;

export const MATCH_SCORE_WEIGHTS = {
  visual: 0.35,
  semantic: 0.30,
  location: 0.20,
  temporal: 0.15,
} as const;

export const MATCH_THRESHOLDS = {
  candidateMinimum: 0.50,
  autoNotifyMinimum: 0.58,
  verificationPassScore: 0.70,
  maxRadiusKm: 50,
  maxTimeWindowHours: 24 * 30, // 30 days
} as const;

export const CAMPUS_PRESETS = [
  {
    name: 'NIAT Innovation Library',
    zone: 'Campus North',
    lat: 17.4449,
    lng: 78.3498,
  },
  {
    name: 'Academic Block A — Atrium',
    zone: 'Central Quad',
    lat: 17.4465,
    lng: 78.3514,
  },
  {
    name: 'Student Commons & Cafeteria',
    zone: 'East Wing',
    lat: 17.4438,
    lng: 78.3532,
  },
  {
    name: 'Transit Shuttle Bay',
    zone: 'South Gate',
    lat: 17.4416,
    lng: 78.3489,
  },
  {
    name: 'Sports Complex & Lockers',
    zone: 'West Campus',
    lat: 17.4472,
    lng: 78.3466,
  },
] as const;

export const UPLOAD_LIMITS = {
  maxBytes: 5 * 1024 * 1024, // 5 MB
  allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'] as const,
} as const;
