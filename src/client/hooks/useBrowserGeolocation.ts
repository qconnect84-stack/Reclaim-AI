import { useCallback, useEffect, useState } from 'react';

export type GeolocationPermissionState = 'unknown' | 'granted' | 'prompt' | 'denied' | 'unsupported';

export interface GeolocationResult {
  lat: number;
  lng: number;
  accuracyMeters: number;
}

export interface UseBrowserGeolocationReturn {
  locating: boolean;
  error: string | null;
  permissionState: GeolocationPermissionState;
  clearError: () => void;
  requestCurrentLocation: () => Promise<GeolocationResult | null>;
}

export function formatGeolocationError(err: { code?: number; message?: string }): string {
  switch (err.code) {
    case 1:
      return 'Location permission denied. Allow location access in your browser site settings, or use Place Search, Campus Presets, or drag the map pin manually.';
    case 2:
      return 'Unable to determine your GPS/network position right now. Try moving near a window or select a location manually on the map.';
    case 3:
      return 'Location lookup timed out after 10 seconds. Please retry or drag the marker on the map manually.';
    default:
      return err.message || 'Unable to access device location. Please enter or pick a location manually.';
  }
}

export function useBrowserGeolocation(): UseBrowserGeolocationReturn {
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permissionState, setPermissionState] = useState<GeolocationPermissionState>(() =>
    typeof navigator !== 'undefined' && 'geolocation' in navigator ? 'unknown' : 'unsupported',
  );

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setPermissionState('unsupported');
      return;
    }
    if (!navigator.permissions?.query) return;

    let cancelled = false;
    let statusObj: PermissionStatus | null = null;
    const handleChange = () => {
      if (!cancelled && statusObj) {
        setPermissionState(statusObj.state as GeolocationPermissionState);
      }
    };

    navigator.permissions
      .query({ name: 'geolocation' })
      .then((status) => {
        if (cancelled) return;
        statusObj = status;
        setPermissionState(status.state as GeolocationPermissionState);
        status.addEventListener('change', handleChange);
      })
      .catch(() => {
        // Permissions API unsupported for geolocation in some browsers
      });

    return () => {
      cancelled = true;
      if (statusObj) {
        statusObj.removeEventListener('change', handleChange);
      }
    };
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const requestCurrentLocation = useCallback((): Promise<GeolocationResult | null> => {
    setError(null);

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setPermissionState('unsupported');
      setError(
        'Browser Geolocation API is not supported in this browser. Use Place Search, drag the map pin, or enter coordinates manually.',
      );
      return Promise.resolve(null);
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setError(
        'Browser geolocation requires a secure HTTPS (or localhost) context. Please use Place Search or enter coordinates manually.',
      );
      return Promise.resolve(null);
    }

    setLocating(true);
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setLocating(false);
          setPermissionState('granted');
          setError(null);
          resolve({
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            accuracyMeters: Math.round(pos.coords.accuracy || 50),
          });
        },
        (geoErr) => {
          setLocating(false);
          if (geoErr.code === 1) {
            setPermissionState('denied');
          }
          setError(formatGeolocationError(geoErr));
          resolve(null);
        },
        {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 60000,
        },
      );
    });
  }, []);

  return {
    locating,
    error,
    permissionState,
    clearError,
    requestCurrentLocation,
  };
}
