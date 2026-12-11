import type { CreatorRunSnapshot } from './creator-contract';
import type { PlatformId } from './types';

/** Summary stays visible without scrolling through individual platform results. */
export function summarizeComposerRun(run: CreatorRunSnapshot | null) {
  if (!run) return null;
  let running = 0, written = 0, review = 0, unchanged = 0, unfinished = 0;
  let firstWritten: PlatformId | null = null;
  let firstReview: PlatformId | null = null;
  for (const id of run.platformIds) {
    const result = run.results[id];
    if (result?.status === 'pending' || result?.status === 'running' || (!result && !run.finishedAt)) running++;
    else if (result?.status === 'succeeded' && result.conflictWithManualEdit) {
      review++;
      firstReview ??= id;
    } else if (result?.status === 'succeeded') {
      written++;
      firstWritten ??= id;
    } else if (result?.status === 'unchanged') unchanged++;
    else unfinished++;
  }
  const total = run.platformIds.length;
  const resultLabels = [
    written > 0 && (written + ' 份草稿'),
    review > 0 && (review + ' 份待确认'),
    unchanged > 0 && (unchanged + ' 项未改动'),
    unfinished > 0 && (unfinished + ' 项未完成')
  ].filter(Boolean);
  return {
    running, written, review, unchanged, unfinished,
    platformForReview: firstReview ?? firstWritten,
    label: running ? '创作中 · ' + (total - running) + '/' + total + ' 项已处理' :
      resultLabels.length ? resultLabels.join(' · ') : '没有可查看的结果'
  };
}
