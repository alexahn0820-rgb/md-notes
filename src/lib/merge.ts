/**
 * 줄 단위 3-way 병합.
 * base(마지막 동기화 때 내용)에서 양쪽이 서로 다른 곳을 고쳤으면 둘 다 반영한 결과를 돌려준다.
 * 같은 곳을 다르게 고쳤으면 null (호출한 쪽에서 충돌 사본을 만든다).
 */
export function merge3(base: string, mine: string, theirs: string): string | null {
  if (mine === theirs) return mine;
  if (mine === base) return theirs;
  if (theirs === base) return mine;

  const O = base.split('\n');
  const A = mine.split('\n');
  const B = theirs.split('\n');
  const ma = matchLines(O, A);
  const mb = matchLines(O, B);
  if (!ma || !mb) return null;

  const out: string[] = [];
  let o = 0;
  let a = 0;
  let b = 0;
  const flush = (o1: number, a1: number, b1: number) => {
    const co = O.slice(o, o1);
    const ca = A.slice(a, a1);
    const cb = B.slice(b, b1);
    if (same(ca, co)) out.push(...cb);
    else if (same(cb, co) || same(ca, cb)) out.push(...ca);
    else return false;
    return true;
  };
  // 양쪽 모두에 그대로 남은 base 줄을 기준점으로 삼아 그 사이 구간을 비교한다
  for (let i = 0; i < O.length; i++) {
    const ia = ma[i];
    const ib = mb[i];
    if (ia < 0 || ib < 0) continue;
    if (!flush(i, ia, ib)) return null;
    out.push(O[i]);
    o = i + 1;
    a = ia + 1;
    b = ib + 1;
  }
  if (!flush(O.length, A.length, B.length)) return null;
  return out.join('\n');
}

function same(x: string[], y: string[]) {
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** 너무 큰 변경은 계산하지 않고 충돌로 처리한다 (휴대폰에서 멈추지 않게) */
const MAX_CELLS = 4_000_000;

/**
 * base 각 줄이 대상의 몇 번째 줄과 짝인지 (없으면 -1). 최장 공통 부분열 기준.
 * 앞뒤 공통 부분은 바로 짝짓고, 가운데만 계산한다.
 */
export function matchLines(O: string[], X: string[]): Int32Array | null {
  const m = new Int32Array(O.length).fill(-1);
  let s = 0;
  while (s < O.length && s < X.length && O[s] === X[s]) {
    m[s] = s;
    s++;
  }
  let eo = O.length;
  let ex = X.length;
  while (eo > s && ex > s && O[eo - 1] === X[ex - 1]) {
    eo--;
    ex--;
    m[eo] = ex;
  }
  const n = eo - s;
  const k = ex - s;
  if (n === 0 || k === 0) return m;
  if (n * k > MAX_CELLS) return null;

  // dp[i][j] = O[s+i..eo) 와 X[s+j..ex) 의 LCS 길이
  const w = k + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = k - 1; j >= 0; j--) {
      dp[i * w + j] =
        O[s + i] === X[s + j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < k) {
    if (O[s + i] === X[s + j]) {
      m[s + i] = s + j;
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  return m;
}
