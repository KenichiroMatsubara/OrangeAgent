import { AppWindow } from 'lucide-react';
import { useLoaderData } from 'react-router-dom';

import { sizeLabel, type Artifact } from '@mail/domain';

import { api } from '../api';
import { accountIdOf } from '../dashboard';
import { momentLabel } from '../time';
import { Deferred, later } from '../ui/deferred';
import { List, Row } from '../ui/list';
import { Empty } from '../ui/notice';
import { Page } from '../ui/page';
import { SkeletonRows } from '../ui/skeleton';

export interface ArtifactsData {
  artifacts: Promise<Artifact[]>;
}

/** Returns at once; the Artifacts fill in as they are read. */
export const loader = async (): Promise<ArtifactsData> => ({ artifacts: later(api.artifacts(await accountIdOf())) });

/**
 * The Artifacts the agent made for the Account, the one changed last first.
 * Each is opened on its own page; one is made and changed by asking the agent.
 */
const ArtifactsScreen = () => {
  const data = useLoaderData<ArtifactsData>();
  return <Page title="アーティファクト" lead="AI が作った小さなアプリです。記録帳、チェックリスト、集計表など、開いて使い続けるものが並びます。入力した記録は、そのアーティファクトの中に保存されます。作るときも直すときも「AI に聞く」で頼みます。" back={{ to: '../more', label: 'その他' }}>
    <Deferred value={data.artifacts} fallback={<SkeletonRows />}>{(artifacts) => artifacts.length === 0
      ? <Empty icon={<AppWindow size={28} aria-hidden="true" />} title="アーティファクトはまだありません" text="「AI に聞く」で「来客の記録をつけるアプリを作って」のように頼むと、ここに並びます。" />
      : <List>{artifacts.map((artifact) => <Row
        key={artifact.id}
        to={encodeURIComponent(artifact.name)}
        label={`${artifact.title}を開く`}
        leading={<AppWindow size={20} aria-hidden="true" />}
        title={artifact.title}
        sub={`${momentLabel(artifact.updatedAt)} に更新 ・ データ ${sizeLabel(artifact.dataBytes)}`}
      />)}</List>}
    </Deferred>
  </Page>;
};

export default ArtifactsScreen;
