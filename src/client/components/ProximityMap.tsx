import { useEffect, useMemo, useState } from 'react';
import L from 'leaflet';
import {
  Circle,
  MapContainer,
  Marker,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import { Crosshair, Eye, Loader2, LocateFixed, MapPin, Shield, X } from 'lucide-react';
import { CAMPUS_PRESETS } from '../../shared/constants.js';
import { formatDistanceKm } from '../../shared/geo.js';
import type { ItemPublicView } from '../../shared/schemas.js';
import { useBrowserGeolocation } from '../hooks/useBrowserGeolocation.js';
import {
  getItemMarkerIcon,
  OSM_ATTRIBUTION,
  OSM_TILE_URL,
  SEARCH_CENTER_ICON,
} from './leafletIcons.js';

export interface MapSearchCenter {
  lat: number;
  lng: number;
  label: string;
}

interface ProximityMapProps {
  items: ItemPublicView[];
  selectedItemId: string | null;
  onSelectItem: (itemId: string) => void;
  searchCenter: MapSearchCenter | null;
  searchRadiusKm: number | null;
  onSearchCenterChange: (next: MapSearchCenter | null) => void;
  onSearchRadiusChange: (radiusKm: number | null) => void;
}

const RADIUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'All distances' },
  { value: '0.5', label: '0.5 km' },
  { value: '1', label: '1 km' },
  { value: '2', label: '2 km' },
  { value: '5', label: '5 km' },
  { value: '10', label: '10 km' },
  { value: '25', label: '25 km' },
  { value: '50', label: '50 km' },
];

function MapBoundsController({
  items,
  selectedItemId,
  searchCenter,
  fitTrigger,
}: {
  items: ItemPublicView[];
  selectedItemId: string | null;
  searchCenter: MapSearchCenter | null;
  fitTrigger: number;
}) {
  const map = useMap();

  useEffect(() => {
    if (selectedItemId) {
      const target = items.find((i) => i.id === selectedItemId);
      if (target) {
        map.setView([target.location.lat, target.location.lng], Math.max(map.getZoom(), 16), {
          animate: true,
        });
        return;
      }
    }

    const points: Array<[number, number]> = items.map((i) => [i.location.lat, i.location.lng]);
    if (searchCenter) {
      points.push([searchCenter.lat, searchCenter.lng]);
    }
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView(points[0]!, 15, { animate: true });
      return;
    }
    const bounds = L.latLngBounds(points);
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
  }, [fitTrigger, items, map, searchCenter, selectedItemId]);

  return null;
}

function MapCenterClickHandler({
  enabled,
  onPickCenter,
}: {
  enabled: boolean;
  onPickCenter: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(e) {
      if (!enabled) return;
      onPickCenter(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
    },
  });
  return null;
}

export function ProximityMap({
  items,
  selectedItemId,
  onSelectItem,
  searchCenter,
  searchRadiusKm,
  onSearchCenterChange,
  onSearchRadiusChange,
}: ProximityMapProps) {
  const {
    locating,
    error: geoError,
    clearError: clearGeoError,
    requestCurrentLocation,
  } = useBrowserGeolocation();

  const [pickCenterOnMap, setPickCenterOnMap] = useState(false);
  const [fitTrigger, setFitTrigger] = useState(0);

  const initialCenter = useMemo<[number, number]>(() => {
    if (searchCenter) return [searchCenter.lat, searchCenter.lng];
    if (items[0]) return [items[0].location.lat, items[0].location.lng];
    return [CAMPUS_PRESETS[0].lat, CAMPUS_PRESETS[0].lng];
  }, [items, searchCenter]);

  async function handleDiscoverNearMe() {
    const coords = await requestCurrentLocation();
    if (!coords) return;
    onSearchCenterChange({
      lat: coords.lat,
      lng: coords.lng,
      label: 'My Current Location',
    });
    if (searchRadiusKm === null) {
      onSearchRadiusChange(5);
    }
    setPickCenterOnMap(false);
  }

  function handlePresetCenter(presetName: string) {
    if (!presetName) {
      onSearchCenterChange(null);
      onSearchRadiusChange(null);
      return;
    }
    const preset = CAMPUS_PRESETS.find((p) => p.name === presetName);
    if (!preset) return;
    clearGeoError();
    onSearchCenterChange({
      lat: preset.lat,
      lng: preset.lng,
      label: preset.name,
    });
    if (searchRadiusKm === null) {
      onSearchRadiusChange(2);
    }
  }

  return (
    <section className="card" aria-labelledby="proximity-map-heading" style={{ marginBottom: '1rem' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.5rem',
          marginBottom: '0.75rem',
        }}
      >
        <div>
          <h3 id="proximity-map-heading" style={{ margin: 0, fontSize: '1rem' }}>
            Interactive OpenStreetMap Lost &amp; Found Radar
          </h3>
          <p className="field-help">
            Public items display approximate obfuscated zones (never precise private addresses). Red = Lost; Emerald = Found.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="badge badge-lost">Lost ({items.filter((i) => i.type === 'lost').length})</span>
          <span className="badge badge-found">Found ({items.filter((i) => i.type === 'found').length})</span>
          <span className="badge badge-info">
            <Shield size={12} aria-hidden="true" />
            <span>Approximate Public Zones</span>
          </span>
        </div>
      </div>

      {/* Nearby Discovery & Search Radius Controls */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.55rem',
          alignItems: 'end',
          padding: '0.7rem 0.8rem',
          borderRadius: '10px',
          background: '#f8fafc',
          border: '1px solid #cbd5e1',
          marginBottom: '0.75rem',
        }}
      >
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={locating}
          onClick={() => void handleDiscoverNearMe()}
        >
          {locating ? (
            <Loader2 size={14} aria-hidden="true" className="spin-icon" />
          ) : (
            <Crosshair size={14} aria-hidden="true" />
          )}
          <span>{locating ? 'Locating...' : 'Discover Near Me'}</span>
        </button>

        <button
          type="button"
          className={`btn btn-sm ${pickCenterOnMap ? 'btn-primary' : ''}`}
          aria-pressed={pickCenterOnMap}
          onClick={() => setPickCenterOnMap((v) => !v)}
        >
          <MapPin size={14} aria-hidden="true" />
          <span>{pickCenterOnMap ? 'Click Map to Set Center...' : 'Pick Center on Map'}</span>
        </button>

        <div className="field-group" style={{ minWidth: '175px' }}>
          <label htmlFor="radar-preset-center" className="field-label" style={{ fontSize: '0.78rem' }}>
            Reference area
          </label>
          <select
            id="radar-preset-center"
            className="select"
            style={{ padding: '0.35rem 0.55rem', fontSize: '0.84rem' }}
            value={
              searchCenter && CAMPUS_PRESETS.some((p) => p.name === searchCenter.label)
                ? searchCenter.label
                : ''
            }
            onChange={(e) => handlePresetCenter(e.target.value)}
          >
            <option value="">
              {searchCenter ? `Custom: ${searchCenter.label}` : 'Select area center...'}
            </option>
            {CAMPUS_PRESETS.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div className="field-group" style={{ minWidth: '145px' }}>
          <label htmlFor="radar-radius-km" className="field-label" style={{ fontSize: '0.78rem' }}>
            Search radius
          </label>
          <select
            id="radar-radius-km"
            className="select"
            style={{ padding: '0.35rem 0.55rem', fontSize: '0.84rem' }}
            value={searchRadiusKm !== null ? String(searchRadiusKm) : ''}
            onChange={(e) => {
              const raw = e.target.value;
              if (!raw) {
                onSearchRadiusChange(null);
                return;
              }
              const km = Number(raw);
              if (!searchCenter) {
                onSearchCenterChange({
                  lat: initialCenter[0],
                  lng: initialCenter[1],
                  label: items[0]?.location.placeName || CAMPUS_PRESETS[0].name,
                });
              }
              onSearchRadiusChange(km);
            }}
          >
            {RADIUS_OPTIONS.map((opt) => (
              <option key={opt.label} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {searchCenter && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              onSearchCenterChange(null);
              onSearchRadiusChange(null);
              setPickCenterOnMap(false);
            }}
          >
            <X size={14} aria-hidden="true" />
            <span>Clear Radius Filter</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-sm"
          style={{ marginLeft: 'auto' }}
          onClick={() => setFitTrigger((c) => c + 1)}
        >
          <LocateFixed size={14} aria-hidden="true" />
          <span>Fit Pins</span>
        </button>
      </div>

      {geoError && (
        <div className="banner-alert warning" role="alert" style={{ marginBottom: '0.75rem' }}>
          <span style={{ fontSize: '0.84rem' }}>
            <strong>Geolocation unavailable:</strong> {geoError}
          </span>
          <button type="button" className="btn btn-sm" onClick={clearGeoError}>
            Dismiss
          </button>
        </div>
      )}

      {searchCenter && searchRadiusKm !== null && (
        <p className="field-help" role="status" style={{ marginBottom: '0.5rem' }}>
          Showing <strong>{items.length}</strong> report(s) within{' '}
          <strong>{searchRadiusKm} km</strong> of <strong>{searchCenter.label}</strong> (
          {searchCenter.lat.toFixed(4)}, {searchCenter.lng.toFixed(4)}) via Haversine distance.
        </p>
      )}

      <div
        className="reclaim-map-frame"
        role="region"
        aria-label={`Interactive OpenStreetMap showing ${items.length} lost and found items`}
      >
        <MapContainer
          center={initialCenter}
          zoom={15}
          scrollWheelZoom={true}
          className="reclaim-leaflet-radar"
        >
          <TileLayer
            url={OSM_TILE_URL}
            attribution={OSM_ATTRIBUTION}
            maxZoom={19}
            minZoom={2}
            updateWhenIdle={true}
            keepBuffer={2}
          />

          <MapBoundsController
            items={items}
            selectedItemId={selectedItemId}
            searchCenter={searchCenter}
            fitTrigger={fitTrigger}
          />

          <MapCenterClickHandler
            enabled={pickCenterOnMap}
            onPickCenter={(lat, lng) => {
              onSearchCenterChange({ lat, lng, label: 'Map Reference Point' });
              if (searchRadiusKm === null) onSearchRadiusChange(2);
              setPickCenterOnMap(false);
            }}
          />

          {/* Search Radius Overlay */}
          {searchCenter && (
            <>
              {searchRadiusKm !== null && (
                <Circle
                  center={[searchCenter.lat, searchCenter.lng]}
                  radius={searchRadiusKm * 1000}
                  pathOptions={{
                    color: '#0284c7',
                    fillColor: '#0284c7',
                    fillOpacity: 0.08,
                    weight: 2,
                    dashArray: '6 4',
                  }}
                />
              )}
              <Marker
                position={[searchCenter.lat, searchCenter.lng]}
                icon={SEARCH_CENTER_ICON}
              >
                <Popup>
                  <div style={{ fontSize: '0.82rem' }}>
                    <strong>{searchCenter.label}</strong>
                    <div>
                      {searchCenter.lat.toFixed(5)}, {searchCenter.lng.toFixed(5)}
                    </div>
                    {searchRadiusKm !== null && <div>Search radius: {searchRadiusKm} km</div>}
                  </div>
                </Popup>
              </Marker>
            </>
          )}

          {/* Item Approximate Public Zones & Markers */}
          {items.map((item) => {
            const isSelected = item.id === selectedItemId;
            const color = item.type === 'lost' ? '#dc2626' : '#059669';
            const radiusM = Math.max(250, item.location.radiusMeters ?? 300);
            const isExactOwnerView = item.locationPrecision === 'exact';

            return (
              <div key={item.id}>
                <Circle
                  center={[item.location.lat, item.location.lng]}
                  radius={radiusM}
                  pathOptions={{
                    color,
                    fillColor: color,
                    fillOpacity: isSelected ? 0.16 : 0.08,
                    weight: isSelected ? 2 : 1,
                    dashArray: isExactOwnerView ? undefined : '4 4',
                  }}
                />
                <Marker
                  position={[item.location.lat, item.location.lng]}
                  icon={getItemMarkerIcon(item.type, isSelected)}
                  eventHandlers={{
                    click: () => onSelectItem(item.id),
                  }}
                >
                  <Popup>
                    <div style={{ minWidth: '185px', fontSize: '0.82rem' }}>
                      <div style={{ fontWeight: 700, marginBottom: '0.15rem' }}>
                        {item.type.toUpperCase()}: {item.title}
                      </div>
                      <div style={{ color: '#334155' }}>
                        {item.location.placeName}
                        {item.location.zone ? ` (${item.location.zone})` : ''}
                      </div>
                      <div style={{ color: '#475569', marginTop: '0.2rem' }}>
                        {isExactOwnerView
                          ? 'Exact pin (only visible to you/stewards)'
                          : `Approximate public zone (~${radiusM} m radius)`}
                      </div>
                      {typeof item.distanceKm === 'number' && (
                        <div style={{ fontWeight: 700, color: '#1d4ed8', marginTop: '0.2rem' }}>
                          {formatDistanceKm(item.distanceKm)} from center
                        </div>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        style={{ marginTop: '0.4rem', width: '100%' }}
                        onClick={() => onSelectItem(item.id)}
                      >
                        <Eye size={13} aria-hidden="true" />
                        <span>Highlight Report Card</span>
                      </button>
                    </div>
                  </Popup>
                </Marker>
              </div>
            );
          })}
        </MapContainer>
      </div>

      {items.length > 0 ? (
        <div
          role="group"
          aria-label="Select item from OpenStreetMap radar"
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
                {item.type.toUpperCase()}: {item.title} ({item.location.placeName}
                {typeof item.distanceKm === 'number' ? ` · ${formatDistanceKm(item.distanceKm)}` : ''})
              </button>
            );
          })}
        </div>
      ) : (
        <p className="field-help" style={{ marginTop: '0.65rem' }}>
          No items match the current map radius &amp; search filters.
        </p>
      )}
    </section>
  );
}
