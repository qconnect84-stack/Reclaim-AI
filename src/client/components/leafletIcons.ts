import L from 'leaflet';

// Official single-endpoint OpenStreetMap tile server per OSM Tile Usage Policy
export const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

function createPinDivIcon(options: {
  bg: string;
  border: string;
  label: string;
  size?: number;
  ring?: boolean;
}): L.DivIcon {
  const size = options.size ?? 28;
  const ringStyle = options.ring
    ? 'box-shadow: 0 0 0 5px rgba(37, 99, 235, 0.35), 0 3px 8px rgba(15, 23, 42, 0.35);'
    : 'box-shadow: 0 2px 6px rgba(15, 23, 42, 0.35);';

  return L.divIcon({
    className: 'reclaim-map-pin-wrapper',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
    html: `<div style="
      width:${size}px;
      height:${size}px;
      border-radius:999px;
      background:${options.bg};
      border:2.5px solid ${options.border};
      color:#ffffff;
      font-weight:800;
      font-size:${Math.round(size * 0.42)}px;
      display:flex;
      align-items:center;
      justify-content:center;
      font-family:system-ui,-apple-system,sans-serif;
      ${ringStyle}
    ">${options.label}</div>`,
  });
}

export function getItemMarkerIcon(type: 'lost' | 'found', selected: boolean): L.DivIcon {
  if (type === 'lost') {
    return createPinDivIcon({
      bg: '#dc2626',
      border: '#ffffff',
      label: 'L',
      size: selected ? 34 : 28,
      ring: selected,
    });
  }
  return createPinDivIcon({
    bg: '#059669',
    border: '#ffffff',
    label: 'F',
    size: selected ? 34 : 28,
    ring: selected,
  });
}

export const PICKER_MARKER_ICON = createPinDivIcon({
  bg: '#1d4ed8',
  border: '#ffffff',
  label: '⌖',
  size: 32,
  ring: true,
});

export const SEARCH_CENTER_ICON = createPinDivIcon({
  bg: '#0284c7',
  border: '#ffffff',
  label: '★',
  size: 28,
  ring: true,
});

export const RECOVERY_MEETUP_ICON = createPinDivIcon({
  bg: '#047857',
  border: '#fef08a',
  label: '✓',
  size: 32,
  ring: true,
});

export function buildOsmDirectionsUrl(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/?mlat=${encodeURIComponent(lat)}&mlon=${encodeURIComponent(lng)}#map=17/${encodeURIComponent(lat)}/${encodeURIComponent(lng)}`;
}
