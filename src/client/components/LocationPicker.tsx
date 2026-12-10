import { Crosshair, MapPin } from 'lucide-react';
import { CAMPUS_PRESETS } from '../../shared/constants.js';
import type { GeoLocation } from '../../shared/schemas.js';

interface LocationPickerProps {
  value: GeoLocation;
  onChange: (next: GeoLocation) => void;
}

const MIN_LAT = 17.439;
const MAX_LAT = 17.450;
const MIN_LNG = 78.344;
const MAX_LNG = 78.356;

function toSvgCoords(lat: number, lng: number): { x: number; y: number } {
  const xRatio = (lng - MIN_LNG) / (MAX_LNG - MIN_LNG);
  const yRatio = 1 - (lat - MIN_LAT) / (MAX_LAT - MIN_LAT);
  return {
    x: Math.min(285, Math.max(15, xRatio * 300)),
    y: Math.min(165, Math.max(15, yRatio * 180)),
  };
}

export function LocationPicker({ value, onChange }: LocationPickerProps) {
  const pin = toSvgCoords(value.lat, value.lng);

  function handleUseGeolocation() {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        onChange({
          ...value,
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          placeName: value.placeName || 'Current GPS Location',
        });
      },
      () => {
        // Ignore denied geolocation silently; manual/preset inputs remain accessible
      },
    );
  }

  function handleMapClick(clientX: number, clientY: number, rect: DOMRect) {
    const rx = (clientX - rect.left) / rect.width;
    const ry = (clientY - rect.top) / rect.height;
    const lng = Number((MIN_LNG + rx * (MAX_LNG - MIN_LNG)).toFixed(5));
    const lat = Number((MAX_LAT - ry * (MAX_LAT - MIN_LAT)).toFixed(5));
    onChange({
      ...value,
      lat,
      lng,
    });
  }

  return (
    <fieldset className="fieldset-clean">
      <legend>Location &amp; Geospatial Radius</legend>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.75rem' }}>
        {CAMPUS_PRESETS.map((preset) => {
          const active = value.placeName === preset.name;
          return (
            <button
              key={preset.name}
              type="button"
              className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
              onClick={() =>
                onChange({
                  ...value,
                  placeName: preset.name,
                  zone: preset.zone,
                  lat: preset.lat,
                  lng: preset.lng,
                })
              }
            >
              <MapPin size={13} aria-hidden="true" />
              <span>{preset.name}</span>
            </button>
          );
        })}

        <button
          type="button"
          className="btn btn-sm"
          onClick={handleUseGeolocation}
        >
          <Crosshair size={13} aria-hidden="true" />
          <span>Use Device GPS</span>
        </button>
      </div>

      <div className="form-row-2" style={{ marginBottom: '0.75rem' }}>
        <div className="field-group">
          <label htmlFor="loc-place-name" className="field-label">
            Landmark / building name
          </label>
          <input
            id="loc-place-name"
            type="text"
            className="input"
            required
            value={value.placeName}
            onChange={(e) => onChange({ ...value, placeName: e.target.value })}
            placeholder="e.g. NIAT Innovation Library"
          />
        </div>
        <div className="field-group">
          <label htmlFor="loc-zone" className="field-label">
            Campus / city zone
          </label>
          <input
            id="loc-zone"
            type="text"
            className="input"
            value={value.zone ?? ''}
            onChange={(e) => onChange({ ...value, zone: e.target.value })}
            placeholder="e.g. Campus North"
          />
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 0.9fr)',
          gap: '0.75rem',
          alignItems: 'center',
        }}
      >
        <div>
          <svg
            viewBox="0 0 300 180"
            role="img"
            aria-label={`Interactive campus map grid. Selected coordinates: latitude ${value.lat}, longitude ${value.lng}`}
            style={{
              width: '100%',
              height: 'auto',
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              background: '#f8fafc',
              cursor: 'crosshair',
              display: 'block',
            }}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              handleMapClick(e.clientX, e.clientY, rect);
            }}
          >
            {/* Grid lines */}
            {[60, 120, 180, 240].map((gx) => (
              <line key={`gx-${gx}`} x1={gx} y1={0} x2={gx} y2={180} stroke="#e2e8f0" strokeWidth="1" />
            ))}
            {[45, 90, 135].map((gy) => (
              <line key={`gy-${gy}`} x1={0} y1={gy} x2={300} y2={gy} stroke="#e2e8f0" strokeWidth="1" />
            ))}
            {/* Campus landmarks */}
            {CAMPUS_PRESETS.map((p) => {
              const pt = toSvgCoords(p.lat, p.lng);
              return (
                <g key={p.name}>
                  <circle cx={pt.x} cy={pt.y} r={4} fill="#64748b" />
                  <text
                    x={pt.x + 6}
                    y={pt.y + 3}
                    fontSize="8.5"
                    fill="#334155"
                    fontWeight="600"
                  >
                    {p.zone}
                  </text>
                </g>
              );
            })}
            {/* Selected radius ring + pin */}
            <circle
              cx={pin.x}
              cy={pin.y}
              r={Math.min(48, Math.max(12, (value.radiusMeters ?? 250) / 25))}
              fill="rgba(37, 99, 235, 0.14)"
              stroke="#2563eb"
              strokeWidth="1.5"
              strokeDasharray="4 2"
            />
            <circle cx={pin.x} cy={pin.y} r={7} fill="#1d4ed8" stroke="#ffffff" strokeWidth="2" />
          </svg>
          <p className="field-help" style={{ marginTop: '0.25rem' }}>
            Click anywhere on the grid or enter exact coordinates on the right.
          </p>
        </div>

        <div className="form-stack" style={{ gap: '0.55rem' }}>
          <div className="field-group">
            <label htmlFor="loc-lat" className="field-label">
              Latitude
            </label>
            <input
              id="loc-lat"
              type="number"
              step="0.00001"
              className="input tabular-nums"
              required
              value={value.lat}
              onChange={(e) => onChange({ ...value, lat: Number(e.target.value) })}
            />
          </div>
          <div className="field-group">
            <label htmlFor="loc-lng" className="field-label">
              Longitude
            </label>
            <input
              id="loc-lng"
              type="number"
              step="0.00001"
              className="input tabular-nums"
              required
              value={value.lng}
              onChange={(e) => onChange({ ...value, lng: Number(e.target.value) })}
            />
          </div>
          <div className="field-group">
            <label htmlFor="loc-radius" className="field-label">
              Uncertainty radius (meters)
            </label>
            <input
              id="loc-radius"
              type="number"
              min={25}
              max={25000}
              step={25}
              className="input tabular-nums"
              value={value.radiusMeters ?? 250}
              onChange={(e) =>
                onChange({ ...value, radiusMeters: Number(e.target.value) || 250 })
              }
            />
          </div>
        </div>
      </div>
    </fieldset>
  );
}
