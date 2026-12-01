import { ExternalLink, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';

import { ARTIFACT_REQUEST, ARTIFACT_RESPONSE, type ArtifactFrameRequest, type ArtifactFrameResponse } from '@mail/domain';

import { api } from './api';
import { useAccount } from './dashboard';
import { errorText } from './parts';
import { accountUrl } from './router';

import styles from './artifact.module.css';

/**
 * An Artifact's page, running. The page is the agent's writing, so the Worker
 * serves it sandboxed away from this screen and from the network; all it can
 * do beyond drawing is ask for its documents. This component answers those
 * requests for the Artifact it shows and no other, whatever the page asks,
 * and answers only its own frame.
 */
export const ArtifactFrame = ({ name, title, revision }: { name: string; title: string; revision?: number }) => {
  const { account } = useAccount();
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const answer = (event: MessageEvent): void => {
      const page = frame.current?.contentWindow;
      if (!page || event.source !== page) return;
      const asked = event.data as Partial<ArtifactFrameRequest> | null;
      if (asked === null || typeof asked !== 'object' || asked.type !== ARTIFACT_REQUEST || typeof asked.id !== 'number' || !asked.request) return;
      const id = asked.id;
      // The page's origin is opaque, so there is none to name; what is sent is the page's own documents.
      const reply = (response: ArtifactFrameResponse): void => page.postMessage(response, '*');
      api.artifactData(account.accountId, name, asked.request).then(
        (data) => reply({ type: ARTIFACT_RESPONSE, id, ok: true, data }),
        (cause: unknown) => reply({ type: ARTIFACT_RESPONSE, id, ok: false, error: errorText(cause, 'データを読み書きできませんでした。') }),
      );
    };
    window.addEventListener('message', answer);
    return () => window.removeEventListener('message', answer);
  }, [account.accountId, name]);
  return <iframe ref={frame} className={styles.frame} title={title} src={api.artifactPageUrl(account.accountId, name, revision)} />;
};

/** An Artifact opened beside the conversation that made it, with the way to its own screen and the way to close it. */
export const ArtifactPane = ({ name, title, onClose }: { name: string; title: string; onClose: () => void }) =>
  <aside className={styles.pane} aria-label={`アーティファクト「${title}」`}>
    <div className={styles.bar}>
      <span className={styles.title} title={title}>{title}</span>
      <Link className={styles.action} to={`${accountUrl('artifacts')}/${encodeURIComponent(name)}`} aria-label="アーティファクトの画面で開く" title="アーティファクトの画面で開く"><ExternalLink size={16} aria-hidden="true" /></Link>
      <button type="button" className={styles.action} aria-label="アーティファクトを閉じる" title="閉じる" onClick={onClose}><X size={16} aria-hidden="true" /></button>
    </div>
    <ArtifactFrame name={name} title={title} />
  </aside>;
