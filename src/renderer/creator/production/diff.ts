export type DiffLineKind = 'same' | 'added' | 'removed';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

const MAX_DIFF_LINES = 600;

export function normalizeTextLines(value: string): string[] {
  if (!value) return [];
  return value.replace(/\r\n/g, '\n').split('\n');
}

/**
 * 行级 LCS 差异。正文通常只有几十行，这里给一个 600 行的上限，
 * 超过上限时退化为逐行对齐，避免在渲染进程里生成过大的 DP 表。
 */
export function diffTextLines(before: string, after: string): DiffLine[] {
  const left = normalizeTextLines(before);
  const right = normalizeTextLines(after);

  if (left.length === 0 && right.length === 0) return [];
  if (left.length === 0) return right.map((text) => ({ kind: 'added', text }));
  if (right.length === 0) return left.map((text) => ({ kind: 'removed', text }));

  if (left.length > MAX_DIFF_LINES || right.length > MAX_DIFF_LINES) {
    return coarseDiff(left, right);
  }

  const rows = left.length + 1;
  const columns = right.length + 1;
  const table: Uint16Array[] = Array.from({ length: rows }, () => new Uint16Array(columns));

  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        left[i] === right[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const output: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      output.push({ kind: 'same', text: left[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      output.push({ kind: 'removed', text: left[i] });
      i += 1;
    } else {
      output.push({ kind: 'added', text: right[j] });
      j += 1;
    }
  }
  while (i < left.length) {
    output.push({ kind: 'removed', text: left[i] });
    i += 1;
  }
  while (j < right.length) {
    output.push({ kind: 'added', text: right[j] });
    j += 1;
  }
  return output;
}

function coarseDiff(left: string[], right: string[]): DiffLine[] {
  const output: DiffLine[] = [];
  const max = Math.max(left.length, right.length);
  for (let index = 0; index < max; index += 1) {
    const beforeLine = left[index];
    const afterLine = right[index];
    if (beforeLine === afterLine && beforeLine !== undefined) {
      output.push({ kind: 'same', text: beforeLine });
    } else {
      if (beforeLine !== undefined) output.push({ kind: 'removed', text: beforeLine });
      if (afterLine !== undefined) output.push({ kind: 'added', text: afterLine });
    }
  }
  return output;
}

export function summarizeDiff(lines: DiffLine[]): { added: number; removed: number } {
  return lines.reduce(
    (summary, line) => {
      if (line.kind === 'added') summary.added += 1;
      if (line.kind === 'removed') summary.removed += 1;
      return summary;
    },
    { added: 0, removed: 0 }
  );
}
