/**
 * The files an answer wrote or handed on, shown under its words (OrangeAgent's own file). t3code
 * shows files only on a person's message; an answer's files are kept on its message item
 * (`attachments`, apps/worker/src/timeline.ts), each read where the transport says. A picture
 * shows inline and opens full size; a PDF opens in the browser; any other file opens in a preview
 * (`FilePreview`), which shows a workbook's sheets, a document's text, a CSV as a table, and saves
 * the file. Each can be saved to the device and, where Google Picker is configured, to Drive, in a
 * folder the member chooses each time. There is no default folder in Drive. An Artifact the answer
 * wrote is offered among them as a card that opens it (`gatherArtifacts`).
 */
import { AppWindowIcon, CloudUploadIcon, DownloadIcon, ExternalLinkIcon, FileTextIcon } from 'lucide-react';
import { createContext, type ReactElement, use, useEffect, useState } from 'react';

import type { ExpandedImagePreview } from '~/components/chat/ExpandedImagePreview';
import { AttachmentFilePreview } from '~/components/files/AttachmentFilePreview';
import { Dialog, DialogPopup, DialogTitle } from '~/components/ui/dialog';
import { formatBytes } from '~/lib/formatBytes';
import { type ChatAttachment, type ChatFileAttachment, type ChatImageAttachment, isFileAttachment, isImageAttachment } from '~/types';

import { cardArtifact } from './gather.ts';

/** The kind a file's name or type says it is, in words. */
const kindOf = (file: ChatFileAttachment): string => {
  if (file.mimeType === 'application/pdf') return 'PDF';
  const extension = /\.([a-z0-9]{1,8})$/iu.exec(file.name)?.[1];
  return extension ? extension.toUpperCase() : 'ファイル';
};

/** What an answer's files can be done with beyond opening them, which ChatSurface fills from its transport. */
export interface FileCommands {
  /** Saves a file to Drive, in a folder chosen with Google Picker; resolves with where, or null when no folder was chosen. Null where no folder can be chosen. */
  readonly saveToDrive: ((fileId: string) => Promise<{ readonly url: string } | null>) | null;
  /** Opens an Artifact an answer wrote. Null where nothing can show one. */
  readonly openArtifact: ((artifact: { readonly name: string; readonly title: string }) => void) | null;
}

export const FileContext = createContext<FileCommands>({ saveToDrive: null, openArtifact: null });

type Saving = { readonly state: 'idle' } | { readonly state: 'saving' } | { readonly state: 'saved'; readonly url: string } | { readonly state: 'failed'; readonly message: string };

/** Saving one file to Drive: 「Drive に保存…」 asks for the folder each time, and, once saved, a link to it there. */
function DriveSave({ fileId, name }: { readonly fileId: string; readonly name: string }): ReactElement | null {
  const { saveToDrive } = use(FileContext);
  const [saving, setSaving] = useState<Saving>({ state: 'idle' });
  if (saveToDrive === null) return null;
  if (saving.state === 'saved') {
    return (
      <a href={saving.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
        <ExternalLinkIcon aria-hidden className="size-3.5" />Drive で開く
      </a>
    );
  }
  const save = (): void => {
    setSaving({ state: 'saving' });
    saveToDrive(fileId).then(
      (saved) => setSaving(saved ? { state: 'saved', url: saved.url } : { state: 'idle' }),
      (error: unknown) => setSaving({ state: 'failed', message: error instanceof Error ? error.message : 'Drive に保存できませんでした。' }),
    );
  };
  const busy = saving.state === 'saving';
  const button = 'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-60';
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-drive-save={fileId}>
      <button type="button" className={button} disabled={busy} onClick={save} aria-label={`${name} の保存先を選んで Drive に保存`}>
        <CloudUploadIcon aria-hidden className="size-3.5" />{busy ? '保存しています…' : 'Drive に保存…'}
      </button>
      {saving.state === 'failed' ? <span role="alert" className="text-xs text-destructive-foreground">{saving.message}</span> : null}
    </span>
  );
}

/** A PDF opens in the browser, which shows it on a phone too; any other file opens in the preview. */
export const opensInBrowser = (file: { readonly name: string; readonly mimeType: string }): boolean =>
  file.mimeType === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

/** A file to preview: what it is, and where the Worker serves it. */
export interface PreviewedFile {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly url: string;
}

const readFile = async (url: string, mimeType: string): Promise<Blob> => {
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error('ファイルを読み込めませんでした。もう一度試してください。');
  const blob = await response.blob();
  return blob.type ? blob : new Blob([blob], { type: mimeType });
};

/**
 * Saves a file to the device from its bytes rather than its link: an app installed on a phone's
 * home screen does not always follow a link that downloads.
 */
export const saveFile = async (file: PreviewedFile): Promise<void> => {
  const blob = await readFile(file.url, file.mimeType);
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
};

type Loading = { readonly state: 'loading' } | { readonly state: 'loaded'; readonly blob: Blob } | { readonly state: 'failed'; readonly message: string };

function PreviewBody({ file, origin, onClose }: { readonly file: PreviewedFile; readonly origin: string; readonly onClose: () => void }): ReactElement {
  const [loading, setLoading] = useState<Loading>({ state: 'loading' });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file once for its preview and ignores the result after cleanup
  useEffect(() => {
    let cancelled = false;
    readFile(file.url, file.mimeType).then(
      (blob) => { if (!cancelled) setLoading({ state: 'loaded', blob }); },
      (error: unknown) => { if (!cancelled) setLoading({ state: 'failed', message: error instanceof Error ? error.message : 'ファイルを読み込めませんでした。' }); },
    );
    return () => {
      cancelled = true;
    };
  }, [file.url, file.mimeType]);
  if (loading.state === 'loaded') {
    return <AttachmentFilePreview name={file.name} mimeType={file.mimeType} sizeBytes={file.sizeBytes} file={loading.blob} origin={origin} onClose={onClose} />;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      {loading.state === 'failed' ? <p role="alert" className="text-sm">{loading.message}</p> : <p className="text-sm text-muted-foreground">読み込んでいます…</p>}
      <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1 text-sm hover:bg-accent">閉じる</button>
    </div>
  );
}

/** A file's preview over the conversation, with saving it and closing it at its top. */
export function FilePreview({ file, origin, onClose }: { readonly file: PreviewedFile | null; readonly origin: string; readonly onClose: () => void }): ReactElement {
  return (
    <Dialog open={file !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPopup className="h-[min(85vh,52rem)] max-w-4xl overflow-hidden" showCloseButton={false}>
        <DialogTitle className="sr-only">{file?.name ?? ''}</DialogTitle>
        {file === null ? null : <PreviewBody key={file.url} file={file} origin={origin} onClose={onClose} />}
      </DialogPopup>
    </Dialog>
  );
}

/** Saving one file to the device, saying so when it could not be read. */
function DeviceSave({ file }: { readonly file: PreviewedFile }): ReactElement {
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle');
  const save = (): void => {
    setState('saving');
    saveFile(file).then(() => setState('idle'), () => setState('failed'));
  };
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        disabled={state === 'saving'}
        onClick={save}
        aria-label={`${file.name} をダウンロード`}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-60"
      >
        <DownloadIcon aria-hidden className="size-3.5" />{state === 'saving' ? '準備しています…' : 'ダウンロード'}
      </button>
      {state === 'failed' ? <span role="alert" className="text-xs text-destructive-foreground">ダウンロードできませんでした。</span> : null}
    </span>
  );
}

export function AnswerFiles({
  attachments,
  onImageExpand,
}: {
  readonly attachments: ReadonlyArray<ChatAttachment> | undefined;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}): ReactElement | null {
  const images = (attachments ?? []).filter(isImageAttachment).filter((image): image is ChatImageAttachment & { readonly previewUrl: string } => typeof image.previewUrl === 'string');
  const artifacts = (attachments ?? []).filter(isFileAttachment).flatMap((file) => cardArtifact(file) ?? []);
  const files = (attachments ?? []).filter(isFileAttachment).filter((file) => cardArtifact(file) === null);
  const [opened, setOpened] = useState<PreviewedFile | null>(null);
  if (images.length === 0 && files.length === 0 && artifacts.length === 0) return null;
  const gallery: ExpandedImagePreview['images'] = images.map((image) => ({ src: image.previewUrl, name: image.name, mimeType: image.mimeType }));
  return (
    <div className="mt-2 flex flex-col gap-2" data-answer-files="true">
      {artifacts.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {artifacts.map((artifact) => <li key={artifact.name}><ArtifactCard artifact={artifact} /></li>)}
        </ul>
      ) : null}
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {images.map((image, index) => (
            <div key={image.id} className="flex max-w-[min(18rem,100%)] flex-col items-start gap-1">
              <button
                type="button"
                aria-label={`${image.name} を大きく表示`}
                onClick={() => onImageExpand({ images: gallery, index })}
                className="max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-border/70 bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <img src={image.previewUrl} alt={image.name} loading="lazy" className="block h-auto max-h-48 w-auto max-w-full" />
              </button>
              <span className="inline-flex flex-wrap items-center gap-1">
                <DeviceSave file={{ name: image.name, mimeType: image.mimeType, sizeBytes: image.sizeBytes, url: image.previewUrl }} />
                <DriveSave fileId={image.id} name={image.name} />
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {files.map((file) => (
            <li key={file.id} className="flex flex-col items-start gap-1">
              {file.previewUrl ? (
                <FileCard file={file} url={file.previewUrl} onOpen={setOpened} />
              ) : (
                <span className="flex w-72 max-w-full items-center gap-3 rounded-xl border border-border/70 px-3 py-2 text-sm text-muted-foreground">
                  <FileTextIcon aria-hidden className="size-5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                </span>
              )}
              <span className="inline-flex flex-wrap items-center gap-1">
                {file.previewUrl ? <DeviceSave file={{ name: file.name, mimeType: file.mimeType, sizeBytes: file.sizeBytes, url: file.previewUrl }} /> : null}
                <DriveSave fileId={file.id} name={file.name} />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <FilePreview file={opened} origin="答えのファイル" onClose={() => setOpened(null)} />
    </div>
  );
}

/** An Artifact the answer wrote, by the name a person reads: a button that opens it where something can show it, and its name alone elsewhere. */
function ArtifactCard({ artifact }: { readonly artifact: { readonly name: string; readonly title: string } }): ReactElement {
  const { openArtifact } = use(FileContext);
  const label = (
    <>
      <AppWindowIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium group-hover/file:underline">{artifact.title}</span>
        <span className="block text-xs text-muted-foreground">アーティファクト</span>
      </span>
      {openArtifact === null ? null : <span className="shrink-0 text-xs text-muted-foreground">開く</span>}
    </>
  );
  if (openArtifact === null) return <span className={CARD} data-artifact={artifact.name}>{label}</span>;
  return (
    <button type="button" className={CARD} data-artifact={artifact.name} aria-label={`アーティファクト「${artifact.title}」を開く`} onClick={() => openArtifact(artifact)}>
      {label}
    </button>
  );
}

const CARD = 'group/file flex w-72 max-w-full items-center gap-3 rounded-xl border border-border/70 bg-card px-3 py-2 text-left text-foreground no-underline hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70';

/** One file by its name, kind and size: a PDF as a link the browser opens, any other as a button that opens its preview. */
function FileCard({ file, url, onOpen }: { readonly file: ChatFileAttachment; readonly url: string; readonly onOpen: (file: PreviewedFile) => void }): ReactElement {
  const label = (
    <>
      <FileTextIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium group-hover/file:underline">{file.name}</span>
        <span className="block text-xs text-muted-foreground tabular-nums">{kindOf(file)} · {formatBytes(file.sizeBytes)}</span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">開く</span>
    </>
  );
  if (opensInBrowser(file)) return <a href={url} target="_blank" rel="noopener noreferrer" className={CARD}>{label}</a>;
  return (
    <button type="button" className={CARD} onClick={() => onOpen({ name: file.name, mimeType: file.mimeType, sizeBytes: file.sizeBytes, url })}>
      {label}
    </button>
  );
}
