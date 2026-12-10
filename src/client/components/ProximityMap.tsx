import type { ItemPublicView } from '../../shared/schemas.js';

interface ProximityMapProps {
  items: ItemPublicView[];
  selectedItemId: string | null;
  onSelectItem: (itemId: string) => void;
}

export function ProximityMap({
  items,
  selectedItemId,
  onSelectItem,
}: ProximityMapProps) {
  if (items.length === 0) {
    return null;
  }

  // Compute dynamic bounds around reported coordinates so pins stay cleanly centered
  const lats = items.map((i) => i.location.lat);
  const lngs = items.map((i) => i.location.lng);
  const minLat = Math.min(...lats) - 0.002;
  const maxLat = Math.max(...lats) + 0.002;
  const minLng = Math.min(...lngs) - 0.002;
  const maxLng = Math.max(...lngs) + 0.002;

  const project = (lat: number, lng: number) => {
    const x = 30 + ((lng - minLng) / Math.max(0.0001, maxLng - minLng)) * 540;
    const y = 210 - ((lat - minLat) / Math.max(0.0001, maxLat - minLat)) * 180;
    return { x, y };
  };

  return (
    <section className="card" aria-labelledby="proximity-map-heading" style={{ marginBottom: '1rem' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.5rem',
          marginBottom: '0.65rem',
        }}
      >
        <div>
          <h3 id="proximity-map-heading" style={{ margin: 0, fontSize: '1rem' }}>
            Spatial Proximity Radar
          </h3>
          <p className="field-help">
            Click any pin to inspect that report. Red markers = Lost; Emerald markers = Found.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <span className="badge badge-lost">Lost ({items.filter((i) => i.type === 'lost').length})</span>
          <span className="badge badge-found">Found ({items.filter((i) => i.type === 'found').length})</span>
        </div>
      </div>

      <svg
        viewBox="0 0 600 240"
        aria-hidden="true"
        style={{
          width: '100%',
          height: 'auto',
          borderRadius: '10px',
          border: '1px solid #cbd5e1',
          background: 'linear-gradient(180deg, #f8fafc 0%, #eff6ff 100%)',
          display: 'block',
        }}
      >
        <circle cx="300" cy="120" r="45" fill="none" stroke="#cbd5e1" strokeDasharray="4 4" />
        <circle cx="300" cy="120" r="90" fill="none" stroke="#cbd5e1" strokeDasharray="4 4" />
        <line x1="0" y1="120" x2="600" y2="120" stroke="#e2e8f0" />
        <line x1="300" y1="0" x2="300" y2="240" stroke="#e2e8f0" />

        {items.map((item) => {
          const pt = project(item.location.lat, item.location.lng);
          const isSelected = item.id === selectedItemId;
          const fill = item.type === 'lost' ? '#dc2626' : '#059669';

          return (
            <g
              key={item.id}
              onClick={() => onSelectItem(item.id)}
              style={{ cursor: 'pointer' }}
            >
              {isSelected && (
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={16}
                  fill="rgba(37, 99, 235, 0.18)"
                  stroke="#1d4ed8"
                  strokeWidth="2"
                />
              )}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={8}
                fill={fill}
                stroke="#ffffff"
                strokeWidth="2"
              />
              <text
                x={pt.x + 11}
                y={pt.y + 4}
                fontSize="10.5"
                fontWeight="700"
                fill="#0f172a"
              >
                {item.title.slice(0, 22)}
              </text>
            </g>
          );
        })}
      </svg>

      <div
        role="group"
        aria-label="Select item from spatial radar"
        style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.65rem' }}
      >
        {items.map((item) => {
          const isSelected = item.id === selectedItemId;
          return (
            <button
              key={`btn-${item.id}`}
              type="button"
              className={`btn btn-sm ${isSelected ? 'btn-primary' : ''}`}
              aria-pressed={isSelected}
              onClick={() => onSelectItem(item.id)}
            >
              {item.type.toUpperCase()}: {item.title} ({item.location.placeName})
            </button>
          );
        })}
      </div>
    </section>
  );
}
