import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Camera, Lock, Send, Sparkles, X } from 'lucide-react';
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
  user: UserPublic | null;
  aiConfigured: boolean;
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
  user,
  aiConfigured,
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
  const [occurredAt, setOccurredAt] = useState(() => toLocalDateTimeInput(new Date()));
  const [location, setLocation] = useState<GeoLocation>({
    placeName: defaultPreset.name,
    zone: defaultPreset.zone,
    lat: defaultPreset.lat,
    lng: defaultPreset.lng,
    radiusMeters: 250,
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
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
      setPrivateNotes(
        'Only one earbud (left) inside the case; small silver "ML" dot sticker tucked beneath the lid hinge.',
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

    const fd = new FormData();
    fd.append('type', type);
    fd.append('title', title.trim());
    fd.append('category', category);
    fd.append('description', description.trim());
    fd.append('privateNotes', privateNotes.trim());
    fd.append('occurredAt', parsedDate.toISOString());
    fd.append('placeName', location.placeName.trim());
    fd.append('zone', (location.zone || '').trim());
    fd.append('lat', String(location.lat));
    fd.append('lng', String(location.lng));
    fd.append('radiusMeters', String(location.radiusMeters ?? 250));
    if (imageFile) {
      fd.append('image', imageFile);
    }

    setSubmitting(true);
    onProcessingChange(true);
    try {
      const res = await api.createItem(fd);
      onSubmitted(res);
      setTitle('');
      setDescription('');
      setPrivateNotes('');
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
    <section className="card" aria-labelledby="report-form-heading">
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
          <h2 id="report-form-heading" style={{ margin: 0, fontSize: '1.15rem' }}>
            Submit Lost or Found Report
          </h2>
          <p className="field-help">
            Triggers live Gemini multimodal extraction, embedding search, ranking, and verification setup.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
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
        </div>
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
              <span>I Lost an Item</span>
            </label>
            <label className={`radio-pill-label ${type === 'found' ? 'active-found' : ''}`}>
              <input
                type="radio"
                name="item-type"
                value="found"
                checked={type === 'found'}
                onChange={() => setType('found')}
              />
              <span>I Found an Item</span>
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
              placeholder="e.g. Navy Leather Wallet with Brass Zip"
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
            Public description
          </label>
          <textarea
            id="report-description"
            className="textarea"
            required
            minLength={10}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe color, brand, size, wear marks, and where it was seen. Do NOT place secret serial numbers or hidden proof clues here."
          />
        </div>

        <div className="field-group">
          <label
            htmlFor="report-private-notes"
            className="field-label"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
          >
            <Lock size={14} aria-hidden="true" />
            <span>Private ownership clues (hidden from public feed)</span>
          </label>
          <textarea
            id="report-private-notes"
            className="textarea"
            maxLength={1000}
            value={privateNotes}
            onChange={(e) => setPrivateNotes(e.target.value)}
            placeholder={
              type === 'found'
                ? 'Describe hidden contents, engraved initials, wallpaper, or concealed markings so the Verification Agent can quiz claimants securely.'
                : 'Optional private details (initials, serial tail, unique contents) visible only to you.'
            }
          />
          <p className="field-help">
            Strictly stripped from public listings and other users. Used exclusively by the Verification Agent.
          </p>
        </div>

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

        <LocationPicker value={location} onChange={setLocation} />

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
                ? 'Running Detective Agents...'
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
