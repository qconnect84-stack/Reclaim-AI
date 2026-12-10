import { useEffect } from 'react';
import { Bell, Check, ExternalLink, X } from 'lucide-react';
import type { NotificationItem } from '../../shared/schemas.js';

interface NotificationDrawerProps {
  open: boolean;
  notifications: NotificationItem[];
  onClose: () => void;
  onMarkRead: (id: string) => void;
  onOpenMatch: (matchId: string) => void;
}

export function NotificationDrawer(props: NotificationDrawerProps) {
  const { open, notifications, onClose, onMarkRead, onOpenMatch } = props;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notifications-dialog-title"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '0.9rem',
          }}
        >
          <h2
            id="notifications-dialog-title"
            style={{ margin: 0, fontSize: '1.15rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}
          >
            <Bell size={18} aria-hidden="true" />
            <span>Notification Agent Inbox</span>
          </h2>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Close notifications"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {notifications.length === 0 ? (
          <p className="field-help" style={{ fontSize: '0.92rem' }}>
            No notifications yet. When the Detective Agent detects a match or updates ownership verification, alerts appear here in real time.
          </p>
        ) : (
          <ul
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem',
            }}
          >
            {notifications.map((n) => (
              <li
                key={n.id}
                style={{
                  padding: '0.8rem',
                  borderRadius: '10px',
                  border: n.read ? '1px solid #cbd5e1' : '2px solid #2563eb',
                  background: n.read ? '#f8fafc' : '#eff6ff',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <strong style={{ fontSize: '0.92rem' }}>{n.title}</strong>
                  <span className="field-help tabular-nums">
                    {new Date(n.createdAt).toLocaleString()}
                  </span>
                </div>
                <p style={{ margin: '0.35rem 0 0.6rem', fontSize: '0.86rem', color: '#334155' }}>
                  {n.message}
                </p>
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  {n.matchId && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        if (!n.read) onMarkRead(n.id);
                        onOpenMatch(n.matchId!);
                        onClose();
                      }}
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                      <span>Open Match Case</span>
                    </button>
                  )}
                  {!n.read && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onMarkRead(n.id)}
                    >
                      <Check size={14} aria-hidden="true" />
                      <span>Mark read</span>
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
