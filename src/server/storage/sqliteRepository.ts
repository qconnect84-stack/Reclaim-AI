import fs from 'node:fs/promises';
import { AdmissionError, assertClaimAdmission, reconcileClaimConflicts } from './admission.js';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentDecisionRecord, GeoLocation, ItemType, NotificationItem, RecoveryLocation, UserPublic } from '../../shared/schemas.js';
import { computePublicApproximateLocation, haversineDistanceKm } from '../matching/geo.js';
import type {
  AtomicApproveOutcome,
  AtomicRedeemOutcome,
  ClaimAttemptRecord,
  ItemListFilter,
  ItemRecord,
  MatchRecord,
  MediaStore,
  NearbyCandidateRecord,
  Repository,
  UserRecord,
} from './repository.js';

export { buildSafePublicSearchText as buildPublicSearchText } from '../security/publicProjection.js';
import { buildSafePublicSearchText as buildPublicSearchText } from '../security/publicProjection.js';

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
      CREATE TABLE IF NOT EXISTS report_requests (
        reporter_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL, item_id TEXT NOT NULL,
        PRIMARY KEY (reporter_id, idempotency_key)
      );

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
        private_serial_normalized TEXT NOT NULL DEFAULT '',
        private_serial_is_tail_only INTEGER NOT NULL DEFAULT 0,
        private_serial_masked TEXT,
        confidential_evidence TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT,
        processing_status TEXT NOT NULL DEFAULT 'ready',
        processing_error TEXT,
        location_json TEXT NOT NULL,
        public_location_json TEXT,
        private_location_details TEXT NOT NULL DEFAULT '',
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        status TEXT NOT NULL,
        image_key TEXT,
        image_mime_type TEXT,
        extracted_json TEXT,
        fingerprint_json TEXT,
        embedding_json TEXT NOT NULL,
        workflow_trace_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_items_type_status ON items(type, status);
      CREATE INDEX IF NOT EXISTS idx_items_reporter ON items(reporter_id);
      CREATE INDEX IF NOT EXISTS idx_items_idempotency ON items(reporter_id, idempotency_key);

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
        ambiguity_detected INTEGER NOT NULL DEFAULT 0,
        ambiguity_reason TEXT,
        competing_match_ids_json TEXT NOT NULL DEFAULT '[]',
        conflict_detected INTEGER NOT NULL DEFAULT 0,
        conflicting_match_ids_json TEXT NOT NULL DEFAULT '[]',
        fraud_risk TEXT NOT NULL DEFAULT 'low',
        fraud_signals_json TEXT NOT NULL DEFAULT '[]',
        additional_evidence_requested INTEGER NOT NULL DEFAULT 0,
        additional_evidence_prompt TEXT,
        additional_evidence_entries_json TEXT NOT NULL DEFAULT '[]',
        manual_review_reason TEXT,
        resolution_status TEXT NOT NULL DEFAULT 'pending',
        verification_questions_json TEXT NOT NULL,
        claimant_answers_json TEXT NOT NULL,
        verification_evaluation_json TEXT,
        safe_meetup_suggestion TEXT,
        private_recovery_location_json TEXT,
        recovery_issued_to_user_id TEXT,
        recovery_pin_hash TEXT,
        recovery_pin_sealed TEXT,
        recovery_token_id TEXT,
        recovery_token_signed TEXT,
        recovery_expires_at TEXT,
        recovery_used_at TEXT,
        pin_failed_attempts INTEGER NOT NULL DEFAULT 0,
        recovered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(lost_item_id, found_item_id)
      );

      CREATE INDEX IF NOT EXISTS idx_matches_reporters ON matches(lost_reporter_id, found_reporter_id);
      CREATE INDEX IF NOT EXISTS idx_matches_found_item ON matches(found_item_id);
      CREATE INDEX IF NOT EXISTS idx_matches_lost_item ON matches(lost_item_id);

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

      CREATE TABLE IF NOT EXISTS agent_decisions (
        id TEXT PRIMARY KEY,
        item_id TEXT,
        match_id TEXT,
        agent_name TEXT NOT NULL,
        action TEXT NOT NULL,
        outcome TEXT NOT NULL,
        reasoning TEXT NOT NULL,
        signals_json TEXT NOT NULL,
        actor_user_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_decisions_match ON agent_decisions(match_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_decisions_item ON agent_decisions(item_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS claim_attempts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT,
        action TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_claim_attempts_user ON claim_attempts(user_id, created_at DESC);
    `);

    this.ensureColumn('items', 'private_serial_normalized', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('items', 'private_serial_is_tail_only', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('items', 'private_serial_masked', 'TEXT');
    this.ensureColumn('items', 'confidential_evidence', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('items', 'idempotency_key', 'TEXT');
    this.ensureColumn('items', 'processing_status', "TEXT NOT NULL DEFAULT 'ready'");
    this.ensureColumn('items', 'processing_error', 'TEXT');
    this.ensureColumn('items', 'fingerprint_json', 'TEXT');
    this.ensureColumn('items', 'public_location_json', 'TEXT');
    this.ensureColumn('items', 'private_location_details', "TEXT NOT NULL DEFAULT ''");

    this.ensureColumn('matches', 'ambiguity_detected', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('matches', 'ambiguity_reason', 'TEXT');
    this.ensureColumn('matches', 'competing_match_ids_json', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('matches', 'conflict_detected', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('matches', 'conflicting_match_ids_json', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('matches', 'fraud_risk', "TEXT NOT NULL DEFAULT 'low'");
    this.ensureColumn('matches', 'fraud_signals_json', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('matches', 'additional_evidence_requested', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('matches', 'additional_evidence_prompt', 'TEXT');
    this.ensureColumn('matches', 'additional_evidence_entries_json', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('matches', 'manual_review_reason', 'TEXT');
    this.ensureColumn('matches', 'resolution_status', "TEXT NOT NULL DEFAULT 'pending'");
    this.ensureColumn('matches', 'recovery_used_at', 'TEXT');
    this.ensureColumn('matches', 'pin_failed_attempts', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('matches', 'private_recovery_location_json', 'TEXT');
  }

  private ensureColumn(table: 'items' | 'matches', column: string, definition: string): void {
    const db = this.getDb();
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  }

  private runInTransaction<T>(fn: () => T): T {
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const res = fn();
      db.exec('COMMIT');
      return res;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  async createUser(user: UserRecord): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role, is_demo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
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
      privateSerialNormalized: row.private_serial_normalized
        ? String(row.private_serial_normalized)
        : '',
      privateSerialIsTailOnly: Number(row.private_serial_is_tail_only ?? 0) === 1,
      privateSerialMasked: row.private_serial_masked
        ? String(row.private_serial_masked)
        : null,
      confidentialEvidence: row.confidential_evidence
        ? String(row.confidential_evidence)
        : '',
      idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
      processingStatus:
        row.processing_status === 'perception_failed'
          ? 'perception_failed'
          : row.processing_status === 'matching_failed'
            ? 'matching_failed'
            : 'ready',
      processingError: row.processing_error ? String(row.processing_error) : null,
      location: JSON.parse(String(row.location_json)),
      publicLocation: row.public_location_json
        ? (JSON.parse(String(row.public_location_json)) as GeoLocation)
        : null,
      privateLocationDetails: row.private_location_details
        ? String(row.private_location_details)
        : '',
      occurredAt: String(row.occurred_at),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      status: String(row.status) as ItemRecord['status'],
      imageKey: row.image_key ? String(row.image_key) : null,
      imageMimeType: row.image_mime_type ? String(row.image_mime_type) : null,
      extracted: row.extracted_json ? JSON.parse(String(row.extracted_json)) : null,
      fingerprint: row.fingerprint_json ? JSON.parse(String(row.fingerprint_json)) : null,
      embedding: JSON.parse(String(row.embedding_json)),
      workflowTrace: JSON.parse(String(row.workflow_trace_json)),
    };
  }

  private saveItemSync(item: ItemRecord, isInsert: boolean): void {
    const pubLoc =
      item.publicLocation ??
      computePublicApproximateLocation({ itemId: item.id, location: item.location });
    if (isInsert) {
      this.getDb()
        .prepare(
          `INSERT INTO items (
            id, reporter_id, reporter_name, type, title, category, description,
            private_notes, private_serial_normalized, private_serial_is_tail_only,
            private_serial_masked, confidential_evidence, idempotency_key,
            processing_status, processing_error,
            location_json, public_location_json, private_location_details,
            occurred_at, created_at, updated_at,
            status, image_key, image_mime_type, extracted_json, fingerprint_json,
            embedding_json, workflow_trace_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          item.privateSerialNormalized,
          item.privateSerialIsTailOnly ? 1 : 0,
          item.privateSerialMasked,
          item.confidentialEvidence,
          item.idempotencyKey,
          item.processingStatus,
          item.processingError,
          JSON.stringify(item.location),
          JSON.stringify(pubLoc),
          item.privateLocationDetails ?? '',
          item.occurredAt,
          item.createdAt,
          item.updatedAt,
          item.status,
          item.imageKey,
          item.imageMimeType,
          item.extracted ? JSON.stringify(item.extracted) : null,
          item.fingerprint ? JSON.stringify(item.fingerprint) : null,
          JSON.stringify(item.embedding),
          JSON.stringify(item.workflowTrace),
        );
      return;
    }

    this.getDb()
      .prepare(
        `UPDATE items SET
          title = ?, category = ?, description = ?, private_notes = ?,
          private_serial_normalized = ?, private_serial_is_tail_only = ?,
          private_serial_masked = ?, confidential_evidence = ?,
          processing_status = ?, processing_error = ?,
          location_json = ?, public_location_json = ?, private_location_details = ?,
          occurred_at = ?, updated_at = ?, status = ?,
          image_key = ?, image_mime_type = ?, extracted_json = ?, fingerprint_json = ?,
          embedding_json = ?, workflow_trace_json = ?
         WHERE id = ? AND status NOT IN ('closed', 'recovered')`,
      )
      .run(
        item.title,
        item.category,
        item.description,
        item.privateNotes,
        item.privateSerialNormalized,
        item.privateSerialIsTailOnly ? 1 : 0,
        item.privateSerialMasked,
        item.confidentialEvidence,
        item.processingStatus,
        item.processingError,
        JSON.stringify(item.location),
        JSON.stringify(pubLoc),
        item.privateLocationDetails ?? '',
        item.occurredAt,
        item.updatedAt,
        item.status,
        item.imageKey,
        item.imageMimeType,
        item.extracted ? JSON.stringify(item.extracted) : null,
        item.fingerprint ? JSON.stringify(item.fingerprint) : null,
        JSON.stringify(item.embedding),
        JSON.stringify(item.workflowTrace),
        item.id,
      );
  }

  async createItem(item: ItemRecord): Promise<void> {
    this.saveItemSync(item, true);
  }

  async updateItem(item: ItemRecord): Promise<void> {
    this.saveItemSync(item, false);
  }

  async getItemById(id: string): Promise<ItemRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM items WHERE id = ? LIMIT 1')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapItemRow(row) : null;
  }

  async findItemByIdempotencyKey(
    reporterId: string,
    idempotencyKey: string,
  ): Promise<ItemRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM items WHERE reporter_id = ? AND idempotency_key = ? LIMIT 1')
      .get(reporterId, idempotencyKey) as Record<string, unknown> | undefined;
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

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.getDb()
      .prepare(`SELECT * FROM items ${where} ORDER BY created_at DESC`)
      .all(...params) as Record<string, unknown>[];

    let items = rows.map((r) => this.mapItemRow(r));
    if (filter.query && filter.query.trim()) {
      const q = filter.query.trim().toLowerCase();
      // R01: Search strictly against approved public fields (never privateProofCues/privateNotes)
      items = items.filter((item) => buildPublicSearchText(item).includes(q));
    }
    if (
      typeof filter.nearLat === 'number' &&
      Number.isFinite(filter.nearLat) &&
      typeof filter.nearLng === 'number' &&
      Number.isFinite(filter.nearLng)
    ) {
      const maxRadiusKm =
        typeof filter.radiusKm === 'number' && Number.isFinite(filter.radiusKm)
          ? filter.radiusKm
          : 50;
      const nearLat = filter.nearLat;
      const nearLng = filter.nearLng;
      items = items
        .map((item) => {
          const pubLoc =
            item.publicLocation ??
            computePublicApproximateLocation({ itemId: item.id, location: item.location });
          const dist = haversineDistanceKm(nearLat, nearLng, pubLoc.lat, pubLoc.lng);
          return { item, dist };
        })
        .filter((x) => x.dist <= maxRadiusKm)
        .sort((a, b) => a.dist - b.dist)
        .map((x) => x.item);
    }
    return items;
  }

  async listOpenOppositeItems(sourceType: ItemType): Promise<ItemRecord[]> {
    const opposite: ItemType = sourceType === 'lost' ? 'found' : 'lost';
    const rows = this.getDb()
      .prepare(
        `SELECT * FROM items
         WHERE type = ? AND status IN ('open', 'matched', 'needs_review')
         ORDER BY created_at DESC`,
      )
      .all(opposite) as Record<string, unknown>[];
    return rows.map((r) => this.mapItemRow(r));
  }

  async listOpenOppositeItemsNearby(
    sourceType: ItemType,
    originLat: number,
    originLng: number,
    maxRadiusKm: number,
  ): Promise<NearbyCandidateRecord[]> {
    const items = await this.listOpenOppositeItems(sourceType);
    return items
      .map((item) => ({
        item,
        distanceKm: haversineDistanceKm(
          originLat,
          originLng,
          item.location.lat,
          item.location.lng,
        ),
      }))
      .filter((entry) => entry.distanceKm <= maxRadiusKm)
      .sort((a, b) => a.distanceKm - b.distanceKm);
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
      ambiguityDetected: Number(row.ambiguity_detected) === 1,
      ambiguityReason: row.ambiguity_reason ? String(row.ambiguity_reason) : null,
      competingMatchIds: JSON.parse(String(row.competing_match_ids_json || '[]')),
      conflictDetected: Number(row.conflict_detected) === 1,
      conflictingMatchIds: JSON.parse(String(row.conflicting_match_ids_json || '[]')),
      fraudRisk: (row.fraud_risk ? String(row.fraud_risk) : 'low') as MatchRecord['fraudRisk'],
      fraudSignals: JSON.parse(String(row.fraud_signals_json || '[]')),
      additionalEvidenceRequested: Number(row.additional_evidence_requested) === 1,
      additionalEvidencePrompt: row.additional_evidence_prompt
        ? String(row.additional_evidence_prompt)
        : null,
      additionalEvidenceEntries: JSON.parse(
        String(row.additional_evidence_entries_json || '[]'),
      ),
      manualReviewReason: row.manual_review_reason
        ? String(row.manual_review_reason)
        : null,
      resolutionStatus: (row.resolution_status
        ? String(row.resolution_status)
        : 'pending') as MatchRecord['resolutionStatus'],
      verificationQuestions: JSON.parse(String(row.verification_questions_json)),
      claimantAnswers: JSON.parse(String(row.claimant_answers_json)),
      verificationEvaluation: row.verification_evaluation_json
        ? JSON.parse(String(row.verification_evaluation_json))
        : null,
      safeMeetupSuggestion: row.safe_meetup_suggestion
        ? String(row.safe_meetup_suggestion)
        : null,
      privateRecoveryLocation: row.private_recovery_location_json
        ? (JSON.parse(String(row.private_recovery_location_json)) as RecoveryLocation)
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
      recoveryUsedAt: row.recovery_used_at ? String(row.recovery_used_at) : null,
      pinFailedAttempts: Number(row.pin_failed_attempts ?? 0),
      recoveredAt: row.recovered_at ? String(row.recovered_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private updateMatchSync(match: MatchRecord): void {
    this.getDb()
      .prepare(
        `UPDATE matches SET
          status = ?, scores_json = ?, detective_reasoning = ?,
          shared_traits_json = ?, discrepancies_json = ?,
          ambiguity_detected = ?, ambiguity_reason = ?, competing_match_ids_json = ?,
          conflict_detected = ?, conflicting_match_ids_json = ?,
          fraud_risk = ?, fraud_signals_json = ?,
          additional_evidence_requested = ?, additional_evidence_prompt = ?, additional_evidence_entries_json = ?,
          manual_review_reason = ?, resolution_status = ?,
          verification_questions_json = ?, claimant_answers_json = ?,
          verification_evaluation_json = ?, safe_meetup_suggestion = ?,
          private_recovery_location_json = ?,
          recovery_issued_to_user_id = ?, recovery_pin_hash = ?,
          recovery_pin_sealed = ?, recovery_token_id = ?,
          recovery_token_signed = ?, recovery_expires_at = ?,
          recovery_used_at = ?, pin_failed_attempts = ?,
          recovered_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        match.status,
        JSON.stringify(match.scores),
        match.detectiveReasoning,
        JSON.stringify(match.sharedTraits),
        JSON.stringify(match.discrepancies),
        match.ambiguityDetected ? 1 : 0,
        match.ambiguityReason,
        JSON.stringify(match.competingMatchIds),
        match.conflictDetected ? 1 : 0,
        JSON.stringify(match.conflictingMatchIds),
        match.fraudRisk,
        JSON.stringify(match.fraudSignals),
        match.additionalEvidenceRequested ? 1 : 0,
        match.additionalEvidencePrompt,
        JSON.stringify(match.additionalEvidenceEntries),
        match.manualReviewReason,
        match.resolutionStatus,
        JSON.stringify(match.verificationQuestions),
        JSON.stringify(match.claimantAnswers),
        match.verificationEvaluation ? JSON.stringify(match.verificationEvaluation) : null,
        match.safeMeetupSuggestion,
        match.privateRecoveryLocation ? JSON.stringify(match.privateRecoveryLocation) : null,
        match.recoveryIssuedToUserId,
        match.recoveryPinHash,
        match.recoveryPinSealed,
        match.recoveryTokenId,
        match.recoveryTokenSigned,
        match.recoveryExpiresAt,
        match.recoveryUsedAt,
        match.pinFailedAttempts,
        match.recoveredAt,
        match.updatedAt,
        match.id,
      );
  }

  private createMatchSync(match: MatchRecord): void {
    this.getDb()
      .prepare(
        `INSERT INTO matches (
          id, lost_item_id, found_item_id, lost_reporter_id, found_reporter_id,
          status, scores_json, detective_reasoning, shared_traits_json, discrepancies_json,
          ambiguity_detected, ambiguity_reason, competing_match_ids_json,
          conflict_detected, conflicting_match_ids_json,
          fraud_risk, fraud_signals_json,
          additional_evidence_requested, additional_evidence_prompt, additional_evidence_entries_json,
          manual_review_reason, resolution_status,
          verification_questions_json, claimant_answers_json, verification_evaluation_json,
          safe_meetup_suggestion, private_recovery_location_json,
          recovery_issued_to_user_id, recovery_pin_hash,
          recovery_pin_sealed, recovery_token_id, recovery_token_signed,
          recovery_expires_at, recovery_used_at, pin_failed_attempts,
          recovered_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        match.ambiguityDetected ? 1 : 0,
        match.ambiguityReason,
        JSON.stringify(match.competingMatchIds),
        match.conflictDetected ? 1 : 0,
        JSON.stringify(match.conflictingMatchIds),
        match.fraudRisk,
        JSON.stringify(match.fraudSignals),
        match.additionalEvidenceRequested ? 1 : 0,
        match.additionalEvidencePrompt,
        JSON.stringify(match.additionalEvidenceEntries),
        match.manualReviewReason,
        match.resolutionStatus,
        JSON.stringify(match.verificationQuestions),
        JSON.stringify(match.claimantAnswers),
        match.verificationEvaluation ? JSON.stringify(match.verificationEvaluation) : null,
        match.safeMeetupSuggestion,
        match.privateRecoveryLocation ? JSON.stringify(match.privateRecoveryLocation) : null,
        match.recoveryIssuedToUserId,
        match.recoveryPinHash,
        match.recoveryPinSealed,
        match.recoveryTokenId,
        match.recoveryTokenSigned,
        match.recoveryExpiresAt,
        match.recoveryUsedAt,
        match.pinFailedAttempts,
        match.recoveredAt,
        match.createdAt,
        match.updatedAt,
      );
  }

  async createMatch(match: MatchRecord): Promise<void> {
    this.runInTransaction(() => {
      const rows = this.getDb().prepare('SELECT status FROM items WHERE id IN (?, ?)').all(match.lostItemId, match.foundItemId) as {status: string}[];
      if (rows.some((r) => r.status === 'closed' || r.status === 'recovered')) throw new AdmissionError('Cannot match a closed or recovered report.');
      this.createMatchSync(match);
    });
  }

  async updateMatch(match: MatchRecord): Promise<void> {
    this.updateMatchSync(match);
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

  async listMatchesForFoundItem(foundItemId: string): Promise<MatchRecord[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM matches WHERE found_item_id = ? ORDER BY updated_at DESC')
      .all(foundItemId) as Record<string, unknown>[];
    return rows.map((r) => this.mapMatchRow(r));
  }

  async listMatchesForLostItem(lostItemId: string): Promise<MatchRecord[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM matches WHERE lost_item_id = ? ORDER BY updated_at DESC')
      .all(lostItemId) as Record<string, unknown>[];
    return rows.map((r) => this.mapMatchRow(r));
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

  async approveRecoveryAtomic(params: {
    matchId: string;
    reviewerId: string;
    reviewerName: string;
    isSteward: boolean;
    renewOnly: boolean;
    manualReviewReason?: string | null;
    safeMeetupSuggestion?: string | null;
    privateRecoveryLocation?: RecoveryLocation | null;
    recoveryPinHash: string;
    recoveryPinSealed: string;
    recoveryTokenId: string;
    recoveryTokenSigned: string;
    recoveryExpiresAt: string;
    nowIso: string;
  }): Promise<AtomicApproveOutcome> {
    return this.runInTransaction(() => {
      const db = this.getDb();
      const matchRow = db
        .prepare('SELECT * FROM matches WHERE id = ? LIMIT 1')
        .get(params.matchId) as Record<string, unknown> | undefined;
      if (!matchRow) {
        return { ok: false, statusCode: 404, error: 'Match case not found.' };
      }
      const match = this.mapMatchRow(matchRow);

      if (match.foundReporterId !== params.reviewerId && !params.isSteward) {
        return {
          ok: false,
          statusCode: 403,
          error: 'Only the finder or an authorized human steward/admin can approve recovery.',
        };
      }

      if (match.status === 'recovered' || match.recoveryUsedAt) {
        return { ok: false, statusCode: 409, error: 'This match has already been recovered.' };
      }
      if (match.status === 'dismissed' || match.resolutionStatus === 'resolved_rejected') {
        return {
          ok: false,
          statusCode: 409,
          error: 'Dismissed or rejected matches cannot be approved for recovery.',
        };
      }

      const lostRow = db
        .prepare('SELECT * FROM items WHERE id = ? LIMIT 1')
        .get(match.lostItemId) as Record<string, unknown> | undefined;
      const foundRow = db
        .prepare('SELECT * FROM items WHERE id = ? LIMIT 1')
        .get(match.foundItemId) as Record<string, unknown> | undefined;
      if (!lostRow || !foundRow) {
        return { ok: false, statusCode: 404, error: 'Associated lost/found items missing.' };
      }
      const lostItem = this.mapItemRow(lostRow);
      const foundItem = this.mapItemRow(foundRow);

      if (
        lostItem.status === 'recovered' ||
        lostItem.status === 'closed' ||
        foundItem.status === 'recovered' ||
        foundItem.status === 'closed'
      ) {
        return {
          ok: false,
          statusCode: 409,
          error: 'An associated item is already recovered or closed and cannot start a new recovery.',
        };
      }

      if (params.renewOnly) {
        if (match.status !== 'approved_for_recovery') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Handover code renewal is only allowed for approved recovery cases.',
          };
        }
      } else {
        if (match.status === 'approved_for_recovery') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Match is already approved for recovery. Use renew-code if the PIN expired.',
          };
        }

        // Check neither item already has another active approved_for_recovery match
        const activeConflicts = (
          db
            .prepare(
              `SELECT * FROM matches
               WHERE (found_item_id = ? OR lost_item_id = ?)
                 AND id != ?
                 AND status IN ('approved_for_recovery', 'recovered')`,
            )
            .all(match.foundItemId, match.lostItemId, match.id) as Record<string, unknown>[]
        ).map((r) => this.mapMatchRow(r));

        if (activeConflicts.length > 0) {
          return {
            ok: false,
            statusCode: 409,
            error: 'Another match already holds an active or completed recovery for one of these items.',
          };
        }

        // R06: Enforce steward-only approval on ALL escalated cases (conflict, ambiguity, fraud, manual review)
        const escalated =
          match.conflictDetected ||
          match.ambiguityDetected ||
          match.fraudRisk === 'high' ||
          match.status === 'manual_review_required' ||
          match.resolutionStatus === 'unresolved_manual_review';

        if (escalated && !params.isSteward) {
          return {
            ok: false,
            statusCode: 403,
            error:
              'This escalated case (conflict, ambiguity, high fraud risk, or manual review) requires Steward/Admin verification.',
          };
        }

        if (!params.isSteward && match.claimantAnswers.length === 0) {
          return {
            ok: false,
            statusCode: 400,
            error: 'Claimant must answer verification questions before approval.',
          };
        }
        if (!params.isSteward && match.status !== 'verification_passed') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Finder can only approve after ownership verification has passed; otherwise route to Steward manual review.',
          };
        }
      }

      const dismissedSiblings: MatchRecord[] = [];
      if (!params.renewOnly) {
        const siblingRows = db
          .prepare(
            `SELECT * FROM matches
             WHERE (found_item_id = ? OR lost_item_id = ?)
               AND id != ?
               AND status NOT IN ('dismissed', 'recovered')`,
          )
          .all(match.foundItemId, match.lostItemId, match.id) as Record<string, unknown>[];

        for (const sRow of siblingRows) {
          const sib = this.mapMatchRow(sRow);
          const dismissed: MatchRecord = {
            ...sib,
            status: 'dismissed',
            resolutionStatus: 'resolved_rejected',
            manualReviewReason: `Competing claim closed in favor of approved recovery (${params.reviewerName}).`,
            updatedAt: params.nowIso,
          };
          this.updateMatchSync(dismissed);
          dismissedSiblings.push(dismissed);
        }
      }

      const updatedMatch: MatchRecord = {
        ...match,
        status: 'approved_for_recovery',
        resolutionStatus: 'resolved_approved',
        manualReviewReason:
          params.manualReviewReason !== undefined
            ? params.manualReviewReason
            : match.manualReviewReason,
        safeMeetupSuggestion:
          params.safeMeetupSuggestion ?? match.safeMeetupSuggestion,
        privateRecoveryLocation:
          params.privateRecoveryLocation !== undefined
            ? params.privateRecoveryLocation
            : match.privateRecoveryLocation ?? null,
        recoveryIssuedToUserId: match.lostReporterId,
        recoveryPinHash: params.recoveryPinHash,
        recoveryPinSealed: params.recoveryPinSealed,
        recoveryTokenId: params.recoveryTokenId,
        recoveryTokenSigned: params.recoveryTokenSigned,
        recoveryExpiresAt: params.recoveryExpiresAt,
        recoveryUsedAt: null,
        pinFailedAttempts: 0,
        updatedAt: params.nowIso,
      };
      this.updateMatchSync(updatedMatch);

      for (const it of [lostItem, foundItem]) {
        const updatedTrace = it.workflowTrace.map((step) =>
          step.stage === 'verification_agent'
            ? {
                ...step,
                status: 'completed' as const,
                completedAt: params.nowIso,
                summary: `Ownership approved via human-in-the-loop review by ${params.reviewerName}.`,
              }
            : step,
        );
        this.saveItemSync(
          {
            ...it,
            status: 'recovery_pending',
            updatedAt: params.nowIso,
            workflowTrace: updatedTrace,
          },
          false,
        );
      }

      return { ok: true, match: updatedMatch, dismissedSiblings };
    });
  }

  async completeRecoveryAtomic(params: {
    matchId: string;
    verifierId: string;
    isSteward: boolean;
    nowIso: string;
    maxPinAttempts: number;
    verifyPin: (match: MatchRecord) => boolean;
    verifyToken?: (match: MatchRecord) => boolean;
  }): Promise<AtomicRedeemOutcome> {
    return this.runInTransaction(() => {
      const db = this.getDb();
      const matchRow = db
        .prepare('SELECT * FROM matches WHERE id = ? LIMIT 1')
        .get(params.matchId) as Record<string, unknown> | undefined;
      if (!matchRow) {
        return {
          ok: false,
          reason: 'not_found',
          statusCode: 404,
          error: 'Match case not found.',
        };
      }
      const match = this.mapMatchRow(matchRow);

      if (match.foundReporterId !== params.verifierId && !params.isSteward) {
        return {
          ok: false,
          reason: 'forbidden',
          statusCode: 403,
          error: 'Only the finder or an authorized steward can finalize item handoff.',
        };
      }

      if (match.recoveryUsedAt || match.status === 'recovered') {
        return {
          ok: false,
          reason: 'already_consumed',
          statusCode: 409,
          error: 'Single-use handover code has already been redeemed for this recovery.',
        };
      }

      if (match.status !== 'approved_for_recovery') {
        return {
          ok: false,
          reason: 'invalid_state',
          statusCode: 409,
          error: 'Match must be approved via human verification before redeeming the handover code.',
        };
      }

      if (!match.recoveryPinHash || !match.recoveryExpiresAt) {
        return {
          ok: false,
          reason: 'invalid_state',
          statusCode: 409,
          error: 'Recovery handover code metadata missing or invalidated.',
        };
      }

      if (new Date(match.recoveryExpiresAt).getTime() <= new Date(params.nowIso).getTime()) {
        return {
          ok: false,
          reason: 'expired',
          statusCode: 410,
          error: 'Recovery handover code has expired. Please renew the handover code.',
        };
      }

      if (params.verifyToken && !params.verifyToken(match)) {
        return {
          ok: false,
          reason: 'invalid_token',
          statusCode: 403,
          error: 'Invalid or expired signed recovery token.',
        };
      }

      const lostRow = db
        .prepare('SELECT * FROM items WHERE id = ? LIMIT 1')
        .get(match.lostItemId) as Record<string, unknown> | undefined;
      const foundRow = db
        .prepare('SELECT * FROM items WHERE id = ? LIMIT 1')
        .get(match.foundItemId) as Record<string, unknown> | undefined;
      if (!lostRow || !foundRow) {
        return {
          ok: false,
          reason: 'invalid_state',
          statusCode: 404,
          error: 'Associated lost/found items missing.',
        };
      }
      const lostItem = this.mapItemRow(lostRow);
      const foundItem = this.mapItemRow(foundRow);

      if (lostItem.status === 'recovered' || foundItem.status === 'recovered') {
        return {
          ok: false,
          reason: 'already_consumed',
          statusCode: 409,
          error: 'One of the associated items has already been recovered.',
        };
      }

      if (!params.verifyPin(match)) {
        const nextAttempts = match.pinFailedAttempts + 1;
        const locked = nextAttempts >= params.maxPinAttempts;
        const failedMatch: MatchRecord = {
          ...match,
          pinFailedAttempts: nextAttempts,
          status: locked ? 'manual_review_required' : match.status,
          resolutionStatus: locked ? 'unresolved_manual_review' : match.resolutionStatus,
          fraudRisk: locked ? 'high' : match.fraudRisk,
          fraudSignals: locked
            ? Array.from(
                new Set([
                  ...match.fraudSignals,
                  `Single-use handover code brute-force lockout after ${nextAttempts} wrong PIN attempts.`,
                ]),
              )
            : match.fraudSignals,
          recoveryPinHash: locked ? null : match.recoveryPinHash,
          recoveryPinSealed: locked ? null : match.recoveryPinSealed,
          manualReviewReason: locked
            ? 'Handover code invalidated after 3 wrong PIN attempts; escalated to admin review.'
            : match.manualReviewReason,
          updatedAt: params.nowIso,
        };
        this.updateMatchSync(failedMatch);
        return {
          ok: false,
          reason: 'invalid_pin',
          statusCode: 403,
          attempts: nextAttempts,
          locked,
          match: failedMatch,
          error: locked
            ? 'Handover code invalidated after too many failed attempts. Case routed to manual review.'
            : `Incorrect 6-digit handover code (${nextAttempts}/${params.maxPinAttempts} attempts).`,
        };
      }

      const completed: MatchRecord = {
        ...match,
        status: 'recovered',
        resolutionStatus: 'resolved_approved',
        recoveryUsedAt: params.nowIso,
        recoveredAt: params.nowIso,
        recoveryPinHash: null,
        recoveryPinSealed: null,
        updatedAt: params.nowIso,
      };
      this.updateMatchSync(completed);

      for (const item of [lostItem, foundItem]) {
        const updatedTrace = item.workflowTrace.map((step) =>
          step.stage === 'recovery_agent'
            ? {
                ...step,
                status: 'completed' as const,
                completedAt: params.nowIso,
                toolsInvoked: ['single_use_pin_hmac', 'handoff_ledger'],
                summary:
                  'Item Successfully Reclaimed — single-use handover code verified and invalidated.',
              }
            : step,
        );
        this.saveItemSync(
          {
            ...item,
            status: 'recovered',
            updatedAt: params.nowIso,
            workflowTrace: updatedTrace,
          },
          false,
        );
      }

      // Close any leftover matches referencing the recovered lost/found items
      const lingering = db
        .prepare(
          `SELECT * FROM matches
           WHERE (found_item_id = ? OR lost_item_id = ?)
             AND id != ?
             AND status NOT IN ('dismissed', 'recovered')`,
        )
        .all(match.foundItemId, match.lostItemId, match.id) as Record<string, unknown>[];
      for (const row of lingering) {
        const sib = this.mapMatchRow(row);
        this.updateMatchSync({
          ...sib,
          status: 'dismissed',
          resolutionStatus: 'resolved_rejected',
          manualReviewReason: 'Item was recovered under another verified match.',
          updatedAt: params.nowIso,
        });
      }

      return { ok: true, match: completed };
    });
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

  private mapDecisionRow(row: Record<string, unknown>): AgentDecisionRecord {
    return {
      id: String(row.id),
      itemId: row.item_id ? String(row.item_id) : null,
      matchId: row.match_id ? String(row.match_id) : null,
      agentName: String(row.agent_name),
      action: String(row.action),
      outcome: String(row.outcome) as AgentDecisionRecord['outcome'],
      reasoning: String(row.reasoning),
      signals: JSON.parse(String(row.signals_json || '{}')),
      actorUserId: row.actor_user_id ? String(row.actor_user_id) : null,
      createdAt: String(row.created_at),
    };
  }

  async recordDecision(decision: AgentDecisionRecord): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT INTO agent_decisions (
          id, item_id, match_id, agent_name, action, outcome, reasoning, signals_json, actor_user_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        decision.id,
        decision.itemId,
        decision.matchId,
        decision.agentName,
        decision.action,
        decision.outcome,
        decision.reasoning,
        JSON.stringify(decision.signals),
        decision.actorUserId,
        decision.createdAt,
      );
  }

  async listDecisionsForMatch(matchId: string): Promise<AgentDecisionRecord[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM agent_decisions WHERE match_id = ? ORDER BY created_at ASC')
      .all(matchId) as Record<string, unknown>[];
    return rows.map((r) => this.mapDecisionRow(r));
  }

  async listDecisionsForItem(itemId: string): Promise<AgentDecisionRecord[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM agent_decisions WHERE item_id = ? ORDER BY created_at ASC')
      .all(itemId) as Record<string, unknown>[];
    return rows.map((r) => this.mapDecisionRow(r));
  }

  async listRecentDecisions(limit = 100): Promise<AgentDecisionRecord[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM agent_decisions ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapDecisionRow(r));
  }

  private recordClaimAttemptSync(attempt: ClaimAttemptRecord): void {
    this.getDb()
      .prepare(
        `INSERT INTO claim_attempts (id, user_id, match_id, action, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(attempt.id, attempt.userId, attempt.matchId, attempt.action, attempt.createdAt);
  }

  async recordClaimAttempt(attempt: ClaimAttemptRecord): Promise<void> {
    this.recordClaimAttemptSync(attempt);
  }

  async acceptReportAtomic(item: ItemRecord, requestHash: string) {
    return this.runInTransaction(() => {
      const db = this.getDb();
      if (item.idempotencyKey) {
        const prior = db.prepare('SELECT * FROM report_requests WHERE reporter_id = ? AND idempotency_key = ?')
          .get(item.reporterId, item.idempotencyKey) as {request_hash: string; item_id: string} | undefined;
        if (prior) {
          if (prior.request_hash !== requestHash) throw new AdmissionError('Idempotency key was used with different report content. Use a new key.');
          const row = db.prepare('SELECT * FROM items WHERE id = ?').get(prior.item_id) as Record<string, unknown> | undefined;
          if (!row) throw new AdmissionError('Prior report is unavailable. Use a new idempotency key.');
          return { item: this.mapItemRow(row), deduplicated: true };
        }
        const legacy = db.prepare('SELECT id FROM items WHERE reporter_id = ? AND idempotency_key = ?').get(item.reporterId, item.idempotencyKey);
        if (legacy) throw new AdmissionError('This legacy idempotency key has no request hash. Use a new key.');
        db.prepare('INSERT INTO report_requests VALUES (?, ?, ?, ?)').run(item.reporterId, item.idempotencyKey, requestHash, item.id);
      }
      this.saveItemSync(item, true);
      return { item, deduplicated: false };
    });
  }

  async commitDirectClaimAtomic(input: {foundItemId: string; attempt: ClaimAttemptRecord; item: ItemRecord | null; match: MatchRecord | null}): Promise<void> {
    this.runInTransaction(() => {
      const db = this.getDb();
      const row = db.prepare('SELECT * FROM items WHERE id = ?').get(input.foundItemId) as Record<string, unknown> | undefined;
      const found = row ? this.mapItemRow(row) : null;
      const matches = (db.prepare('SELECT * FROM matches WHERE found_item_id = ?').all(input.foundItemId) as Record<string, unknown>[]).map((r) => this.mapMatchRow(r));
      const attempts = (db.prepare('SELECT * FROM claim_attempts WHERE user_id = ?').all(input.attempt.userId) as Record<string, unknown>[]).map((r) => ({
        id: String(r.id), userId: String(r.user_id), matchId: r.match_id ? String(r.match_id) : null,
        action: String(r.action) as ClaimAttemptRecord['action'], createdAt: String(r.created_at),
      }));
      assertClaimAdmission(found, input.attempt.userId, matches, attempts);
      if (input.item && input.match) {
        const others = reconcileClaimConflicts(input.match, matches);
        this.saveItemSync(input.item, true);
        this.createMatchSync(input.match);
        others.forEach((m) => this.updateMatchSync(m));
        if (others.length && found) this.saveItemSync({...found, status: 'needs_review', updatedAt: input.match.updatedAt}, false);
      }
      this.recordClaimAttemptSync({...input.attempt, createdAt: new Date().toISOString()});
    });
  }

  async listClaimAttemptsForUser(userId: string): Promise<ClaimAttemptRecord[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM claim_attempts WHERE user_id = ? ORDER BY created_at DESC LIMIT 200')
      .all(userId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      matchId: row.match_id ? String(row.match_id) : null,
      action: String(row.action) as ClaimAttemptRecord['action'],
      createdAt: String(row.created_at),
    }));
  }
}