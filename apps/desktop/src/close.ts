/** Closing a project, and with it what it started: its terminals and agents end, and its tabs go. The person is asked first when any of that is lost. */
import { busyCount, restProject } from './agent';
import { picked, status } from './git';
import { askConfirm } from './overlay';
import { tabs } from './tabs';
import { closeTerminals, terminals } from './terminals';
import { asked } from './trace';
import { shown, wanted } from './threads';
import { whatEnds } from './version';
import { basename, closeWorkspace, forgetWorkspace, opened } from './workspace';

/** Closes a project; false when the person chose to keep it open. */
export const closeProject = async (root: string): Promise<boolean> => {
  if (!opened.get().includes(root)) return true;
  const unsaved = Object.values(tabs.at(root).get().dirty).filter(Boolean).length;
  const running = terminals.get().sessions.filter((session) => session.root === root && session.running).length;
  const ends = whatEnds(await busyCount(root), running);
  if (unsaved > 0 || ends !== null) {
    const body = [...(unsaved > 0 ? [`保存していないファイルが ${unsaved} 個あります。閉じると、その編集は消えます。`] : []), ...(ends === null ? [] : [ends])].join('\n\n');
    if (!(await askConfirm({ title: `${basename(root)} を閉じますか？`, body, action: '閉じる', danger: unsaved > 0 }))) return false;
  }
  closeWorkspace(root);
  closeTerminals(root);
  for (const store of [tabs, status, picked, asked, shown, wanted]) store.drop(root);
  await restProject(root);
  return true;
};

/** Takes a folder off the list, closing it first when it is open. The folder itself is left as it is. */
export const forgetProject = async (root: string): Promise<void> => {
  if (await closeProject(root)) forgetWorkspace(root);
};
