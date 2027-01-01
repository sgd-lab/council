import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  FileText,
  Folder,
  BookMarked,
  Loader2,
  Upload,
  X,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { BooksMethodIcon, BridgeIcon } from './icons';
import { councilClient, type LibraryCollection, type LibraryImportResult } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';
import {
  validateIdentifiersField,
  validateRequiredTextField,
  validateZoteroUserIdField,
} from '../design/statusAndOptimisticHelpers';
import { DisclosurePanel, FormField, OptionSelect } from './ui';

interface ImportSourcesModalProps {
  open: boolean;
  onClose: () => void;
  councilId?: string | null;
  collections: LibraryCollection[];
  defaultCollectionId?: string | null;
  onImported: (result: LibraryImportResult, summary: string) => void;
}

type Tab = 'files' | 'identifiers' | 'references' | 'zotero';

const TABS: Array<{ id: Tab; label: string; icon: typeof FileText }> = [
  { id: 'files', label: 'Files', icon: FileText },
  { id: 'identifiers', label: 'Identifiers', icon: BridgeIcon },
  { id: 'references', label: 'BibTeX / RIS', icon: BookMarked },
  { id: 'zotero', label: 'Zotero', icon: BooksMethodIcon },
];

const ACCEPT = '.pdf,.docx,.xlsx,.md,.csv,.txt,.pptx,.json,.png,.jpg,.jpeg,.webp,.html';
const ACCEPT_EXT = ACCEPT.split(',');

export type IdentifierKind = 'doi' | 'arxiv' | 'pmid' | 'url' | 'unknown';

export function classifyIdentifier(raw: string): IdentifierKind {
  const s = raw.trim();
  if (!s) return 'unknown';
  if (/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)?10\.\d{4,9}\/\S+$/i.test(s)) return 'doi';
  if (/^(arxiv:\s*)?(\d{4}\.\d{4,5}(v\d+)?|[a-z-]+(\.[A-Z]{2})?\/\d{7}(v\d+)?)$/i.test(s)) return 'arxiv';
  if (/^https?:\/\/arxiv\.org\/(abs|pdf)\//i.test(s)) return 'arxiv';
  if (/^(pmid\s*[:#]?\s*\d{6,9}|\d{7,9})$/i.test(s)) return 'pmid';
  if (/^https?:\/\/\S+$/i.test(s)) return 'url';
  return 'unknown';
}

function detectReferenceFormat(text: string, filename?: string): 'bibtex' | 'ris' | null {
  const lower = filename?.toLowerCase() ?? '';
  if (lower.endsWith('.bib')) return 'bibtex';
  if (lower.endsWith('.ris')) return 'ris';
  if (/^\s*@\w+\s*[{(]/m.test(text)) return 'bibtex';
  if (/^\s*TY\s{1,2}-\s/m.test(text)) return 'ris';
  return null;
}

const inputCls =
  'w-full px-3 py-2 text-[13px] bg-desk border border-hairline rounded-lg text-ink placeholder:text-ink-muted focus:outline-none focus:border-ink';
const labelCls = 'block text-[11px] uppercase tracking-wider font-mono text-ink-muted mb-1.5';

export function ImportSourcesModal({
  open,
  onClose,
  councilId,
  collections,
  defaultCollectionId,
  onImported,
}: ImportSourcesModalProps) {
  const [tab, setTab] = useState<Tab>('files');
  const [files, setFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [identText, setIdentText] = useState('');
  const [refText, setRefText] = useState('');
  const [refName, setRefName] = useState<string | undefined>();
  const [zMode, setZMode] = useState<'local' | 'web'>('local');
  const [zPath, setZPath] = useState('');
  const [zUser, setZUser] = useState('');
  const [zKey, setZKey] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const [link, setLink] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<LibraryImportResult['errors']>([]);
  const [success, setSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    ident?: string | null;
    zPath?: string | null;
    zUser?: string | null;
    zKey?: string | null;
  }>({});
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setCollectionId(defaultCollectionId ?? '');
      setError(null);
      setErrors([]);
      setSuccess(null);
      setFieldErrors({});
    }
  }, [open, defaultCollectionId]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const els = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]),input:not([disabled]),textarea,select,[tabindex]:not([tabindex="-1"])',
        );
        if (!els.length) return;
        const first = els[0];
        const last = els[els.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      prev?.focus?.();
    };
  }, [open, onClose]);

  const identLines = useMemo(
    () =>
      identText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => ({ line: l, kind: classifyIdentifier(l) })),
    [identText],
  );
  const refFormat = useMemo(() => detectReferenceFormat(refText, refName), [refText, refName]);

  const addFiles = (list: FileList | File[]) => {
    const all = Array.from(list);
    const incoming: File[] = [];
    const rejected: string[] = [];
    for (const f of all) {
      if (ACCEPT_EXT.some((ext) => f.name.toLowerCase().endsWith(ext))) {
        incoming.push(f);
      } else {
        rejected.push(f.name);
      }
    }
    if (rejected.length > 0) {
      setError(
        `Unsupported file${rejected.length === 1 ? '' : 's'} skipped: ${rejected.join(', ')}. Supported formats: ${ACCEPT_EXT.join(', ')}.`,
      );
    } else if (incoming.length > 0) {
      setError(null);
    }
    if (incoming.length > 0) {
      setFiles((prev) => {
        const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
        return [...prev, ...incoming.filter((f) => !seen.has(`${f.name}:${f.size}`))];
      });
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    addFiles(e.dataTransfer.files);
  };

  const loadRefFile = async (f: File | undefined) => {
    if (!f) return;
    setRefName(f.name);
    setRefText(await f.text());
  };

  const canSubmit =
    !submitting &&
    (tab === 'files'
      ? files.length > 0
      : tab === 'identifiers'
        ? identLines.length > 0
        : tab === 'references'
          ? refText.trim().length > 0 && refFormat !== null
          : zMode === 'local'
            ? zPath.trim().length > 0
            : zUser.trim().length > 0 && zKey.trim().length > 0);

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    setErrors([]);
    setSuccess(null);
    const common = {
      councilId: link && councilId ? councilId : undefined,
      collectionId: collectionId || undefined,
    };
    try {
      let result: LibraryImportResult;
      if (tab === 'files') {
        result = await councilClient.uploadLibraryFiles(files, common);
      } else if (tab === 'identifiers') {
        result = await councilClient.importIdentifiers({ text: identText, ...common });
      } else if (tab === 'references') {
        result = await councilClient.importReferences({
          content: refText,
          format: refFormat ?? 'bibtex',
          ...common,
        });
      } else {
        result = await councilClient.importZotero(
          zMode === 'local'
            ? { mode: 'local', sqlitePath: zPath.trim(), ...common }
            : { mode: 'web', userId: zUser.trim(), apiKey: zKey.trim(), ...common },
        );
      }
      const n = result.documents?.length ?? 0;
      const errs = result.errors ?? [];
      const summary = `Imported ${n} source${n === 1 ? '' : 's'}${errs.length ? `, ${errs.length} failed` : ''}`;
      setErrors(errs);
      setSuccess(summary);
      if (n > 0) {
        if (tab === 'files') setFiles([]);
        if (tab === 'identifiers') setIdentText('');
        if (tab === 'references') {
          setRefText('');
          setRefName(undefined);
        }
      }
      onImported(result, summary);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed');
    } finally {
      setSubmitting(false);
    }
  };

  const kindStyle = (k: IdentifierKind) =>
    k === 'unknown'
      ? 'border-error-border text-signal-error bg-error-tint'
      : 'border-hairline text-ink bg-elevated';

  const modal = (
    <AnimatePresence>
      {open && (
        <motion.div
          key="import-sources-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: COUNCIL_MOTION.durations.exit }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--c-backdrop)] backdrop-blur-[2px] p-4"
        >
          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-sources-title"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={COUNCIL_MOTION.springSnappy}
            className="w-full max-w-xl popover-surface rounded-2xl overflow-hidden outline-none flex flex-col max-h-[90vh]"
          >
            <div className="px-6 py-4 border-b border-hairline flex items-center justify-between">
              <h2 id="import-sources-title" className="font-editorial text-[18px] font-semibold text-ink">
                Import sources
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close import dialog"
                className="p-1.5 text-ink-muted hover:text-ink hover:bg-recessed rounded-lg transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-6 pt-3 bg-paper border-b border-hairline flex gap-1" role="tablist">
              {TABS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                  className={`flex items-center gap-1.5 px-3 py-2 text-[12px] border-b-2 -mb-px transition-colors ${
                    tab === id
                      ? 'border-ink text-ink font-medium'
                      : 'border-transparent text-ink-muted hover:text-ink'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <div className="p-6 space-y-4 bg-paper overflow-y-auto">
              {tab === 'files' && (
                <div>
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={onDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={`cursor-pointer rounded-xl border border-dashed px-4 py-8 text-center transition-colors ${
                      dragOver ? 'border-ink bg-recessed' : 'border-hairline bg-desk hover:bg-recessed'
                    }`}
                  >
                    <Upload className="w-5 h-5 mx-auto text-ink-muted mb-2" />
                    <p className="text-[13px] text-ink">Drop files here or click to browse</p>
                    <p className="text-[11px] font-mono text-ink-muted mt-1">{ACCEPT_EXT.join('  ')}</p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept={ACCEPT}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) addFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </div>
                  {files.length > 0 && (
                    <ul className="mt-3 divide-y divide-border border border-border rounded-lg bg-surface-raised">
                      {files.map((f, i) => (
                        <li key={`${f.name}-${i}`} className="flex items-center gap-2 px-3 py-2">
                          <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                          <span className="text-[12px] text-ink truncate flex-1">{f.name}</span>
                          <span className="text-[11px] font-mono text-ink-muted">
                            {(f.size / 1024).toFixed(f.size > 102400 ? 0 : 1)} KB
                          </span>
                          <button
                            type="button"
                            aria-label={`Remove ${f.name}`}
                            onClick={() => setFiles((p) => p.filter((_, j) => j !== i))}
                            className="p-1 text-ink-muted hover:text-ink rounded"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {tab === 'identifiers' && (
                <div>
                  <FormField
                    label="DOI, arXiv ID, PMID or URL — one per line"
                    htmlFor="import-ident"
                    error={fieldErrors.ident}
                  >
                    {(binding) => (
                      <textarea
                        {...binding}
                        value={identText}
                        onChange={(e) => {
                          const val = e.target.value;
                          setIdentText(val);
                          if (fieldErrors.ident && validateIdentifiersField(val).valid) {
                            setFieldErrors((prev) => ({ ...prev, ident: null }));
                          }
                        }}
                        onBlur={() => {
                          if (!identText.trim()) return;
                          const res = validateIdentifiersField(identText);
                          setFieldErrors((prev) => ({ ...prev, ident: res.error }));
                        }}
                        rows={6}
                        placeholder={'10.1038/nature14539\narXiv:1706.03762\nPMID: 31452104\nhttps://example.org/paper.pdf'}
                        className={`${inputCls} font-mono resize-y ${
                          fieldErrors.ident ? 'border-signal-error focus:border-signal-error' : ''
                        }`}
                      />
                    )}
                  </FormField>
                  {identLines.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {identLines.map((l, i) => (
                        <span
                          key={i}
                          title={l.line}
                          className={`inline-flex items-center gap-1.5 max-w-[16rem] px-2 py-0.5 rounded-full border text-[11px] ${kindStyle(l.kind)}`}
                        >
                          <span className="font-mono uppercase text-[10px] tracking-wider">
                            {l.kind === 'unknown' ? '?' : l.kind}
                          </span>
                          <span className="truncate">{l.line}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'references' && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[11px] uppercase tracking-wider font-mono text-ink-muted" htmlFor="import-refs">
                      Paste BibTeX or RIS{refName ? ` · ${refName}` : ''}
                    </label>
                    <span className="flex items-center gap-2">
                      {refText.trim() && (
                        <span className="text-[11px] font-mono text-ink-muted">
                          {refFormat ? `Detected: ${refFormat === 'bibtex' ? 'BibTeX' : 'RIS'}` : 'Format not recognised'}
                        </span>
                      )}
                      <label className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent text-[11px] px-2 py-1 cursor-pointer">
                        Upload .bib / .ris
                        <input
                          type="file"
                          accept=".bib,.ris,.txt"
                          className="hidden"
                          onChange={(e) => {
                            void loadRefFile(e.target.files?.[0]);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </span>
                  </div>
                  <textarea
                    id="import-refs"
                    value={refText}
                    onChange={(e) => {
                      setRefText(e.target.value);
                      setRefName(undefined);
                    }}
                    rows={9}
                    placeholder={'@article{key,\n  title = {…},\n  doi = {…}\n}'}
                    className={`${inputCls} font-mono resize-y`}
                  />
                </div>
              )}

              {tab === 'zotero' && (
                <div className="space-y-3">
                  <div className="inline-flex p-0.5 rounded-lg bg-desk border border-hairline text-[12px]">
                    {(['local', 'web'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setZMode(m)}
                        className={`px-3 py-1.5 rounded-md transition-colors ${
                          zMode === m ? 'bg-elevated text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
                        }`}
                      >
                        {m === 'local' ? 'Local (zotero.sqlite path)' : 'Web API (userId + API key)'}
                      </button>
                    ))}
                  </div>
                  {zMode === 'local' ? (
                    <FormField
                      label="Path to zotero.sqlite"
                      htmlFor="z-path"
                      required
                      error={fieldErrors.zPath}
                    >
                      {(binding) => (
                        <input
                          {...binding}
                          value={zPath}
                          onChange={(e) => {
                            const val = e.target.value;
                            setZPath(val);
                            if (fieldErrors.zPath && validateRequiredTextField(val, 'Zotero SQLite path').valid) {
                              setFieldErrors((prev) => ({ ...prev, zPath: null }));
                            }
                          }}
                          onBlur={() => {
                            const res = validateRequiredTextField(zPath, 'Zotero SQLite path');
                            setFieldErrors((prev) => ({ ...prev, zPath: res.error }));
                          }}
                          placeholder="C:\Users\you\Zotero\zotero.sqlite"
                          className={`${inputCls} font-mono ${fieldErrors.zPath ? 'border-signal-error focus:border-signal-error' : ''}`}
                        />
                      )}
                    </FormField>
                  ) : (
                    <>
                      <FormField
                        label="User ID"
                        htmlFor="z-user"
                        required
                        error={fieldErrors.zUser}
                      >
                        {(binding) => (
                          <input
                            {...binding}
                            value={zUser}
                            onChange={(e) => {
                              const val = e.target.value;
                              setZUser(val);
                              if (fieldErrors.zUser && validateZoteroUserIdField(val).valid) {
                                setFieldErrors((prev) => ({ ...prev, zUser: null }));
                              }
                            }}
                            onBlur={() => {
                              const res = validateZoteroUserIdField(zUser);
                              setFieldErrors((prev) => ({ ...prev, zUser: res.error }));
                            }}
                            placeholder="1234567"
                            className={`${inputCls} font-mono ${fieldErrors.zUser ? 'border-signal-error focus:border-signal-error' : ''}`}
                          />
                        )}
                      </FormField>
                      <FormField
                        label="API Key"
                        htmlFor="z-key"
                        required
                        error={fieldErrors.zKey}
                      >
                        {(binding) => (
                          <input
                            {...binding}
                            type="password"
                            autoComplete="off"
                            value={zKey}
                            onChange={(e) => {
                              const val = e.target.value;
                              setZKey(val);
                              if (fieldErrors.zKey && validateRequiredTextField(val, 'Zotero API key', { minLength: 8 }).valid) {
                                setFieldErrors((prev) => ({ ...prev, zKey: null }));
                              }
                            }}
                            onBlur={() => {
                              const res = validateRequiredTextField(zKey, 'Zotero API key', { minLength: 8 });
                              setFieldErrors((prev) => ({ ...prev, zKey: res.error }));
                            }}
                            className={`${inputCls} font-mono ${fieldErrors.zKey ? 'border-signal-error focus:border-signal-error' : ''}`}
                          />
                        )}
                      </FormField>
                    </>
                  )}
                </div>
              )}

              <DisclosurePanel
                title="Advanced Destination & Project Linking"
                subtitle={
                  collectionId
                    ? collections.find((c) => c.id === collectionId)?.name ?? 'Collection selected'
                    : councilId
                      ? link
                        ? 'Unfiled · linked to active research session'
                        : 'Unfiled · Global Library only'
                      : 'Optional collection folder assignment'
                }
                defaultOpen={Boolean(defaultCollectionId)}
                data-testid="import-advanced-disclosure"
              >
                <div className="space-y-3">
                  <div>
                    <label className={labelCls} htmlFor="import-collection">Collection</label>
                    <OptionSelect
                      id="import-collection"
                      ariaLabel="Target collection"
                      value={collectionId}
                      onChange={setCollectionId}
                      fullWidth
                      size="md"
                      leadingIcon={<Folder className="w-3.5 h-3.5" />}
                      minMenuWidth="w-64"
                      options={[
                        { value: '', label: 'No collection', icon: <Folder className="w-3.5 h-3.5" /> },
                        ...collections.map((c) => ({
                          value: c.id,
                          label: c.name,
                          icon: <Folder className="w-3.5 h-3.5" />,
                        })),
                      ]}
                    />
                  </div>
                  {councilId && (
                    <label className="flex items-center gap-2 text-[12px] text-ink cursor-pointer">
                      <input
                        type="checkbox"
                        checked={link}
                        onChange={(e) => setLink(e.target.checked)}
                        className="accent-accent size-3.5 rounded border-hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      />
                      Link to current project
                    </label>
                  )}
                </div>
              </DisclosurePanel>

              {error && (
                <div
                  className="p-3 bg-error-tint border border-error-border text-[12px] text-signal-error rounded-xl flex gap-2"
                  role="alert"
                >
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  {error}
                </div>
              )}
              {success && (
                <div className="p-3 bg-elevated border border-hairline text-[12px] text-ink rounded-xl flex gap-2" role="status">
                  <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  {success}
                </div>
              )}
              {errors.length > 0 && (
                <ul className="text-[12px] space-y-1 border border-error-border bg-error-tint rounded-xl p-3">
                  {errors.map((e, i) => (
                    <li key={i} className="text-signal-error">
                      <span className="font-mono">{e.filename || e.input || 'input'}</span>
                      {': '}
                      {e.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="px-6 py-3 border-t border-hairline bg-paper flex justify-end gap-2">
              <button type="button" onClick={onClose} className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-3 py-1.5 text-[12px]">
                {success ? 'Done' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={!canSubmit}
                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-4 py-1.5 text-[12px] inline-flex items-center gap-2 disabled:opacity-50"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 council-spinner-step" />}
                {submitting ? 'Importing…' : 'Import'}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modal, document.body);
}
