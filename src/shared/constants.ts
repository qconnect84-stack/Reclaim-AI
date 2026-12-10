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

export const CATEGORY_VERIFICATION_GUIDANCE: Record<string, string[]> = {
  electronics: [
    'Lockscreen wallpaper or paired Bluetooth device name',
    'Last 4 characters of private serial / IMEI / model engraving',
    'Specific scratch, crack, sticker, or case wear location',
  ],
  wallet_id: [
    'Specific cards, receipts, or membership IDs inside compartments',
    'Hidden initials, stitching damage, or currency pocket contents',
  ],
  keys: [
    'Exact count and types of keys or RFID fobs on the ring',
    'Keychain charm, engraving, or paint/tape markings',
  ],
  bags: [
    'Contents stored in concealed interior or side pockets',
    'Pin, patch, stain, or damaged zipper/strap details',
  ],
  jewelry_watches: [
    'Inside engraving, clasp mechanism, or watch band sizing mark',
    'Specific dial/bezel scratch or stone setting detail',
  ],
  clothing: [
    'Size/care tag markings, pocket contents, or prescription/lens tint',
    'Fraying, custom alteration, or temple arm scuff',
  ],
  documents_books: [
    'Handwritten name, margin notes, stamped date, or bookmark item',
    'Specific page dog-ears or cover corner crease',
  ],
  accessories: [
    'Stickers, cap/lid dent, or custom marking near base',
    'Interior residue, strap color, or hidden name label',
  ],
  other: [
    'Unique scratches, stickers, custom markings, or hidden contents',
    'Context of how or where item was last packaged or handled',
  ],
};

export const WORKFLOW_STAGES = [
  {
    key: 'perception_agent',
    stepNumber: 1,
    label: '01 — Perception Agent',
    description: 'Extract visual characteristics, scratches/dents/stickers, and Digital Item Fingerprint.',
    agent: '01 — Perception Agent',
  },
  {
    key: 'matching_agent',
    stepNumber: 2,
    label: '02 — Matching Agent',
    description: 'Compare image, text, location, timestamp, and private identifier signals.',
    agent: '02 — Matching Agent',
  },
  {
    key: 'detective_agent',
    stepNumber: 3,
    label: '03 — Detective Agent',
    description: 'Disambiguate identical items, detect competing matches & claimant conflicts.',
    agent: '03 — Detective Agent',
  },
  {
    key: 'notification_agent',
    stepNumber: 4,
    label: '04 — Notification Agent',
    description: 'Alert relevant owners, finders, and stewards automatically.',
    agent: '04 — Notification Agent',
  },
  {
    key: 'verification_agent',
    stepNumber: 5,
    label: '05 — Verification Agent',
    description: 'Generate category-specific questions and evaluate private ownership evidence.',
    agent: '05 — Verification Agent',
  },
  {
    key: 'recovery_agent',
    stepNumber: 6,
    label: '06 — Recovery Agent',
    description: 'Coordinate human-in-the-loop review, single-use handover code, and recovery.',
    agent: '06 — Recovery Agent',
  },
] as const;

export const MATCH_SCORE_WEIGHTS = {
  visual: 0.30,
  semantic: 0.25,
  physicalFingerprint: 0.20,
  location: 0.15,
  temporal: 0.10,
} as const;

export const MATCH_THRESHOLDS = {
  candidateMinimum: 0.48,
  ambiguityDeltaThreshold: 0.12,
  identityDisambiguationMinimum: 0.55,
  verificationPassScore: 0.72,
  insufficientEvidenceFloor: 0.42,
  maxRadiusKm: 50,
  maxTimeWindowHours: 24 * 30, // 30 days
} as const;

export const FRAUD_LIMITS = {
  maxClaimsPerWindow: 4,
  claimWindowHours: 24,
  maxFailedVerificationsPerMatch: 3,
  maxFailedVerificationsPerUser24h: 5,
  maxPinAttemptsPerMatch: 3,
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
