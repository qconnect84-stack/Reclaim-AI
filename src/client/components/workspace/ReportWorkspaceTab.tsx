import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import L from 'leaflet';
import gsap from 'gsap';
import {
  ArrowRight,
  ClipboardList,
  Crosshair,
  EyeOff,
  GitCompareArrows,
  HandHeart,
  Lock,
  MapPin,
  PackageCheck,
  Search,
  Send,
  Shield,
  ShieldCheck,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { CAMPUS_PRESETS, ITEM_CATEGORIES } from '../../../shared/constants.js';
import type {
  ItemCategory,
  ItemPublicView,
  ItemType,
  LocationSearchResult,
  MatchPublicView,
  UserPublic,
} from '../../../shared/schemas.js';
import { api, ApiError } from '../../api/client.js';
import {
  generateIdempotencyKey,
  submitItemReport,
  toLocalDateTimeInput,
  validateImageUploadFile,
} from '../../api/reportSubmission.js';
import { useBrowserGeolocation } from '../../hooks/useBrowserGeolocation.js';
import { OSM_ATTRIBUTION, OSM_TILE_URL, PICKER_MARKER_ICON } from '../leafletIcons.js';
import { HeroThreeCanvas } from './HeroThreeCanvas.js';

interface ReportWorkspaceTabProps {
  user: UserPublic;
  demoUsersEnabled: boolean;
  aiConfigured: boolean;
  signedUploadsEnabled: boolean;
  onBrowseReports: () => void;
  onOpenMatchCase: () => void;
  onReportCreated: (result: { item: ItemPublicView; matchesCreated: MatchPublicView[] }) => void;
  onShowToast: (message: string) => void;
}

export function ReportWorkspaceTab({
  user,
  demoUsersEnabled,
  aiConfigured,
  signedUploadsEnabled,
  onBrowseReports,
  onOpenMatchCase,
  onReportCreated,
  onShowToast,
}: ReportWorkspaceTabProps) {
  const defaultPreset = CAMPUS_PRESETS[0];
  const heroRef = useRef<HTMLDivElement | null>(null);
  const formAnchorRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  const [reportType, setReportType] = useState<ItemType>('lost');
  const [title, setTitle] = useState('Matte Black Wireless Earbuds Case');
  const [category, setCategory] = useState<ItemCategory>('electronics');
  const [description, setDescription] = useState(
    'Left my compact matte black wireless earbuds charging case near the 2nd-floor reading desks. Has a faint scuff on the lid hinge.',
  );
  const [privateSerial, setPrivateSerial] = useState('SN-WF1000-9421');
  const [serialIsTailOnly, setSerialIsTailOnly] = useState(false);
  const [confidentialEvidence, setConfidentialEvidence] = useState('');
  const [privateNotes, setPrivateNotes] = useState(
    'Inside the lid near the serial print is a small silver "ML" sticker dot, and only the left earbud is inside.',
  );
  const [occurredAt, setOccurredAt] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() - 1000 * 60 * 90)),
  );

  const [selectedPresetIdx, setSelectedPresetIdx] = useState<number>(0);
  const [placeSearchQuery, setPlaceSearchQuery] = useState('');
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [placeResults, setPlaceResults] = useState<LocationSearchResult[]>([]);
  const [landmark, setLandmark] = useState<string>(defaultPreset.name);
  const [zone, setZone] = useState<string>(defaultPreset.zone);
  const [lat, setLat] = useState<number>(defaultPreset.lat);
  const [lng, setLng] = useState<number>(defaultPreset.lng);
  const [radius, setRadius] = useState<number>(250);
  const [hideExact, setHideExact] = useState<boolean>(false);
  const [privateLocationDetails, setPrivateLocationDetails] = useState('');

  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detectiveSteps, setDetectiveSteps] = useState<string[]>([]);
  const [latestCreatedItem, setLatestCreatedItem] = useState<ItemPublicView | null>(null);
  const [latestMatchesCount, setLatestMatchesCount] = useState(0);

  const {
    locating,
    error: geoError,
    clearError: clearGeoError,
    requestCurrentLocation,
  } = useBrowserGeolocation();

  useEffect(() => {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion || !heroRef.current) return;

    const ctx = gsap.context(() => {
      gsap.from('.reveal-word', {
        yPercent: 105,
        opacity: 0,
        duration: 0.9,
        stagger: 0.06,
        ease: 'power4.out',
        clearProps: 'transform,opacity',
      });
    }, heroRef);

    return () => {
      ctx.revert();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }
    };
  }, [imagePreviewUrl]);

  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, { zoomControl: true, scrollWheelZoom: false }).setView(
      [defaultPreset.lat, defaultPreset.lng],
      16,
    );

    L.tileLayer(OSM_TILE_URL, {
      attribution: OSM_ATTRIBUTION,
      maxZoom: 19,
    }).addTo(map);

    const marker = L.marker([defaultPreset.lat, defaultPreset.lng], {
      icon: PICKER_MARKER_ICON,
      draggable: true,
    }).addTo(map);

    const circle = L.circle([defaultPreset.lat, defaultPreset.lng], {
      radius: 250,
      color: '#1A3D2F',
      fillColor: '#2E6851',
      fillOpacity: 0.18,
      weight: 1.5,
    }).addTo(map);

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      setLat(Number(pos.lat.toFixed(6)));
      setLng(Number(pos.lng.toFixed(6)));
      setLandmark('Custom Pinned Location');
      setZone('Campus Vicinity');
      setSelectedPresetIdx(-1);
    });

    map.on('click', (e: L.LeafletMouseEvent) => {
      setLat(Number(e.latlng.lat.toFixed(6)));
      setLng(Number(e.latlng.lng.toFixed(6)));
      setLandmark('Custom Pinned Location');
      setZone('Campus Vicinity');
      setSelectedPresetIdx(-1);
    });

    mapRef.current = map;
    markerRef.current = marker;
    circleRef.current = circle;

    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 80);

    return () => {
      window.clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      circleRef.current = null;
    };
  }, [defaultPreset.lat, defaultPreset.lng]);

  useEffect(() => {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (markerRef.current && circleRef.current && mapRef.current) {
      markerRef.current.setLatLng([lat, lng]);
      circleRef.current.setLatLng([lat, lng]);
      circleRef.current.setRadius(radius);
      mapRef.current.setView([lat, lng], mapRef.current.getZoom(), { animate: false });
    }
  }, [lat, lng, radius]);

  function selectPreset(idx: number) {
    const p = CAMPUS_PRESETS[idx];
    if (!p) return;
    clearGeoError();
    setPlaceResults([]);
    setSelectedPresetIdx(idx);
    setLandmark(p.name);
    setZone(p.zone);
    setLat(p.lat);
    setLng(p.lng);
  }

  async function handleUseCurrentLocation() {
    setPlaceResults([]);
    setSelectedPresetIdx(CAMPUS_PRESETS.length);
    const coords = await requestCurrentLocation();
    if (!coords) return;
    setLat(Number(coords.lat.toFixed(6)));
    setLng(Number(coords.lng.toFixed(6)));
    setLandmark('Current Campus Area');
    setZone('Campus Vicinity');
    onShowToast('Centered map on your current browser location.');
  }

  async function handleFindPlace() {
    const q = placeSearchQuery.trim();
    if (q.length < 2) {
      onShowToast('Enter a building, street, or zone name to search.');
      return;
    }
    setSearchingPlaces(true);
    try {
      const res = await api.searchLocations(q, 5);
      setPlaceResults(res.results);
      const first = res.results[0];
      if (first) {
        setLat(first.lat);
        setLng(first.lng);
        setLandmark(first.placeName);
        setZone(first.zone);
        setSelectedPresetIdx(-1);
        onShowToast(`Centered map on ${first.placeName}.`);
      } else {
        onShowToast('No exact place match — click or drag the map pin manually.');
      }
    } catch {
      onShowToast('Location search unavailable — drag the map marker to refine.');
    } finally {
      setSearchingPlaces(false);
    }
  }

  function applySample(kind: 'lost' | 'found') {
    const now = new Date();
    clearGeoError();
    setError(null);
    if (kind === 'lost') {
      setReportType('lost');
      setTitle('Matte Black Wireless Earbuds Case');
      setCategory('electronics');
      setDescription(
        'Left my compact matte black wireless earbuds charging case near the 2nd-floor reading desks. Has a faint scuff on the lid hinge.',
      );
      setPrivateSerial('SN-WF1000-9421');
      setSerialIsTailOnly(false);
      setConfidentialEvidence('');
      setPrivateNotes(
        'Inside the lid near the serial print is a small silver "ML" sticker dot, and only the left earbud is inside.',
      );
      setOccurredAt(toLocalDateTimeInput(new Date(now.getTime() - 1000 * 60 * 90)));
      selectPreset(0);
      onShowToast('Prefilled Lost sample.');
    } else {
      setReportType('found');
      setTitle('Dark Earbuds Charging Case Found at Library');
      setCategory('electronics');
      setDescription(
        'Found a black wireless earbuds charging case tucked beside a study lamp on the upper library floor.',
      );
      setPrivateSerial('SN-WF1000-9421');
      setSerialIsTailOnly(false);
      setPrivateNotes('Faint scuff on left hinge.');
      setConfidentialEvidence(
        'Only the left earbud is inside; small silver "ML" sticker dot tucked inside the lid.',
      );
      setOccurredAt(toLocalDateTimeInput(new Date(now.getTime() - 1000 * 60 * 30)));
      setSelectedPresetIdx(0);
      setLandmark(CAMPUS_PRESETS[0].name);
      setZone(CAMPUS_PRESETS[0].zone);
      setLat(Number((CAMPUS_PRESETS[0].lat + 0.00018).toFixed(6)));
      setLng(Number((CAMPUS_PRESETS[0].lng - 0.00012).toFixed(6)));
      onShowToast('Prefilled Found sample.');
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setError(null);
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
      setImagePreviewUrl(null);
    }
    if (!file) {
      setImageFile(null);
      return;
    }
    const validationError = validateImageUploadFile(file);
    if (validationError) {
      setError(validationError);
      setImageFile(null);
      return;
    }
    setImageFile(file);
    setImagePreviewUrl(URL.createObjectURL(file));
  }

  function clearImage() {
    if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
    setImageFile(null);
    setImagePreviewUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function syncRadius(val: number) {
    const clamped = Math.min(Math.max(Number(val) || 250, 200), 25000);
    setRadius(clamped);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const parsedDate = new Date(occurredAt);
    if (Number.isNaN(parsedDate.getTime())) {
      setError('Please provide a valid date and time.');
      return;
    }

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateIdempotencyKey();
    }

    setSubmitting(true);
    setDetectiveSteps([
      '[1/3] Sealing private serial & notes...',
      `[2/3] Generalizing coordinates (${radius} m circle)...`,
    ]);

    try {
      const res = await submitItemReport({
        type: reportType,
        title,
        category,
        description,
        privateNotes,
        privateSerialNumber: privateSerial,
        serialIsTailOnly,
        confidentialEvidence,
        occurredAtIso: parsedDate.toISOString(),
        location: {
          placeName: landmark.trim() || defaultPreset.name,
          zone: zone.trim(),
          lat,
          lng,
          radiusMeters: radius,
          isPrivateAddress: hideExact,
        },
        privateLocationDetails,
        imageFile,
        signedUploadsEnabled,
        idempotencyKey: idempotencyKeyRef.current,
      });

      idempotencyKeyRef.current = null;
      clearImage();
      setLatestCreatedItem(res.item);
      setLatestMatchesCount(res.matchesCreated.length);

      if (res.item.processingStatus !== 'ready') {
        setDetectiveSteps([
          `[1/3] Report "${res.item.title}" stored durably.`,
          `[2/3] AI processing deferred (${res.item.processingError || 'model offline'}).`,
          '[3/3] Retry anytime from Case Board & Radar.',
        ]);
      } else if (res.matchesCreated.length > 0) {
        const pct = Math.round((res.matchesCreated[0]?.scores.overall ?? 0.9) * 100);
        setDetectiveSteps([
          `[1/3] Sealed private proofs for "${res.item.title}".`,
          `[2/3] Generalizing coordinates (${radius} m circle)...`,
          `[3/3] ${pct}% match candidate found (${res.matchesCreated.length} total)!`,
        ]);
      } else {
        setDetectiveSteps([
          `[1/3] Sealed private proofs for "${res.item.title}".`,
          `[2/3] Generalizing coordinates (${radius} m circle)...`,
          '[3/3] Signal indexed live on Case Board.',
        ]);
      }

      onReportCreated(res);
      onShowToast(
        res.matchesCreated.length > 0
          ? `Report submitted — ${res.matchesCreated.length} match candidate(s) found!`
          : `Report "${res.item.title}" added to Case Board.`,
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to submit report to the Detective pipeline.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div id="view-report" role="tabpanel" aria-labelledby="tab-report" className="space-y-8">
      {/* ELEVATED 3D MOTION HERO BANNER */}
      <section
        ref={heroRef}
        className="hero-surface relative rounded-[28px] overflow-hidden shadow-xl shadow-forest-950/15 border border-forest-800/60"
      >
        <HeroThreeCanvas />

        <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center px-7 py-10 sm:px-11 sm:py-12 lg:py-14">
          <div className="lg:col-span-7 space-y-5">
            <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.22em] text-gold-200">
              <span className="w-1.5 h-1.5 rounded-full bg-gold-300" aria-hidden="true" />
              <span>Lost and Found</span>
            </div>

            <h1 className="font-serif text-4xl sm:text-6xl leading-[0.98] tracking-tight text-alabaster-50">
              <span className="reveal-line"><span className="reveal-word">What</span></span>{' '}
              <span className="reveal-line"><span className="reveal-word">if</span></span>{' '}
              <span className="reveal-line"><span className="reveal-word italic text-gold-300">lost</span></span>{' '}
              <span className="reveal-line"><span className="reveal-word">didn’t</span></span>{' '}
              <br />
              <span className="reveal-line"><span className="reveal-word">mean</span></span>{' '}
              <span className="reveal-line"><span className="reveal-word">gone?</span></span>
            </h1>

            <p className="max-w-md text-sm sm:text-[15px] text-alabaster-200/85 leading-relaxed font-light">
              Report a lost or found item, compare the details, and verify ownership before it changes hands.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                id="hero-start-btn"
                onClick={() => formAnchorRef.current?.scrollIntoView({ behavior: 'smooth' })}
                className="magnetic-btn inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-gold-200 text-forest-950 text-xs sm:text-sm font-semibold hover:bg-gold-100 transition-colors shadow-md shadow-black/15"
              >
                <span>Start a report</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                id="hero-browse-btn"
                onClick={onBrowseReports}
                className="magnetic-btn inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-forest-900/75 hover:bg-forest-800/85 text-alabaster-50 border border-alabaster-100/25 text-xs sm:text-sm font-medium transition-colors backdrop-blur-sm"
              >
                <span>Browse reports</span>
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 min-h-[190px] sm:min-h-[230px] lg:min-h-[260px]" aria-hidden="true" />
        </div>
      </section>

      {/* TWO-COLUMN REPORT STUDIO & GUIDANCE SIDEBAR */}
      <div
        id="report-form-anchor"
        ref={formAnchorRef}
        className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start"
      >
        <form
          id="report-form"
          onSubmit={(e) => void handleSubmit(e)}
          className="lg:col-span-8 bg-white rounded-3xl border border-forest-950/8 shadow-sm p-6 sm:p-8 space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-5 border-b border-forest-950/6">
            <div>
              <h2 className="font-serif text-3xl text-forest-950 leading-none">Start a report</h2>
              <p className="text-xs text-forest-900/75 mt-1.5">
                Tell us what happened and add details someone can recognize.
              </p>
            </div>
            {demoUsersEnabled && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  id="prefill-lost-btn"
                  onClick={() => applySample('lost')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-alabaster-100 hover:bg-alabaster-200/80 text-forest-900 text-[11px] font-medium border border-forest-950/8 transition-colors"
                >
                  <Wand2 className="w-3 h-3 text-forest-700" aria-hidden="true" />
                  <span>Prefill Lost Sample</span>
                </button>
                <button
                  type="button"
                  id="prefill-found-btn"
                  onClick={() => applySample('found')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-alabaster-100 hover:bg-alabaster-200/80 text-forest-900 text-[11px] font-medium border border-forest-950/8 transition-colors"
                >
                  <PackageCheck className="w-3 h-3 text-forest-700" aria-hidden="true" />
                  <span>Prefill Found Sample</span>
                </button>
              </div>
            )}
          </div>

          {error && (
            <div
              className="rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900 font-medium"
              role="alert"
            >
              {error}
            </div>
          )}

          {/* Report Type */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-forest-950">Report Type</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Report Type">
              <button
                type="button"
                id="type-lost-btn"
                role="radio"
                aria-checked={reportType === 'lost'}
                onClick={() => setReportType('lost')}
                className={`flex items-center gap-3 px-4 py-3 rounded-2xl text-sm font-medium transition-all text-left ${
                  reportType === 'lost'
                    ? 'border-2 border-rose-400/80 bg-rose-50/45 text-rose-800'
                    : 'border border-forest-950/12 bg-alabaster-50 text-forest-900/80 hover:border-forest-700/40'
                }`}
              >
                <span
                  id="lost-radio-dot"
                  className={`w-4 h-4 rounded-full bg-white shrink-0 ${
                    reportType === 'lost' ? 'border-4 border-rose-600' : 'border border-forest-950/30'
                  }`}
                  aria-hidden="true"
                />
                <Search className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
                <span>I lost an item</span>
              </button>

              <button
                type="button"
                id="type-found-btn"
                role="radio"
                aria-checked={reportType === 'found'}
                onClick={() => setReportType('found')}
                className={`flex items-center gap-3 px-4 py-3 rounded-2xl text-sm font-medium transition-all text-left ${
                  reportType === 'found'
                    ? 'border-2 border-emerald-600/80 bg-emerald-50/60 text-emerald-900'
                    : 'border border-forest-950/12 bg-alabaster-50 text-forest-900/80 hover:border-forest-700/40'
                }`}
              >
                <span
                  id="found-radio-dot"
                  className={`w-4 h-4 rounded-full bg-white shrink-0 ${
                    reportType === 'found' ? 'border-4 border-emerald-700' : 'border border-forest-950/30'
                  }`}
                  aria-hidden="true"
                />
                <HandHeart className="w-4 h-4 text-forest-700 shrink-0" aria-hidden="true" />
                <span>I found an item</span>
              </button>
            </div>
          </div>

          {/* Title & Category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="item-title" className="block text-xs font-medium text-forest-950 mb-1.5">
                Item title
              </label>
              <input
                id="item-title"
                type="text"
                required
                minLength={3}
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="input-editorial w-full rounded-xl border border-forest-950/15 bg-alabaster-50/70 px-3.5 py-2.5 text-sm text-forest-950"
              />
            </div>
            <div>
              <label htmlFor="item-category" className="block text-xs font-medium text-forest-950 mb-1.5">
                Category
              </label>
              <select
                id="item-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as ItemCategory)}
                className="input-editorial w-full rounded-xl border border-forest-950/15 bg-alabaster-50/70 px-3.5 py-2.5 text-sm text-forest-950"
              >
                {ITEM_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="public-desc" className="block text-xs font-medium text-forest-950 mb-1.5">
              Public description &amp; visible markings
            </label>
            <textarea
              id="public-desc"
              rows={2}
              required
              minLength={10}
              maxLength={2000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="input-editorial w-full rounded-xl border border-forest-950/15 bg-alabaster-50/70 px-3.5 py-2.5 text-sm text-forest-950 leading-relaxed"
            />
          </div>

          {/* Private Ownership Details */}
          <div className="rounded-2xl bg-emerald-50/55 border border-emerald-900/12 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-forest-950">
                <Lock className="w-3.5 h-3.5 text-forest-700" aria-hidden="true" />
                <span>Private ownership details</span>
              </div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-forest-800 bg-white/90 px-2.5 py-0.5 rounded-full border border-emerald-900/10">
                Sealed Proof
              </span>
            </div>

            <div className="space-y-2">
              <label htmlFor="private-serial" className="block text-xs font-medium text-forest-950">
                Private serial number / IMEI / unique ID (optional)
              </label>
              <input
                id="private-serial"
                type="text"
                maxLength={80}
                value={privateSerial}
                onChange={(e) => setPrivateSerial(e.target.value)}
                className="input-editorial w-full rounded-xl border border-forest-950/15 bg-white px-3.5 py-2 text-sm font-mono text-forest-950"
              />
              <label className="flex items-start gap-2 pt-0.5 cursor-pointer">
                <input
                  id="partial-serial-toggle"
                  type="checkbox"
                  checked={serialIsTailOnly}
                  onChange={(e) => setSerialIsTailOnly(e.target.checked)}
                  className="mt-0.5 accent-forest-800 rounded"
                />
                <span className="text-[11px] text-forest-900/80 leading-snug">
                  Serial entered above is only the last 4–5 characters (partial tail)
                  <span className="block text-forest-900/75 mt-0.5">
                    Used internally to disambiguate identical brand/model items. Claimants never see the found item&apos;s serial.
                  </span>
                </span>
              </label>
            </div>

            {reportType === 'found' && (
              <div>
                <label htmlFor="confidential-evidence" className="block text-xs font-medium text-forest-950 mb-1.5">
                  Confidential finder-provided evidence (hidden from claimants)
                </label>
                <textarea
                  id="confidential-evidence"
                  rows={2}
                  maxLength={1000}
                  value={confidentialEvidence}
                  onChange={(e) => setConfidentialEvidence(e.target.value)}
                  placeholder="Describe concealed contents, lockscreen image, secret engraving, or hidden sticker so Verification Agent can quiz claimants securely."
                  className="input-editorial w-full rounded-xl border border-forest-950/15 bg-white px-3.5 py-2 text-sm text-forest-950 leading-relaxed"
                />
              </div>
            )}

            <div>
              <label htmlFor="private-notes" className="block text-xs font-medium text-forest-950 mb-1.5">
                Private ownership notes (visible only to you and stewards)
              </label>
              <textarea
                id="private-notes"
                rows={2}
                maxLength={1000}
                value={privateNotes}
                onChange={(e) => setPrivateNotes(e.target.value)}
                className="input-editorial w-full rounded-xl border border-forest-950/15 bg-white px-3.5 py-2 text-sm text-forest-950 leading-relaxed"
              />
            </div>
          </div>

          {/* Date/Time & Photo */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="date-last-seen" className="block text-xs font-medium text-forest-950 mb-1.5">
                Date &amp; time {reportType === 'lost' ? 'last seen' : 'found'}
              </label>
              <input
                id="date-last-seen"
                type="datetime-local"
                required
                value={occurredAt}
                onChange={(e) => setOccurredAt(e.target.value)}
                className="input-editorial w-full rounded-xl border border-forest-950/15 bg-alabaster-50/70 px-3.5 py-2.5 text-sm text-forest-950"
              />
            </div>
            <div>
              <span className="block text-xs font-medium text-forest-950 mb-1.5">
                Item photo (JPEG, PNG, or WebP, max 5 MB)
              </span>
              <div className="flex flex-wrap items-center gap-3">
                <label
                  htmlFor="photo-upload-input"
                  className="cursor-pointer inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-forest-950/25 bg-alabaster-50/70 hover:bg-alabaster-100 text-xs font-medium text-forest-950 transition-colors"
                >
                  <Upload className="w-3.5 h-3.5 text-forest-700" aria-hidden="true" />
                  <span id="photo-upload-label">
                    {imageFile ? imageFile.name.slice(0, 18) : 'Upload photo'}
                  </span>
                </label>
                <input
                  id="photo-upload-input"
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={handleFileChange}
                />
                {imageFile && (
                  <button
                    type="button"
                    onClick={clearImage}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-forest-950/15 text-xs text-forest-900 hover:bg-alabaster-100"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                )}
                {imagePreviewUrl && (
                  <img
                    id="photo-preview"
                    src={imagePreviewUrl}
                    alt={`Preview of uploaded ${reportType} item`}
                    className="w-10 h-10 rounded-lg object-cover border border-forest-950/15"
                  />
                )}
              </div>
            </div>
          </div>

          {/* Location & Geospatial Radius */}
          <div className="rounded-2xl border border-forest-950/10 bg-alabaster-50/45 p-5 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-xs font-semibold text-forest-950">
                Location &amp; Geospatial Radius
              </h3>
              <span
                id="active-zone-pill"
                className="text-[11px] font-mono text-forest-900 bg-emerald-50 border border-emerald-900/15 px-2.5 py-0.5 rounded-full"
              >
                {landmark}
              </span>
            </div>

            <div id="campus-presets" className="flex flex-wrap gap-2">
              {CAMPUS_PRESETS.map((z, idx) => (
                <button
                  key={z.name}
                  type="button"
                  onClick={() => selectPreset(idx)}
                  className={`campus-preset-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border transition-all ${
                    selectedPresetIdx === idx
                      ? 'bg-forest-900 text-alabaster-50 border-forest-900 shadow-2xs'
                      : 'bg-white text-forest-900 border-forest-950/15 hover:border-forest-700'
                  }`}
                >
                  <MapPin className="w-3 h-3" aria-hidden="true" />
                  <span>{z.name}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => void handleUseCurrentLocation()}
                disabled={locating}
                className={`campus-preset-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border transition-all ${
                  selectedPresetIdx === CAMPUS_PRESETS.length
                    ? 'bg-forest-900 text-alabaster-50 border-forest-900 shadow-2xs'
                    : 'bg-white text-forest-900 border-forest-950/15 hover:border-forest-700'
                }`}
              >
                <Crosshair className="w-3 h-3" aria-hidden="true" />
                <span>{locating ? 'Locating...' : 'Use Current Location'}</span>
              </button>
            </div>

            {geoError && (
              <div
                className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900"
                role="alert"
              >
                {geoError}
              </div>
            )}

            <div>
              <label htmlFor="place-search-input" className="block text-[11px] font-medium text-forest-900/80 mb-1.5">
                Search address or landmark
              </label>
              <div className="flex gap-2">
                <input
                  id="place-search-input"
                  type="text"
                  value={placeSearchQuery}
                  onChange={(e) => setPlaceSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleFindPlace();
                    }
                  }}
                  placeholder="Search street, building, transit station, or neighborhood..."
                  className="input-editorial flex-1 rounded-xl border border-forest-950/15 bg-white px-3.5 py-2 text-xs text-forest-950"
                />
                <button
                  type="button"
                  id="find-place-btn"
                  disabled={searchingPlaces}
                  onClick={() => void handleFindPlace()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-alabaster-100 border border-forest-950/15 text-xs font-medium text-forest-950 transition-colors shrink-0"
                >
                  <Search className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{searchingPlaces ? 'Searching...' : 'Find Place'}</span>
                </button>
              </div>
              {placeResults.length > 0 && (
                <div className="mt-2 rounded-xl border border-forest-950/12 bg-white p-1.5 space-y-1">
                  {placeResults.map((res) => (
                    <button
                      key={`${res.lat}-${res.lng}-${res.placeName}`}
                      type="button"
                      onClick={() => {
                        setLat(res.lat);
                        setLng(res.lng);
                        setLandmark(res.placeName);
                        setZone(res.zone);
                        setPlaceResults([]);
                        setSelectedPresetIdx(-1);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-alabaster-100 text-xs text-forest-950"
                    >
                      <strong className="block">{res.placeName}</strong>
                      <span className="text-[11px] text-forest-900/75">{res.displayName}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="landmark-input" className="block text-[11px] font-medium text-forest-900/80 mb-1">
                  Landmark / building name
                </label>
                <input
                  id="landmark-input"
                  type="text"
                  value={landmark}
                  onChange={(e) => setLandmark(e.target.value)}
                  className="input-editorial w-full rounded-xl border border-forest-950/15 bg-white px-3 py-2 text-xs text-forest-950"
                />
              </div>
              <div>
                <label htmlFor="zone-input" className="block text-[11px] font-medium text-forest-900/80 mb-1">
                  Campus / neighborhood zone
                </label>
                <input
                  id="zone-input"
                  type="text"
                  value={zone}
                  onChange={(e) => setZone(e.target.value)}
                  className="input-editorial w-full rounded-xl border border-forest-950/15 bg-white px-3 py-2 text-xs text-forest-950"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
              <div className="md:col-span-7">
                <div
                  id="report-map"
                  ref={mapContainerRef}
                  className="w-full h-56 border border-forest-950/12 shadow-2xs"
                  aria-label="Interactive OpenStreetMap location picker"
                />
                <p className="text-[11px] text-forest-900/75 mt-1.5">
                  Drag the pin or click anywhere on the map to adjust the signal center.
                </p>
              </div>
              <div className="md:col-span-5 space-y-3">
                <div>
                  <label htmlFor="lat-input" className="block text-[11px] font-medium text-forest-900/80 mb-1">
                    Latitude
                  </label>
                  <input
                    id="lat-input"
                    type="number"
                    step="0.000001"
                    min={-90}
                    max={90}
                    value={lat}
                    onChange={(e) => {
                      const next = parseFloat(e.target.value);
                      if (Number.isFinite(next)) setLat(next);
                    }}
                    className="w-full rounded-xl border border-forest-950/15 bg-white px-3 py-2 text-xs font-mono text-forest-950"
                  />
                </div>
                <div>
                  <label htmlFor="lng-input" className="block text-[11px] font-medium text-forest-900/80 mb-1">
                    Longitude
                  </label>
                  <input
                    id="lng-input"
                    type="number"
                    step="0.000001"
                    min={-180}
                    max={180}
                    value={lng}
                    onChange={(e) => {
                      const next = parseFloat(e.target.value);
                      if (Number.isFinite(next)) setLng(next);
                    }}
                    className="w-full rounded-xl border border-forest-950/15 bg-white px-3 py-2 text-xs font-mono text-forest-950"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between text-[11px] font-medium text-forest-900/80 mb-1">
                    <label htmlFor="radius-number">Uncertainty radius (meters)</label>
                    <span className="font-mono text-forest-800" id="radius-label">
                      {radius} m
                    </span>
                  </div>
                  <input
                    id="radius-number"
                    type="number"
                    min={200}
                    max={25000}
                    step={25}
                    value={radius}
                    onChange={(e) => syncRadius(Number(e.target.value))}
                    className="input-editorial w-full rounded-xl border border-forest-950/15 bg-white px-3 py-1.5 text-xs font-mono text-forest-950 mb-1.5"
                  />
                  <input
                    id="radius-slider"
                    type="range"
                    min={200}
                    max={600}
                    step={25}
                    value={Math.min(radius, 600)}
                    onChange={(e) => syncRadius(Number(e.target.value))}
                    aria-label="Uncertainty radius slider"
                    className="w-full accent-forest-800 cursor-pointer"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-white border border-forest-950/8 p-4 space-y-3">
              <label htmlFor="hide-exact-toggle" className="flex items-center gap-2 cursor-pointer">
                <input
                  id="hide-exact-toggle"
                  type="checkbox"
                  checked={hideExact}
                  onChange={(e) => setHideExact(e.target.checked)}
                  className="accent-forest-800 rounded"
                />
                <EyeOff className="w-3.5 h-3.5 text-forest-700" aria-hidden="true" />
                <span className="text-xs font-medium text-forest-950">
                  Hide exact street/landmark name publicly (show zone area only)
                </span>
              </label>
              <div>
                <label htmlFor="private-location-notes" className="block text-[11px] font-medium text-forest-900/80 mb-1">
                  Private exact location notes (visible only to you &amp; stewards)
                </label>
                <input
                  id="private-location-notes"
                  type="text"
                  maxLength={300}
                  value={privateLocationDetails}
                  onChange={(e) => setPrivateLocationDetails(e.target.value)}
                  placeholder="e.g. Gate 3 apartment porch, locker #18, or exact room desk"
                  className="input-editorial w-full rounded-lg border border-forest-950/15 bg-alabaster-50/70 px-3 py-2 text-xs text-forest-950"
                />
              </div>
              <p className="text-[11px] text-forest-900/75 leading-relaxed">
                Privacy protection: public feeds and maps automatically generalize exact coordinates into an approximate area circle (minimum 200 m) and never expose private locations.
              </p>
            </div>
          </div>

          <div className="pt-4 border-t border-forest-950/8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <p id="submit-status-hint" className="text-xs text-forest-900/75">
              {aiConfigured
                ? `Signed in as ${user.name} — ready to run Detective.`
                : `Signed in as ${user.name} — saves cleanly (AI paused until Gemini key configured).`}
            </p>
            <button
              id="submit-report-btn"
              type="submit"
              disabled={submitting}
              className="magnetic-btn w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-full bg-forest-900 hover:bg-forest-800 text-alabaster-50 text-xs sm:text-sm font-medium transition-colors shadow-md disabled:opacity-60"
            >
              <Send className="w-3.5 h-3.5 text-gold-300" aria-hidden="true" />
              <span id="submit-btn-text">
                {submitting ? 'Running Detective...' : 'Submit & Run Detective'}
              </span>
            </button>
          </div>
        </form>

        {/* RIGHT STICKY GUIDANCE SIDEBAR */}
        <aside className="lg:col-span-4 lg:sticky lg:top-32 space-y-5">
          <div className="bg-white rounded-3xl border border-forest-950/8 shadow-sm p-6 space-y-5">
            <h3 className="text-sm font-semibold text-forest-950 tracking-tight">How recovery works</h3>
            <ol className="space-y-4">
              <li className="flex items-start gap-3.5">
                <span className="w-8 h-8 rounded-xl bg-alabaster-100 border border-forest-950/8 flex items-center justify-center text-forest-800 shrink-0">
                  <ClipboardList className="w-4 h-4" aria-hidden="true" />
                </span>
                <div>
                  <div className="text-xs font-semibold text-forest-950">Report an item</div>
                  <p className="text-xs text-forest-900/75 mt-0.5">Add a description and location.</p>
                </div>
              </li>
              <li className="flex items-start gap-3.5">
                <span className="w-8 h-8 rounded-xl bg-alabaster-100 border border-forest-950/8 flex items-center justify-center text-forest-800 shrink-0">
                  <GitCompareArrows className="w-4 h-4" aria-hidden="true" />
                </span>
                <div>
                  <div className="text-xs font-semibold text-forest-950">Review possible matches</div>
                  <p className="text-xs text-forest-900/75 mt-0.5">Check the details that set items apart.</p>
                </div>
              </li>
              <li className="flex items-start gap-3.5">
                <span className="w-8 h-8 rounded-xl bg-alabaster-100 border border-forest-950/8 flex items-center justify-center text-forest-800 shrink-0">
                  <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                </span>
                <div>
                  <div className="text-xs font-semibold text-forest-950">Verify and collect</div>
                  <p className="text-xs text-forest-900/75 mt-0.5">Confirm ownership before handoff.</p>
                </div>
              </li>
            </ol>
          </div>

          <div className="rounded-3xl bg-emerald-50/75 border border-emerald-900/12 p-6 space-y-2.5">
            <div className="w-8 h-8 rounded-xl bg-white/90 border border-emerald-900/10 flex items-center justify-center text-forest-800 mb-1">
              <Shield className="w-4 h-4" aria-hidden="true" />
            </div>
            <h3 className="text-sm font-semibold text-forest-950">Keep proof private</h3>
            <p className="text-xs text-forest-900/80 leading-relaxed">
              Put serial numbers, receipts and hidden markings in the private ownership section. Keep them out of the public description and photo.
            </p>
          </div>

          {detectiveSteps.length > 0 && (
            <div
              id="detective-console"
              className="rounded-3xl bg-forest-950 text-alabaster-50 p-6 space-y-3 shadow-lg"
              role="status"
              aria-live="polite"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono uppercase tracking-wider text-gold-300">
                  Detective Pipeline
                </span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">
                  {latestCreatedItem?.processingStatus === 'ready' ? 'Live' : 'Saved'}
                </span>
              </div>
              <div id="detective-steps" className="space-y-2 text-xs font-mono text-alabaster-200/85">
                {detectiveSteps.map((stepLine) => (
                  <div key={stepLine}>{stepLine}</div>
                ))}
              </div>
              {latestCreatedItem && (
                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    id="jump-to-radar-btn"
                    onClick={onBrowseReports}
                    className="w-full py-2 px-4 rounded-full bg-gold-200 text-forest-950 text-xs font-semibold hover:bg-gold-100 transition-colors"
                  >
                    Inspect on Case Board &amp; Radar →
                  </button>
                  {latestMatchesCount > 0 && (
                    <button
                      type="button"
                      onClick={onOpenMatchCase}
                      className="w-full py-2 px-4 rounded-full bg-forest-800 text-gold-200 text-xs font-semibold border border-gold-300/30 hover:bg-forest-700 transition-colors"
                    >
                      Open {latestMatchesCount} Match Case →
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
