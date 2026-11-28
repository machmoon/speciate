// diff.mjs: line diff (LCS) for showing the winner's instructions against the original.

/** :return: [{op: "same"|"add"|"del", line}] */
export function lineDiff(a, b) {
  const x = String(a).split("\n");
  const y = String(b).split("\n");
  const n = x.length;
  const m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ op: "same", line: x[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ op: "del", line: x[i++] });
    else out.push({ op: "add", line: y[j++] });
  }
  while (i < n) out.push({ op: "del", line: x[i++] });
  while (j < m) out.push({ op: "add", line: y[j++] });
  return out;
}
