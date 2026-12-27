import { setListText, type MixTimes } from '../../set/exports';
import type { Session } from '../../set/session';

/** Ways to get something out of the page. */

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The set as text. Where both songs are whole files that have been read, it says at what times to mix them. */
export function copySetList({ store, player }: Session): Promise<boolean> {
  const times: MixTimes = (from, to) => {
    const plan = player.take(from, to, 'long')?.pair.plan;
    return plan ? { out: plan.aStart, in: plan.bStart } : null;
  };
  return copyText(setListText(store.get(), { times }));
}

export function saveFile(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
