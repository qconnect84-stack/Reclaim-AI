import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Camera, KeyRound, Lock, PackageCheck, Search, Send, Sparkles, X } from 'lucide-react';
import { CAMPUS_PRESETS, ITEM_CATEGORIES } from '../../shared/constants.js';
import type {
  GeoLocation,
  ItemCategory,
  ItemPublicView,
  ItemType,
  MatchPublicView,
  UserPublic,
} from '../../shared/schemas.js';
import { api, ApiError } from '../api/client.js';
import { LocationPicker } from './LocationPicker.js';

interface ReportFormProps {
  showSampleTemplates: boolean;
  user: UserPublic | null;
  aiConfigured: boolean;
  signedUploadsEnabled?: boolean;
  onRequireAuth: () => void;
  onProcessingChange: (processing: boolean) => void;
  onSubmitted: (result: {
    item: ItemPublicView;
    matchesCreated: MatchPublicView[];
  }) => void;
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function ReportForm({
  showSampleTemplates,
  user,
  aiConfigured,
  signedUploadsEnabled = false,
  onRequireAuth,
  onProcessingChange,
  onSubmitted,
}: ReportFormProps) {
  const defaultPreset = CAMPUS_PRESETS[0];
  const [type, setType] = useState<ItemType>('lost');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ItemCategory>('electronics');
  const [description, setDescription] = useState('');
  const [privateNotes, setPrivateNotes] = useState('');
  const [privateSerialNumber, setPrivateSerialNumber] = useState('');
  const [serialIsTailOnly, setSerialIsTailOnly] = useState(false);
  const [confidentialEvidence, setConfidentialEvidence] = useState('');
  const [occurredAt, setOccurredAt] = useState(() => toLocalDateTimeInput(new Date()));
  const [location, setLocation] = useState<GeoLocation>({
    placeName: defaultPreset.name,
    zone: defaultPreset.zone,
    lat: defaultPreset.lat,
    lng: defaultPreset.lng,
    radiusMeters: 250,
    isPrivateAddress: false,
  });
  const [privateLocationDetails, setPrivateLocationDetails] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const draftIdempotencyKeyRef = useRef<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    if (file.size > 5 * 1024 * 1024) {
      setError('Image exceeds 5 MB limit.');
      setImageFile(null);
      return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Please upload a JPEG, PNG, or WebP image.');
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
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  function applySampleTemplate(kind: 'lost_earbuds' | 'found_earbuds') {
    const now = new Date();
    if (kind === 'lost_earbuds') {
      setType('lost');
      setTitle('Matte Black Wireless Earbuds Case');
      setCategory('electronics');
      setDescription(
        'Left my compact matte black wireless earbuds charging case near the 2nd-floor reading desks. Has a faint scuff on the lid hinge.',
      );
      setPrivateNotes(
        'Inside the lid near the serial print is a small silver "ML" sticker dot, and only the left earbud is inside.',
      );
      setPrivateSerialNumber('SN-WF1000-9421');
      setConfidentialEvidence('');
      setOccurredAt(toLocalDateTimeInput(new Date(now.getTime() - 1000 * 60 * 90)));
      setLocation({
        placeName: CAMPUS_PRESETS[0].name,
        zone: CAMPUS_PRESETS[0].zone,
        lat: CAMPUS_PRESETS[0].lat,
        lng: CAMPUS_PRESETS[0].lng,
        radiusMeters: 250,
      });
    } else {
      setType('found');
      setTitle('Dark Earbuds Charging Case Found at Library');
      setCategory('electronics');
      setDescription(
        'Found a black wireless earbuds charging case tucked beside a study lamp on the upper library floor.',
      );
      setPrivateNotes('Faint scuff on left hinge.');
      setPrivateSerialNumber('SN-WF1000-9421');
      setConfidentialEvidence(
        'Only the left earbud is inside; small silver "ML" sticker dot tucked inside the lid.',
      );
      setOccurredAt(toLocalDateTimeInput(new Date(now.getTime() - 1000 * 60 * 30)));
      setLocation({
        placeName: CAMPUS_PRESETS[0].name,
        zone: CAMPUS_PRESETS[0].zone,
        lat: CAMPUS_PRESETS[0].lat + 0.00018,
        lng: CAMPUS_PRESETS[0].lng - 0.00012,
        radiusMeters: 200,
      });
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!user) {
      onRequireAuth();
      return;
    }

    const parsedDate = new Date(occurredAt);
    if (Number.isNaN(parsedDate.getTime())) {
      setError('Please provide a valid date and time.');
      return;
    }

    if (!draftIdempotencyKeyRef.current) {
      draftIdempotencyKeyRef.current =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    }

    const fd = new FormData();
    fd.append('type', type);
    fd.append('title', title.trim());
    fd.append('category', category);
    fd.append('description', description.trim());
    fd.append('privateNotes', privateNotes.trim());
    fd.append('privateSerialNumber', privateSerialNumber.trim());
    fd.append('serialIsTailOnly', String(serialIsTailOnly));
    fd.append('confidentialEvidence', confidentialEvidence.trim());
    fd.append('idempotencyKey', draftIdempotencyKeyRef.current);
    fd.append('occurredAt', parsedDate.toISOString());
    fd.append('placeName', location.placeName.trim());
    fd.append('zone', (location.zone || '').trim());
    fd.append('lat', String(location.lat));
    fd.append('lng', String(location.lng));
    fd.append('radiusMeters', String(location.radiusMeters ?? 250));
    fd.append('isPrivateAddress', String(Boolean(location.isPrivateAddress)));
    fd.append('privateLocationDetails', privateLocationDetails.trim());
    setSubmitting(true);
    onProcessingChange(true);
    try {
      if (imageFile) {
        if (signedUploadsEnabled && imageFile.size > 3.5 * 1024 * 1024) {
          const mimeType = imageFile.type as 'image/jpeg' | 'image/png' | 'image/webp';
          const ticket = await api.requestSignedUpload({
            mimeType,
            sizeBytes: imageFile.size,
          });
          if (ticket.mode === 'signed') {
            const putRes = await fetch(ticket.signedUrl, {
              method: 'PUT',
              headers: { 'Content-Type': mimeType },
              body: imageFile,
            });
            if (!putRes.ok) {
              throw new ApiError(
                'Direct private photo upload failed. Please try a smaller image or retry.',
                putRes.status,
              );
            }
            fd.append('uploadedImagePath', ticket.objectPath);
          } else {
            fd.append('image', imageFile);
          }
        } else {
          fd.append('image', imageFile);
        }
      }

      const res = await api.createItem(fd, draftIdempotencyKeyRef.current);
      draftIdempotencyKeyRef.current = null;
      onSubmitted(res);
      setTitle('');
      setDescription('');
      setPrivateNotes('');
      setPrivateSerialNumber('');
      setSerialIsTailOnly(false);
      setConfidentialEvidence('');
      setPrivateLocationDetails('');
      clearImage();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to submit item report to the Detective Agent.',
      );
    } finally {
      setSubmitting(false);
      onProcessingChange(false);
    }
  }

  return (
    <section className="card report-card" aria-labelledby="report-form-heading">
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.65rem',
          marginBottom: '0.9rem',
        }}
      >
        <div>
          <h2 id="report-form-heading" tabIndex={-1} style={{ margin: 0, fontSize: '1.15rem' }}>
            Start a report
          </h2>
          <p className="field-help">
            Tell us what happened and add details someone can recognize.
          </p>
        </div>

        {showSampleTemplates && <div className="sample-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => applySampleTemplate('lost_earbuds')}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>Prefill Lost Sample</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => applySampleTemplate('found_earbuds')}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>Prefill Found Sample</span>
          </button>
        </div>}
      </div>

      {error && (
        <div className="banner-alert error" role="alert">
          <span>{error}</span>
        </div>
      )}

      <form className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
        <fieldset className="fieldset-clean">
          <legend>Report Type</legend>
          <div className="radio-pills">
            <label className={`radio-pill-label ${type === 'lost' ? 'active-lost' : ''}`}>
              <input
                type="radio"
                name="item-type"
                value="lost"
                checked={type === 'lost'}
                onChange={() => setType('lost')}
              />
              <Search size={18} aria-hidden="true" />
              <span>I lost an item</span>
            </label>
            <label className={`radio-pill-label ${type === 'found' ? 'active-found' : ''}`}>
              <input
                type="radio"
                name="item-type"
                value="found"
                checked={type === 'found'}
                onChange={() => setType('found')}
              />
              <PackageCheck size={18} aria-hidden="true" />
              <span>I found an item</span>
            </label>
          </div>
        </fieldset>

        <div className="form-row-2">
          <div className="field-group">
            <label htmlFor="report-title" className="field-label">
              Item title
            </label>
            <input
              id="report-title"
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
            <label htmlFor="report-category" className="field-label">
              Category
            </label>
            <select
              id="report-category"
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
          <label htmlFor="report-description" className="field-label">
            Public description &amp; visible markings
          </label>
          <textarea
            id="report-description"
            className="textarea"
            required
            minLength={10}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe brand, model, color, visible scratches, dents, stickers, and where it was seen. Keep private serials & confidential proof below."
          />
        </div>

        <fieldset className="fieldset-clean ownership-fields">
          <legend style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
            <Lock size={14} aria-hidden="true" />
            <span>Private ownership details</span>
          </legend>

          <div className="field-group" style={{ marginBottom: '0.75rem' }}>
            <label
              htmlFor="report-private-serial"
              className="field-label"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
            >
              <KeyRound size={14} aria-hidden="true" />
              <span>Private serial number / IMEI / unique ID (optional)</span>
            </label>
            <input
              id="report-private-serial"
              type="text"
              className="input"
              maxLength={80}
              value={privateSerialNumber}
              onChange={(e) => setPrivateSerialNumber(e.target.value)}
              placeholder="e.g. SN-9921-9421 or engraved badge ID (never displayed publicly)"
            />
            <label
              htmlFor="report-serial-tail-only"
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
                id="report-serial-tail-only"
                type="checkbox"
                checked={serialIsTailOnly}
                onChange={(e) => setSerialIsTailOnly(e.target.checked)}
              />
              <span>Serial entered above is only the last 4–5 characters (partial tail)</span>
            </label>
            <p className="field-help">
              Used internally to disambiguate identical brand/model items. Claimants never see the found item&apos;s serial.
            </p>
          </div>

          {type === 'found' && (
            <div className="field-group" style={{ marginBottom: '0.75rem' }}>
              <label htmlFor="report-confidential-evidence" className="field-label">
                Confidential finder-provided evidence (hidden from claimants)
              </label>
              <textarea
                id="report-confidential-evidence"
                className="textarea"
                maxLength={1000}
                value={confidentialEvidence}
                onChange={(e) => setConfidentialEvidence(e.target.value)}
                placeholder="Describe concealed contents, lockscreen image, secret engraving, or hidden sticker so Verification Agent can quiz claimants securely."
              />
            </div>
          )}

          <div className="field-group">
            <label htmlFor="report-private-notes" className="field-label">
              Private ownership notes (visible only to you and stewards)
            </label>
            <textarea
              id="report-private-notes"
              className="textarea"
              maxLength={1000}
              value={privateNotes}
              onChange={(e) => setPrivateNotes(e.target.value)}
              placeholder="Private wear details, receipt reference, or identifying contents."
            />
          </div>
        </fieldset>

        <div className="form-row-2">
          <div className="field-group">
            <label htmlFor="report-occurred-at" className="field-label">
              Date &amp; time {type === 'lost' ? 'last seen' : 'found'}
            </label>
            <input
              id="report-occurred-at"
              type="datetime-local"
              className="input tabular-nums"
              required
              value={occurredAt}
              onChange={(e) => setOccurredAt(e.target.value)}
            />
          </div>

          <div className="field-group">
            <span id="report-image-label" className="field-label">
              Item photo (JPEG, PNG, or WebP, max 5 MB)
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                aria-labelledby="report-image-label"
                onClick={() => fileInputRef.current?.click()}
              >
                <Camera size={15} aria-hidden="true" />
                <span>{imageFile ? 'Replace photo' : 'Upload photo'}</span>
              </button>
              <input
                ref={fileInputRef}
                id="report-image"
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
                alt={`Preview of uploaded ${type} item photo`}
                className="item-thumb"
                style={{ marginTop: '0.5rem', height: '140px' }}
              />
            )}
          </div>
        </div>

        <LocationPicker
          value={location}
          onChange={setLocation}
          privateLocationDetails={privateLocationDetails}
          onPrivateLocationDetailsChange={setPrivateLocationDetails}
        />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
          <p className="field-help">
            {!user
              ? 'Sign in or select a demo role to submit and run the Detective pipeline.'
              : !aiConfigured
                ? 'Waiting for GEMINI_API_KEY configuration on server.'
                : `Submitting as ${user.name}`}
          </p>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting}
          >
            <Send size={16} aria-hidden="true" />
            <span>
              {submitting
                ? 'Running Multi-Agent Detective...'
                : user
                  ? 'Submit & Run Detective Agent'
                  : 'Sign In to Submit'}
            </span>
          </button>
        </div>
      </form>
    </section>
  );
}
