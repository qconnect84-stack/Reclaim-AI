import { Firestore } from '@google-cloud/firestore';
import { Storage } from '@google-cloud/storage';
import path from 'node:path';
import type { ItemType, NotificationItem, UserPublic } from '../../shared/schemas.js';
import type {
  ItemListFilter,
  ItemRecord,
  MatchRecord,
  MediaStore,
  Repository,
  UserRecord,
} from './repository.js';

export class GcsMediaStore implements MediaStore {
  private readonly storage: Storage;
  private readonly bucketName: string;

  constructor(bucketName: string, projectId?: string | null) {
    this.storage = new Storage(projectId ? { projectId } : {});
    this.bucketName = bucketName;
  }

  private safeObjectName(key: string): string {
    const clean = path.basename(key);
    if (!clean || clean !== key) {
      throw new Error('Invalid GCS media key');
    }
    return `items/${clean}`;
  }

  async saveImage(key: string, buffer: Buffer, mimeType: string): Promise<void> {
    const file = this.storage.bucket(this.bucketName).file(this.safeObjectName(key));
    await file.save(buffer, {
      contentType: mimeType,
      resumable: false,
      metadata: {
        cacheControl: 'private, max-age=86400',
      },
    });
  }

  async readImage(key: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const file = this.storage.bucket(this.bucketName).file(this.safeObjectName(key));
    try {
      const [exists] = await file.exists();
      if (!exists) return null;
      const [[buffer], [metadata]] = await Promise.all([file.download(), file.getMetadata()]);
      return {
        buffer,
        mimeType: metadata.contentType || 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  async deleteImage(key: string): Promise<void> {
    const file = this.storage.bucket(this.bucketName).file(this.safeObjectName(key));
    await file.delete({ ignoreNotFound: true });
  }
}

export class FirestoreRepository implements Repository {
  private readonly db: Firestore;
  private readonly prefix: string;

  constructor(projectId: string | null, prefix = 'reclaim_') {
    this.db = new Firestore(projectId ? { projectId } : {});
    this.prefix = prefix;
  }

  private col(name: 'users' | 'items' | 'matches' | 'notifications') {
    return this.db.collection(`${this.prefix}${name}`);
  }

  async init(): Promise<void> {
    // Verify connectivity early without mutating state
    await this.col('users').limit(1).get();
  }

  async close(): Promise<void> {
    await this.db.terminate();
  }

  async createUser(user: UserRecord): Promise<void> {
    await this.col('users').doc(user.id).set({
      ...user,
      email: user.email.toLowerCase(),
    });
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const snap = await this.col('users')
      .where('email', '==', email.toLowerCase())
      .limit(1)
      .get();
    const doc = snap.docs[0];
    return doc ? (doc.data() as UserRecord) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const doc = await this.col('users').doc(id).get();
    return doc.exists ? (doc.data() as UserRecord) : null;
  }

  async listDemoUsers(): Promise<UserPublic[]> {
    const snap = await this.col('users').where('isDemo', '==', true).get();
    return snap.docs.map((doc) => {
      const d = doc.data() as UserRecord;
      return {
        id: d.id,
        name: d.name,
        email: d.email,
        role: d.role,
        createdAt: d.createdAt,
      };
    });
  }

  async createItem(item: ItemRecord): Promise<void> {
    await this.col('items').doc(item.id).set(item);
  }

  async updateItem(item: ItemRecord): Promise<void> {
    await this.col('items').doc(item.id).set(item);
  }

  async getItemById(id: string): Promise<ItemRecord | null> {
    const doc = await this.col('items').doc(id).get();
    return doc.exists ? (doc.data() as ItemRecord) : null;
  }

  async listItems(filter: ItemListFilter = {}): Promise<ItemRecord[]> {
    // Query on at most one equality field so Firestore never requires manual composite indexes
    let query: FirebaseFirestore.Query = this.col('items');
    if (filter.type) {
      query = query.where('type', '==', filter.type);
    } else if (filter.reporterId) {
      query = query.where('reporterId', '==', filter.reporterId);
    }

    const snap = await query.get();
    let items = snap.docs.map((d) => d.data() as ItemRecord);

    if (filter.type && filter.reporterId) {
      items = items.filter((i) => i.reporterId === filter.reporterId);
    }
    if (filter.category) {
      items = items.filter((i) => i.category === filter.category);
    }
    if (filter.status) {
      items = items.filter((i) => i.status === filter.status);
    }

    if (filter.query && filter.query.trim()) {
      const q = filter.query.trim().toLowerCase();
      items = items.filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          JSON.stringify(item.extracted ?? {}).toLowerCase().includes(q),
      );
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listOpenOppositeItems(sourceType: ItemType): Promise<ItemRecord[]> {
    const opposite: ItemType = sourceType === 'lost' ? 'found' : 'lost';
    const snap = await this.col('items').where('type', '==', opposite).get();
    return snap.docs
      .map((d) => d.data() as ItemRecord)
      .filter((item) => item.status === 'open' || item.status === 'matched');
  }

  async createMatch(match: MatchRecord): Promise<void> {
    await this.col('matches').doc(match.id).set(match);
  }

  async updateMatch(match: MatchRecord): Promise<void> {
    await this.col('matches').doc(match.id).set(match);
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    const doc = await this.col('matches').doc(id).get();
    return doc.exists ? (doc.data() as MatchRecord) : null;
  }

  async findMatchByItemPair(lostItemId: string, foundItemId: string): Promise<MatchRecord | null> {
    const snap = await this.col('matches')
      .where('lostItemId', '==', lostItemId)
      .where('foundItemId', '==', foundItemId)
      .limit(1)
      .get();
    const doc = snap.docs[0];
    return doc ? (doc.data() as MatchRecord) : null;
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    const [lostSnap, foundSnap] = await Promise.all([
      this.col('matches').where('lostReporterId', '==', userId).get(),
      this.col('matches').where('foundReporterId', '==', userId).get(),
    ]);
    const map = new Map<string, MatchRecord>();
    for (const d of [...lostSnap.docs, ...foundSnap.docs]) {
      const m = d.data() as MatchRecord;
      map.set(m.id, m);
    }
    return Array.from(map.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const snap = await this.col('matches').get();
    return snap.docs
      .map((d) => d.data() as MatchRecord)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createNotification(notification: NotificationItem): Promise<void> {
    await this.col('notifications').doc(notification.id).set(notification);
  }

  async listNotificationsForUser(userId: string): Promise<NotificationItem[]> {
    const snap = await this.col('notifications').where('userId', '==', userId).get();
    return snap.docs
      .map((d) => d.data() as NotificationItem)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 50);
  }

  async markNotificationRead(id: string, userId: string): Promise<boolean> {
    const doc = await this.col('notifications').doc(id).get();
    if (!doc.exists) return false;
    const data = doc.data() as NotificationItem;
    if (data.userId !== userId) return false;
    await this.col('notifications').doc(id).update({ read: true });
    return true;
  }
}
