import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ItemType, NotificationItem, UserPublic } from '../../shared/schemas.js';
import type {
  ItemListFilter,
  ItemRecord,
  MatchRecord,
  MediaStore,
  Repository,
  UserRecord,
} from './repository.js';

export class LocalMediaStore implements MediaStore {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(key: string): string {
    const clean = path.basename(key);
    if (!clean || clean !== key) {
      throw new Error('Invalid media key');
    }
    const target = path.resolve(this.baseDir, clean);
    if (!target.startsWith(this.baseDir + path.sep) && target !== this.baseDir) {
      throw new Error('Unsafe media path');
    }
    return target;
  }

  async saveImage(key: string, buffer: Buffer, mimeType: string): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
    const filePath = this.resolveSafePath(key);
    await fs.writeFile(filePath, buffer);
    await fs.writeFile(`${filePath}.meta.json`, JSON.stringify({ mimeType }), 'utf8');
  }

  async readImage(key: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const filePath = this.resolveSafePath(key);
    try {
      const [buffer, metaRaw] = await Promise.all([
        fs.readFile(filePath),
        fs.readFile(`${filePath}.meta.json`, 'utf8'),
      ]);
      const meta = JSON.parse(metaRaw) as { mimeType?: string };
      return {
        buffer,
        mimeType: meta.mimeType || 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  async deleteImage(key: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    await fs.rm(filePath, { force: true });
    await fs.rm(`${filePath}.meta.json`, { force: true });
  }
}

export class SqliteRepository implements Repository {
  private db: DatabaseSync | null = null;
  private readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  private getDb(): DatabaseSync {
    if (!this.db) {
      throw new Error('SqliteRepository not initialized');
    }
    return this.db;
  }

  async init(): Promise<void> {
    if (this.dbPath !== ':memory:') {
      await fs.mkdir(path.dirname(path.resolve(this.dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        reporter_id TEXT NOT NULL,
        reporter_name TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        description TEXT NOT NULL,
        private_notes TEXT NOT NULL,
        location_json TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        status TEXT NOT NULL,
        image_key TEXT,
        image_mime_type TEXT,
        extracted_json TEXT,
        embedding_json TEXT NOT NULL,
        workflow_trace_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_items_type_status ON items(type, status);
      CREATE INDEX IF NOT EXISTS idx_items_reporter ON items(reporter_id);

      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        lost_item_id TEXT NOT NULL,
        found_item_id TEXT NOT NULL,
        lost_reporter_id TEXT NOT NULL,
        found_reporter_id TEXT NOT NULL,
        status TEXT NOT NULL,
        scores_json TEXT NOT NULL,
        detective_reasoning TEXT NOT NULL,
        shared_traits_json TEXT NOT NULL,
        discrepancies_json TEXT NOT NULL,
        verification_questions_json TEXT NOT NULL,
        claimant_answers_json TEXT NOT NULL,
        verification_evaluation_json TEXT,
        safe_meetup_suggestion TEXT,
        recovery_issued_to_user_id TEXT,
        recovery_pin_hash TEXT,
        recovery_pin_sealed TEXT,
        recovery_token_id TEXT,
        recovery_token_signed TEXT,
        recovery_expires_at TEXT,
        recovered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(lost_item_id, found_item_id)
      );

      CREATE INDEX IF NOT EXISTS idx_matches_reporters ON matches(lost_reporter_id, found_reporter_id);

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT,
        item_id TEXT,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
    `);
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  async createUser(user: UserRecord): Promise<void> {
    const db = this.getDb();
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      user.id,
      user.name,
      user.email.toLowerCase(),
      user.passwordHash,
      user.role,
      user.isDemo ? 1 : 0,
      user.createdAt,
    );
  }

  private mapUserRow(row: Record<string, unknown>): UserRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      email: String(row.email),
      passwordHash: String(row.password_hash),
      role: row.role === 'steward' ? 'steward' : 'member',
      isDemo: Number(row.is_demo) === 1,
      createdAt: String(row.created_at),
    };
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM users WHERE email = ? LIMIT 1')
      .get(email.toLowerCase()) as Record<string, unknown> | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  async listDemoUsers(): Promise<UserPublic[]> {
    const rows = this.getDb()
      .prepare('SELECT id, name, email, role, created_at FROM users WHERE is_demo = 1 ORDER BY created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      email: String(row.email),
      role: row.role === 'steward' ? 'steward' : 'member',
      createdAt: String(row.created_at),
    }));
  }

  private mapItemRow(row: Record<string, unknown>): ItemRecord {
    return {
      id: String(row.id),
      reporterId: String(row.reporter_id),
      reporterName: String(row.reporter_name),
      type: row.type === 'found' ? 'found' : 'lost',
      title: String(row.title),
      category: String(row.category) as ItemRecord['category'],
      description: String(row.description),
      privateNotes: String(row.private_notes),
      location: JSON.parse(String(row.location_json)),
      occurredAt: String(row.occurred_at),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      status: String(row.status) as ItemRecord['status'],
      imageKey: row.image_key ? String(row.image_key) : null,
      imageMimeType: row.image_mime_type ? String(row.image_mime_type) : null,
      extracted: row.extracted_json ? JSON.parse(String(row.extracted_json)) : null,
      embedding: JSON.parse(String(row.embedding_json)),
      workflowTrace: JSON.parse(String(row.workflow_trace_json)),
    };
  }

  async createItem(item: ItemRecord): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT INTO items (
          id, reporter_id, reporter_name, type, title, category, description,
          private_notes, location_json, occurred_at, created_at, updated_at,
          status, image_key, image_mime_type, extracted_json, embedding_json, workflow_trace_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        item.reporterId,
        item.reporterName,
        item.type,
        item.title,
        item.category,
        item.description,
        item.privateNotes,
        JSON.stringify(item.location),
        item.occurredAt,
        item.createdAt,
        item.updatedAt,
        item.status,
        item.imageKey,
        item.imageMimeType,
        item.extracted ? JSON.stringify(item.extracted) : null,
        JSON.stringify(item.embedding),
        JSON.stringify(item.workflowTrace),
      );
  }

  async updateItem(item: ItemRecord): Promise<void> {
    this.getDb()
      .prepare(
        `UPDATE items SET
          title = ?, category = ?, description = ?, private_notes = ?,
          location_json = ?, occurred_at = ?, updated_at = ?, status = ?,
          image_key = ?, image_mime_type = ?, extracted_json = ?,
          embedding_json = ?, workflow_trace_json = ?
         WHERE id = ?`,
      )
      .run(
        item.title,
        item.category,
        item.description,
        item.privateNotes,
        JSON.stringify(item.location),
        item.occurredAt,
        item.updatedAt,
        item.status,
        item.imageKey,
        item.imageMimeType,
        item.extracted ? JSON.stringify(item.extracted) : null,
        JSON.stringify(item.embedding),
        JSON.stringify(item.workflowTrace),
        item.id,
      );
  }

  async getItemById(id: string): Promise<ItemRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM items WHERE id = ? LIMIT 1')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapItemRow(row) : null;
  }

  async listItems(filter: ItemListFilter = {}): Promise<ItemRecord[]> {
    const clauses: string[] = [];
    const params: string[] = [];

    if (filter.type) {
      clauses.push('type = ?');
      params.push(filter.type);
    }
    if (filter.category) {
      clauses.push('category = ?');
      params.push(filter.category);
    }
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter.reporterId) {
      clauses.push('reporter_id = ?');
      params.push(filter.reporterId);
    }
    if (filter.query && filter.query.trim()) {
      clauses.push('(LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(COALESCE(extracted_json, \'\')) LIKE ?)');
      const like = `%${filter.query.trim().toLowerCase()}%`;
      params.push(like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.getDb()
      .prepare(`SELECT * FROM items ${where} ORDER BY created_at DESC`)
      .all(...params) as Record<string, unknown>[];

    return rows.map((r) => this.mapItemRow(r));
  }

  async listOpenOppositeItems(sourceType: ItemType): Promise<ItemRecord[]> {
    const opposite: ItemType = sourceType === 'lost' ? 'found' : 'lost';
    const rows = this.getDb()
      .prepare(
        `SELECT * FROM items
         WHERE type = ? AND status IN ('open', 'matched')
         ORDER BY created_at DESC`,
      )
      .all(opposite) as Record<string, unknown>[];
    return rows.map((r) => this.mapItemRow(r));
  }

  private mapMatchRow(row: Record<string, unknown>): MatchRecord {
    return {
      id: String(row.id),
      lostItemId: String(row.lost_item_id),
      foundItemId: String(row.found_item_id),
      lostReporterId: String(row.lost_reporter_id),
      foundReporterId: String(row.found_reporter_id),
      status: String(row.status) as MatchRecord['status'],
      scores: JSON.parse(String(row.scores_json)),
      detectiveReasoning: String(row.detective_reasoning),
      sharedTraits: JSON.parse(String(row.shared_traits_json)),
      discrepancies: JSON.parse(String(row.discrepancies_json)),
      verificationQuestions: JSON.parse(String(row.verification_questions_json)),
      claimantAnswers: JSON.parse(String(row.claimant_answers_json)),
      verificationEvaluation: row.verification_evaluation_json
        ? JSON.parse(String(row.verification_evaluation_json))
        : null,
      safeMeetupSuggestion: row.safe_meetup_suggestion
        ? String(row.safe_meetup_suggestion)
        : null,
      recoveryIssuedToUserId: row.recovery_issued_to_user_id
        ? String(row.recovery_issued_to_user_id)
        : null,
      recoveryPinHash: row.recovery_pin_hash ? String(row.recovery_pin_hash) : null,
      recoveryPinSealed: row.recovery_pin_sealed ? String(row.recovery_pin_sealed) : null,
      recoveryTokenId: row.recovery_token_id ? String(row.recovery_token_id) : null,
      recoveryTokenSigned: row.recovery_token_signed
        ? String(row.recovery_token_signed)
        : null,
      recoveryExpiresAt: row.recovery_expires_at ? String(row.recovery_expires_at) : null,
      recoveredAt: row.recovered_at ? String(row.recovered_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  async createMatch(match: MatchRecord): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT INTO matches (
          id, lost_item_id, found_item_id, lost_reporter_id, found_reporter_id,
          status, scores_json, detective_reasoning, shared_traits_json, discrepancies_json,
          verification_questions_json, claimant_answers_json, verification_evaluation_json,
          safe_meetup_suggestion, recovery_issued_to_user_id, recovery_pin_hash,
          recovery_pin_sealed, recovery_token_id, recovery_token_signed,
          recovery_expires_at, recovered_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        match.id,
        match.lostItemId,
        match.foundItemId,
        match.lostReporterId,
        match.foundReporterId,
        match.status,
        JSON.stringify(match.scores),
        match.detectiveReasoning,
        JSON.stringify(match.sharedTraits),
        JSON.stringify(match.discrepancies),
        JSON.stringify(match.verificationQuestions),
        JSON.stringify(match.claimantAnswers),
        match.verificationEvaluation ? JSON.stringify(match.verificationEvaluation) : null,
        match.safeMeetupSuggestion,
        match.recoveryIssuedToUserId,
        match.recoveryPinHash,
        match.recoveryPinSealed,
        match.recoveryTokenId,
        match.recoveryTokenSigned,
        match.recoveryExpiresAt,
        match.recoveredAt,
        match.createdAt,
        match.updatedAt,
      );
  }

  async updateMatch(match: MatchRecord): Promise<void> {
    this.getDb()
      .prepare(
        `UPDATE matches SET
          status = ?, scores_json = ?, detective_reasoning = ?,
          shared_traits_json = ?, discrepancies_json = ?,
          verification_questions_json = ?, claimant_answers_json = ?,
          verification_evaluation_json = ?, safe_meetup_suggestion = ?,
          recovery_issued_to_user_id = ?, recovery_pin_hash = ?,
          recovery_pin_sealed = ?, recovery_token_id = ?,
          recovery_token_signed = ?, recovery_expires_at = ?,
          recovered_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        match.status,
        JSON.stringify(match.scores),
        match.detectiveReasoning,
        JSON.stringify(match.sharedTraits),
        JSON.stringify(match.discrepancies),
        JSON.stringify(match.verificationQuestions),
        JSON.stringify(match.claimantAnswers),
        match.verificationEvaluation ? JSON.stringify(match.verificationEvaluation) : null,
        match.safeMeetupSuggestion,
        match.recoveryIssuedToUserId,
        match.recoveryPinHash,
        match.recoveryPinSealed,
        match.recoveryTokenId,
        match.recoveryTokenSigned,
        match.recoveryExpiresAt,
        match.recoveredAt,
        match.updatedAt,
        match.id,
      );
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM matches WHERE id = ? LIMIT 1')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapMatchRow(row) : null;
  }

  async findMatchByItemPair(lostItemId: string, foundItemId: string): Promise<MatchRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM matches WHERE lost_item_id = ? AND found_item_id = ? LIMIT 1')
      .get(lostItemId, foundItemId) as Record<string, unknown> | undefined;
    return row ? this.mapMatchRow(row) : null;
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    const rows = this.getDb()
      .prepare(
        `SELECT * FROM matches
         WHERE lost_reporter_id = ? OR found_reporter_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(userId, userId) as Record<string, unknown>[];
    return rows.map((r) => this.mapMatchRow(r));
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM matches ORDER BY updated_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapMatchRow(r));
  }

  async createNotification(notification: NotificationItem): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT INTO notifications (id, user_id, match_id, item_id, type, title, message, read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        notification.id,
        notification.userId,
        notification.matchId,
        notification.itemId,
        notification.type,
        notification.title,
        notification.message,
        notification.read ? 1 : 0,
        notification.createdAt,
      );
  }

  async listNotificationsForUser(userId: string): Promise<NotificationItem[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(userId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      matchId: row.match_id ? String(row.match_id) : null,
      itemId: row.item_id ? String(row.item_id) : null,
      type: String(row.type) as NotificationItem['type'],
      title: String(row.title),
      message: String(row.message),
      read: Number(row.read) === 1,
      createdAt: String(row.created_at),
    }));
  }

  async markNotificationRead(id: string, userId: string): Promise<boolean> {
    const result = this.getDb()
      .prepare('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?')
      .run(id, userId);
    return Number(result.changes) > 0;
  }
}
