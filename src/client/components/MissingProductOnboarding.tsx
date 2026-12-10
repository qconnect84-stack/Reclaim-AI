import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Compass,
  ImagePlus,
  KeyRound,
  Lock,
  MapPin,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  CAMPUS_PRESETS,
  CATEGORY_VERIFICATION_GUIDANCE,
  ITEM_CATEGORIES,
} from '../../shared/constants.js';
import type {
  GeoLocation,
  ItemCategory,
  ItemPublicView,
  MatchPublicView,
  UserPublic,
} from '../../shared/schemas.js';
import { ApiError } from '../api/client.js';
import {
  generateIdempotencyKey,
  submitItemReport,
  toLocalDateTimeInput,
  validateImageUploadFile,
} from '../api/reportSubmission.js';
import { LocationPicker } from './LocationPicker.js';

interface MissingProductOnboardingProps {
  initialQuery: string;
  matchedFoundItems: ItemPublicView[];
  searchingMatches: boolean;
  user: UserPublic;
  aiConfigured: boolean;
  signedUploadsEnabled: boolean;
  onInspectMatchesOnBoard: (query: string) => void;
  onCancel: () => void;
  onProcessingChange: (processing: boolean) => void;
  onCompleted: (result: { item: ItemPublicView; matchesCreated: MatchPublicView[] }) => void;
}

type OnboardingStep = 1 | 2 | 3 | 4;

const STEP_LABELS: ReadonlyArray<{ step: OnboardingStep; title: string }> = [
  { step: 1, title: 'Product Details' },
  { step: 2, title: 'Ownership Proof' },
  { step: 3, title: 'Last-Seen Location' },
  { step: 4, title: 'Review & Submit' },
];

export function MissingProductOnboarding({
  initialQuery,
  matchedFoundItems,
  searchingMatches,
  user,
  aiConfigured,
  signedUploadsEnabled,
  onInspectMatchesOnBoard,
  onCancel,
  onProcessingChange,
  onCompleted,
}: MissingProductOnboardingProps) {
  const defaultPreset = CAMPUS_PRESETS[0];
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  const [step, setStep] = useState<OnboardingStep>(1);
  const [title, setTitle] = useState(initialQuery);
  const [category, setCategory] = useState<ItemCategory>('electronics');
  const [description, setDescription] = useState('');
  const [occurredAt, setOccurredAt] = useState(() => toLocalDateTimeInput(new Date()));
  const [privateSerialNumber, setPrivateSerialNumber] = useState('');
  const [serialIsTailOnly, setSerialIsTailOnly] = useState(false);
  const [privateNotes, setPrivateNotes] = useState('');
  const [location, setLocation] = useState<GeoLocation>({
    placeName: defaultPreset.name,
    zone: defaultPreset.zone,
    lat: defaultPreset.lat,
    lng: defaultPreset.lng,
    radiusMeters: 250,
    isPrivateAddress: false,
  });
  const [privateLocationDetails, setPrivateLocationDetails] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setTitle(initialQuery);
    setStep(1);
    setError(null);
    idempotencyKeyRef.current = null;
    window.requestAnimationFrame(() => {
      headingRef.current?.focus();
    });
  }, [initialQuery]);

  useEffect(() => {
    return () => {
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }
    };
  }, [imagePreviewUrl]);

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
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }
    setImageFile(null);
    setImagePreviewUrl(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  function validateCurrentStep(targetStep: OnboardingStep): boolean {
    setError(null);
    if (step === 1 && targetStep > 1) {
      if (title.trim().length < 3) {
        setError('Please enter at least 3 characters for your missing product title.');
        return false;
      }
      if (description.trim().length < 10) {
        setError('Please describe visible characteristics (at least 10 characters) so ReClaim AI can distinguish your product.');
        return false;
      }
      const parsedDate = new Date(occurredAt);
      if (Number.isNaN(parsedDate.getTime())) {
        setError('Please enter a valid date and time when the item went missing.');
        return false;
      }
    }
    if (step === 3 && targetStep > 3) {
      if (location.placeName.trim().length < 2) {
        setError('Please enter or select a place name where the item was last seen.');
        return false;
      }
    }
    return true;
  }

  function goToStep(nextStep: OnboardingStep) {
    if (!validateCurrentStep(nextStep)) return;
    setStep(nextStep);
  }

  async function handleSubmitOnboarding() {
    setError(null);
    const parsedDate = new Date(occurredAt);
    if (Number.isNaN(parsedDate.getTime())) {
      setError('Please enter a valid date and time when the item went missing.');
      return;
    }

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateIdempotencyKey();
    }

    setSubmitting(true);
    onProcessingChange(true);
    try {
      const result = await submitItemReport({
        type: 'lost',
        title,
        category,
        description,
        privateNotes,
        privateSerialNumber,
        serialIsTailOnly,
        confidentialEvidence: '',
        occurredAtIso: parsedDate.toISOString(),
        location,
        privateLocationDetails,
        imageFile,
        signedUploadsEnabled,
        idempotencyKey: idempotencyKeyRef.current,
      });
      idempotencyKeyRef.current = null;
      clearImage();
      onCompleted(result);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to submit your missing product onboarding report. Please retry.',
      );
    } finally {
      setSubmitting(false);
      onProcessingChange(false);
    }
  }

  const categoryLabel =
    ITEM_CATEGORIES.find((item) => item.id === category)?.label ?? category;
  const tips = CATEGORY_VERIFICATION_GUIDANCE[category] ?? [];

  return (
    <section
      id="missing-product-onboarding"
      className="card onboarding-panel"
      aria-labelledby="onboarding-heading"
    >
      <div className="onboarding-header">
        <div>
          <span className="badge badge-info" style={{ marginBottom: '0.45rem' }}>
            <Compass size={13} aria-hidden="true" /> Missing Product Onboarding
          </span>
          <h2 id="onboarding-heading" tabIndex={-1} ref={headingRef} style={{ margin: '0.1rem 0 0.2rem' }}>
            Register missing product: &ldquo;{initialQuery}&rdquo;
          </h2>
          <p className="field-help" style={{ margin: 0 }}>
            Guided 4-step setup to fingerprint your product, store private ownership clues, and launch ReClaim AI detection.
          </p>
        </div>

        <button type="button" className="btn btn-sm" onClick={onCancel}>
          <ArrowLeft size={14} aria-hidden="true" />
          <span>New Search Query</span>
        </button>
      </div>

      <ol className="onboarding-stepper" aria-label="Onboarding steps">
        {STEP_LABELS.map((item) => {
          const isCurrent = item.step === step;
          const isDone = item.step < step;
          return (
            <li
              key={item.step}
              className={`onboarding-step-pill ${isCurrent ? 'current' : ''} ${isDone ? 'done' : ''}`}
              aria-current={isCurrent ? 'step' : undefined}
            >
              <span className="onboarding-step-num" aria-hidden="true">
                {isDone ? <CheckCircle2 size={15} /> : item.step}
              </span>
              <span>{item.title}</span>
            </li>
          );
        })}
      </ol>

      <div className="onboarding-match-check" role="status" aria-live="polite">
        <div className="onboarding-match-check-head">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700 }}>
            <Search size={16} aria-hidden="true" />
            <span>Instant Found-Report Check for &ldquo;{initialQuery}&rdquo;</span>
          </span>
          {matchedFoundItems.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onInspectMatchesOnBoard(initialQuery)}
            >
              <span>Inspect Found Items on Case Board</span>
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        {searchingMatches ? (
          <p className="field-help" style={{ margin: '0.35rem 0 0' }}>
            Scanning public found-item reports matching your query...
          </p>
        ) : matchedFoundItems.length > 0 ? (
          <div style={{ marginTop: '0.5rem' }}>
            <p className="field-help" style={{ margin: '0 0 0.5rem' }}>
              We found {matchedFoundItems.length} public found report(s) matching your search. Review them quickly or complete onboarding so ReClaim AI runs deep fingerprint &amp; proof matching:
            </p>
            <ul className="onboarding-found-list">
              {matchedFoundItems.slice(0, 3).map((found) => (
                <li key={found.id} className="onboarding-found-item">
                  <div>
                    <strong>{found.title}</strong>
                    <span className="field-help" style={{ display: 'block' }}>
                      {found.location.placeName}
                      {found.distanceKm != null ? ` (${found.distanceKm.toFixed(1)} km away)` : ''}
                    </span>
                  </div>
                  <span className="badge badge-found">Found</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="field-help" style={{ margin: '0.35rem 0 0' }}>
            No exact found-report matches surfaced from your query text yet. Complete this onboarding to index your product&apos;s visual, spatial, and private identity clues.
          </p>
        )}
      </div>

      {error && (
        <div className="banner-alert error" role="alert" style={{ marginTop: '0.9rem', marginBottom: 0 }}>
          <span>{error}</span>
        </div>
      )}

      <div className="form-stack" style={{ marginTop: '1rem' }}>
        {step === 1 && (
          <div className="form-stack">
            <div className="form-row-2">
              <div className="field-group">
                <label htmlFor="onboard-title" className="field-label">
                  Missing product name / model
                </label>
                <input
                  id="onboard-title"
                  type="text"
                  className="input"
                  required
                  minLength={3}
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Sony WH-1000XM5 Black Headphones"
                />
              </div>

              <div className="field-group">
                <label htmlFor="onboard-category" className="field-label">
                  Product category
                </label>
                <select
                  id="onboard-category"
                  className="select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ItemCategory)}
                >
                  {ITEM_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="onboard-description" className="field-label">
                Visible characteristics &amp; condition
              </label>
              <textarea
                id="onboard-description"
                className="textarea"
                required
                minLength={10}
                maxLength={2000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe brand, color, visible scratches, decals, case, or protective sleeve."
              />
            </div>

            <div className="form-row-2">
              <div className="field-group">
                <label htmlFor="onboard-occurred" className="field-label">
                  When did it go missing?
                </label>
                <input
                  id="onboard-occurred"
                  type="datetime-local"
                  className="input"
                  required
                  value={occurredAt}
                  onChange={(e) => setOccurredAt(e.target.value)}
                />
              </div>

              <div className="field-group">
                <span className="field-label">Optional reference photo (max 5 MB)</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                  <label htmlFor="onboard-image-upload" className="btn" style={{ cursor: 'pointer' }}>
                    <ImagePlus size={16} aria-hidden="true" />
                    <span>{imageFile ? 'Replace photo' : 'Upload Photo'}</span>
                  </label>
                  <input
                    id="onboard-image-upload"
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={handleFileChange}
                  />
                  {imageFile && (
                    <button type="button" className="btn btn-sm" onClick={clearImage}>
                      <X size={14} aria-hidden="true" />
                      <span>Remove ({imageFile.name})</span>
                    </button>
                  )}
                </div>
                {imagePreviewUrl && (
                  <img
                    src={imagePreviewUrl}
                    alt="Preview of missing product reference photo"
                    className="item-thumb"
                    style={{ marginTop: '0.5rem', height: '120px' }}
                  />
                )}
              </div>
            </div>

            <div className="onboarding-actions">
              <span className="field-help">Step 1 of 4</span>
              <button type="button" className="btn btn-primary" onClick={() => goToStep(2)}>
                <span>Next: Private Ownership Proof</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="form-stack">
            <fieldset className="fieldset-clean ownership-fields">
              <legend style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                <Lock size={14} aria-hidden="true" />
                <span>Private ownership details (never public)</span>
              </legend>

              <div className="field-group" style={{ marginBottom: '0.75rem' }}>
                <label
                  htmlFor="onboard-private-serial"
                  className="field-label"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                >
                  <KeyRound size={14} aria-hidden="true" />
                  <span>Private serial number / IMEI / unique ID (optional)</span>
                </label>
                <input
                  id="onboard-private-serial"
                  type="text"
                  className="input"
                  maxLength={80}
                  value={privateSerialNumber}
                  onChange={(e) => setPrivateSerialNumber(e.target.value)}
                  placeholder="e.g. SN-9921-9421 or engraved badge ID"
                />
                <label
                  htmlFor="onboard-serial-tail"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    marginTop: '0.45rem',
                    fontSize: '0.84rem',
                    color: '#334155',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    id="onboard-serial-tail"
                    type="checkbox"
                    checked={serialIsTailOnly}
                    onChange={(e) => setSerialIsTailOnly(e.target.checked)}
                  />
                  <span>Serial entered above is only the last 4–5 characters (partial tail)</span>
                </label>
              </div>

              <div className="field-group">
                <label htmlFor="onboard-private-notes" className="field-label">
                  Confidential proof cues for verification
                </label>
                <textarea
                  id="onboard-private-notes"
                  className="textarea"
                  maxLength={1000}
                  value={privateNotes}
                  onChange={(e) => setPrivateNotes(e.target.value)}
                  placeholder="Describe hidden stickers, paired device names, lockscreen details, or pocket contents only the real owner would know."
                />
              </div>

              {tips.length > 0 && (
                <div className="card" style={{ marginTop: '0.75rem', padding: '0.8rem 1rem', background: '#fffefa' }}>
                  <strong style={{ fontSize: '0.86rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <ShieldCheck size={15} aria-hidden="true" /> Helpful {categoryLabel} proof ideas:
                  </strong>
                  <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.15rem', fontSize: '0.85rem', color: '#334155' }}>
                    {tips.map((tip) => (
                      <li key={tip}>{tip}</li>
                    ))}
                  </ul>
                </div>
              )}
            </fieldset>

            <div className="onboarding-actions">
              <button type="button" className="btn" onClick={() => setStep(1)}>
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Back</span>
              </button>
              <button type="button" className="btn btn-primary" onClick={() => goToStep(3)}>
                <span>Next: Last-Seen Location</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="form-stack">
            <LocationPicker
              value={location}
              onChange={setLocation}
              privateLocationDetails={privateLocationDetails}
              onPrivateLocationDetailsChange={setPrivateLocationDetails}
              legendTitle="Where you last had your missing product (OpenStreetMap)"
            />

            <div className="onboarding-actions">
              <button type="button" className="btn" onClick={() => setStep(2)}>
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Back</span>
              </button>
              <button type="button" className="btn btn-primary" onClick={() => goToStep(4)}>
                <span>Next: Review &amp; Submit</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="form-stack">
            <div className="onboarding-review-grid">
              <div className="card" style={{ padding: '0.9rem 1rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700, marginBottom: '0.35rem' }}>
                  <ClipboardList size={16} aria-hidden="true" />
                  <span>Missing Product Summary</span>
                </div>
                <p style={{ margin: '0.15rem 0', fontWeight: 600 }}>{title.trim()}</p>
                <p className="field-help" style={{ margin: '0.15rem 0' }}>
                  Category: {categoryLabel}
                </p>
                <p className="field-help" style={{ margin: '0.25rem 0 0' }}>
                  {description.trim()}
                </p>
              </div>

              <div className="card" style={{ padding: '0.9rem 1rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700, marginBottom: '0.35rem' }}>
                  <MapPin size={16} aria-hidden="true" />
                  <span>Location &amp; Security</span>
                </div>
                <p style={{ margin: '0.15rem 0' }}>
                  <strong>{location.placeName}</strong>
                  {location.zone ? ` (${location.zone})` : ''}
                </p>
                <p className="field-help" style={{ margin: '0.15rem 0' }}>
                  Search radius: {location.radiusMeters ?? 250} m · Coordinates: {location.lat.toFixed(4)}, {location.lng.toFixed(4)}
                </p>
                <p className="field-help" style={{ margin: '0.25rem 0 0' }}>
                  Private proof: {privateNotes.trim() || privateSerialNumber.trim() ? 'Provided (redacted publicly)' : 'Optional clues skipped'}
                </p>
              </div>
            </div>

            <div className="onboarding-actions">
              <button type="button" className="btn" disabled={submitting} onClick={() => setStep(3)}>
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Back</span>
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <span className="field-help">
                  {aiConfigured
                    ? `Submitting as ${user.name}`
                    : 'Saved durably; AI matching runs once Gemini API key is configured'}
                </span>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submitting}
                  onClick={() => void handleSubmitOnboarding()}
                >
                  <Send size={16} aria-hidden="true" />
                  <span>
                    {submitting
                      ? 'Submitting & Running Detective Agent...'
                      : 'Submit Missing Product & Start AI Search'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
