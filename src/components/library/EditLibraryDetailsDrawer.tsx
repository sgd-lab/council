import { useCallback, useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Check, Edit3, Plus, Tag, X } from 'lucide-react';
import {
  councilClient,
  type LibraryCollection,
  type LibraryDocument,
  type LibraryReadingStatusCounts,
} from '../../council/client';
import type { LibraryReadingStatus } from '../../council/types';
import {
  formatAuthorsForInput,
  formatQuickBibliographyPreview,
  LIBRARY_READING_STATUSES,
  normalizeDoiInput,
  normalizeReadingStatus,
  parseAuthorsInput,
  validateLibraryDetailsForm,
} from '../../council/libraryReadingStatus';
import {
  Button,
  DisclosurePanel,
  FormField,
  Input,
  ResponsiveDrawer,
  SegmentedControl,
  Spinner,
  StatusBanner,
} from '../ui';

export interface EditLibraryDetailsDrawerProps {
  open: boolean;
  doc: LibraryDocument | null;
  collections: LibraryCollection[];
  suggestedTags: string[];
  onClose: () => void;
  onSaved: (result: {
    document: LibraryDocument;
    readingStatusCounts?: LibraryReadingStatusCounts;
    syncedSessions?: number;
  }) => void;
}

export function EditLibraryDetailsDrawer({
  open,
  doc,
  collections,
  suggestedTags,
  onClose,
  onSaved,
}: EditLibraryDetailsDrawerProps) {
  const [title, setTitle] = useState('');
  const [authorsText, setAuthorsText] = useState('');
  const [yearText, setYearText] = useState('');
  const [venue, setVenue] = useState('');
  const [doi, setDoi] = useState('');
  const [arxivId, setArxivId] = useState('');
  const [pmid, setPmid] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [executiveSummary, setExecutiveSummary] = useState('');
  const [readingStatus, setReadingStatus] = useState<LibraryReadingStatus>('to_read');
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const [propagateToSessions, setPropagateToSessions] = useState(true);

  const [touched, setTouched] = useState({
    title: false,
    year: false,
    doi: false,
    sourceUrl: false,
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !doc) return;
    setTitle(doc.title ?? '');
    setAuthorsText(formatAuthorsForInput(doc.authors));
    setYearText(doc.year != null && String(doc.year).trim() ? String(doc.year) : '');
    setVenue(doc.venue ?? '');
    setDoi(doc.doi ?? '');
    setArxivId(doc.arxivId ?? '');
    setPmid(doc.pmid ?? '');
    setSourceUrl(doc.sourceUrl ?? '');
    setExecutiveSummary(doc.executiveSummary ?? '');
    setReadingStatus(normalizeReadingStatus(doc.readingStatus));
    setTags(Array.isArray(doc.tags) ? [...doc.tags] : []);
    setTagDraft('');
    setCollectionIds(Array.isArray(doc.collectionIds) ? [...doc.collectionIds] : []);
    setPropagateToSessions(true);
    setTouched({ title: false, year: false, doi: false, sourceUrl: false });
    setSaving(false);
    setSaveError(null);
  }, [open, doc]);

  const errors = useMemo(
    () => validateLibraryDetailsForm({ title, yearText, doi, sourceUrl }),
    [title, yearText, doi, sourceUrl],
  );

  const hasAnyError = Boolean(errors.title || errors.year || errors.doi || errors.sourceUrl);
  const parsedAuthors = useMemo(() => parseAuthorsInput(authorsText), [authorsText]);
  const parsedYear = useMemo(() => {
    const trimmed = yearText.trim();
    if (!/^\d{4}$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return n >= 1400 && n <= 2100 ? n : null;
  }, [yearText]);

  const citationPreview = useMemo(
    () =>
      formatQuickBibliographyPreview({
        title,
        authors: parsedAuthors,
        year: parsedYear,
        venue,
        doi,
      }),
    [title, parsedAuthors, parsedYear, venue, doi],
  );

  const availableTagSuggestions = useMemo(() => {
    const current = new Set(tags.map((t) => t.toLowerCase()));
    return suggestedTags.filter((t) => !current.has(t.toLowerCase())).slice(0, 8);
  }, [suggestedTags, tags]);

  const commitTagDraft = useCallback(
    (raw?: string) => {
      const value = (raw ?? tagDraft).trim().toLowerCase().slice(0, 48);
      if (!value) return;
      setTags((prev) => (prev.includes(value) ? prev : [...prev, value]));
      if (raw === undefined) setTagDraft('');
    },
    [tagDraft],
  );

  const handleTagKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commitTagDraft();
    } else if (e.key === 'Backspace' && !tagDraft && tags.length > 0) {
      setTags((prev) => prev.slice(0, -1));
    }
  };

  const toggleCollection = (colId: string) => {
    setCollectionIds((prev) =>
      prev.includes(colId) ? prev.filter((id) => id !== colId) : [...prev, colId],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!doc || saving) return;
    setTouched({ title: true, year: true, doi: true, sourceUrl: true });
    if (hasAnyError) return;

    const finalTags = tagDraft.trim()
      ? Array.from(new Set([...tags, tagDraft.trim().toLowerCase().slice(0, 48)]))
      : tags;

    setSaving(true);
    setSaveError(null);
    try {
      const res = await councilClient.updateLibraryDocument(doc.id, {
        title: title.trim(),
        authors: parsedAuthors,
        year: parsedYear,
        venue: venue.trim() || null,
        doi: normalizeDoiInput(doi) || null,
        arxivId: arxivId.trim() || null,
        pmid: pmid.trim() || null,
        sourceUrl: sourceUrl.trim() || null,
        executiveSummary: executiveSummary.trim(),
        readingStatus,
        tags: finalTags,
        collectionIds,
        propagateToSessions,
      });
      onSaved(res);
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save document details.');
    } finally {
      setSaving(false);
    }
  };

  const hasIdentifiersInitially = Boolean(
    doc?.doi || doc?.arxivId || doc?.pmid || doc?.sourceUrl || doc?.executiveSummary,
  );

  return (
    <ResponsiveDrawer
      open={open && Boolean(doc)}
      onClose={onClose}
      size="md"
      data-testid="edit-library-details-drawer"
      title="Edit Paper Details"
      subtitle={doc ? doc.filename : undefined}
      icon={<Edit3 className="size-4 text-accent" aria-hidden="true" />}
      bodyClassName="px-5 py-4"
      footer={
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="edit-library-details-form"
            size="sm"
            disabled={
              saving ||
              (touched.title && Boolean(errors.title)) ||
              (touched.year && Boolean(errors.year)) ||
              (touched.doi && Boolean(errors.doi)) ||
              (touched.sourceUrl && Boolean(errors.sourceUrl))
            }
            data-testid="edit-library-details-save-btn"
          >
            {saving ? <Spinner size="xs" /> : <Check className="size-3.5" aria-hidden="true" />}
            <span>{saving ? 'Saving…' : 'Save details'}</span>
          </Button>
        </div>
      }
    >
      <form id="edit-library-details-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-5" noValidate>
        {saveError && (
          <StatusBanner
            tone="error"
            title="Could not save paper details"
            description={saveError}
            onDismiss={() => setSaveError(null)}
          />
        )}

        {/* Live Bibliography Preview */}
        <section
          aria-label="Bibliography preview"
          className="rounded-lg border border-hairline bg-desk/75 px-3.5 py-2.5 space-y-1"
        >
          <div className="text-[11px] font-medium text-ink-muted">Bibliography preview</div>
          <p
            data-testid="edit-details-citation-preview"
            className="text-[12.5px] leading-relaxed text-ink font-editorial break-words"
          >
            {citationPreview}
          </p>
        </section>

        {/* Core Bibliographic Fields */}
        <div className="space-y-3.5">
          <FormField
            label="Title"
            required
            error={touched.title ? errors.title : null}
          >
            {(binding) => (
              <Input
                {...binding}
                size="sm"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => setTouched((prev) => ({ ...prev, title: true }))}
                placeholder="Paper or book title"
                data-testid="edit-details-title-input"
              />
            )}
          </FormField>

          <FormField
            label="Authors"
            hint="Separate authors with commas, or use semicolons for “Last, First” format."
          >
            {(binding) => (
              <Input
                {...binding}
                size="sm"
                type="text"
                value={authorsText}
                onChange={(e) => setAuthorsText(e.target.value)}
                placeholder="e.g. Elena Vance, Marcus Chen"
                data-testid="edit-details-authors-input"
              />
            )}
          </FormField>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <FormField
              label="Year"
              error={touched.year ? errors.year : null}
            >
              {(binding) => (
                <Input
                  {...binding}
                  size="sm"
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={yearText}
                  onChange={(e) => setYearText(e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, year: true }))}
                  placeholder="2025"
                  className="font-mono tabular-nums"
                  data-testid="edit-details-year-input"
                />
              )}
            </FormField>

            <div className="sm:col-span-2">
              <FormField label="Journal, Conference, or Publisher">
                {(binding) => (
                  <Input
                    {...binding}
                    size="sm"
                    type="text"
                    value={venue}
                    onChange={(e) => setVenue(e.target.value)}
                    placeholder="e.g. Nature Energy"
                    data-testid="edit-details-venue-input"
                  />
                )}
              </FormField>
            </div>
          </div>
        </div>

        {/* Reading Status */}
        <div className="space-y-2 pt-1 border-t border-hairline">
          <div className="text-xs font-medium text-ink-muted">Reading status</div>
          <SegmentedControl<LibraryReadingStatus>
            value={readingStatus}
            onChange={setReadingStatus}
            ariaLabel="Reading status"
            layoutId="edit-details-reading-status"
            size="sm"
            fullWidth
            data-testid="edit-details-reading-status"
            options={LIBRARY_READING_STATUSES.map((opt) => ({
              value: opt.id,
              label: opt.label,
              testId: `edit-details-status-${opt.id}`,
            }))}
          />
        </div>

        {/* Tags */}
        <div className="space-y-2 pt-1 border-t border-hairline">
          <label htmlFor="edit-details-tag-input" className="block text-xs font-medium text-ink-muted">
            Tags
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              id="edit-details-tag-input"
              size="sm"
              type="text"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={handleTagKeyDown}
              placeholder="Add tag and press Enter…"
              data-testid="edit-details-tag-input"
              className="flex-1"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => commitTagDraft()}
              disabled={!tagDraft.trim()}
              data-testid="edit-details-add-tag-btn"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Add</span>
            </Button>
          </div>

          {tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5" data-testid="edit-details-active-tags">
              {tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setTags((prev) => prev.filter((t) => t !== tag))}
                  aria-label={`Remove tag ${tag}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-hairline bg-desk text-[11.5px] text-ink hover:border-error-border hover:text-signal-error transition-colors"
                >
                  <Tag className="size-2.5 text-ink-muted" aria-hidden="true" />
                  <span>{tag}</span>
                  <X className="size-2.5" aria-hidden="true" />
                </button>
              ))}
            </div>
          )}

          {availableTagSuggestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-muted">
              <span>Quick add:</span>
              {availableTagSuggestions.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => commitTagDraft(tag)}
                  className="hover:text-ink underline decoration-hairline-strong underline-offset-2 transition-colors"
                >
                  + {tag}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Collections (if any exist) */}
        {collections.length > 0 && (
          <div className="space-y-2 pt-1 border-t border-hairline">
            <div className="text-xs font-medium text-ink-muted">Collections</div>
            <div className="flex flex-wrap gap-1.5">
              {collections.map((col) => {
                const active = collectionIds.includes(col.id);
                return (
                  <button
                    key={col.id}
                    type="button"
                    onClick={() => toggleCollection(col.id)}
                    aria-pressed={active}
                    className={`px-2.5 py-1 rounded-md border text-[11.5px] transition-colors ${
                      active
                        ? 'border-accent/50 bg-accent-tint/60 text-ink font-medium'
                        : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    {col.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Identifiers & Notes */}
        <DisclosurePanel
          title="Identifiers & Abstract"
          subtitle={doi ? `DOI ${normalizeDoiInput(doi)}` : 'DOI, arXiv, PubMed, URL & summary'}
          defaultOpen={hasIdentifiersInitially}
        >
          <div className="space-y-3 pt-1">
            <FormField
              label="DOI"
              error={touched.doi ? errors.doi : null}
            >
              {(binding) => (
                <Input
                  {...binding}
                  size="sm"
                  type="text"
                  value={doi}
                  onChange={(e) => setDoi(e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, doi: true }))}
                  placeholder="10.1038/s41586-024-00001-x"
                  className="font-mono"
                  data-testid="edit-details-doi-input"
                />
              )}
            </FormField>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FormField label="arXiv ID">
                {(binding) => (
                  <Input
                    {...binding}
                    size="sm"
                    type="text"
                    value={arxivId}
                    onChange={(e) => setArxivId(e.target.value)}
                    placeholder="2401.12345"
                    className="font-mono"
                  />
                )}
              </FormField>

              <FormField label="PubMed ID">
                {(binding) => (
                  <Input
                    {...binding}
                    size="sm"
                    type="text"
                    value={pmid}
                    onChange={(e) => setPmid(e.target.value)}
                    placeholder="38451200"
                    className="font-mono"
                  />
                )}
              </FormField>
            </div>

            <FormField
              label="Source URL"
              error={touched.sourceUrl ? errors.sourceUrl : null}
            >
              {(binding) => (
                <Input
                  {...binding}
                  size="sm"
                  type="url"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  onBlur={() => setTouched((prev) => ({ ...prev, sourceUrl: true }))}
                  placeholder="https://…"
                  data-testid="edit-details-url-input"
                />
              )}
            </FormField>

            <FormField label="Abstract or reading notes">
              {(binding) => (
                <textarea
                  {...binding}
                  rows={3}
                  value={executiveSummary}
                  onChange={(e) => setExecutiveSummary(e.target.value)}
                  placeholder="Brief abstract or notes on why this paper matters…"
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-[12.5px] text-ink placeholder:text-ink-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent resize-y"
                />
              )}
            </FormField>
          </div>
        </DisclosurePanel>

        {/* Sync linked drafts option */}
        <label className="flex items-start gap-2.5 pt-2 border-t border-hairline cursor-pointer select-none">
          <input
            type="checkbox"
            checked={propagateToSessions}
            onChange={(e) => setPropagateToSessions(e.target.checked)}
            className="mt-0.5 rounded border-border accent-accent"
          />
          <span className="text-[12px] text-ink-muted leading-snug">
            <span className="text-ink font-medium block">Update linked drafts &amp; bibliographies</span>
            Automatically refresh this citation’s title, authors, year, venue, and DOI in any draft referencing this paper.
          </span>
        </label>
      </form>
    </ResponsiveDrawer>
  );
}
