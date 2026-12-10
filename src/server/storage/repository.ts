import type {
  ClaimantAnswerItem,
  ExtractedCharacteristics,
  GeoLocation,
  ItemCategory,
  ItemStatus,
  ItemType,
  MatchScoreBreakdown,
  MatchStatus,
  NotificationItem,
  UserPublic,
  VerificationEvaluation,
  VerificationQuestionInternal,
  WorkflowTraceStep,
} from '../../shared/schemas.js';

export interface UserRecord extends UserPublic {
  passwordHash: string;
  isDemo: boolean;
}

export interface ItemRecord {
  id: string;
  reporterId: string;
  reporterName: string;
  type: ItemType;
  title: string;
  category: ItemCategory;
  description: string;
  privateNotes: string;
  location: GeoLocation;
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
  status: ItemStatus;
  imageKey: string | null;
  imageMimeType: string | null;
  extracted: ExtractedCharacteristics | null;
  embedding: number[];
  workflowTrace: WorkflowTraceStep[];
}

export interface MatchRecord {
  id: string;
  lostItemId: string;
  foundItemId: string;
  lostReporterId: string;
  foundReporterId: string;
  status: MatchStatus;
  scores: MatchScoreBreakdown;
  detectiveReasoning: string;
  sharedTraits: string[];
  discrepancies: string[];
  verificationQuestions: VerificationQuestionInternal[];
  claimantAnswers: ClaimantAnswerItem[];
  verificationEvaluation: VerificationEvaluation | null;
  safeMeetupSuggestion: string | null;
  recoveryIssuedToUserId: string | null;
  recoveryPinHash: string | null;
  recoveryPinSealed: string | null;
  recoveryTokenId: string | null;
  recoveryTokenSigned: string | null;
  recoveryExpiresAt: string | null;
  recoveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ItemListFilter {
  type?: ItemType;
  category?: ItemCategory;
  status?: ItemStatus;
  query?: string;
  reporterId?: string;
}

export interface MediaStore {
  saveImage(key: string, buffer: Buffer, mimeType: string): Promise<void>;
  readImage(key: string): Promise<{ buffer: Buffer; mimeType: string } | null>;
  deleteImage(key: string): Promise<void>;
}

export interface Repository {
  init(): Promise<void>;
  close(): Promise<void>;

  createUser(user: UserRecord): Promise<void>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  listDemoUsers(): Promise<UserPublic[]>;

  createItem(item: ItemRecord): Promise<void>;
  updateItem(item: ItemRecord): Promise<void>;
  getItemById(id: string): Promise<ItemRecord | null>;
  listItems(filter?: ItemListFilter): Promise<ItemRecord[]>;
  listOpenOppositeItems(sourceType: ItemType): Promise<ItemRecord[]>;

  createMatch(match: MatchRecord): Promise<void>;
  updateMatch(match: MatchRecord): Promise<void>;
  getMatchById(id: string): Promise<MatchRecord | null>;
  findMatchByItemPair(lostItemId: string, foundItemId: string): Promise<MatchRecord | null>;
  listMatchesForUser(userId: string): Promise<MatchRecord[]>;
  listAllMatches(): Promise<MatchRecord[]>;

  createNotification(notification: NotificationItem): Promise<void>;
  listNotificationsForUser(userId: string): Promise<NotificationItem[]>;
  markNotificationRead(id: string, userId: string): Promise<boolean>;
}
