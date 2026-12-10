import { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { ItemPublicView, MatchPublicView } from '../../../shared/schemas.js';
import { ProximityMap, type MapSearchCenter } from '../ProximityMap.js';

export type RadarFilter = 'all' | 'lost' | 'found' | 'matched';

interface CaseRadarTabProps {
  items: ItemPublicView[];
  matches: MatchPublicView[];
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  searchCenter: MapSearchCenter | null;
  searchRadiusKm: number | null;
  onSearchCenterChange: (center: MapSearchCenter | null) => void;
  onSearchRadiusChange: (radiusKm: number | null) => void;
  onRefreshItems: () => void;
  onInspectItem: (item: ItemPublicView) => void;
}

export function CaseRadarTab({
  items,
  matches,
  searchQuery,
  onSearchQueryChange,
  searchCenter,
  searchRadiusKm,
  onSearchCenterChange,
  onSearchRadiusChange,
  onRefreshItems,
  onInspectItem,
}: CaseRadarTabProps) {
  const [filter, setFilter] = useState<RadarFilter>('all');
  const [selectedMapItemId, setSelectedMapItemId] = useState<string | null>(null);

  const matchScoreByItemId = useMemo(() => {
    const scoreMap = new Map<string, number>();
    for (const m of matches) {
      const pct = Math.round(m.scores.overall * 100);
      if (pct > (scoreMap.get(m.lostItemId) ?? 0)) scoreMap.set(m.lostItemId, pct);
      if (pct > (scoreMap.get(m.foundItemId) ?? 0)) scoreMap.set(m.foundItemId, pct);
    }
    return scoreMap;
  }, [matches]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((c) => {
      const isMatched =
        c.status === 'matched' ||
        c.status === 'recovery_pending' ||
        c.status === 'recovered' ||
        matchScoreByItemId.has(c.id);

      const fOk =
        filter === 'all' ||
        (filter === 'matched' ? isMatched : c.type === filter);

      if (!fOk) return false;
      if (!q) return true;

      return (
        c.title.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.location.placeName.toLowerCase().includes(q) ||
        (c.location.zone || '').toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
      );
    });
  }, [items, filter, searchQuery, matchScoreByItemId]);

  return (
    <div id="view-radar" role="tabpanel" aria-labelledby="tab-radar" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-forest-800">
            Live Campus Feed
          </p>
          <h1 className="font-serif text-4xl text-forest-950 mt-1">Case Board &amp; Radar</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex p-1 rounded-full bg-white border border-forest-950/10" role="group" aria-label="Filter reports by status">
            {(['all', 'lost', 'found', 'matched'] as const).map((key) => {
              const label = key === 'all' ? 'All' : key === 'matched' ? 'AI Matched' : key === 'lost' ? 'Lost' : 'Found';
              const active = filter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`case-filter-btn px-3.5 py-1 rounded-full text-xs font-medium transition-colors ${
                    active
                      ? 'bg-forest-900 text-alabaster-50'
                      : 'text-forest-900/80 hover:text-forest-950'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <label htmlFor="case-search-input" className="sr-only">
            Filter by item or zone
          </label>
          <input
            id="case-search-input"
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="Filter by item or zone..."
            className="input-editorial rounded-full bg-white border border-forest-950/15 px-4 py-1.5 text-xs text-forest-950 w-48"
          />
          <button
            type="button"
            onClick={onRefreshItems}
            aria-label="Refresh reports"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white border border-forest-950/15 text-xs font-medium text-forest-900 hover:bg-alabaster-100"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Interactive OpenStreetMap Radar */}
      <ProximityMap
        items={filteredItems}
        selectedItemId={selectedMapItemId}
        onSelectItem={(itemId) => {
          setSelectedMapItemId(itemId);
          const match = filteredItems.find((i) => i.id === itemId);
          if (match) onInspectItem(match);
        }}
        searchCenter={searchCenter}
        searchRadiusKm={searchRadiusKm}
        onSearchCenterChange={onSearchCenterChange}
        onSearchRadiusChange={onSearchRadiusChange}
      />

      <div id="case-grid" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {filteredItems.length === 0 ? (
          <div className="col-span-full bg-white rounded-3xl p-10 text-center text-xs text-forest-900/75 border border-forest-950/8">
            No matching reports found.
          </div>
        ) : (
          filteredItems.map((c) => {
            const matchScore = matchScoreByItemId.get(c.id) ?? null;
            const areaLabel = `${c.location.zone || c.location.placeName} (~${c.location.radiusMeters ?? 250} m)`;
            return (
              <article
                key={c.id}
                className={`bg-white rounded-3xl border p-5 shadow-xs hover:border-forest-700/35 hover:shadow-md transition-all flex flex-col justify-between gap-4 case-card ${
                  c.id === selectedMapItemId ? 'border-forest-700 ring-2 ring-forest-700/20' : 'border-forest-950/8'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase ${
                        c.type === 'lost'
                          ? 'bg-rose-50 text-rose-800 border border-rose-200'
                          : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      }`}
                    >
                      {c.type}
                    </span>
                    {matchScore !== null ? (
                      <span className="px-2.5 py-0.5 rounded-full bg-gold-100 text-forest-900 border border-gold-300 text-[10px] font-mono">
                        {matchScore}% AI Match
                      </span>
                    ) : (
                      <span className="text-[10px] font-mono text-forest-900/75">
                        {c.id.slice(0, 8)}
                      </span>
                    )}
                  </div>
                  <h2 className="font-serif text-2xl text-forest-950 leading-snug">{c.title}</h2>
                  <p className="text-xs text-forest-900/80 leading-relaxed line-clamp-2">
                    {c.description}
                  </p>
                  {c.distanceKm != null && (
                    <p className="text-[11px] font-mono text-forest-800">
                      {c.distanceKm.toFixed(2)} km away
                    </p>
                  )}
                </div>
                <div className="pt-3 border-t border-forest-950/8 flex items-center justify-between text-[11px] text-forest-900/75">
                  <span>{areaLabel}</span>
                  <button
                    type="button"
                    onClick={() => onInspectItem(c)}
                    className="font-medium text-forest-900 hover:text-forest-700"
                  >
                    Inspect →
                  </button>
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
