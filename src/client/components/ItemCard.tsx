import { useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, Lock, MapPin, Tag } from 'lucide-react';
import type { ItemPublicView } from '../../shared/schemas.js';
import { WorkflowStepper } from './WorkflowStepper.js';

interface ItemCardProps {
  item: ItemPublicView;
  highlighted?: boolean;
  canClose: boolean;
  onCloseItem: (itemId: string) => void;
}

export function ItemCard({ item, highlighted = false, canClose, onCloseItem }: ItemCardProps) {
  const [showTrace, setShowTrace] = useState(false);

  return (
    <article
      className="card"
      style={{
        borderColor: highlighted ? '#2563eb' : undefined,
        boxShadow: highlighted ? '0 0 0 2px rgba(37, 99, 235, 0.2)' : undefined,
        display: 'flex',
        flexDirection: 'column',
        gap: '0.75rem',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <span className={`badge ${item.type === 'lost' ? 'badge-lost' : 'badge-found'}`}>
            {item.type.toUpperCase()}
          </span>
          <span className="badge badge-neutral">{item.status.replace('_', ' ')}</span>
        </div>
        <span className="field-help">{item.reporterName}</span>
      </div>

      {item.imageUrl && (
        <img
          src={item.imageUrl}
          alt={item.extracted?.visualSummary || `${item.type} item: ${item.title}`}
          className="item-thumb"
          loading="lazy"
        />
      )}

      <div>
        <h3 style={{ margin: '0 0 0.3rem', fontSize: '1.05rem' }}>{item.title}</h3>
        <p style={{ margin: 0, fontSize: '0.9rem', color: '#334155' }}>{item.description}</p>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.84rem', color: '#334155' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
          <MapPin size={14} aria-hidden="true" />
          <span>
            {item.location.placeName}
            {item.location.zone ? ` (${item.location.zone})` : ''}
          </span>
        </span>
        <span className="tabular-nums" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
          <Calendar size={14} aria-hidden="true" />
          <span>{new Date(item.occurredAt).toLocaleString()}</span>
        </span>
      </div>

      {item.extracted && (
        <div
          style={{
            padding: '0.65rem 0.75rem',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #cbd5e1',
            fontSize: '0.82rem',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <Tag size={13} aria-hidden="true" />
            <span>AI Extracted Traits ({item.extracted.primaryColor})</span>
          </div>
          <p style={{ margin: '0 0 0.4rem', color: '#334155' }}>{item.extracted.visualSummary}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
            {item.extracted.brand && (
              <span className="badge badge-info">Brand: {item.extracted.brand}</span>
            )}
            {item.extracted.distinctiveFeatures.slice(0, 4).map((feat) => (
              <span key={feat} className="badge badge-neutral">
                {feat}
              </span>
            ))}
          </div>
        </div>
      )}

      {item.privateNotes ? (
        <div
          style={{
            padding: '0.55rem 0.7rem',
            borderRadius: '8px',
            background: '#fffbeb',
            border: '1px solid #fcd34d',
            fontSize: '0.82rem',
            color: '#92400e',
          }}
        >
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
            <Lock size={13} aria-hidden="true" />
            <span>Your Private Proof Notes:</span>
          </strong>{' '}
          {item.privateNotes}
        </div>
      ) : item.hasPrivateNotes ? (
        <p className="field-help" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
          <Lock size={13} aria-hidden="true" />
          <span>Protected private ownership clues on file (hidden from public view).</span>
        </p>
      ) : null}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginTop: 'auto' }}>
        <button
          type="button"
          className="btn btn-sm"
          aria-expanded={showTrace}
          onClick={() => setShowTrace((v) => !v)}
        >
          {showTrace ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          <span>{showTrace ? 'Hide Agent Trace' : 'View 7-Step Trace'}</span>
        </button>

        {canClose && item.status !== 'recovered' && item.status !== 'closed' && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onCloseItem(item.id)}
          >
            Close Report
          </button>
        )}
      </div>

      {showTrace && (
        <WorkflowStepper trace={item.workflowTrace} title="Case Execution Trace" />
      )}
    </article>
  );
}
