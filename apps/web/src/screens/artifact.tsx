import { CircleAlert, History, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useLoaderData, useNavigate, useRevalidator, type LoaderFunctionArgs } from 'react-router-dom';

import { ARTIFACT_REVISIONS_KEPT, type ArtifactDetail } from '@mail/domain';

import { api } from '../api';
import { ArtifactFrame } from '../artifact';
import { accountIdOf, useAccount } from '../dashboard';
import { accountUrl } from '../router';
import { pendingKey, usePendingOperations } from '../pending';
import { momentLabel } from '../time';
import { Button } from '../ui/button';
import { Deferred, later } from '../ui/deferred';
import { Banner } from '../ui/notice';
import { Note, Page, Toolbar } from '../ui/page';
import { Sheet } from '../ui/sheet';
import { SkeletonBlock } from '../ui/skeleton';

import styles from '../artifact.module.css';

export interface ArtifactData {
  name: string;
  artifact: Promise<ArtifactDetail>;
}

/** Returns at once; the Artifact fills in as it is read. */
export const loader = async ({ params }: LoaderFunctionArgs): Promise<ArtifactData> => {
  const name = params.artifactName ?? '';
  return { name, artifact: later(api.artifact(await accountIdOf(), name)) };
};

const Opened = ({ artifact }: { artifact: ArtifactDetail }) => {
  const { account } = useAccount();
  const operations = usePendingOperations();
  const revalidator = useRevalidator();
  const navigate = useNavigate();
  const [shown, setShown] = useState(artifact.revision);
  const [removing, setRemoving] = useState(false);
  const earlier = shown !== artifact.revision;
  const restore = (): void => void operations.run(pendingKey.artifactRestore, async () => {
    const restored = await api.restoreArtifact(account.accountId, artifact.name, shown);
    setShown(restored.revision);
    await revalidator.revalidate();
  });
  const remove = (): void => void operations.run(pendingKey.artifactRemove, async () => {
    await api.removeArtifact(account.accountId, artifact.name);
    void navigate(accountUrl('artifacts'));
  });
  return <>
    {operations.error && <Banner tone="danger" icon={<CircleAlert size={18} aria-hidden="true" />}>{operations.error}</Banner>}
    {earlier && <Banner tone="warn" icon={<History size={18} aria-hidden="true" />} action={<Button variant="secondary" small busy={operations.pending(pendingKey.artifactRestore)} onClick={restore}>この版に戻す</Button>}>
      前の版の画面を表示しています。データはいまのものです。
    </Banner>}
    <div className={styles.stage}>
      <ArtifactFrame key={shown} name={artifact.name} title={artifact.title} {...(earlier ? { revision: shown } : {})} />
    </div>
    <Toolbar>
      <label className={styles.versions}>
        <span>画面の版</span>
        <select value={shown} onChange={(event) => setShown(Number(event.target.value))}>
          {artifact.revisions.map((revision) => <option key={revision.revision} value={revision.revision}>
            {`${momentLabel(revision.createdAt)}${revision.revision === artifact.revision ? '（いまの版）' : ''}`}
          </option>)}
        </select>
      </label>
      <Button variant="secondary" small icon={<Trash2 size={18} aria-hidden="true" />} onClick={() => setRemoving(true)}>削除</Button>
    </Toolbar>
    <Note>画面は新しい {ARTIFACT_REVISIONS_KEPT} 版まで残ります。前の版に戻しても、データは変わりません。</Note>
    {removing && <Sheet title={`「${artifact.title}」を削除しますか？`} onClose={() => setRemoving(false)}>
      <Note>画面のすべての版と、このアーティファクトに保存したデータをすべて削除します。元に戻せません。</Note>
      <Button variant="danger" block busy={operations.pending(pendingKey.artifactRemove)} icon={<Trash2 size={18} aria-hidden="true" />} onClick={remove}>削除する</Button>
      <Button variant="secondary" block onClick={() => setRemoving(false)}>やめる</Button>
    </Sheet>}
  </>;
};

/**
 * One Artifact: its page, running, the revisions kept of it, and what it has
 * saved. It is changed by asking the agent; here it is used, set back to an
 * earlier revision, and deleted.
 */
const ArtifactScreen = () => {
  const data = useLoaderData<ArtifactData>();
  return <Deferred value={data.artifact} fallback={<Page title="アーティファクト" back={{ to: '../artifacts', label: 'アーティファクト' }}><SkeletonBlock height={420} /></Page>}>{(artifact) =>
    <Page title={artifact.title} lead="AI が作った小さなアプリです。直したいときは「AI に聞く」で、このアーティファクトの名前を挙げて頼みます。" back={{ to: '../artifacts', label: 'アーティファクト' }}>
      <Opened key={artifact.id} artifact={artifact} />
    </Page>}
  </Deferred>;
};

export default ArtifactScreen;
