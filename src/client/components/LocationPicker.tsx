import { useEffect, useMemo, useRef, useState } from 'react';
import type L from 'leaflet';
import {
  Circle,
  MapContainer,
  Marker,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import { Crosshair, EyeOff, Loader2, MapPin, Search } from 'lucide-react';
import { CAMPUS_PRESETS } from '../../shared/constants.js';
import type { GeoLocation, LocationSearchResult } from '../../shared/schemas.js';
import { api, ApiError } from '../api/client.js';
import { useBrowserGeolocation } from '../hooks/useBrowserGeolocation.js';
import {
  OSM_ATTRIBUTION,
  OSM_TILE_URL,
  PICKER_MARKER_ICON,
} from './leafletIcons.js';

interface LocationPickerProps {
  value: GeoLocation;
  onChange: (next: GeoLocation) => void;
  privateLocationDetails?: string;
  onPrivateLocationDetailsChange?: (next: string) => void;
  hidePrivacyControls?: boolean;
  legendTitle?: string;
}

function MapViewportSync({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap();
  const prevRef = useRef<{ lat: number; lng: number }>({ lat, lng });

  useEffect(() => {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const prev = prevRef.current;
    if (Math.abs(prev.lat - lat) > 0.00001 || Math.abs(prev.lng - lng) > 0.00001) {
      map.setView([lat, lng], Math.max(map.getZoom(), 15), { animate: true });
      prevRef.current = { lat, lng };
    }
  }, [lat, lng, map]);

  return null;
}

function MapClickSelector({
  onSelectCoords,
}: {
  onSelectCoords: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(e) {
      onSelectCoords(
        Number(e.latlng.lat.toFixed(6)),
        Number(e.latlng.lng.toFixed(6)),
      );
    },
  });
  return null;
}

export function LocationPicker({
  value,
  onChange,
  privateLocationDetails = '',
  onPrivateLocationDetailsChange,
  hidePrivacyControls = false,
  legendTitle = 'Location & Geospatial Radius (OpenStreetMap)',
}: LocationPickerProps) {
  const markerRef = useRef<L.Marker | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  const {
    locating,
    error: geoError,
    permissionState,
    clearError: clearGeoError,
    requestCurrentLocation,
  } = useBrowserGeolocation();

  const [placeQuery, setPlaceQuery] = useState('');
  const [searchingPlace, setSearchingPlace] = useState(false);
  const [searchResults, setSearchResults] = useState<LocationSearchResult[]>([]);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [reverseStatus, setReverseStatus] = useState<string | null>(null);

  const safeLat = Number.isFinite(value.lat) ? value.lat : CAMPUS_PRESETS[0].lat;
  const safeLng = Number.isFinite(value.lng) ? value.lng : CAMPUS_PRESETS[0].lng;
  const safeRadius = Math.min(25000, Math.max(25, value.radiusMeters ?? 250));

  async function tryReverseFill(lat: number, lng: number, forceOverwrite = false) {
    setReverseStatus(null);
    try {
      const rev = await api.reverseGeocode(lat, lng);
      if (rev.placeName) {
        const current = valueRef.current;
        const isGeneric =
          forceOverwrite ||
          !current.placeName.trim() ||
          current.placeName === 'Current GPS Location' ||
          current.placeName === 'Pinned Map Location';
        onChange({
          ...current,
          lat,
          lng,
          placeName: isGeneric ? rev.placeName : current.placeName,
          zone: isGeneric && rev.zone ? rev.zone : current.zone,
        });
        if (!rev.geocoderAvailable) {
          setReverseStatus('OSM reverse lookup offline; coordinates saved.');
        }
      }
    } catch {
      // Non-fatal: manual place name remains editable
    }
  }

  function handlePinMoved(nextLat: number, nextLng: number) {
    const current = valueRef.current;
    onChange({
      ...current,
      lat: nextLat,
      lng: nextLng,
      placeName: current.placeName.trim() || 'Pinned Map Location',
    });
    void tryReverseFill(nextLat, nextLng, false);
  }

  const markerEventHandlers = useMemo(
    () => ({
      dragend() {
        const marker = markerRef.current;
        if (!marker) return;
        const pos = marker.getLatLng();
        handlePinMoved(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  async function handleUseGeolocation() {
    const coords = await requestCurrentLocation();
    if (!coords) return;

    const current = valueRef.current;
    onChange({
      ...current,
      lat: coords.lat,
      lng: coords.lng,
      radiusMeters: Math.min(
        25000,
        Math.max(50, Math.round(Math.max(current.radiusMeters ?? 250, coords.accuracyMeters))),
      ),
      placeName: current.placeName.trim() || 'Current GPS Location',
    });
    void tryReverseFill(coords.lat, coords.lng, true);
  }

  async function handlePlaceSearch() {
    const trimmed = placeQuery.trim();
    if (trimmed.length < 2) {
      setSearchMessage('Enter at least 2 characters to search a street, landmark, or area.');
      setSearchResults([]);
      return;
    }

    setSearchingPlace(true);
    setSearchMessage(null);
    try {
      const res = await api.searchLocations(trimmed, 5);
      setSearchResults(res.results);
      if (res.results.length === 0) {
        setSearchMessage(
          res.geocoderAvailable
            ? 'No matching places found. Try a broader query, drag the marker, or enter coordinates manually.'
            : 'OpenStreetMap Nominatim search is temporarily unreachable. Use campus presets, drag the pin, or enter coordinates manually.',
        );
      } else if (!res.geocoderAvailable) {
        setSearchMessage('Showing built-in presets (live OSM geocoder unavailable offline).');
      }
    } catch (err) {
      setSearchResults([]);
      setSearchMessage(
        err instanceof ApiError
          ? err.message
          : 'Place lookup failed. You can still drag the map marker or type coordinates manually.',
      );
    } finally {
      setSearchingPlace(false);
    }
  }

  function applySearchResult(result: LocationSearchResult) {
    onChange({
      ...value,
      placeName: result.placeName,
      zone: result.zone || value.zone,
      lat: result.lat,
      lng: result.lng,
    });
    setSearchResults([]);
    setSearchMessage(`Selected "${result.placeName}" (${result.lat.toFixed(5)}, ${result.lng.toFixed(5)}).`);
  }

  return (
    <fieldset className="fieldset-clean">
      <legend>{legendTitle}</legend>

      {/* Quick Campus Presets + Current Location Button */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.75rem' }}>
        {CAMPUS_PRESETS.map((preset) => {
          const active = value.placeName === preset.name;
          return (
            <button
              key={preset.name}
              type="button"
              className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
              onClick={() => {
                clearGeoError();
                onChange({
                  ...value,
                  placeName: preset.name,
                  zone: preset.zone,
                  lat: preset.lat,
                  lng: preset.lng,
                });
              }}
            >
              <MapPin size={13} aria-hidden="true" />
              <span>{preset.name}</span>
            </button>
          );
        })}

        <button
          type="button"
          className="btn btn-sm"
          disabled={locating}
          onClick={() => void handleUseGeolocation()}
        >
          {locating ? (
            <Loader2 size={13} aria-hidden="true" className="spin-icon" />
          ) : (
            <Crosshair size={13} aria-hidden="true" />
          )}
          <span>{locating ? 'Locating...' : 'Use Current Location'}</span>
        </button>
      </div>

      {/* Browser Geolocation Permission / Error Handling Banner */}
      {geoError && (
        <div className="banner-alert warning" role="alert" style={{ marginBottom: '0.75rem' }}>
          <div style={{ fontSize: '0.84rem' }}>
            <strong>Location Access Issue:</strong> {geoError}
            {permissionState === 'denied' && (
              <span style={{ display: 'block', marginTop: '0.2rem' }}>
                Permission status: <code>denied</code>. Search manually or drag the blue pin below.
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={clearGeoError}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Manual Address / OpenStreetMap Place Search */}
      <div className="field-group" style={{ marginBottom: '0.75rem' }}>
        <label htmlFor="loc-osm-search" className="field-label">
          Search address or landmark (free OpenStreetMap Nominatim)
        </label>
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <input
            id="loc-osm-search"
            type="search"
            className="input"
            style={{ flex: '1 1 220px' }}
            value={placeQuery}
            onChange={(e) => setPlaceQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handlePlaceSearch();
              }
            }}
            placeholder="Search street, building, transit station, or neighborhood..."
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={searchingPlace}
            onClick={() => void handlePlaceSearch()}
          >
            <Search size={14} aria-hidden="true" />
            <span>{searchingPlace ? 'Searching...' : 'Find Place'}</span>
          </button>
        </div>
        {searchMessage && (
          <p className="field-help" role="status" style={{ marginTop: '0.25rem' }}>
            {searchMessage}
          </p>
        )}
        {searchResults.length > 0 && (
          <ul className="location-results-list" aria-label="Matching places from OpenStreetMap">
            {searchResults.map((res, idx) => (
              <li key={`${res.lat}-${res.lng}-${idx}`}>
                <button
                  type="button"
                  className="location-result-btn"
                  onClick={() => applySearchResult(res)}
                >
                  <strong>{res.placeName}</strong>
                  <span className="field-help">
                    {res.displayName} ({res.lat.toFixed(4)}, {res.lng.toFixed(4)}) ·{' '}
                    {res.source === 'preset' ? 'Preset' : 'OSM'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Landmark & Zone Inputs */}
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
            Campus / neighborhood zone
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

      {/* Interactive Leaflet Map with Draggable Pin + Manual Lat/Lng/Radius */}
      <div className="location-picker-grid">
        <div>
          <div
            className="reclaim-map-frame"
            role="region"
            aria-label={`Interactive OpenStreetMap location picker. Drag the pin or click the map to choose coordinates. Selected latitude ${safeLat}, longitude ${safeLng}, radius ${safeRadius} meters.`}
          >
            <MapContainer
              center={[safeLat, safeLng]}
              zoom={16}
              scrollWheelZoom={true}
              className="reclaim-leaflet-picker"
            >
              <TileLayer
                url={OSM_TILE_URL}
                attribution={OSM_ATTRIBUTION}
                maxZoom={19}
                minZoom={2}
                updateWhenIdle={true}
                keepBuffer={2}
              />
              <MapViewportSync lat={safeLat} lng={safeLng} />
              <MapClickSelector onSelectCoords={(lat, lng) => handlePinMoved(lat, lng)} />
              <Circle
                center={[safeLat, safeLng]}
                radius={safeRadius}
                pathOptions={{
                  color: '#2563eb',
                  fillColor: '#2563eb',
                  fillOpacity: 0.14,
                  weight: 1.5,
                  dashArray: '5 4',
                }}
              />
              <Marker
                ref={markerRef}
                position={[safeLat, safeLng]}
                draggable={true}
                icon={PICKER_MARKER_ICON}
                eventHandlers={markerEventHandlers}
              >
                <Popup>
                  <div style={{ fontSize: '0.82rem' }}>
                    <strong>{value.placeName || 'Selected Location'}</strong>
                    <div>
                      {safeLat.toFixed(5)}, {safeLng.toFixed(5)}
                    </div>
                    <div>Uncertainty radius: {safeRadius} m</div>
                    <div style={{ color: '#475569', marginTop: '0.2rem' }}>
                      Drag marker or click map to adjust.
                    </div>
                  </div>
                </Popup>
              </Marker>
            </MapContainer>
          </div>
          <p className="field-help" style={{ marginTop: '0.3rem' }}>
            Drag the blue pin or click anywhere on the OpenStreetMap layer.{' '}
            {reverseStatus ? reverseStatus : ''}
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
              min={-90}
              max={90}
              className="input tabular-nums"
              required
              value={Number.isFinite(value.lat) ? value.lat : 0}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) {
                  onChange({ ...value, lat: Math.min(90, Math.max(-90, n)) });
                }
              }}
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
              min={-180}
              max={180}
              className="input tabular-nums"
              required
              value={Number.isFinite(value.lng) ? value.lng : 0}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) {
                  onChange({ ...value, lng: Math.min(180, Math.max(-180, n)) });
                }
              }}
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
                onChange({
                  ...value,
                  radiusMeters: Math.min(25000, Math.max(25, Number(e.target.value) || 250)),
                })
              }
            />
          </div>
        </div>
      </div>

      {!hidePrivacyControls && (
        <div
          style={{
            marginTop: '0.75rem',
            padding: '0.65rem 0.75rem',
            borderRadius: '8px',
            background: '#f8fafc',
            border: '1px solid #cbd5e1',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.5rem',
          }}
        >
          <label
            htmlFor="loc-private-address"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem',
              fontSize: '0.84rem',
              fontWeight: 600,
              color: '#0f172a',
              cursor: 'pointer',
            }}
          >
            <input
              id="loc-private-address"
              type="checkbox"
              checked={Boolean(value.isPrivateAddress)}
              onChange={(e) =>
                onChange({ ...value, isPrivateAddress: e.target.checked })
              }
            />
            <EyeOff size={14} aria-hidden="true" />
            <span>
              Hide exact street/landmark name publicly (show zone area only)
            </span>
          </label>

          {onPrivateLocationDetailsChange && (
            <div className="field-group">
              <label htmlFor="loc-private-details" className="field-label">
                Private exact location notes (visible only to you &amp; stewards)
              </label>
              <input
                id="loc-private-details"
                type="text"
                className="input"
                maxLength={300}
                value={privateLocationDetails}
                onChange={(e) => onPrivateLocationDetailsChange(e.target.value)}
                placeholder="e.g. Gate 3 apartment porch, locker #18, or exact room desk"
              />
            </div>
          )}

          <p className="field-help">
            Privacy protection: public feeds and maps automatically generalize exact coordinates into an approximate area circle (minimum 300 m) and never expose private locations.
          </p>
        </div>
      )}
    </fieldset>
  );
}
