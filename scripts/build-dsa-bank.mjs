#!/usr/bin/env node
// Builds and programmatically verifies the 200-problem bilingual DSA Problem Bank (Easy 60 / Medium 100 / Hard 40)
// across 16 core CS topics in competitive stdin/stdout format (C++20, Python 3, Java 21),
// executes a deterministic reference solver on EVERY public example & hidden edge/stress testcase (2,400+ cases),
// writes cloud/out/dsa/{index,problems-pack,tests-pack}.json, and uploads dsa/* to Cloudflare R2 `learn-content`.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CLOUD_DIR = path.join(ROOT_DIR, 'cloud');
const OUT_DIR = path.join(CLOUD_DIR, 'out', 'dsa');
const R2_MIRROR_DIR = path.join(CLOUD_DIR, 'out', 'r2', 'dsa');
const UPLOADED_STATE_FILE = path.join(CLOUD_DIR, 'out', 'r2-uploaded.json');

const ACCOUNT_ID = process.env.CF_ACCOUNT_ID || '2af49d7e0e0ade5b46b8b4c9d4f4a95f';
const BUCKET_NAME = process.env.R2_BUCKET || 'learn-content';
const NO_UPLOAD = process.argv.includes('--no-upload');
const MOD = 1_000_000_007n;
const MOD_NUM = 1_000_000_007;

// Deterministic PRNG (Mulberry32) so generated hidden testcases are 100% reproducible across builds.
function makeRng(seed) {
  let a = seed >>> 0;
  return {
    next() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(lo, hi) {
      return lo + Math.floor(this.next() * (hi - lo + 1));
    },
    pick(arr) {
      return arr[this.int(0, arr.length - 1)];
    },
    shuffle(arr) {
      const cp = [...arr];
      for (let i = cp.length - 1; i > 0; i--) {
        const j = this.int(0, i);
        [cp[i], cp[j]] = [cp[j], cp[i]];
      }
      return cp;
    },
    arr(n, lo, hi) {
      const out = [];
      for (let i = 0; i < n; i++) out.push(this.int(lo, hi));
      return out;
    },
    distinctArr(n, lo, hi) {
      const set = new Set();
      while (set.size < n) set.add(this.int(lo, hi));
      return [...set];
    },
    str(n, alphabet = 'abcdefghijklmnopqrstuvwxyz') {
      let s = '';
      for (let i = 0; i < n; i++) s += alphabet[this.int(0, alphabet.length - 1)];
      return s;
    },
  };
}

function tok(input) {
  const trimmed = input.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

function lines(input) {
  return input.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
}

export const TOPICS = [
  { id: 'arrays-hashing', name: 'Arrays & Hashing', nameVi: 'Mảng & Bảng băm', sourceId: 'tech-interview-handbook', sourcePath: 'apps/website/contents/algorithms/array.md' },
  { id: 'two-pointers', name: 'Two Pointers', nameVi: 'Hai con trỏ', sourceId: 'tech-interview-handbook', sourcePath: 'apps/website/contents/algorithms/sorting-searching.md' },
  { id: 'sliding-window', name: 'Sliding Window', nameVi: 'Cửa sổ trượt', sourceId: 'tech-interview-handbook', sourcePath: 'apps/website/contents/algorithms/string.md' },
  { id: 'stack-monotonic', name: 'Stack & Monotonic Stack', nameVi: 'Ngăn xếp & Đơn điệu', sourceId: 'cp-algorithms', sourcePath: 'src/data_structures/stack_queue_modification.md' },
  { id: 'binary-search', name: 'Binary Search', nameVi: 'Tìm kiếm nhị phân', sourceId: 'cp-algorithms', sourcePath: 'src/num_methods/binary_search.md' },
  { id: 'linked-list', name: 'Linked List', nameVi: 'Danh sách liên kết', sourceId: 'tech-interview-handbook', sourcePath: 'apps/website/contents/algorithms/linked-list.md' },
  { id: 'trees-bst', name: 'Trees & BST', nameVi: 'Cây nhị phân & BST', sourceId: 'tech-interview-handbook', sourcePath: 'apps/website/contents/algorithms/tree.md' },
  { id: 'tries', name: 'Tries', nameVi: 'Cây tiền tố Trie', sourceId: 'tech-interview-handbook', sourcePath: 'apps/website/contents/algorithms/trie.md' },
  { id: 'heap-pq', name: 'Heap / Priority Queue', nameVi: 'Đống & Hàng đợi ưu tiên', sourceId: 'tech-interview-handbook', sourcePath: 'apps/website/contents/algorithms/heap.md' },
  { id: 'backtracking', name: 'Backtracking', nameVi: 'Quay lui', sourceId: 'tech-interview-handbook', sourcePath: 'apps/website/contents/algorithms/recursion.md' },
  { id: 'graphs-bfs-dfs', name: 'Graphs & BFS/DFS', nameVi: 'Đồ thị & BFS/DFS', sourceId: 'cp-algorithms', sourcePath: 'src/graph/breadth-first-search.md' },
  { id: 'shortest-path', name: 'Shortest Path', nameVi: 'Đường đi ngắn nhất', sourceId: 'cp-algorithms', sourcePath: 'src/graph/dijkstra_sparse.md' },
  { id: 'union-find-mst', name: 'Union-Find & MST', nameVi: 'DSU & Cây khung nhỏ nhất', sourceId: 'cp-algorithms', sourcePath: 'src/data_structures/disjoint_set_union.md' },
  { id: 'dp-1d', name: '1D Dynamic Programming', nameVi: 'Quy hoạch động 1 chiều', sourceId: 'cp-algorithms', sourcePath: 'src/dynamic_programming/intro-to-dp.md' },
  { id: 'dp-2d-tree', name: '2D / Interval / Tree DP', nameVi: 'QHĐ 2 chiều, Đoạn & Cây', sourceId: 'cp-algorithms', sourcePath: 'src/dynamic_programming/profile-dynamics.md' },
  { id: 'greedy-bitmask-strings', name: 'Greedy, Bitmask & Strings/SAM', nameVi: 'Tham lam, Bitmask & Xâu/SAM', sourceId: 'cp-algorithms', sourcePath: 'src/string/suffix-automaton.md' },
];

const TOPIC_MAP = new Map(TOPICS.map((t) => [t.name, t]));

function buildStarterCode(title, inputFormatEn) {
  const ioHint = inputFormatEn.replace(/\n+/g, ' | ').slice(0, 110);
  const cpp = `#include <bits/stdc++.h>
using namespace std;

// ${title}
// Input: ${ioHint}
void solve() {
    // Read from cin and print your answer to cout
    
}

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    solve();
    return 0;
}
`;

  const python = `import sys

# ${title}
# Input: ${ioHint}
def solve() -> None:
    data = sys.stdin.buffer.read().split()
    if not data:
        return
    # Write your solution here and print the result


if __name__ == "__main__":
    solve()
`;

  const java = `import java.io.*;
import java.util.*;

// ${title}
// Input: ${ioHint}
public class Main {
    public static void main(String[] args) throws Exception {
        FastScanner fs = new FastScanner(System.in);
        StringBuilder out = new StringBuilder();
        // Read input via fs.next(), fs.nextInt(), fs.nextLong(), or fs.nextLine()
        
        System.out.print(out.toString());
    }

    static final class FastScanner {
        private final BufferedReader br;
        private StringTokenizer st;
        FastScanner(InputStream in) { br = new BufferedReader(new InputStreamReader(in)); }
        String next() throws IOException {
            while (st == null || !st.hasMoreTokens()) {
                String line = br.readLine();
                if (line == null) return null;
                st = new StringTokenizer(line);
            }
            return st.nextToken();
        }
        int nextInt() throws IOException { return Integer.parseInt(next()); }
        long nextLong() throws IOException { return Long.parseLong(next()); }
        String nextLine() throws IOException { st = null; return br.readLine(); }
    }
}
`;
  return { cpp, python, java };
}

/** @type {Array<any>} */
const RAW_SPECS = [];
function def(spec) {
  RAW_SPECS.push(spec);
}

// ============================================================================
// TOPIC 1: Arrays & Hashing (15 problems)
// ============================================================================

def({
  slug: 'two-sum-indices',
  title: 'Two Sum Indices',
  titleVi: 'Cặp chỉ số có tổng bằng đích',
  difficulty: 'Easy',
  topic: 'Arrays & Hashing',
  tags: ['array', 'hash-table'],
  statementEn: 'Given an array of n integers and an integer target, find two 0-based indices i < j such that a[i] + a[j] == target. If multiple pairs exist, output the lexicographically smallest pair (smallest i, then smallest j). If no such pair exists, output -1.',
  statementVi: 'Cho mảng gồm n số nguyên và số nguyên target. Tìm hai chỉ số 0-based i < j sao cho a[i] + a[j] == target. Nếu có nhiều cặp thỏa mãn, in cặp có thứ tự từ điển nhỏ nhất (ưu tiên i nhỏ nhất, sau đó j nhỏ nhất). Nếu không tồn tại, in -1.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n space-separated integers a[0..n-1].',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên a[0..n-1] cách nhau bởi dấu cách.',
  outputFormatEn: 'Two space-separated indices i j, or -1.',
  outputFormatVi: 'Hai chỉ số i j cách nhau bởi dấu cách, hoặc -1.',
  constraints: '2 <= n <= 2 * 10^5\n-10^9 <= a[i], target <= 10^9',
  examples: [
    { input: '4 9\n2 7 11 15\n', explanationEn: 'a[0] + a[1] = 2 + 7 = 9.', explanationVi: 'a[0] + a[1] = 2 + 7 = 9.' },
    { input: '3 6\n3 2 4\n', explanationEn: 'a[1] + a[2] = 2 + 4 = 6.', explanationVi: 'a[1] + a[2] = 2 + 4 = 6.' },
    { input: '3 10\n1 2 3\n' },
  ],
  hintsEn: ['Store the earliest index of each value or track candidates to minimize (i, j).', 'To guarantee smallest i first, map each value to its list/earliest second index, or scan from right to left storing earliest j and updating best (i, j).'],
  hintsVi: ['Dùng bảng băm ghi nhận vị trí xuất hiện để tra phần bù target - a[i] trong O(1).', 'Để đảm bảo i nhỏ nhất rồi tới j nhỏ nhất, duyệt ngược từ phải sang trái lưu vị trí nhỏ nhất của mỗi giá trị đã gặp.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], target = t[1];
    const a = t.slice(2, 2 + n);
    const earliestAfter = new Map();
    let bestI = -1, bestJ = -1;
    for (let i = n - 1; i >= 0; i--) {
      const need = target - a[i];
      if (earliestAfter.has(need)) {
        bestI = i;
        bestJ = earliestAfter.get(need);
      }
      earliestAfter.set(a[i], i);
    }
    return bestI === -1 ? '-1' : `${bestI} ${bestJ}`;
  },
  gen(rng) {
    const cases = ['2 0\n0 0\n', '4 -5\n-1 -2 -3 -4\n', '5 4\n2 2 2 2 2\n'];
    for (let c = 0; c < 7; c++) {
      const n = rng.int(4, 80);
      const a = rng.arr(n, -50, 50);
      const target = c % 3 === 0 ? 999 : a[rng.int(0, n - 2)] + a[rng.int(1, n - 1)];
      cases.push(`${n} ${target}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'contains-nearby-duplicate',
  title: 'Contains Duplicate Within Distance K',
  titleVi: 'Phần tử trùng trong khoảng cách K',
  difficulty: 'Easy',
  topic: 'Arrays & Hashing',
  tags: ['array', 'hash-set', 'sliding-window'],
  statementEn: 'Given an integer array of length n and an integer k, determine whether there exist two distinct indices i and j such that a[i] == a[j] and |i - j| <= k.',
  statementVi: 'Cho mảng n số nguyên và số nguyên k. Kiểm tra xem có tồn tại hai chỉ số phân biệt i và j sao cho a[i] == a[j] và |i - j| <= k hay không.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers a[0..n-1].',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên a[0..n-1].',
  outputFormatEn: 'Print YES if such a pair exists, otherwise NO.',
  outputFormatVi: 'In YES nếu tồn tại cặp thỏa mãn, ngược lại in NO.',
  constraints: '1 <= n <= 2 * 10^5\n0 <= k <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '4 3\n1 2 3 1\n' },
    { input: '6 2\n1 2 3 1 2 3\n' },
  ],
  hintsEn: ['Maintain a hash set of at most k previous elements.', 'Evict a[i - k - 1] before checking a[i].'],
  hintsVi: ['Duy trì một tập hợp (Hash Set) chứa tối đa k phần tử gần nhất.', 'Khi sang vị trí i, loại bỏ a[i - k - 1] khỏi tập trước khi kiểm tra a[i].'],
  targetComplexity: { time: 'O(n)', space: 'O(min(n, k))' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], k = t[1];
    const seen = new Map();
    for (let i = 0; i < n; i++) {
      const v = t[2 + i];
      if (seen.has(v) && i - seen.get(v) <= k) return 'YES';
      seen.set(v, i);
    }
    return 'NO';
  },
  gen(rng) {
    const cases = ['1 5\n42\n', '4 0\n1 1 1 1\n', '5 1\n5 4 3 3 1\n'];
    for (let c = 0; c < 7; c++) {
      const n = rng.int(5, 70), k = rng.int(1, 12);
      const a = rng.arr(n, 1, 50);
      cases.push(`${n} ${k}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'valid-anagram-check',
  title: 'Valid Anagram Check',
  titleVi: 'Kiểm tra hoán vị ký tự (Anagram)',
  difficulty: 'Easy',
  topic: 'Arrays & Hashing',
  tags: ['string', 'counting'],
  statementEn: 'Given two lowercase strings s and t, determine if t is an anagram of s (every character appears the exact same number of times in both strings).',
  statementVi: 'Cho hai xâu chữ thường s và t. Kiểm tra xem t có phải là hoán vị ký tự (anagram) của s hay không.',
  inputFormatEn: 'Line 1: string s.\nLine 2: string t.',
  inputFormatVi: 'Dòng 1: xâu s.\nDòng 2: xâu t.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= |s|, |t| <= 2 * 10^5\ns, t consist of lowercase English letters.',
  examples: [
    { input: 'anagram\nnagaram\n' },
    { input: 'rat\ncar\n' },
  ],
  hintsEn: ['If lengths differ, return NO immediately.', 'Count character frequencies in a 26-element integer array.'],
  hintsVi: ['Nếu độ dài hai xâu khác nhau, kết luận ngay NO.', 'Đếm tần suất 26 chữ cái bằng mảng tĩnh kích thước 26.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const [s = '', t = ''] = tok(inp);
    if (s.length !== t.length) return 'NO';
    const cnt = new Int32Array(26);
    for (let i = 0; i < s.length; i++) {
      cnt[s.charCodeAt(i) - 97]++;
      cnt[t.charCodeAt(i) - 97]--;
    }
    return cnt.every((x) => x === 0) ? 'YES' : 'NO';
  },
  gen(rng) {
    const cases = ['a\na\n', 'a\nb\n', 'listen\nsilent\n'];
    for (let c = 0; c < 7; c++) {
      const len = rng.int(4, 60);
      const s = rng.str(len);
      const t = c % 2 === 0 ? rng.shuffle([...s]).join('') : rng.str(len);
      cases.push(`${s}\n${t}\n`);
    }
    return cases;
  },
});

def({
  slug: 'boyer-moore-majority-element',
  title: 'Majority Element (> N/2)',
  titleVi: 'Phần tử đa số Boyer-Moore',
  difficulty: 'Easy',
  topic: 'Arrays & Hashing',
  tags: ['array', 'greedy'],
  statementEn: 'Given an array of n integers, find the element that appears strictly more than floor(n / 2) times. If no majority element exists, print NONE.',
  statementVi: 'Cho mảng gồm n số nguyên. Tìm phần tử xuất hiện nhiều hơn nghiêm ngặt floor(n / 2) lần. Nếu không có phần tử đa số, in NONE.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'The majority integer, or NONE.',
  outputFormatVi: 'Giá trị phần tử đa số, hoặc NONE.',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '7\n2 2 1 1 1 2 2\n' },
    { input: '4\n1 2 1 2\n' },
  ],
  hintsEn: ['Use Boyer-Moore Voting to find the single possible candidate in O(1) space.', 'Do a second pass to verify its count exceeds floor(n / 2).'],
  hintsVi: ['Dùng thuật toán bầu chọn Boyer-Moore để tìm ứng viên duy nhất với bộ nhớ O(1).', 'Duyệt lần hai để kiểm tra số lần xuất hiện thực sự lớn hơn floor(n / 2).'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], a = t.slice(1, 1 + n);
    let cand = 0, cnt = 0;
    for (const x of a) {
      if (cnt === 0) { cand = x; cnt = 1; }
      else if (x === cand) cnt++;
      else cnt--;
    }
    const freq = a.filter((x) => x === cand).length;
    return freq > Math.floor(n / 2) ? String(cand) : 'NONE';
  },
  gen(rng) {
    const cases = ['1\n-7\n', '2\n5 6\n', '5\n9 9 9 1 2\n'];
    for (let c = 0; c < 7; c++) {
      const n = rng.int(5, 65);
      const a = rng.arr(n, -20, 20);
      if (c % 2 === 0) {
        const m = rng.int(-50, 50);
        const idxs = rng.shuffle([...Array(n).keys()]).slice(0, Math.floor(n / 2) + 1);
        for (const idx of idxs) a[idx] = m;
      }
      cases.push(`${n}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'range-sum-immutable-prefix',
  title: 'Range Sum Queries (Prefix Sums)',
  titleVi: 'Truy vấn tổng đoạn tĩnh',
  difficulty: 'Easy',
  topic: 'Arrays & Hashing',
  tags: ['array', 'prefix-sum'],
  statementEn: 'Given an array a[0..n-1] and q range queries [l, r] (0-indexed, inclusive), output the sum a[l] + a[l+1] + ... + a[r] for each query.',
  statementVi: 'Cho mảng a[0..n-1] và q truy vấn đoạn [l, r] (chỉ số từ 0, tính cả hai đầu). Với mỗi truy vấn, in tổng các phần tử từ l đến r.',
  inputFormatEn: 'Line 1: n and q.\nLine 2: n integers.\nNext q lines: l and r.',
  inputFormatVi: 'Dòng 1: n và q.\nDòng 2: n số nguyên.\nq dòng tiếp theo: hai chỉ số l và r.',
  outputFormatEn: 'q lines, one sum per line.',
  outputFormatVi: 'q dòng, mỗi dòng là tổng của truy vấn tương ứng.',
  constraints: '1 <= n, q <= 2 * 10^5\n-10^9 <= a[i] <= 10^9\n0 <= l <= r < n',
  examples: [
    { input: '6 3\n-2 0 3 -5 2 -1\n0 2\n2 5\n0 5\n' },
    { input: '3 2\n10 20 30\n1 1\n0 2\n' },
  ],
  hintsEn: ['Build 64-bit prefix sums pref[i + 1] = pref[i] + a[i].', 'Answer [l, r] as pref[r + 1] - pref[l] in O(1).'],
  hintsVi: ['Xây mảng cộng dồn 64-bit pref[i + 1] = pref[i] + a[i].', 'Trả lời mỗi đoạn [l, r] bằng pref[r + 1] - pref[l] trong O(1).'],
  targetComplexity: { time: 'O(n + q)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp);
    const n = Number(t[0]), q = Number(t[1]);
    const pref = new BigInt64Array(n + 1);
    for (let i = 0; i < n; i++) pref[i + 1] = pref[i] + BigInt(t[2 + i]);
    const out = [];
    let p = 2 + n;
    for (let i = 0; i < q; i++) {
      const l = Number(t[p++]), r = Number(t[p++]);
      out.push(String(pref[r + 1] - pref[l]));
    }
    return out.join('\n');
  },
  gen(rng) {
    const cases = ['1 1\n1000000000\n0 0\n', '4 3\n1000000000 1000000000 1000000000 1000000000\n0 3\n1 2\n2 3\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 50), q = rng.int(3, 15);
      const a = rng.arr(n, -1000, 1000);
      const qs = [];
      for (let i = 0; i < q; i++) {
        const x = rng.int(0, n - 1), y = rng.int(0, n - 1);
        qs.push(`${Math.min(x, y)} ${Math.max(x, y)}`);
      }
      cases.push(`${n} ${q}\n${a.join(' ')}\n${qs.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'missing-and-repeated-number',
  title: 'Missing and Repeated Number',
  titleVi: 'Tìm số lặp và số thiếu trong 1..N',
  difficulty: 'Easy',
  topic: 'Arrays & Hashing',
  tags: ['array', 'math', 'bit-manipulation'],
  statementEn: 'An array of length n originally contained every integer from 1 to n, but one number was overwritten by another, causing one duplicate and one missing integer. Output the duplicate number followed by the missing number.',
  statementVi: 'Mảng độ dài n ban đầu chứa đủ các số từ 1 đến n, nhưng một phần tử bị ghi đè khiến một số xuất hiện hai lần và một số bị thiếu. In số bị lặp trước, sau đó đến số bị thiếu.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers in [1, n].',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên thuộc đoạn [1, n].',
  outputFormatEn: 'Two space-separated integers: duplicate missing.',
  outputFormatVi: 'Hai số nguyên cách nhau bởi dấu cách: số_lặp số_thiếu.',
  constraints: '2 <= n <= 2 * 10^5',
  examples: [
    { input: '4\n1 2 2 4\n' },
    { input: '5\n3 1 2 5 3\n' },
  ],
  hintsEn: ['Compare sum(a) and sum(a^2) against n(n+1)/2 and n(n+1)(2n+1)/6, or negate visited indices in-place.', 'Watch 64-bit integer overflow when computing sum of squares.'],
  hintsVi: ['Dùng độ lệch tổng và tổng bình phương so với 1..n (dùng số 64-bit), hoặc đánh dấu âm trực tiếp tại chỉ số |a[i]| - 1.', 'Chú ý tràn số 32-bit khi tính tổng bình phương.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0];
    const cnt = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) cnt[t[1 + i]]++;
    let dup = -1, miss = -1;
    for (let v = 1; v <= n; v++) {
      if (cnt[v] === 2) dup = v;
      if (cnt[v] === 0) miss = v;
    }
    return `${dup} ${miss}`;
  },
  gen(rng) {
    const cases = ['2\n1 1\n', '2\n2 2\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 80);
      const a = rng.shuffle([...Array(n)].map((_, i) => i + 1));
      const i1 = rng.int(0, n - 1);
      let i2 = rng.int(0, n - 1);
      if (i2 === i1) i2 = (i1 + 1) % n;
      a[i1] = a[i2];
      cases.push(`${n}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'product-except-self-mod',
  title: 'Product of Array Except Self (Mod 10^9+7)',
  titleVi: 'Tích mảng ngoại trừ chính nó',
  difficulty: 'Medium',
  topic: 'Arrays & Hashing',
  tags: ['array', 'prefix-sum'],
  statementEn: 'Given an array of n non-negative integers, return an array out[0..n-1] where out[i] is the product of all elements except a[i], modulo 1,000,000,007. Do not use division (elements may be 0 or non-invertible).',
  statementVi: 'Cho mảng gồm n số nguyên không âm. Tính mảng out[0..n-1] trong đó out[i] là tích mọi phần tử ngoại trừ a[i] theo modulo 1.000.000.007 mà không dùng phép chia (vì có thể có số 0).',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'n space-separated integers modulo 1,000,000,007.',
  outputFormatVi: 'n số nguyên theo modulo 1.000.000.007 cách nhau bởi dấu cách.',
  constraints: '2 <= n <= 2 * 10^5\n0 <= a[i] <= 10^9',
  examples: [
    { input: '4\n1 2 3 4\n' },
    { input: '5\n1 2 0 4 5\n' },
  ],
  hintsEn: ['out[i] equals prefixProduct[i] * suffixProduct[i] mod M.', 'Compute prefix products left-to-right into out[], then multiply by a running suffix product right-to-left.'],
  hintsVi: ['out[i] bằng tích tiền tố bên trái nhân tích hậu tố bên phải theo modulo M.', 'Quét xuôi lưu tích tiền tố vào mảng kết quả, sau đó quét ngược nhân dồn tích hậu tố.'],
  targetComplexity: { time: 'O(n)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp);
    const n = Number(t[0]);
    const a = t.slice(1, 1 + n).map((x) => BigInt(x) % MOD);
    const out = new Array(n).fill(1n);
    let pre = 1n;
    for (let i = 0; i < n; i++) {
      out[i] = pre;
      pre = (pre * a[i]) % MOD;
    }
    let suf = 1n;
    for (let i = n - 1; i >= 0; i--) {
      out[i] = (out[i] * suf) % MOD;
      suf = (suf * a[i]) % MOD;
    }
    return out.map(String).join(' ');
  },
  gen(rng) {
    const cases = ['2\n0 7\n', '3\n0 0 5\n', '3\n1000000000 1000000000 1000000000\n'];
    for (let c = 0; c < 7; c++) {
      const n = rng.int(3, 60);
      const a = rng.arr(n, 0, c < 3 ? 10 : 100000);
      cases.push(`${n}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'top-k-frequent-elements',
  title: 'Top K Frequent Elements',
  titleVi: 'K phần tử xuất hiện nhiều nhất',
  difficulty: 'Medium',
  topic: 'Arrays & Hashing',
  tags: ['array', 'hash-table', 'bucket-sort', 'heap'],
  statementEn: 'Given n integers and an integer k, output the k most frequent distinct elements ordered by decreasing frequency. Break ties by smaller integer value first.',
  statementVi: 'Cho n số nguyên và số nguyên k. In ra k giá trị phân biệt có tần suất xuất hiện lớn nhất theo thứ tự tần suất giảm dần; nếu bằng tần suất thì ưu tiên số nhỏ hơn trước.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'k space-separated integers.',
  outputFormatVi: 'k số nguyên cách nhau bởi dấu cách.',
  constraints: '1 <= k <= distinct(a) <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '6 2\n1 1 1 2 2 3\n' },
    { input: '6 2\n4 4 1 1 2 2\n' },
  ],
  hintsEn: ['Count frequencies with a hash map.', 'Use a size-k heap or frequency buckets (sorting each bucket ascending for tie-breaking).'],
  hintsVi: ['Đếm tần suất từng giá trị bằng bảng băm.', 'Dùng hàng đợi ưu tiên kích thước k hoặc chia thùng theo tần suất (sắp tăng dần khi hòa tần suất).'],
  targetComplexity: { time: 'O(n log k)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], k = t[1];
    const freq = new Map();
    for (let i = 0; i < n; i++) freq.set(t[2 + i], (freq.get(t[2 + i]) || 0) + 1);
    return [...freq.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, k)
      .map((e) => e[0])
      .join(' ');
  },
  gen(rng) {
    const cases = ['1 1\n99\n', '5 3\n3 1 2 1 3\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(6, 70);
      const a = rng.arr(n, -15, 15);
      const d = new Set(a).size;
      const k = rng.int(1, d);
      cases.push(`${n} ${k}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'group-anagrams-class-sizes',
  title: 'Group Anagrams Class Sizes',
  titleVi: 'Kích thước các lớp tương đương Anagram',
  difficulty: 'Medium',
  topic: 'Arrays & Hashing',
  tags: ['string', 'hash-table', 'sorting'],
  statementEn: 'Given n lowercase strings, partition them into maximal groups of mutual anagrams and output the sizes of all groups in non-decreasing order.',
  statementVi: 'Cho n xâu chữ thường. Chia chúng thành các nhóm Anagram cực đại và in kích thước của các nhóm theo thứ tự không giảm.',
  inputFormatEn: 'Line 1: n.\nNext n lines: one lowercase string per line.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp theo: mỗi dòng một xâu chữ thường.',
  outputFormatEn: 'Space-separated group sizes in non-decreasing order.',
  outputFormatVi: 'Các kích thước nhóm theo thứ tự không giảm, cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 5 * 10^4\n1 <= |s_i| <= 100',
  examples: [
    { input: '6\neat\ntea\ntan\nate\nnat\nbat\n' },
    { input: '1\na\n' },
  ],
  hintsEn: ['Build a canonical key for each word (either sorted characters or a 26-count tuple).', 'Collect map group sizes and sort them ascending.'],
  hintsVi: ['Tạo khóa chuẩn tắc cho mỗi từ (sắp xếp ký tự hoặc bộ đếm 26 chữ cái).', 'Gom vào bảng băm rồi lấy kích thước các nhóm sắp xếp tăng dần.'],
  targetComplexity: { time: 'O(n * L)', space: 'O(n * L)' },
  solve(inp) {
    const w = tok(inp);
    const n = Number(w[0]);
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const key = [...w[1 + i]].sort().join('');
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    return [...groups.values()].sort((a, b) => a - b).join(' ');
  },
  gen(rng) {
    const cases = ['3\nabc\nbca\ncab\n', '3\na\nb\nc\n'];
    for (let c = 0; c < 8; c++) {
      const bases = Array.from({ length: rng.int(2, 8) }, () => rng.str(rng.int(2, 8), 'abcdefg'));
      const words = [];
      const n = rng.int(5, 35);
      for (let i = 0; i < n; i++) words.push(rng.shuffle([...rng.pick(bases)]).join(''));
      cases.push(`${n}\n${words.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'longest-consecutive-sequence',
  title: 'Longest Consecutive Sequence',
  titleVi: 'Dãy số nguyên liên tiếp dài nhất',
  difficulty: 'Medium',
  topic: 'Arrays & Hashing',
  tags: ['array', 'hash-set'],
  statementEn: 'Given an unsorted array of n integers, find the length of the longest sequence of consecutive integers (x, x+1, ..., x+L-1) whose values appear in the array.',
  statementVi: 'Cho mảng chưa sắp xếp gồm n số nguyên. Tìm độ dài dãy số nguyên liên tiếp dài nhất (x, x+1, ..., x+L-1) mà các giá trị đều xuất hiện trong mảng.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Single integer: maximum consecutive length.',
  outputFormatVi: 'Một số nguyên duy nhất là độ dài lớn nhất.',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '6\n100 4 200 1 3 2\n' },
    { input: '10\n0 3 7 2 5 8 4 6 0 1\n' },
  ],
  hintsEn: ['Insert all elements into a hash set.', 'Only start counting upward from x when (x - 1) is NOT in the set — each element is visited at most twice.'],
  hintsVi: ['Đưa toàn bộ phần tử vào Hash Set.', 'Chỉ bắt đầu đếm chuỗi tăng từ x khi (x - 1) không nằm trong tập — tổng số bước duyệt là O(n).'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const s = new Set(t.slice(1, 1 + t[0]));
    let best = 0;
    for (const x of s) {
      if (!s.has(x - 1)) {
        let len = 1;
        while (s.has(x + len)) len++;
        if (len > best) best = len;
      }
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['1\n42\n', '4\n5 5 5 5\n', '5\n-2 -1 0 1 2\n'];
    for (let c = 0; c < 7; c++) {
      const n = rng.int(6, 80);
      cases.push(`${n}\n${rng.arr(n, -25, 25).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'subarray-sum-equals-k',
  title: 'Subarray Sum Equals K',
  titleVi: 'Đếm đoạn con có tổng bằng K',
  difficulty: 'Medium',
  topic: 'Arrays & Hashing',
  tags: ['array', 'prefix-sum', 'hash-table'],
  statementEn: 'Given an array of n integers (which may be negative, zero, or positive) and an integer k, count the number of contiguous non-empty subarrays whose sum equals k.',
  statementVi: 'Cho mảng n số nguyên (có thể âm, 0 hoặc dương) và số nguyên k. Đếm số đoạn con liên tiếp khác rỗng có tổng đúng bằng k.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Number of contiguous subarrays with sum k.',
  outputFormatVi: 'Số lượng đoạn con liên tiếp có tổng bằng k.',
  constraints: '1 <= n <= 2 * 10^5\n-10^4 <= a[i] <= 10^4\n-10^9 <= k <= 10^9',
  examples: [
    { input: '3 2\n1 1 1\n' },
    { input: '3 3\n1 2 3\n' },
  ],
  hintsEn: ['Sliding window fails with negative numbers; use prefix sums instead.', 'Maintain a frequency map of seen prefix sums (initialized with count[0] = 1) and add count[pref - k].'],
  hintsVi: ['Cửa sổ trượt không dùng được khi có số âm; hãy dùng tổng tiền tố.', 'Lưu tần suất các tổng tiền tố đã gặp (khởi tạo count[0] = 1) và cộng count[pref - k].'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], k = t[1];
    const cnt = new Map([[0, 1]]);
    let pref = 0, ans = 0;
    for (let i = 0; i < n; i++) {
      pref += t[2 + i];
      ans += cnt.get(pref - k) || 0;
      cnt.set(pref, (cnt.get(pref) || 0) + 1);
    }
    return String(ans);
  },
  gen(rng) {
    const cases = ['5 0\n0 0 0 0 0\n', '4 -1\n1 -1 1 -1\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 70), k = rng.int(-15, 15);
      cases.push(`${n} ${k}\n${rng.arr(n, -10, 10).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'subarray-sums-divisible-by-k',
  title: 'Subarray Sums Divisible by K',
  titleVi: 'Đếm đoạn con có tổng chia hết cho K',
  difficulty: 'Medium',
  topic: 'Arrays & Hashing',
  tags: ['array', 'prefix-sum', 'number-theory'],
  statementEn: 'Given an integer array of length n and a positive integer k, count the number of non-empty contiguous subarrays whose sum is divisible by k.',
  statementVi: 'Cho mảng n số nguyên và số nguyên dương k. Đếm số đoạn con liên tiếp khác rỗng có tổng chia hết cho k.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Count of subarrays with sum divisible by k.',
  outputFormatVi: 'Số đoạn con có tổng chia hết cho k.',
  constraints: '1 <= n <= 2 * 10^5\n2 <= k <= 10^5\n-10^4 <= a[i] <= 10^4',
  examples: [
    { input: '6 5\n4 5 0 -2 -3 1\n' },
    { input: '1 9\n5\n' },
  ],
  hintsEn: ['Two prefix sums have difference divisible by k iff they have the same remainder in [0, k - 1].', 'In C++/Java, normalize negative remainders via ((pref % k) + k) % k.'],
  hintsVi: ['Hai tổng tiền tố có hiệu chia hết cho k khi và chỉ khi chúng có cùng số dư chuẩn hóa trong [0, k - 1].', 'Trong C++/Java, chuẩn hóa số dư âm bằng ((pref % k) + k) % k.'],
  targetComplexity: { time: 'O(n + k)', space: 'O(k)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], k = t[1];
    const rem = new Int32Array(k);
    rem[0] = 1;
    let pref = 0, ans = 0;
    for (let i = 0; i < n; i++) {
      pref = (((pref + t[2 + i]) % k) + k) % k;
      ans += rem[pref];
      rem[pref]++;
    }
    return String(ans);
  },
  gen(rng) {
    const cases = ['4 3\n-3 -6 -9 1\n', '5 2\n2 4 6 8 10\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 70), k = rng.int(2, 20);
      cases.push(`${n} ${k}\n${rng.arr(n, -25, 25).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'longest-balanced-binary-subarray',
  title: 'Longest Balanced Binary Subarray',
  titleVi: 'Đoạn con nhị phân cân bằng dài nhất',
  difficulty: 'Medium',
  topic: 'Arrays & Hashing',
  tags: ['array', 'prefix-sum', 'hash-table'],
  statementEn: 'Given a binary array a[0..n-1] containing only 0s and 1s, find the maximum length of a contiguous subarray with an equal number of 0s and 1s.',
  statementVi: 'Cho mảng nhị phân a[0..n-1] chỉ gồm 0 và 1. Tìm độ dài lớn nhất của một đoạn con liên tiếp có số lượng số 0 bằng số lượng số 1.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers (0 or 1).',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên (0 hoặc 1).',
  outputFormatEn: 'Maximum balanced subarray length (0 if none).',
  outputFormatVi: 'Độ dài đoạn cân bằng lớn nhất (in 0 nếu không có).',
  constraints: '1 <= n <= 2 * 10^5\na[i] in {0, 1}',
  examples: [
    { input: '2\n0 1\n' },
    { input: '3\n0 1 0\n' },
  ],
  hintsEn: ['Treat 0 as -1 and 1 as +1; a balanced subarray has sum 0.', 'Record the earliest index where each prefix balance occurs.'],
  hintsVi: ['Quy đổi 0 thành -1 và 1 thành +1; đoạn cân bằng tương ứng với đoạn có tổng bằng 0.', 'Lưu vị trí xuất hiện đầu tiên của mỗi giá trị tổng tiền tố.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0];
    const first = new Map([[0, -1]]);
    let bal = 0, best = 0;
    for (let i = 0; i < n; i++) {
      bal += t[1 + i] === 1 ? 1 : -1;
      if (first.has(bal)) best = Math.max(best, i - first.get(bal));
      else first.set(bal, i);
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['4\n1 1 1 1\n', '6\n0 0 1 0 0 0\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 80);
      cases.push(`${n}\n${rng.arr(n, 0, 1).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'rotate-matrix-90-clockwise',
  title: 'Rotate Square Matrix 90 Degrees Clockwise',
  titleVi: 'Xoay ma trận vuông 90 độ theo chiều kim đồng hồ',
  difficulty: 'Medium',
  topic: 'Arrays & Hashing',
  tags: ['matrix', 'in-place'],
  statementEn: 'Given an n x n integer matrix, rotate it 90 degrees clockwise and output the resulting n x n matrix.',
  statementVi: 'Cho ma trận nguyên vuông kích thước n x n. Xoay ma trận 90 độ theo chiều kim đồng hồ và in ra ma trận kết quả.',
  inputFormatEn: 'Line 1: n.\nNext n lines: n space-separated integers per row.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp theo: mỗi dòng n số nguyên.',
  outputFormatEn: 'n lines, each containing n space-separated integers.',
  outputFormatVi: 'n dòng, mỗi dòng gồm n số nguyên cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 500\n-10^6 <= m[r][c] <= 10^6',
  examples: [
    { input: '3\n1 2 3\n4 5 6\n7 8 9\n' },
    { input: '2\n5 1\n2 4\n' },
  ],
  hintsEn: ['Transpose the matrix across the main diagonal (swap m[r][c] and m[c][r]), then reverse every row.', 'Both steps run in-place with O(1) extra memory.'],
  hintsVi: ['Chuyển vị ma trận qua đường chéo chính (đổi chỗ m[r][c] và m[c][r]), sau đó đảo ngược từng hàng.', 'Cả hai bước đều thực hiện tại chỗ với bộ nhớ phụ O(1).'],
  targetComplexity: { time: 'O(n^2)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0];
    const m = Array.from({ length: n }, (_, r) => t.slice(1 + r * n, 1 + (r + 1) * n));
    const out = Array.from({ length: n }, (_, r) =>
      Array.from({ length: n }, (_, c) => m[n - 1 - c][r]).join(' '),
    );
    return out.join('\n');
  },
  gen(rng) {
    const cases = ['1\n7\n', '4\n1 2 3 4\n5 6 7 8\n9 10 11 12\n13 14 15 16\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(2, 12);
      const rows = Array.from({ length: n }, () => rng.arr(n, -50, 50).join(' '));
      cases.push(`${n}\n${rows.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'first-missing-positive-integer',
  title: 'First Missing Positive Integer',
  titleVi: 'Số nguyên dương nhỏ nhất còn thiếu',
  difficulty: 'Hard',
  topic: 'Arrays & Hashing',
  tags: ['array', 'cyclic-sort'],
  statementEn: 'Given an unsorted integer array of length n, find the smallest positive integer (>= 1) that does not appear in the array in O(n) time and O(1) auxiliary space.',
  statementVi: 'Cho mảng số nguyên chưa sắp xếp độ dài n. Tìm số nguyên dương nhỏ nhất (>= 1) không xuất hiện trong mảng với thời gian O(n) và bộ nhớ phụ O(1).',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Smallest missing positive integer.',
  outputFormatVi: 'Số nguyên dương nhỏ nhất còn thiếu.',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '3\n1 2 0\n' },
    { input: '4\n3 4 -1 1\n' },
    { input: '5\n7 8 9 11 12\n' },
  ],
  hintsEn: ['The answer MUST lie in [1, n + 1].', 'Use cyclic placement: while 1 <= a[i] <= n and a[a[i] - 1] != a[i], swap a[i] to index a[i] - 1.'],
  hintsVi: ['Đáp án chắc chắn nằm trong đoạn [1, n + 1].', 'Đặt vòng (cyclic sort): chừng nào 1 <= a[i] <= n và a[a[i] - 1] != a[i], đổi chỗ a[i] về đúng ô a[i] - 1.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const s = new Set(t.slice(1, 1 + t[0]));
    let x = 1;
    while (s.has(x)) x++;
    return String(x);
  },
  gen(rng) {
    const cases = ['1\n1\n', '1\n2\n', '4\n1 2 3 4\n'];
    for (let c = 0; c < 7; c++) {
      const n = rng.int(4, 70);
      const a = rng.arr(n, -5, n + 2);
      cases.push(`${n}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

// ============================================================================
// TOPIC 2: Two Pointers (12 problems)
// ============================================================================

def({
  slug: 'valid-alphanumeric-palindrome',
  title: 'Valid Alphanumeric Palindrome',
  titleVi: 'Xâu đối xứng chữ và số',
  difficulty: 'Easy',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'string'],
  statementEn: 'Given a line of text s, check whether it reads the same forward and backward after converting uppercase letters to lowercase and removing all non-alphanumeric characters.',
  statementVi: 'Cho một dòng văn bản s. Kiểm tra xem sau khi đổi chữ hoa thành chữ thường và bỏ mọi ký tự không phải chữ cái hay chữ số, xâu có đối xứng hay không.',
  inputFormatEn: 'A single line string s.',
  inputFormatVi: 'Một dòng duy nhất chứa xâu s.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= |s| <= 2 * 10^5',
  examples: [
    { input: 'A man, a plan, a canal: Panama\n' },
    { input: 'race a car\n' },
  ],
  hintsEn: ['Advance left and right pointers inward, skipping non-alphanumeric ASCII characters.', 'Compare lowercase equivalents at both pointers.'],
  hintsVi: ['Dùng hai con trỏ trái/phải tiến vào giữa, bỏ qua ký tự không phải chữ và số.', 'So sánh ký tự sau khi chuyển về chữ thường.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const clean = inp.toLowerCase().replace(/[^a-z0-9]/g, '');
    let l = 0, r = clean.length - 1;
    while (l < r) {
      if (clean[l++] !== clean[r--]) return 'NO';
    }
    return 'YES';
  },
  gen(rng) {
    const cases = ['.,!?\n', '0P\n', 'Ab1_1bA\n'];
    for (let c = 0; c < 7; c++) {
      const half = rng.str(rng.int(3, 25), 'abcXYZ012 ,:.-');
      const s = c % 2 === 0 ? half + [...half].reverse().join('') : half + 'q9' + half;
      cases.push(`${s}\n`);
    }
    return cases;
  },
});

def({
  slug: 'two-sum-sorted-array',
  title: 'Two Sum II (Sorted Array)',
  titleVi: 'Tổng hai số trên mảng tăng dần',
  difficulty: 'Easy',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'array'],
  statementEn: 'Given a non-decreasing array a[1..n] (1-indexed) and target, find 1-based indices i < j (minimizing i, then minimizing j) such that a[i] + a[j] == target, or print -1.',
  statementVi: 'Cho mảng không giảm a[1..n] (đánh số từ 1) và target. Tìm cặp chỉ số 1-based i < j (ưu tiên i nhỏ nhất, sau đó j nhỏ nhất) sao cho a[i] + a[j] == target, hoặc in -1.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n non-decreasing integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên không giảm.',
  outputFormatEn: '1-based indices i j, or -1.',
  outputFormatVi: 'Hai chỉ số 1-based i j, hoặc -1.',
  constraints: '2 <= n <= 2 * 10^5\n-10^9 <= a[i], target <= 10^9',
  examples: [
    { input: '4 9\n2 7 11 15\n' },
    { input: '4 4\n1 2 2 3\n' },
  ],
  hintsEn: ['Start l = 0, r = n - 1: if a[l] + a[r] < target increment l; if > target decrement r.', 'When equal, shrink r while duplicate values match to get the smallest j for the smallest l.'],
  hintsVi: ['Đặt l = 0, r = n - 1: tổng nhỏ hơn target thì tăng l, lớn hơn thì giảm r.', 'Khi bằng target, l đã là nhỏ nhất; chỉ cần lấy vị trí đầu tiên của giá trị a[r] lớn hơn l.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], target = t[1], a = t.slice(2, 2 + n);
    let l = 0, r = n - 1;
    while (l < r) {
      const s = a[l] + a[r];
      if (s === target) {
        while (r - 1 > l && a[r - 1] === a[r]) r--;
        return `${l + 1} ${r + 1}`;
      }
      if (s < target) l++;
      else r--;
    }
    return '-1';
  },
  gen(rng) {
    const cases = ['2 -1\n-1 0\n', '5 6\n1 3 3 3 5\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70);
      const a = rng.arr(n, -40, 40).sort((x, y) => x - y);
      const target = c % 3 === 0 ? 500 : a[rng.int(0, n - 2)] + a[rng.int(1, n - 1)];
      cases.push(`${n} ${target}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'squares-of-sorted-array',
  title: 'Squares of a Sorted Array',
  titleVi: 'Bình phương mảng không giảm',
  difficulty: 'Easy',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'array'],
  statementEn: 'Given an integer array sorted in non-decreasing order, return the squares of each number sorted in non-decreasing order in O(n) time.',
  statementVi: 'Cho mảng số nguyên sắp xếp không giảm. Hãy in mảng bình phương của từng phần tử cũng theo thứ tự không giảm trong thời gian O(n).',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-decreasing integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không giảm.',
  outputFormatEn: 'n space-separated non-decreasing squares.',
  outputFormatVi: 'n giá trị bình phương không giảm cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 2 * 10^5\n-10^4 <= a[i] <= 10^4',
  examples: [
    { input: '5\n-4 -1 0 3 10\n' },
    { input: '5\n-7 -3 2 3 11\n' },
  ],
  hintsEn: ['The largest square is always at either the leftmost negative end or the rightmost positive end.', 'Fill the output array from index n - 1 down to 0 using two pointers.'],
  hintsVi: ['Bình phương lớn nhất luôn nằm ở đầu mút trái hoặc đầu mút phải.', 'Điền mảng kết quả từ cuối về đầu bằng hai con trỏ l và r.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], a = t.slice(1, 1 + n);
    const out = new Array(n);
    let l = 0, r = n - 1, pos = n - 1;
    while (l <= r) {
      if (Math.abs(a[l]) >= Math.abs(a[r])) { out[pos--] = a[l] * a[l]; l++; }
      else { out[pos--] = a[r] * a[r]; r--; }
    }
    return out.join(' ');
  },
  gen(rng) {
    const cases = ['1\n-9\n', '4\n-5 -4 -2 -1\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70);
      const a = rng.arr(n, -100, 100).sort((x, y) => x - y);
      cases.push(`${n}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'move-zeroes-preserving-order',
  title: 'Move Zeroes Preserving Order',
  titleVi: 'Đẩy số 0 về cuối mảng giữ nguyên thứ tự',
  difficulty: 'Easy',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'in-place'],
  statementEn: 'Move all 0s in the array to the end while maintaining the relative order of all non-zero elements.',
  statementVi: 'Di chuyển toàn bộ các số 0 về cuối mảng nhưng vẫn giữ nguyên thứ tự tương đối của các phần tử khác 0.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'n space-separated integers after compaction.',
  outputFormatVi: 'n số nguyên sau khi dồn, cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '5\n0 1 0 3 12\n' },
    { input: '1\n0\n' },
  ],
  hintsEn: ['Keep a write pointer w for the next non-zero slot.', 'Swap a[w++] with a[i] whenever a[i] != 0.'],
  hintsVi: ['Giữ con trỏ ghi w cho vị trí tiếp theo của phần tử khác 0.', 'Mỗi khi gặp a[i] != 0, đổi chỗ a[w] với a[i] và tăng w.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], a = t.slice(1, 1 + n);
    const nz = a.filter((x) => x !== 0);
    while (nz.length < n) nz.push(0);
    return nz.join(' ');
  },
  gen(rng) {
    const cases = ['4\n0 0 0 0\n', '4\n1 2 3 4\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70);
      const a = rng.arr(n, -3, 3);
      cases.push(`${n}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'is-subsequence-check',
  title: 'Is Subsequence Check',
  titleVi: 'Kiểm tra xâu con không liên tiếp',
  difficulty: 'Easy',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'string'],
  statementEn: 'Given two lowercase strings s and t, determine whether s can be formed from t by deleting zero or more characters without changing the order of remaining characters.',
  statementVi: 'Cho hai xâu chữ thường s và t. Kiểm tra xem s có thể thu được từ t bằng cách xóa đi một số (hoặc không xóa) ký tự mà giữ nguyên thứ tự hay không.',
  inputFormatEn: 'Line 1: s.\nLine 2: t.',
  inputFormatVi: 'Dòng 1: xâu s.\nDòng 2: xâu t.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= |s|, |t| <= 2 * 10^5',
  examples: [
    { input: 'abc\nahbgdc\n' },
    { input: 'axc\nahbgdc\n' },
  ],
  hintsEn: ['Greedily match s[i] with the earliest available t[j].', 'If i reaches |s| by the end of t, return YES.'],
  hintsVi: ['Khớp tham lam từng ký tự s[i] với vị trí sớm nhất trên t[j].', 'Nếu i đi hết độ dài s khi kết thúc duyệt t thì in YES.'],
  targetComplexity: { time: 'O(|s| + |t|)', space: 'O(1)' },
  solve(inp) {
    const [s = '', t = ''] = tok(inp);
    let i = 0;
    for (let j = 0; j < t.length && i < s.length; j++) {
      if (s[i] === t[j]) i++;
    }
    return i === s.length ? 'YES' : 'NO';
  },
  gen(rng) {
    const cases = ['a\na\n', 'z\nabcdef\n'];
    for (let c = 0; c < 8; c++) {
      const t = rng.str(rng.int(10, 60), 'abcdefgh');
      const s = c % 2 === 0
        ? [...t].filter(() => rng.next() < 0.35).join('') || t[0]
        : rng.str(rng.int(4, 15), 'abcdefgh');
      cases.push(`${s}\n${t}\n`);
    }
    return cases;
  },
});

def({
  slug: 'three-sum-unique-triplets',
  title: '3Sum Unique Zero-Sum Triplets',
  titleVi: 'Bộ ba phân biệt có tổng bằng 0 (3Sum)',
  difficulty: 'Medium',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'sorting'],
  statementEn: 'Given n integers, find all unique value triplets (a <= b <= c) from distinct array positions such that a + b + c == 0. Output the count k on the first line, followed by k lines of triplets sorted lexicographically.',
  statementVi: 'Cho n số nguyên. Tìm mọi bộ ba giá trị phân biệt (a <= b <= c) lấy từ ba vị trí khác nhau sao cho a + b + c == 0. Dòng đầu in số lượng bộ ba k, k dòng tiếp theo in từng bộ ba theo thứ tự từ điển tăng dần.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Line 1: k.\nNext k lines: a b c.',
  outputFormatVi: 'Dòng 1: k.\nk dòng sau: a b c.',
  constraints: '3 <= n <= 3000\n-10^5 <= a[i] <= 10^5',
  examples: [
    { input: '6\n-1 0 1 2 -1 -4\n' },
    { input: '3\n0 1 1\n' },
  ],
  hintsEn: ['Sort the array first and fix a[i] (skipping duplicate a[i] == a[i - 1]).', 'Run two pointers l = i + 1, r = n - 1 for target -a[i], skipping duplicates on both l and r.'],
  hintsVi: ['Sắp xếp mảng tăng dần và cố định a[i] (bỏ qua nếu trùng a[i - 1]).', 'Dùng hai con trỏ l = i + 1, r = n - 1 tìm tổng -a[i], đồng thời bỏ qua các phần tử trùng lặp.'],
  targetComplexity: { time: 'O(n^2)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], a = t.slice(1, 1 + n).sort((x, y) => x - y);
    const res = [];
    for (let i = 0; i < n - 2; i++) {
      if (i > 0 && a[i] === a[i - 1]) continue;
      if (a[i] > 0) break;
      let l = i + 1, r = n - 1;
      while (l < r) {
        const s = a[i] + a[l] + a[r];
        if (s === 0) {
          res.push(`${a[i]} ${a[l]} ${a[r]}`);
          l++; r--;
          while (l < r && a[l] === a[l - 1]) l++;
          while (l < r && a[r] === a[r + 1]) r--;
        } else if (s < 0) l++;
        else r--;
      }
    }
    return [String(res.length), ...res].join('\n');
  },
  gen(rng) {
    const cases = ['3\n0 0 0\n', '5\n0 0 0 0 0\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 55);
      cases.push(`${n}\n${rng.arr(n, -15, 15).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'container-with-most-water',
  title: 'Container With Most Water',
  titleVi: 'Bình chứa nhiều nước nhất',
  difficulty: 'Medium',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'greedy'],
  statementEn: 'Given n vertical lines of heights h[0..n-1] at x = 0..n-1, choose two lines i < j to maximize the water area (j - i) * min(h[i], h[j]).',
  statementVi: 'Cho n vách thẳng đứng có chiều cao h[0..n-1] đặt tại tọa độ 0..n-1. Chọn hai vách i < j để diện tích chứa nước (j - i) * min(h[i], h[j]) lớn nhất.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers h[0..n-1].',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm h[0..n-1].',
  outputFormatEn: 'Maximum water area (64-bit integer).',
  outputFormatVi: 'Diện tích chứa nước lớn nhất (số nguyên 64-bit).',
  constraints: '2 <= n <= 2 * 10^5\n0 <= h[i] <= 10^6',
  examples: [
    { input: '9\n1 8 6 2 5 4 8 3 7\n' },
    { input: '2\n1 1\n' },
  ],
  hintsEn: ['Start with widest container l = 0, r = n - 1.', 'Always move the pointer with the smaller height inward — keeping the shorter side can never beat the current width.'],
  hintsVi: ['Bắt đầu từ hai biên xa nhất l = 0, r = n - 1.', 'Luôn dịch con trỏ có chiều cao thấp hơn vào trong vì giữ vách thấp hơn không thể tăng diện tích khi chiều rộng giảm.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], h = t.slice(1, 1 + n);
    let l = 0, r = n - 1, best = 0n;
    while (l < r) {
      const area = BigInt(r - l) * BigInt(Math.min(h[l], h[r]));
      if (area > best) best = area;
      if (h[l] <= h[r]) l++;
      else r--;
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['2\n0 100\n', '4\n1000000 1 1 1000000\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 80);
      cases.push(`${n}\n${rng.arr(n, 0, 1000).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'dutch-national-flag-sort',
  title: 'Sort Colors (Dutch National Flag)',
  titleVi: 'Phân hoạch ba màu 0-1-2',
  difficulty: 'Medium',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'sorting'],
  statementEn: 'Sort an array containing only 0s, 1s, and 2s in a single pass with O(1) auxiliary memory.',
  statementVi: 'Sắp xếp mảng chỉ gồm các giá trị 0, 1 và 2 trong một lượt duyệt với bộ nhớ phụ O(1).',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers in {0, 1, 2}.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên thuộc {0, 1, 2}.',
  outputFormatEn: 'n space-separated sorted integers.',
  outputFormatVi: 'n số nguyên sau khi sắp xếp, cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 2 * 10^5',
  examples: [
    { input: '6\n2 0 2 1 1 0\n' },
    { input: '3\n2 0 1\n' },
  ],
  hintsEn: ['Maintain three regions with pointers low, mid, high.', 'If a[mid] == 0 swap(low++, mid++); if 1 mid++; if 2 swap(mid, high--).'],
  hintsVi: ['Duy trì ba vùng bằng ba con trỏ low, mid, high.', 'Nếu a[mid] == 0 đổi(low++, mid++); bằng 1 thì mid++; bằng 2 thì đổi(mid, high--) mà chưa tăng mid.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    return t.slice(1, 1 + t[0]).sort((a, b) => a - b).join(' ');
  },
  gen(rng) {
    const cases = ['1\n2\n', '5\n2 2 0 0 1\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 80);
      cases.push(`${n}\n${rng.arr(n, 0, 2).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'boats-to-save-people',
  title: 'Boats to Save People',
  titleVi: 'Số thuyền tối thiểu chở người qua sông',
  difficulty: 'Medium',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'greedy', 'sorting'],
  statementEn: 'Given weights w[0..n-1] and boat capacity limit, each boat carries at most TWO people whose combined weight is at most limit. Find the minimum number of boats needed.',
  statementVi: 'Cho trọng lượng n người w[0..n-1] và tải trọng tối đa limit. Mỗi thuyền chở tối đa HAI người có tổng trọng lượng không vượt quá limit. Tìm số thuyền ít nhất cần dùng.',
  inputFormatEn: 'Line 1: n and limit.\nLine 2: n positive integers w[0..n-1] <= limit.',
  inputFormatVi: 'Dòng 1: n và limit.\nDòng 2: n số nguyên dương w[0..n-1] <= limit.',
  outputFormatEn: 'Minimum number of boats.',
  outputFormatVi: 'Số thuyền tối thiểu.',
  constraints: '1 <= n <= 2 * 10^5\n1 <= w[i] <= limit <= 10^9',
  examples: [
    { input: '2 3\n1 2\n' },
    { input: '4 3\n3 2 2 1\n' },
  ],
  hintsEn: ['Sort weights ascending.', 'Pair the heaviest remaining person w[r] with the lightest w[l] whenever w[l] + w[r] <= limit.'],
  hintsVi: ['Sắp xếp trọng lượng tăng dần.', 'Ghép người nặng nhất còn lại w[r] với người nhẹ nhất w[l] nếu w[l] + w[r] <= limit.'],
  targetComplexity: { time: 'O(n log n)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], limit = t[1];
    const w = t.slice(2, 2 + n).sort((a, b) => a - b);
    let l = 0, r = n - 1, boats = 0;
    while (l <= r) {
      if (w[l] + w[r] <= limit) l++;
      r--;
      boats++;
    }
    return String(boats);
  },
  gen(rng) {
    const cases = ['1 10\n10\n', '4 5\n3 5 3 4\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 70), limit = rng.int(10, 100);
      cases.push(`${n} ${limit}\n${rng.arr(n, 1, limit).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'four-sum-quadruplets-count',
  title: '4Sum Unique Quadruplets Count',
  titleVi: 'Đếm bộ bốn phân biệt có tổng bằng Target',
  difficulty: 'Medium',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'sorting'],
  statementEn: 'Given n integers and target, count the number of unique value quadruplets (a <= b <= c <= d) formed from four distinct array indices such that a + b + c + d == target.',
  statementVi: 'Cho n số nguyên và target. Đếm số bộ bốn giá trị phân biệt (a <= b <= c <= d) lấy từ bốn chỉ số khác nhau sao cho a + b + c + d == target.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Number of unique quadruplets.',
  outputFormatVi: 'Số lượng bộ bốn phân biệt.',
  constraints: '1 <= n <= 300\n-10^9 <= a[i], target <= 10^9',
  examples: [
    { input: '6 0\n1 0 -1 0 -2 2\n' },
    { input: '5 8\n2 2 2 2 2\n' },
  ],
  hintsEn: ['Sort the array, fix i and j skipping duplicates, and use two pointers for the remaining two elements.', 'Use 64-bit sums so a[i]+a[j]+a[l]+a[r] never overflows 32-bit int.'],
  hintsVi: ['Sắp xếp mảng, cố định i và j (bỏ qua giá trị trùng) rồi dùng hai con trỏ cho hai phần tử cuối.', 'Tính tổng bằng kiểu 64-bit để tránh tràn số.'],
  targetComplexity: { time: 'O(n^3)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp);
    const n = Number(t[0]), target = BigInt(t[1]);
    const a = t.slice(2, 2 + n).map(BigInt).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    let cnt = 0;
    for (let i = 0; i < n - 3; i++) {
      if (i > 0 && a[i] === a[i - 1]) continue;
      for (let j = i + 1; j < n - 2; j++) {
        if (j > i + 1 && a[j] === a[j - 1]) continue;
        let l = j + 1, r = n - 1;
        while (l < r) {
          const s = a[i] + a[j] + a[l] + a[r];
          if (s === target) {
            cnt++;
            l++; r--;
            while (l < r && a[l] === a[l - 1]) l++;
            while (l < r && a[r] === a[r + 1]) r--;
          } else if (s < target) l++;
          else r--;
        }
      }
    }
    return String(cnt);
  },
  gen(rng) {
    const cases = ['3 0\n0 0 0\n', '4 4000000000\n1000000000 1000000000 1000000000 1000000000\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 35), target = rng.int(-15, 15);
      cases.push(`${n} ${target}\n${rng.arr(n, -10, 10).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'trapping-rain-water',
  title: 'Trapping Rain Water',
  titleVi: 'Lượng nước mưa đọng trên địa hình',
  difficulty: 'Hard',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'monotonic-stack'],
  statementEn: 'Given n non-negative integers representing an elevation map where the width of each bar is 1, compute the total volume of water trapped after raining.',
  statementVi: 'Cho n số nguyên không âm biểu diễn độ cao các cột địa hình có bề rộng bằng 1. Tính tổng lượng nước đọng lại sau cơn mưa.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers h[0..n-1].',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm h[0..n-1].',
  outputFormatEn: 'Total trapped water (64-bit integer).',
  outputFormatVi: 'Tổng lượng nước đọng (số nguyên 64-bit).',
  constraints: '1 <= n <= 2 * 10^5\n0 <= h[i] <= 10^6',
  examples: [
    { input: '12\n0 1 0 2 1 0 1 3 2 1 2 1\n' },
    { input: '6\n4 2 0 3 2 5\n' },
  ],
  hintsEn: ['Track leftMax and rightMax with two pointers l and r.', 'Advance whichever side has the smaller max; water at that position depends only on that smaller max.'],
  hintsVi: ['Theo dõi leftMax và rightMax cùng hai con trỏ l, r.', 'Luôn tiến bên có đỉnh biên thấp hơn vì mực nước tại đó bị chặn bởi chính đỉnh thấp hơn này.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], h = t.slice(1, 1 + n);
    let l = 0, r = n - 1, lMax = 0, rMax = 0, ans = 0n;
    while (l <= r) {
      if (lMax <= rMax) {
        lMax = Math.max(lMax, h[l]);
        ans += BigInt(lMax - h[l]);
        l++;
      } else {
        rMax = Math.max(rMax, h[r]);
        ans += BigInt(rMax - h[r]);
        r--;
      }
    }
    return String(ans);
  },
  gen(rng) {
    const cases = ['3\n5 1 5\n', '4\n1 2 3 4\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 80);
      cases.push(`${n}\n${rng.arr(n, 0, 1000).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'subarrays-with-k-distinct',
  title: 'Subarrays With Exactly K Distinct Integers',
  titleVi: 'Đếm đoạn con có đúng K giá trị phân biệt',
  difficulty: 'Hard',
  topic: 'Two Pointers',
  tags: ['two-pointers', 'sliding-window', 'hash-table'],
  statementEn: 'Given an array a[0..n-1] of positive integers and an integer k, count the number of contiguous subarrays that contain EXACTLY k distinct integers.',
  statementVi: 'Cho mảng số nguyên dương a[0..n-1] và số nguyên k. Đếm số đoạn con liên tiếp chứa ĐÚNG k giá trị phân biệt.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers in [1, n].',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên thuộc [1, n].',
  outputFormatEn: 'Count of subarrays with exactly k distinct values.',
  outputFormatVi: 'Số đoạn con có đúng k giá trị phân biệt.',
  constraints: '1 <= k <= n <= 2 * 10^5\n1 <= a[i] <= n',
  examples: [
    { input: '5 2\n1 2 1 2 3\n' },
    { input: '5 3\n1 2 1 3 4\n' },
  ],
  hintsEn: ['Exact(k) = AtMost(k) - AtMost(k - 1).', 'AtMost(m) is a standard monotonic two-pointer window adding (r - l + 1) for each right endpoint r.'],
  hintsVi: [' Biểu diễn Đúng(k) = TốiĐa(k) - TốiĐa(k - 1).', 'Hàm TốiĐa(m) giải bằng hai con trỏ đơn điệu, mỗi bước cộng thêm (r - l + 1).'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], k = t[1], a = t.slice(2, 2 + n);
    const atMost = (m) => {
      if (m <= 0) return 0n;
      const cnt = new Int32Array(n + 2);
      let l = 0, dist = 0, total = 0n;
      for (let r = 0; r < n; r++) {
        if (cnt[a[r]]++ === 0) dist++;
        while (dist > m) {
          if (--cnt[a[l++]] === 0) dist--;
        }
        total += BigInt(r - l + 1);
      }
      return total;
    };
    return String(atMost(k) - atMost(k - 1));
  },
  gen(rng) {
    const cases = ['4 1\n2 2 2 2\n', '4 4\n1 2 3 4\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 80), k = rng.int(1, Math.min(n, 8));
      cases.push(`${n} ${k}\n${rng.arr(n, 1, Math.min(n, 10)).join(' ')}\n`);
    }
    return cases;
  },
});

// ============================================================================
// TOPIC 3: Sliding Window (12 problems)
// ============================================================================

def({
  slug: 'best-time-buy-sell-stock',
  title: 'Best Time to Buy and Sell Stock',
  titleVi: 'Mua bán cổ phiếu một lần lãi nhất',
  difficulty: 'Easy',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'greedy'],
  statementEn: 'Given daily stock prices p[0..n-1], maximize p[j] - p[i] by choosing buy day i and later sell day j > i. If no profit is possible, output 0.',
  statementVi: 'Cho giá cổ phiếu theo ngày p[0..n-1]. Chọn ngày mua i và ngày bán j > i để lợi nhuận p[j] - p[i] lớn nhất; nếu không thể có lãi thì in 0.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Maximum profit (>= 0).',
  outputFormatVi: 'Lợi nhuận lớn nhất (>= 0).',
  constraints: '1 <= n <= 2 * 10^5\n0 <= p[i] <= 10^9',
  examples: [
    { input: '6\n7 1 5 3 6 4\n' },
    { input: '5\n7 6 4 3 1\n' },
  ],
  hintsEn: ['Maintain minPrice seen so far and update maxProfit = max(maxProfit, price - minPrice).', 'Runs in one pass with O(1) memory.'],
  hintsVi: ['Duy trì giá thấp nhất minPrice từ đầu đến hiện tại và cập nhật maxProfit = max(maxProfit, p[j] - minPrice).', 'Chỉ cần một vòng duyệt và bộ nhớ O(1).'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0];
    let mn = Infinity, best = 0;
    for (let i = 0; i < n; i++) {
      const v = t[1 + i];
      if (v - mn > best) best = v - mn;
      if (v < mn) mn = v;
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['1\n10\n', '3\n5 5 5\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 80);
      cases.push(`${n}\n${rng.arr(n, 0, 500).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'max-sum-subarray-size-k',
  title: 'Maximum Sum Subarray of Fixed Size K',
  titleVi: 'Tổng đoạn con độ dài K lớn nhất',
  difficulty: 'Easy',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'array'],
  statementEn: 'Given an array of n integers and an integer k (1 <= k <= n), find the maximum sum among all contiguous subarrays of length exactly k.',
  statementVi: 'Cho mảng n số nguyên và số nguyên k (1 <= k <= n). Tìm tổng lớn nhất trong tất cả các đoạn con liên tiếp có độ dài đúng bằng k.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Maximum window sum (64-bit integer).',
  outputFormatVi: 'Tổng lớn nhất của cửa sổ độ dài k.',
  constraints: '1 <= k <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '6 3\n2 1 5 1 3 2\n' },
    { input: '4 2\n-5 -2 -1 -8\n' },
  ],
  hintsEn: ['Slide a fixed-length window: add a[i] and subtract a[i - k].', 'Use a 64-bit accumulator.'],
  hintsVi: ['Trượt cửa sổ cố định: cộng phần tử mới a[i] và trừ phần tử rời cửa sổ a[i - k].', 'Dùng biến cộng dồn 64-bit.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp);
    const n = Number(t[0]), k = Number(t[1]);
    let cur = 0n;
    for (let i = 0; i < k; i++) cur += BigInt(t[2 + i]);
    let best = cur;
    for (let i = k; i < n; i++) {
      cur += BigInt(t[2 + i]) - BigInt(t[2 + i - k]);
      if (cur > best) best = cur;
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['3 3\n-10 -20 -30\n', '5 1\n-9 -4 -1 -7 -2\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 75), k = rng.int(1, n);
      cases.push(`${n} ${k}\n${rng.arr(n, -200, 200).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'longest-ones-after-one-deletion',
  title: 'Longest Subarray of 1s After Deleting One Element',
  titleVi: 'Đoạn số 1 dài nhất sau khi xóa đúng một phần tử',
  difficulty: 'Easy',
  topic: 'Sliding Window',
  tags: ['sliding-window'],
  statementEn: 'Given a binary array of length n, you MUST delete exactly one element. Return the maximum length of a contiguous subarray containing only 1s in the resulting array.',
  statementVi: 'Cho mảng nhị phân độ dài n. Bắt buộc xóa đúng một phần tử khỏi mảng, hãy tìm độ dài lớn nhất của đoạn toàn số 1 trong mảng còn lại.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers in {0, 1}.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên thuộc {0, 1}.',
  outputFormatEn: 'Maximum length of contiguous 1s after deleting one element.',
  outputFormatVi: 'Độ dài đoạn số 1 lớn nhất sau khi xóa một phần tử.',
  constraints: '1 <= n <= 2 * 10^5',
  examples: [
    { input: '4\n1 1 0 1\n' },
    { input: '3\n1 1 1\n' },
  ],
  hintsEn: ['Maintain a sliding window containing at most one 0.', 'Window length minus 1 (r - l) is the number of remaining elements after deleting one slot.'],
  hintsVi: ['Duy trì cửa sổ trượt chứa tối đa một số 0.', 'Giá trị (r - l) chính là độ dài còn lại sau khi bắt buộc bỏ đi đúng 1 phần tử.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0];
    let l = 0, zeros = 0, best = 0;
    for (let r = 0; r < n; r++) {
      if (t[1 + r] === 0) zeros++;
      while (zeros > 1) {
        if (t[1 + l++] === 0) zeros--;
      }
      best = Math.max(best, r - l);
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['1\n1\n', '3\n0 0 0\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 80);
      cases.push(`${n}\n${rng.arr(n, 0, 1).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'min-recolors-k-black-blocks',
  title: 'Minimum Recolors for K Consecutive Black Blocks',
  titleVi: 'Số lần tô lại ít nhất để có K ô đen liên tiếp',
  difficulty: 'Easy',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'string'],
  statementEn: 'Given a string of W (white) and B (black) blocks and an integer k, find the minimum number of W blocks to recolor to B so that there is at least one run of k consecutive B blocks.',
  statementVi: 'Cho xâu gồm các ký tự W (trắng) và B (đen) cùng số nguyên k. Tìm số ký tự W ít nhất cần đổi sang B để xuất hiện ít nhất k ký tự B liên tiếp.',
  inputFormatEn: 'Line 1: k.\nLine 2: string of W and B.',
  inputFormatVi: 'Dòng 1: k.\nDòng 2: xâu gồm W và B.',
  outputFormatEn: 'Minimum recolors required.',
  outputFormatVi: 'Số lần đổi màu ít nhất.',
  constraints: '1 <= k <= |s| <= 2 * 10^5',
  examples: [
    { input: '7\nWBBWWBBWBW\n' },
    { input: '2\nWBWBBBW\n' },
  ],
  hintsEn: ['Slide a window of fixed length k across s.', 'Track the count of W inside the window and take the minimum.'],
  hintsVi: ['Trượt cửa sổ cố định độ dài k trên xâu.', 'Đếm số ký tự W trong từng cửa sổ và lấy giá trị nhỏ nhất.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const [ks, s] = tok(inp);
    const k = Number(ks);
    let w = 0;
    for (let i = 0; i < k; i++) if (s[i] === 'W') w++;
    let best = w;
    for (let i = k; i < s.length; i++) {
      if (s[i] === 'W') w++;
      if (s[i - k] === 'W') w--;
      if (w < best) best = w;
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['3\nBBB\n', '4\nWWWW\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70), k = rng.int(1, n);
      cases.push(`${k}\n${rng.str(n, 'WB')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'longest-substring-without-repeating',
  title: 'Longest Substring Without Repeating Characters',
  titleVi: 'Xâu con dài nhất không lặp ký tự',
  difficulty: 'Medium',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'hash-table', 'string'],
  statementEn: 'Given a non-empty ASCII string s (no whitespace), find the length of the longest contiguous substring containing no duplicate characters.',
  statementVi: 'Cho xâu ký tự ASCII không chứa khoảng trắng s. Tìm độ dài xâu con liên tiếp dài nhất không có ký tự nào lặp lại.',
  inputFormatEn: 'Single token string s.',
  inputFormatVi: 'Một xâu ký tự s trên một dòng.',
  outputFormatEn: 'Maximum unique-character substring length.',
  outputFormatVi: 'Độ dài xâu con không lặp lớn nhất.',
  constraints: '1 <= |s| <= 2 * 10^5',
  examples: [
    { input: 'abcabcbb\n' },
    { input: 'bbbbb\n' },
    { input: 'pwwkew\n' },
  ],
  hintsEn: ['Store the last seen index of each ASCII code in a 128-entry array initialized to -1.', 'Advance l = max(l, last[s[r]] + 1) at each step.'],
  hintsVi: ['Lưu vị trí xuất hiện gần nhất của từng mã ASCII trong mảng 128 phần tử khởi tạo -1.', 'Cập nhật biên trái l = max(l, last[s[r]] + 1) ở mỗi bước.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const s = tok(inp)[0] || '';
    const last = new Int32Array(256).fill(-1);
    let l = 0, best = 0;
    for (let r = 0; r < s.length; r++) {
      const code = s.charCodeAt(r);
      if (last[code] >= l) l = last[code] + 1;
      last[code] = r;
      best = Math.max(best, r - l + 1);
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['a\n', 'abcdefg\n'];
    for (let c = 0; c < 8; c++) {
      cases.push(`${rng.str(rng.int(5, 90), 'abcdef0123_-')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'longest-repeating-char-replacement',
  title: 'Longest Repeating Character Replacement',
  titleVi: 'Đoạn ký tự đồng nhất dài nhất sau tối đa K lần đổi',
  difficulty: 'Medium',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'string'],
  statementEn: 'Given an uppercase string s and an integer k, you may replace at most k characters in s with any uppercase letter. Find the length of the longest substring containing the same letter after at most k replacements.',
  statementVi: 'Cho xâu chữ hoa s và số nguyên k. Được phép đổi tối đa k ký tự thành chữ cái bất kỳ, hãy tìm độ dài xâu con dài nhất gồm toàn các ký tự giống nhau.',
  inputFormatEn: 'Line 1: k.\nLine 2: uppercase string s.',
  inputFormatVi: 'Dòng 1: k.\nDòng 2: xâu chữ hoa s.',
  outputFormatEn: 'Maximum uniform substring length.',
  outputFormatVi: 'Độ dài lớn nhất đạt được.',
  constraints: '0 <= k <= |s| <= 2 * 10^5',
  examples: [
    { input: '2\nABAB\n' },
    { input: '1\nAABABBA\n' },
  ],
  hintsEn: ['A window [l, r] is valid iff (r - l + 1) - maxFreqInWindow <= k.', 'Track maxFreq across the sliding window; shrink l by 1 whenever invalid.'],
  hintsVi: ['Cửa sổ [l, r] hợp lệ khi (r - l + 1) - tần_suất_lớn_nhất <= k.', 'Khi bất đẳng thức bị vi phạm, dịch biên trái l lên 1 đơn vị.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const [ks, s] = tok(inp);
    const k = Number(ks);
    const cnt = new Int32Array(26);
    let l = 0, maxF = 0, best = 0;
    for (let r = 0; r < s.length; r++) {
      const c = s.charCodeAt(r) - 65;
      maxF = Math.max(maxF, ++cnt[c]);
      while (r - l + 1 - maxF > k) {
        cnt[s.charCodeAt(l++) - 65]--;
      }
      best = Math.max(best, r - l + 1);
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['0\nAAABBC\n', '4\nABCD\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 80), k = rng.int(0, Math.min(n, 10));
      cases.push(`${k}\n${rng.str(n, 'ABCDE')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'permutation-in-string',
  title: 'Permutation in String',
  titleVi: 'Kiểm tra xâu con hoán vị',
  difficulty: 'Medium',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'string'],
  statementEn: 'Given two lowercase strings s1 and s2, output YES if s2 contains a contiguous substring that is a permutation of s1, otherwise NO.',
  statementVi: 'Cho hai xâu chữ thường s1 và s2. In YES nếu s2 chứa một xâu con liên tiếp là hoán vị của s1, ngược lại in NO.',
  inputFormatEn: 'Line 1: s1.\nLine 2: s2.',
  inputFormatVi: 'Dòng 1: s1.\nDòng 2: s2.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= |s1|, |s2| <= 2 * 10^5',
  examples: [
    { input: 'ab\neidbaooo\n' },
    { input: 'ab\neidboaoo\n' },
  ],
  hintsEn: ['Maintain a fixed-size |s1| window over s2 and compare 26-letter counts.', 'Track how many of the 26 letters currently match to check equality in O(1).'],
  hintsVi: ['Trượt cửa sổ độ dài đúng |s1| trên s2 và duy trì mảng đếm 26 ký tự.', 'Theo dõi số chữ cái khớp tần suất (tối đa 26) để kiểm tra trong O(1).'],
  targetComplexity: { time: 'O(|s1| + |s2|)', space: 'O(1)' },
  solve(inp) {
    const [s1 = '', s2 = ''] = tok(inp);
    if (s1.length > s2.length) return 'NO';
    const diff = new Int32Array(26);
    for (let i = 0; i < s1.length; i++) {
      diff[s1.charCodeAt(i) - 97]++;
      diff[s2.charCodeAt(i) - 97]--;
    }
    let zeros = diff.reduce((acc, v) => acc + (v === 0 ? 1 : 0), 0);
    if (zeros === 26) return 'YES';
    for (let i = s1.length; i < s2.length; i++) {
      const add = s2.charCodeAt(i) - 97;
      const rem = s2.charCodeAt(i - s1.length) - 97;
      if (diff[add] === 0) zeros--;
      diff[add]--;
      if (diff[add] === 0) zeros++;
      if (diff[rem] === 0) zeros--;
      diff[rem]++;
      if (diff[rem] === 0) zeros++;
      if (zeros === 26) return 'YES';
    }
    return 'NO';
  },
  gen(rng) {
    const cases = ['abc\nab\n', 'xyz\nzyx\n'];
    for (let c = 0; c < 8; c++) {
      const s2 = rng.str(rng.int(10, 70), 'abcdefg');
      let s1;
      if (c % 2 === 0) {
        const st = rng.int(0, s2.length - 4);
        s1 = rng.shuffle([...s2.slice(st, st + rng.int(2, 6))]).join('');
      } else {
        s1 = rng.str(rng.int(3, 8), 'abcdefg');
      }
      cases.push(`${s1}\n${s2}\n`);
    }
    return cases;
  },
});

def({
  slug: 'minimum-size-subarray-sum',
  title: 'Minimum Size Subarray Sum >= Target',
  titleVi: 'Đoạn con ngắn nhất có tổng ít nhất bằng Target',
  difficulty: 'Medium',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'array'],
  statementEn: 'Given an array of n POSITIVE integers and a positive integer target, find the minimal length of a contiguous subarray whose sum is >= target. Output 0 if no such subarray exists.',
  statementVi: 'Cho mảng gồm n số nguyên DƯƠNG và số nguyên dương target. Tìm độ dài nhỏ nhất của đoạn con liên tiếp có tổng >= target; nếu không tồn tại in 0.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n positive integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên dương.',
  outputFormatEn: 'Minimal length, or 0.',
  outputFormatVi: 'Độ dài nhỏ nhất, hoặc 0.',
  constraints: '1 <= n <= 2 * 10^5\n1 <= a[i] <= 10^5\n1 <= target <= 10^10',
  examples: [
    { input: '6 7\n2 3 1 2 4 3\n' },
    { input: '8 11\n1 1 1 1 1 1 1 1\n' },
  ],
  hintsEn: ['Because all elements are positive, expanding r increases sum and advancing l decreases sum.', 'Whenever windowSum >= target, record (r - l + 1) and advance l.'],
  hintsVi: ['Vì mọi phần tử đều dương, mở rộng r làm tăng tổng và dịch l làm giảm tổng.', 'Mỗi khi tổng >= target, cập nhật min độ dài rồi tăng l để thu hẹp cửa sổ.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp);
    const n = Number(t[0]), target = BigInt(t[1]);
    let l = 0, sum = 0n, best = Infinity;
    for (let r = 0; r < n; r++) {
      sum += BigInt(t[2 + r]);
      while (sum >= target) {
        best = Math.min(best, r - l + 1);
        sum -= BigInt(t[2 + l++]);
      }
    }
    return String(best === Infinity ? 0 : best);
  },
  gen(rng) {
    const cases = ['3 4\n1 4 4\n', '3 100\n10 20 30\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 80), target = rng.int(10, 250);
      cases.push(`${n} ${target}\n${rng.arr(n, 1, 50).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'max-consecutive-ones-k-flips',
  title: 'Max Consecutive Ones III (Flip K Zeroes)',
  titleVi: 'Đoạn số 1 dài nhất khi lật tối đa K số 0',
  difficulty: 'Medium',
  topic: 'Sliding Window',
  tags: ['sliding-window'],
  statementEn: 'Given a binary array of length n and an integer k, return the maximum number of consecutive 1s if you can flip at most k 0s to 1.',
  statementVi: 'Cho mảng nhị phân độ dài n và số nguyên k. Tìm số lượng số 1 liên tiếp nhiều nhất nếu được phép lật tối đa k số 0 thành 1.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers in {0, 1}.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên thuộc {0, 1}.',
  outputFormatEn: 'Maximum consecutive 1s length.',
  outputFormatVi: 'Độ dài đoạn số 1 liên tiếp lớn nhất.',
  constraints: '1 <= n <= 2 * 10^5\n0 <= k <= n',
  examples: [
    { input: '11 2\n1 1 1 0 0 0 1 1 1 1 0\n' },
    { input: '4 0\n0 0 1 1\n' },
  ],
  hintsEn: ['Equivalent to the longest subarray containing at most k zeroes.', 'Advance l whenever zeroes > k.'],
  hintsVi: ['Tương đương bài toán tìm đoạn con dài nhất chứa tối đa k số 0.', 'Dịch con trỏ trái l mỗi khi số lượng số 0 vượt quá k.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], k = t[1];
    let l = 0, z = 0, best = 0;
    for (let r = 0; r < n; r++) {
      if (t[2 + r] === 0) z++;
      while (z > k) {
        if (t[2 + l++] === 0) z--;
      }
      best = Math.max(best, r - l + 1);
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['5 5\n0 0 0 0 0\n', '5 0\n0 0 0 0 0\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 80), k = rng.int(0, 12);
      cases.push(`${n} ${k}\n${rng.arr(n, 0, 1).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'fruit-into-baskets-two-types',
  title: 'Fruit Into Baskets (At Most 2 Distinct)',
  titleVi: 'Đoạn dài nhất chứa tối đa hai loại giá trị',
  difficulty: 'Medium',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'hash-table'],
  statementEn: 'Given n integer fruit types in a row, pick a contiguous subarray containing at most 2 distinct types to maximize the total number of fruits collected.',
  statementVi: 'Cho n cây ăn quả xếp thành hàng với mã loại nguyên. Chọn một đoạn liên tiếp chứa tối đa 2 loại quả khác nhau sao cho tổng số quả thu được là lớn nhất.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Maximum window length with <= 2 distinct integers.',
  outputFormatVi: 'Độ dài đoạn dài nhất có tối đa 2 giá trị phân biệt.',
  constraints: '1 <= n <= 2 * 10^5\n0 <= a[i] < n',
  examples: [
    { input: '3\n1 2 1\n' },
    { input: '5\n1 2 3 2 2\n' },
  ],
  hintsEn: ['Maintain a frequency table for the current window and shrink from left when map.size > 2.', 'Each element enters and leaves the window at most once.'],
  hintsVi: ['Duy trì bảng đếm tần suất trong cửa sổ hiện tại và co biên trái khi số loại > 2.', 'Mỗi phần tử vào và ra cửa sổ tối đa một lần.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0];
    const m = new Map();
    let l = 0, best = 0;
    for (let r = 0; r < n; r++) {
      const v = t[1 + r];
      m.set(v, (m.get(v) || 0) + 1);
      while (m.size > 2) {
        const lv = t[1 + l++];
        if (m.get(lv) === 1) m.delete(lv);
        else m.set(lv, m.get(lv) - 1);
      }
      best = Math.max(best, r - l + 1);
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['1\n0\n', '6\n3 3 3 1 2 1\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 80);
      cases.push(`${n}\n${rng.arr(n, 0, 5).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'minimum-window-substring',
  title: 'Minimum Window Substring',
  titleVi: 'Cửa sổ con ngắn nhất chứa đủ ký tự',
  difficulty: 'Hard',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'string', 'hash-table'],
  statementEn: 'Given two alphabetic strings s and t, find the shortest contiguous substring of s that contains every character of t (including multiplicity). Break ties by choosing the earliest starting index in s. If no valid window exists, print -1.',
  statementVi: 'Cho hai xâu chữ cái s và t. Tìm xâu con liên tiếp ngắn nhất của s chứa đầy đủ mọi ký tự của t (kể cả số lần lặp). Nếu có nhiều cửa sổ cùng độ dài nhỏ nhất, chọn cửa sổ xuất hiện sớm nhất từ trái sang. Nếu không có, in -1.',
  inputFormatEn: 'Line 1: s.\nLine 2: t.',
  inputFormatVi: 'Dòng 1: xâu s.\nDòng 2: xâu t.',
  outputFormatEn: 'Shortest valid window substring, or -1.',
  outputFormatVi: 'Xâu con cửa sổ ngắn nhất, hoặc -1.',
  constraints: '1 <= |s|, |t| <= 10^5\ns, t consist of uppercase and lowercase English letters.',
  examples: [
    { input: 'ADOBECODEBANC\nABC\n' },
    { input: 'a\naa\n' },
  ],
  hintsEn: ['Count required characters of t and track `formed` distinct characters satisfied.', 'Contract l while `formed == required`, updating best only on strictly smaller length so ties keep the earliest start.'],
  hintsVi: ['Đếm tần suất cần thiết của t và số ký tự phân biệt đã thỏa mãn `formed`.', 'Co biên trái l khi đủ điều kiện, chỉ cập nhật khi độ dài nhỏ hơn nghiêm ngặt để giữ vị trí đầu sớm nhất.'],
  targetComplexity: { time: 'O(|s| + |t|)', space: 'O(1)' },
  solve(inp) {
    const [s = '', t = ''] = tok(inp);
    if (t.length > s.length) return '-1';
    const need = new Int32Array(128), have = new Int32Array(128);
    let req = 0;
    for (let i = 0; i < t.length; i++) {
      if (need[t.charCodeAt(i)]++ === 0) req++;
    }
    let formed = 0, l = 0, bestLen = Infinity, bestL = 0;
    for (let r = 0; r < s.length; r++) {
      const c = s.charCodeAt(r);
      if (++have[c] === need[c] && need[c] > 0) formed++;
      while (formed === req) {
        if (r - l + 1 < bestLen) { bestLen = r - l + 1; bestL = l; }
        const lc = s.charCodeAt(l++);
        if (need[lc] > 0 && --have[lc] < need[lc]) formed--;
      }
    }
    return bestLen === Infinity ? '-1' : s.slice(bestL, bestL + bestLen);
  },
  gen(rng) {
    const cases = ['a\na\n', 'ab\nb\n', 'abcdef\nxyz\n'];
    for (let c = 0; c < 7; c++) {
      const s = rng.str(rng.int(12, 80), 'ABCDEFabcdef');
      const t = rng.str(rng.int(2, 8), 'ABCabc');
      cases.push(`${s}\n${t}\n`);
    }
    return cases;
  },
});

def({
  slug: 'sliding-window-maximum',
  title: 'Sliding Window Maximum',
  titleVi: 'Giá trị lớn nhất trên từng cửa sổ trượt',
  difficulty: 'Hard',
  topic: 'Sliding Window',
  tags: ['sliding-window', 'monotonic-deque'],
  statementEn: 'Given an array a[0..n-1] and window size k, output the maximum value in every contiguous window of size k as it slides from left to right.',
  statementVi: 'Cho mảng a[0..n-1] và kích thước cửa sổ k. In ra giá trị lớn nhất của từng cửa sổ liên tiếp độ dài k từ trái sang phải.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'n - k + 1 space-separated maximums.',
  outputFormatVi: 'n - k + 1 giá trị lớn nhất cách nhau bởi dấu cách.',
  constraints: '1 <= k <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '8 3\n1 3 -1 -3 5 3 6 7\n' },
    { input: '1 1\n1\n' },
  ],
  hintsEn: ['Maintain a deque of indices whose values are strictly decreasing.', 'Pop expired indices <= i - k from the front and smaller values <= a[i] from the back.'],
  hintsVi: ['Duy trì hàng đợi hai đầu (Deque) lưu các chỉ số có giá trị giảm dần.', 'Loại chỉ số quá hạn <= i - k ở đầu và các phần tử <= a[i] ở cuối deque.'],
  targetComplexity: { time: 'O(n)', space: 'O(k)' },
  solve(inp) {
    const t = tok(inp).map(Number);
    const n = t[0], k = t[1], a = t.slice(2, 2 + n);
    const dq = [];
    let head = 0;
    const out = [];
    for (let i = 0; i < n; i++) {
      if (head < dq.length && dq[head] <= i - k) head++;
      while (head < dq.length && a[dq[dq.length - 1]] <= a[i]) dq.pop();
      dq.push(i);
      if (i >= k - 1) out.push(a[dq[head]]);
    }
    return out.join(' ');
  },
  gen(rng) {
    const cases = ['5 5\n4 3 2 1 0\n', '5 2\n9 8 7 6 5\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 80), k = rng.int(1, n);
      cases.push(`${n} ${k}\n${rng.arr(n, -100, 100).join(' ')}\n`);
    }
    return cases;
  },
});

// ============================================================================
// TOPIC 4: Stack & Monotonic Stack (12 problems)
// ============================================================================

def({
  slug: 'valid-bracket-sequence',
  title: 'Valid Bracket Sequence',
  titleVi: 'Kiểm tra dãy ngoặc hợp lệ',
  difficulty: 'Easy',
  topic: 'Stack & Monotonic Stack',
  tags: ['stack', 'string'],
  statementEn: 'Given a string s consisting solely of (), [], and {}, determine if all brackets are properly matched and nested.',
  statementVi: 'Cho xâu s chỉ gồm các dấu ngoặc (), [] và {}. Kiểm tra xem dãy ngoặc có đóng mở đúng thứ tự hay không.',
  inputFormatEn: 'Single string s.',
  inputFormatVi: 'Một dòng chứa xâu s.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= |s| <= 2 * 10^5',
  examples: [
    { input: '()[]{}\n' },
    { input: '([)]\n' },
  ],
  hintsEn: ['Push opening brackets onto a stack; on a closing bracket verify the top matches.', 'String is valid iff no mismatch occurs and the stack ends empty.'],
  hintsVi: ['Đẩy ngoặc mở vào ngăn xếp; gặp ngoặc đóng thì đối chiếu với đỉnh ngăn xếp.', 'Hợp lệ khi không lệch cặp nào và ngăn xếp rỗng lúc kết thúc.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const s = tok(inp)[0] || '';
    const st = [];
    const pair = { ')': '(', ']': '[', '}': '{' };
    for (const ch of s) {
      if (ch === '(' || ch === '[' || ch === '{') st.push(ch);
      else if (st.pop() !== pair[ch]) return 'NO';
    }
    return st.length === 0 ? 'YES' : 'NO';
  },
  gen(rng) {
    const cases = ['(\n', ')\n', '{[()()]}\n'];
    for (let c = 0; c < 7; c++) {
      if (c % 2 === 0) {
        let s = '';
        const pairs = ['()', '[]', '{}'];
        for (let i = 0; i < rng.int(4, 20); i++) {
          const pos = rng.int(0, s.length);
          s = s.slice(0, pos) + rng.pick(pairs) + s.slice(pos);
        }
        cases.push(`${s}\n`);
      } else {
        cases.push(`${rng.str(rng.int(3, 30), '()[]{}')}\n`);
      }
    }
    return cases;
  },
});

def({
  slug: 'evaluate-reverse-polish-notation',
  title: 'Evaluate Reverse Polish Notation',
  titleVi: 'Tính giá trị biểu thức hậu tố (RPN)',
  difficulty: 'Easy',
  topic: 'Stack & Monotonic Stack',
  tags: ['stack', 'math'],
  statementEn: 'Evaluate an arithmetic expression in Reverse Polish Notation with tokens of integers and operators +, -, *, /. Integer division truncates toward zero.',
  statementVi: 'Tính giá trị biểu thức số học ở dạng ký pháp Ba Lan ngược (hậu tố) gồm các số nguyên và toán tử +, -, *, /. Phép chia nguyên làm tròn về phía 0.',
  inputFormatEn: 'Line 1: n (number of tokens).\nLine 2: n space-separated RPN tokens.',
  inputFormatVi: 'Dòng 1: n (số lượng token).\nDòng 2: n token cách nhau bởi dấu cách.',
  outputFormatEn: 'Integer value of the expression.',
  outputFormatVi: 'Giá trị nguyên của biểu thức.',
  constraints: '1 <= n <= 10^5\nIntermediate and final values fit in 32-bit signed integers.',
  examples: [
    { input: '5\n2 1 + 3 *\n' },
    { input: '5\n4 13 5 / +\n' },
  ],
  hintsEn: ['Push numbers onto a stack; on an operator pop b first, then a, and push a op b.', 'Note that Python // floors toward -infinity; use int(a / b) to truncate toward zero!'],
  hintsVi: ['Đẩy số vào ngăn xếp; gặp toán tử lấy b ra trước, a ra sau rồi tính a op b.', 'Lưu ý trong Python toán tử // làm tròn xuống -vô cùng; hãy dùng int(a / b) để làm tròn về 0!'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const tk = tok(inp);
    const n = Number(tk[0]);
    const st = [];
    for (let i = 0; i < n; i++) {
      const x = tk[1 + i];
      if (x === '+' || x === '-' || x === '*' || x === '/') {
        const b = st.pop(), a = st.pop();
        if (x === '+') st.push(a + b);
        else if (x === '-') st.push(a - b);
        else if (x === '*') st.push(Math.imul(a, b));
        else st.push(Math.trunc(a / b));
      } else st.push(Number(x));
    }
    return String(st[0]);
  },
  gen() {
    return [
      '1\n-42\n',
      '3\n-7 3 /\n',
      '3\n7 -3 /\n',
      '13\n10 6 9 3 + -11 * / * 17 + 5 +\n',
      '7\n5 1 2 + 4 * + 3 -\n',
      '5\n15 7 1 1 + - /\n', // wait: let's ensure exact valid RPN count!
    ].filter((tc) => {
      const tk = tok(tc);
      const n = Number(tk[0]);
      if (tk.length !== n + 1) return false;
      let d = 0;
      for (let i = 1; i <= n; i++) {
        if (['+', '-', '*', '/'].includes(tk[i])) { if (d < 2) return false; d--; }
        else d++;
      }
      return d === 1;
    }).concat([
      '7\n15 7 1 1 + - /\n',
      '9\n3 4 + 2 * 7 / 5 -\n',
      '5\n-12 -5 / 8 +\n',
      '7\n20 3 - 4 * 9 /\n',
      '5\n100 25 / -3 *\n',
    ]);
  },
});

def({
  slug: 'remove-adjacent-duplicates-string',
  title: 'Remove All Adjacent Duplicate Characters',
  titleVi: 'Xóa cặp ký tự kề nhau giống nhau',
  difficulty: 'Easy',
  topic: 'Stack & Monotonic Stack',
  tags: ['stack', 'string'],
  statementEn: 'Repeatedly remove adjacent pairs of identical characters from lowercase string s until no adjacent duplicates remain. Print EMPTY if the final string is empty.',
  statementVi: 'Lặp lại thao tác xóa hai ký tự liền kề giống hệt nhau trong xâu s cho tới khi không còn cặp kề trùng nào. Nếu kết quả rỗng, in EMPTY.',
  inputFormatEn: 'Single lowercase string s.',
  inputFormatVi: 'Một dòng chứa xâu chữ thường s.',
  outputFormatEn: 'Reduced string, or EMPTY.',
  outputFormatVi: 'Xâu rút gọn cuối cùng, hoặc EMPTY.',
  constraints: '1 <= |s| <= 2 * 10^5',
  examples: [
    { input: 'abbaca\n' },
    { input: 'azxxzy\n' },
  ],
  hintsEn: ['Simulate with a character stack: if top == ch pop(), else push(ch).', 'Join the remaining stack characters at the end.'],
  hintsVi: ['Mô phỏng bằng ngăn xếp ký tự: nếu đỉnh bằng ký tự hiện tại thì pop(), ngược lại push().', 'Ghép các ký tự còn lại trong ngăn xếp sau khi duyệt xong.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const s = tok(inp)[0] || '';
    const st = [];
    for (const ch of s) {
      if (st.length && st[st.length - 1] === ch) st.pop();
      else st.push(ch);
    }
    return st.length ? st.join('') : 'EMPTY';
  },
  gen(rng) {
    const cases = ['aa\n', 'abba\n', 'abcdef\n'];
    for (let c = 0; c < 7; c++) {
      cases.push(`${rng.str(rng.int(6, 80), 'abcd')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'min-stack-operations',
  title: 'Min Stack O(1) Queries',
  titleVi: 'Ngăn xếp truy vấn phần tử nhỏ nhất O(1)',
  difficulty: 'Easy',
  topic: 'Stack & Monotonic Stack',
  tags: ['stack', 'design'],
  statementEn: 'Process q operations on an initially empty stack:\n- PUSH x: push integer x\n- POP: remove top element (guaranteed non-empty)\n- TOP: print top element\n- MIN: print minimum element currently in the stack.',
  statementVi: 'Thực hiện q thao tác trên ngăn xếp ban đầu rỗng:\n- PUSH x: đẩy số nguyên x vào đỉnh\n- POP: lấy phần tử đỉnh ra (đảm bảo không rỗng)\n- TOP: in phần tử ở đỉnh\n- MIN: in giá trị nhỏ nhất hiện có trong ngăn xếp.',
  inputFormatEn: 'Line 1: q.\nNext q lines: operation command.',
  inputFormatVi: 'Dòng 1: q.\nq dòng tiếp theo: lệnh thao tác.',
  outputFormatEn: 'One line per TOP or MIN query.',
  outputFormatVi: 'Mỗi truy vấn TOP hoặc MIN in kết quả trên một dòng.',
  constraints: '1 <= q <= 2 * 10^5\n-10^9 <= x <= 10^9',
  examples: [
    { input: '7\nPUSH -2\nPUSH 0\nPUSH -3\nMIN\nPOP\nTOP\nMIN\n' },
    { input: '4\nPUSH 5\nTOP\nMIN\nPOP\n' },
  ],
  hintsEn: ['Store pairs (value, currentMin) on the stack, where currentMin = min(value, prevMin).', 'Every operation runs in strict O(1) worst-case time.'],
  hintsVi: ['Lưu cặp (giá_trị, min_tích_lũy) tại mỗi phần tử của ngăn xếp.', 'Mọi thao tác đều chạy trong thời gian O(1) chặt.'],
  targetComplexity: { time: 'O(q)', space: 'O(q)' },
  solve(inp) {
    const ls = lines(inp);
    const q = Number(ls[0]);
    const st = [], mn = [];
    const out = [];
    for (let i = 1; i <= q; i++) {
      const p = ls[i].trim().split(/\s+/);
      if (p[0] === 'PUSH') {
        const v = Number(p[1]);
        st.push(v);
        mn.push(mn.length ? Math.min(mn[mn.length - 1], v) : v);
      } else if (p[0] === 'POP') {
        st.pop(); mn.pop();
      } else if (p[0] === 'TOP') {
        out.push(String(st[st.length - 1]));
      } else if (p[0] === 'MIN') {
        out.push(String(mn[mn.length - 1]));
      }
    }
    return out.join('\n');
  },
  gen(rng) {
    const cases = [];
    for (let c = 0; c < 10; c++) {
      const q = rng.int(8, 45);
      const ops = [];
      let sz = 0, queries = 0;
      for (let i = 0; i < q; i++) {
        if (sz === 0 || rng.next() < 0.45) {
          ops.push(`PUSH ${rng.int(-50, 50)}`);
          sz++;
        } else {
          const r = rng.next();
          if (r < 0.25 && sz > 1) { ops.push('POP'); sz--; }
          else if (r < 0.6) { ops.push('MIN'); queries++; }
          else { ops.push('TOP'); queries++; }
        }
      }
      if (queries === 0) ops.push('MIN');
      cases.push(`${ops.length}\n${ops.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'daily-warmer-temperatures',
  title: 'Daily Warmer Temperatures',
  titleVi: 'Số ngày chờ tới ngày ấm hơn',
  difficulty: 'Medium',
  topic: 'Stack & Monotonic Stack',
  tags: ['monotonic-stack', 'array'],
  statementEn: 'Given daily temperatures t[0..n-1], output for each day i the number of days until a strictly warmer temperature occurs, or 0 if no warmer future day exists.',
  statementVi: 'Cho nhiệt độ n ngày t[0..n-1]. Với mỗi ngày i, tìm số ngày phải đợi để gặp ngày có nhiệt độ cao hơn nghiêm ngặt; nếu không có thì in 0.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'n space-separated integers.',
  outputFormatVi: 'n số nguyên cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 2 * 10^5\n-100 <= t[i] <= 200',
  examples: [
    { input: '8\n73 74 75 71 69 72 76 73\n' },
    { input: '4\n30 40 50 60\n' },
  ],
  hintsEn: ['Maintain a decreasing monotonic stack of unresolved day indices.', 'When t[i] > t[stack.top], pop idx and set ans[idx] = i - idx.'],
  hintsVi: ['Duy trì ngăn xếp đơn điệu giảm lưu các chỉ số ngày chưa tìm được ngày ấm hơn.', 'Khi t[i] > t[đỉnh], lấy idx ra và gán ans[idx] = i - idx.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const tk = tok(inp).map(Number);
    const n = tk[0], t = tk.slice(1, 1 + n);
    const ans = new Int32Array(n);
    const st = [];
    for (let i = 0; i < n; i++) {
      while (st.length && t[i] > t[st[st.length - 1]]) {
        const idx = st.pop();
        ans[idx] = i - idx;
      }
      st.push(i);
    }
    return [...ans].join(' ');
  },
  gen(rng) {
    const cases = ['4\n90 80 70 60\n', '3\n50 50 50\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 80);
      cases.push(`${n}\n${rng.arr(n, 15, 45).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'next-greater-circular-array',
  title: 'Next Greater Element in Circular Array',
  titleVi: 'Phần tử lớn hơn tiếp theo trên mảng vòng',
  difficulty: 'Medium',
  topic: 'Stack & Monotonic Stack',
  tags: ['monotonic-stack', 'array'],
  statementEn: 'Given a circular array a[0..n-1] (after index n-1 comes index 0), find for every element the first strictly greater element encountered moving clockwise, or -1 if none exists.',
  statementVi: 'Cho mảng vòng a[0..n-1] (sau phần tử n-1 quay lại phần tử 0). Tìm phần tử lớn hơn nghiêm ngặt đầu tiên theo chiều kim đồng hồ của mỗi vị trí, hoặc -1 nếu không có.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'n space-separated integers.',
  outputFormatVi: 'n số nguyên cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [
    { input: '3\n1 2 1\n' },
    { input: '5\n1 2 3 4 3\n' },
  ],
  hintsEn: ['Iterate i from 0 to 2n - 1 using index i % n.', 'Only push indices during the first pass (i < n), resolving greater elements across both passes.'],
  hintsVi: ['Duyệt i từ 0 đến 2n - 1 với chỉ số thực tế i % n.', 'Chỉ đẩy chỉ số vào ngăn xếp ở vòng đầu (i < n), còn việc cập nhật thực hiện trên cả hai vòng.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const tk = tok(inp).map(Number);
    const n = tk[0], a = tk.slice(1, 1 + n);
    const ans = new Array(n).fill(-1);
    const st = [];
    for (let i = 0; i < 2 * n; i++) {
      const v = a[i % n];
      while (st.length && v > a[st[st.length - 1]]) ans[st.pop()] = v;
      if (i < n) st.push(i);
    }
    return ans.join(' ');
  },
  gen(rng) {
    const cases = ['1\n5\n', '4\n7 7 7 7\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 75);
      cases.push(`${n}\n${rng.arr(n, -50, 50).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'asteroid-collision-simulation',
  title: 'Asteroid Collision Simulation',
  titleVi: 'Mô phỏng va chạm thiên thạch',
  difficulty: 'Medium',
  topic: 'Stack & Monotonic Stack',
  tags: ['stack', 'simulation'],
  statementEn: 'Given n non-zero integers representing asteroids in a row (|x| = size, + moves right, - moves left at equal speed), smaller asteroids explode upon head-on collision and equal-sized ones both explode. Output remaining asteroids or EMPTY.',
  statementVi: 'Cho n số nguyên khác 0 biểu diễn hàng thiên thạch (|x| là kích thước, dấu + bay sang phải, dấu - bay sang trái cùng vận tốc). Khi va chạm đối đầu, viên nhỏ hơn nổ tung; nếu bằng nhau cả hai cùng nổ. In dãy còn lại hoặc EMPTY.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-zero integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên khác 0.',
  outputFormatEn: 'Space-separated surviving asteroids, or EMPTY.',
  outputFormatVi: 'Các thiên thạch còn lại cách nhau bởi dấu cách, hoặc EMPTY.',
  constraints: '1 <= n <= 2 * 10^5\n-10^6 <= a[i] <= 10^6, a[i] != 0',
  examples: [
    { input: '3\n5 10 -5\n' },
    { input: '2\n8 -8\n' },
  ],
  hintsEn: ['Collisions ONLY happen when stack.top > 0 (moving right) and current x < 0 (moving left).', 'Loop popping smaller positive tops until x is destroyed or no collision remains.'],
  hintsVi: ['Va chạm CHỈ xảy ra khi đỉnh ngăn xếp > 0 (sang phải) và viên mới < 0 (sang trái).', 'Lặp loại các đỉnh dương nhỏ hơn cho đến khi viên âm bị phá hoặc không còn đối đầu.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const tk = tok(inp).map(Number);
    const n = tk[0];
    const st = [];
    for (let i = 0; i < n; i++) {
      let x = tk[1 + i], alive = true;
      while (alive && x < 0 && st.length && st[st.length - 1] > 0) {
        const top = st[st.length - 1];
        if (top < -x) st.pop();
        else if (top === -x) { st.pop(); alive = false; }
        else alive = false;
      }
      if (alive) st.push(x);
    }
    return st.length ? st.join(' ') : 'EMPTY';
  },
  gen(rng) {
    const cases = ['4\n-2 -1 1 2\n', '4\n10 2 -5 -10\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70);
      const a = Array.from({ length: n }, () => (rng.next() < 0.5 ? -1 : 1) * rng.int(1, 20));
      cases.push(`${n}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'remove-k-digits-smallest-number',
  title: 'Remove K Digits for Smallest Integer',
  titleVi: 'Xóa K chữ số để thu được số nhỏ nhất',
  difficulty: 'Medium',
  topic: 'Stack & Monotonic Stack',
  tags: ['monotonic-stack', 'greedy', 'string'],
  statementEn: 'Given a non-negative integer string num and an integer k, remove k digits from num so the remaining number is as small as possible. Strip leading zeroes (print 0 if empty).',
  statementVi: 'Cho xâu chữ số không âm num và số nguyên k. Xóa đúng k chữ số khỏi num để số tạo bởi các chữ số còn lại nhỏ nhất có thể. Bỏ các số 0 vô nghĩa ở đầu (nếu rỗng in 0).',
  inputFormatEn: 'Line 1: k.\nLine 2: digit string num.',
  inputFormatVi: 'Dòng 1: k.\nDòng 2: xâu chữ số num.',
  outputFormatEn: 'Smallest resulting non-negative integer string.',
  outputFormatVi: 'Xâu số nguyên không âm nhỏ nhất thu được.',
  constraints: '0 <= k <= |num| <= 2 * 10^5',
  examples: [
    { input: '3\n1432219\n' },
    { input: '1\n10200\n' },
  ],
  hintsEn: ['Maintain a non-decreasing stack of digits; pop larger previous digits while k > 0.', 'If k > 0 remains after scanning all digits, pop the remaining k digits from the end, then strip leading zeroes.'],
  hintsVi: ['Duy trì ngăn xếp chữ số không giảm; loại các chữ số đứng trước lớn hơn khi còn lượt xóa k > 0.', 'Nếu quét xong vẫn còn k > 0 thì cắt k chữ số cuối, sau đó bỏ các chữ số 0 ở đầu.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const [ks, num = '0'] = tok(inp);
    let k = Number(ks);
    const st = [];
    for (const ch of num) {
      while (k > 0 && st.length && st[st.length - 1] > ch) { st.pop(); k--; }
      st.push(ch);
    }
    while (k > 0 && st.length) { st.pop(); k--; }
    const res = st.join('').replace(/^0+/, '');
    return res || '0';
  },
  gen(rng) {
    const cases = ['2\n10\n', '0\n987\n', '3\n11111\n'];
    for (let c = 0; c < 7; c++) {
      const n = rng.int(5, 80), k = rng.int(1, n);
      const num = rng.str(1, '123456789') + rng.str(n - 1, '0123456789');
      cases.push(`${k}\n${num}\n`);
    }
    return cases;
  },
});

def({
  slug: 'online-stock-span',
  title: 'Online Stock Span',
  titleVi: 'Nhịp giá cổ phiếu liên tiếp không vượt hiện tại',
  difficulty: 'Medium',
  topic: 'Stack & Monotonic Stack',
  tags: ['monotonic-stack'],
  statementEn: 'Given daily prices p[0..n-1], compute for each day i the maximum number of consecutive days ending at day i (including i) for which the price was <= p[i].',
  statementVi: 'Cho giá cổ phiếu n ngày p[0..n-1]. Với mỗi ngày i, tìm số ngày liên tiếp tối đa kết thúc tại ngày i (tính cả ngày i) có giá không vượt quá p[i].',
  inputFormatEn: 'Line 1: n.\nLine 2: n positive integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên dương.',
  outputFormatEn: 'n space-separated span values.',
  outputFormatVi: 'n giá trị nhịp liên tiếp cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 2 * 10^5\n1 <= p[i] <= 10^6',
  examples: [
    { input: '7\n100 80 60 70 60 75 85\n' },
    { input: '4\n10 20 30 40\n' },
  ],
  hintsEn: ['Maintain a strictly decreasing stack of (price, span) pairs.', 'Pop and accumulate spans while stack.top.price <= p[i].'],
  hintsVi: ['Duy trì ngăn xếp giảm nghiêm ngặt lưu cặp (giá, nhịp).', 'Lấy ra và cộng dồn nhịp chừng nào giá ở đỉnh <= p[i].'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const tk = tok(inp).map(Number);
    const n = tk[0];
    const st = [], out = [];
    for (let i = 0; i < n; i++) {
      const p = tk[1 + i];
      let span = 1;
      while (st.length && st[st.length - 1][0] <= p) span += st.pop()[1];
      st.push([p, span]);
      out.push(span);
    }
    return out.join(' ');
  },
  gen(rng) {
    const cases = ['5\n5 5 5 5 5\n', '5\n50 40 30 20 10\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 80);
      cases.push(`${n}\n${rng.arr(n, 1, 100).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'largest-rectangle-in-histogram',
  title: 'Largest Rectangle in Histogram',
  titleVi: 'Hình chữ nhật lớn nhất trong biểu đồ cột',
  difficulty: 'Hard',
  topic: 'Stack & Monotonic Stack',
  tags: ['monotonic-stack', 'array'],
  statementEn: 'Given n adjacent histogram bars of width 1 and heights h[0..n-1], compute the area of the largest axis-aligned rectangle contained wholly within the histogram.',
  statementVi: 'Cho biểu đồ gồm n cột kề nhau có bề rộng bằng 1 và chiều cao h[0..n-1]. Tính diện tích hình chữ nhật lớn nhất nằm trọn trong biểu đồ.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers h[0..n-1].',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm h[0..n-1].',
  outputFormatEn: 'Maximum rectangle area (64-bit integer).',
  outputFormatVi: 'Diện tích lớn nhất (số nguyên 64-bit).',
  constraints: '1 <= n <= 2 * 10^5\n0 <= h[i] <= 10^9',
  examples: [
    { input: '6\n2 1 5 6 2 3\n' },
    { input: '2\n2 4\n' },
  ],
  hintsEn: ['Append a sentinel height 0 at index n and maintain an increasing stack of bar indices.', 'When h[i] < h[top], pop top; its rectangle spans from (new stack top + 1) to (i - 1).'],
  hintsVi: ['Thêm cột lính canh chiều cao 0 ở cuối và duy trì ngăn xếp chỉ số có chiều cao tăng dần.', 'Khi h[i] < h[top], lấy top ra; hình chữ nhật cao h[top] trải từ (đỉnh_mới + 1) đến (i - 1).'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const tk = tok(inp).map(Number);
    const n = tk[0], h = tk.slice(1, 1 + n);
    h.push(0);
    const st = [];
    let best = 0n;
    for (let i = 0; i <= n; i++) {
      while (st.length && h[i] < h[st[st.length - 1]]) {
        const height = BigInt(h[st.pop()]);
        const width = BigInt(st.length ? i - st[st.length - 1] - 1 : i);
        const area = height * width;
        if (area > best) best = area;
      }
      st.push(i);
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['1\n0\n', '4\n1000000000 1000000000 1000000000 1000000000\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 80);
      cases.push(`${n}\n${rng.arr(n, 0, 500).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'maximal-rectangle-binary-matrix',
  title: 'Maximal Rectangle of 1s in Binary Matrix',
  titleVi: 'Hình chữ nhật toàn số 1 lớn nhất trong ma trận',
  difficulty: 'Hard',
  topic: 'Stack & Monotonic Stack',
  tags: ['monotonic-stack', 'dp', 'matrix'],
  statementEn: 'Given an r x c matrix of 0s and 1s, find the area of the largest sub-rectangle containing only 1s.',
  statementVi: 'Cho ma trận nhị phân kích thước r x c gồm các số 0 và 1. Tìm diện tích hình chữ nhật con lớn nhất chỉ chứa toàn số 1.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c space-separated integers in {0, 1}.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp theo: mỗi dòng c số thuộc {0, 1}.',
  outputFormatEn: 'Maximum all-ones rectangle area.',
  outputFormatVi: 'Diện tích hình chữ nhật toàn 1 lớn nhất.',
  constraints: '1 <= r, c <= 300',
  examples: [
    { input: '4 5\n1 0 1 0 0\n1 0 1 1 1\n1 1 1 1 1\n1 0 0 1 0\n' },
    { input: '1 1\n0\n' },
  ],
  hintsEn: ['Maintain consecutive vertical 1-heights h[0..c-1] row by row.', 'Run the O(c) Largest Rectangle in Histogram stack routine after updating each row.'],
  hintsVi: ['Cập nhật chiều cao cột số 1 liên tiếp h[0..c-1] theo từng hàng.', 'Áp dụng thuật toán biểu đồ cột O(c) trên mảng chiều cao của mỗi hàng.'],
  targetComplexity: { time: 'O(r * c)', space: 'O(c)' },
  solve(inp) {
    const tk = tok(inp).map(Number);
    const r = tk[0], c = tk[1];
    const h = new Int32Array(c + 1);
    let best = 0, idx = 2;
    for (let i = 0; i < r; i++) {
      for (let j = 0; j < c; j++) h[j] = tk[idx++] === 1 ? h[j] + 1 : 0;
      const st = [];
      for (let j = 0; j <= c; j++) {
        while (st.length && h[j] < h[st[st.length - 1]]) {
          const ht = h[st.pop()];
          const wd = st.length ? j - st[st.length - 1] - 1 : j;
          best = Math.max(best, ht * wd);
        }
        st.push(j);
      }
    }
    return String(best);
  },
  gen(rng) {
    const cases = ['2 2\n1 1\n1 1\n', '2 3\n0 0 0\n0 0 0\n'];
    for (let k = 0; k < 8; k++) {
      const r = rng.int(2, 16), c = rng.int(2, 16);
      const rows = Array.from({ length: r }, () => Array.from({ length: c }, () => (rng.next() < 0.65 ? 1 : 0)).join(' '));
      cases.push(`${r} ${c}\n${rows.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'sum-of-subarray-minimums-mod',
  title: 'Sum of Subarray Minimums (Mod 10^9+7)',
  titleVi: 'Tổng giá trị nhỏ nhất của mọi đoạn con',
  difficulty: 'Hard',
  topic: 'Stack & Monotonic Stack',
  tags: ['monotonic-stack', 'combinatorics'],
  statementEn: 'Given an array of n positive integers, compute the sum of min(b) over all n*(n+1)/2 contiguous subarrays b, modulo 1,000,000,007.',
  statementVi: 'Cho mảng gồm n số nguyên dương. Tính tổng giá trị nhỏ nhất của tất cả n*(n+1)/2 đoạn con liên tiếp theo modulo 1.000.000.007.',
  inputFormatEn: 'Line 1: n.\nLine 2: n positive integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên dương.',
  outputFormatEn: 'Sum of subarray minimums modulo 1,000,000,007.',
  outputFormatVi: 'Tổng theo modulo 1.000.000.007.',
  constraints: '1 <= n <= 2 * 10^5\n1 <= a[i] <= 10^9',
  examples: [
    { input: '4\n3 1 2 4\n' },
    { input: '5\n11 81 94 43 3\n' },
  ],
  hintsEn: ['Count how many subarrays choose index i as their unique minimum tie-breaking left strictly (<) and right non-strictly (<=).', 'Contribution of i is a[i] * (i - prevLess[i]) * (nextLessOrEqual[i] - i) mod M.'],
  hintsVi: ['Để tránh đếm trùng khi có phần tử bằng nhau, chọn biên trái nhỏ hơn nghiêm ngặt (<) và biên phải nhỏ hơn hoặc bằng (<=).', 'Đóng góp của vị trí i là a[i] * (i - prevLess[i]) * (nextLessEq[i] - i) mod M.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const tk = tok(inp).map(Number);
    const n = tk[0], a = tk.slice(1, 1 + n);
    const prev = new Int32Array(n).fill(-1);
    const next = new Int32Array(n).fill(n);
    const st = [];
    for (let i = 0; i < n; i++) {
      while (st.length && a[st[st.length - 1]] >= a[i]) next[st.pop()] = i;
      prev[i] = st.length ? st[st.length - 1] : -1;
      st.push(i);
    }
    let sum = 0n;
    for (let i = 0; i < n; i++) {
      const ways = BigInt(i - prev[i]) * BigInt(next[i] - i);
      sum = (sum + (BigInt(a[i]) % MOD) * (ways % MOD)) % MOD;
    }
    return String(sum);
  },
  gen(rng) {
    const cases = ['4\n2 2 2 2\n', '1\n999999999\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 80);
      cases.push(`${n}\n${rng.arr(n, 1, 1000).join(' ')}\n`);
    }
    return cases;
  },
});

// ============================================================================
// TOPIC 5: Binary Search (13 problems: 52..64)
// ============================================================================

def({
  slug: 'standard-binary-search',
  title: 'Standard Binary Search',
  titleVi: 'Tìm kiếm nhị phân cơ bản',
  difficulty: 'Easy',
  topic: 'Binary Search',
  tags: ['binary-search', 'array'],
  statementEn: 'Given a strictly increasing array a[0..n-1] and target, output the 0-based index of target or -1 if absent.',
  statementVi: 'Cho mảng tăng nghiêm ngặt a[0..n-1] và target. In chỉ số 0-based của target hoặc -1 nếu không tìm thấy.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n strictly increasing integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên tăng nghiêm ngặt.',
  outputFormatEn: '0-based index or -1.',
  outputFormatVi: 'Chỉ số 0-based hoặc -1.',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i], target <= 10^9',
  examples: [{ input: '6 9\n-1 0 3 5 9 12\n' }, { input: '6 2\n-1 0 3 5 9 12\n' }],
  hintsEn: ['Compare target with a[mid] using mid = lo + ((hi - lo) >> 1).', 'Halve the search interval each iteration in O(log n).'],
  hintsVi: ['So sánh target với a[mid] bằng mid = lo + ((hi - lo) >> 1).', 'Thu hẹp một nửa đoạn tìm kiếm sau mỗi bước trong O(log n).'],
  targetComplexity: { time: 'O(log n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], x = t[1];
    let lo = 0, hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (t[2 + mid] === x) return String(mid);
      if (t[2 + mid] < x) lo = mid + 1; else hi = mid - 1;
    }
    return '-1';
  },
  gen(rng) {
    const cases = ['1 5\n5\n', '1 4\n5\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70);
      const a = rng.distinctArr(n, -200, 200).sort((x, y) => x - y);
      const x = c % 2 === 0 ? rng.pick(a) : rng.int(-210, 210);
      cases.push(`${n} ${x}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'first-and-last-position-sorted',
  title: 'First and Last Position in Sorted Array',
  titleVi: 'Vị trí đầu tiên và cuối cùng của phần tử',
  difficulty: 'Easy',
  topic: 'Binary Search',
  tags: ['binary-search'],
  statementEn: 'Given a non-decreasing array a[0..n-1] and target, find the first and last 0-based indices of target, or "-1 -1" if absent.',
  statementVi: 'Cho mảng không giảm a[0..n-1] và target. Tìm chỉ số đầu tiên và cuối cùng (0-based) của target; nếu không có in "-1 -1".',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n non-decreasing integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên không giảm.',
  outputFormatEn: 'first last (or -1 -1).',
  outputFormatVi: 'đầu cuối (hoặc -1 -1).',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i], target <= 10^9',
  examples: [{ input: '6 8\n5 7 7 8 8 10\n' }, { input: '6 6\n5 7 7 8 8 10\n' }],
  hintsEn: ['Run lower_bound(target) for the start index and lower_bound(target + 1) - 1 for the end index.', 'Check if start < n and a[start] == target.'],
  hintsVi: ['Dùng lower_bound(target) tìm đầu trái và upper_bound(target) - 1 tìm đầu phải.', 'Kiểm tra a[first] == target trước khi kết luận.'],
  targetComplexity: { time: 'O(log n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], x = t[1], a = t.slice(2, 2 + n);
    const lb = (v) => { let l = 0, r = n; while (l < r) { const m = (l + r) >>> 1; if (a[m] < v) l = m + 1; else r = m; } return l; };
    const f = lb(x);
    if (f === n || a[f] !== x) return '-1 -1';
    return `${f} ${lb(x + 1) - 1}`;
  },
  gen(rng) {
    const cases = ['4 2\n2 2 2 2\n', '3 9\n1 2 3\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(5, 70), a = rng.arr(n, -15, 15).sort((x, y) => x - y);
      cases.push(`${n} ${rng.int(-16, 16)}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'integer-square-root',
  title: 'Integer Square Root (Floor)',
  titleVi: 'Căn bậc hai nguyên (Làm tròn xuống)',
  difficulty: 'Easy',
  topic: 'Binary Search',
  tags: ['binary-search', 'math'],
  statementEn: 'Given a non-negative 64-bit integer x (0 <= x <= 10^18), compute floor(sqrt(x)) without floating-point rounding errors.',
  statementVi: 'Cho số nguyên không âm 64-bit x (0 <= x <= 10^18). Tính chính xác floor(sqrt(x)) không bị sai số dấu phẩy động.',
  inputFormatEn: 'Single integer x.',
  inputFormatVi: 'Một số nguyên x.',
  outputFormatEn: 'Exact integer floor(sqrt(x)).',
  outputFormatVi: 'Giá trị nguyên chính xác floor(sqrt(x)).',
  constraints: '0 <= x <= 10^18',
  examples: [{ input: '8\n' }, { input: '1000000000000000000\n' }],
  hintsEn: ['Binary search r in [0, 10^9] testing mid <= x / mid (or 64-bit mid * mid <= x).', 'Avoid floating-point sqrt() on values near 10^18 where IEEE-754 53-bit mantissa rounds up!'],
  hintsVi: ['Tìm kiếm nhị phân trên đoạn [0, 10^9] với điều kiện mid * mid <= x.', 'Không dùng hàm thực sqrt() gần 10^18 vì phần định trị 53-bit của double sẽ làm tròn sai!'],
  targetComplexity: { time: 'O(log x)', space: 'O(1)' },
  solve(inp) {
    const x = BigInt(tok(inp)[0]);
    let lo = 0n, hi = 1000000000n;
    while (lo < hi) {
      const mid = (lo + hi + 1n) >> 1n;
      if (mid * mid <= x) lo = mid; else hi = mid - 1n;
    }
    return String(lo);
  },
  gen(rng) {
    return [
      '0\n', '1\n', '999999999999999999\n', '999999998000000001\n', '999999998000000000\n',
      ...Array.from({ length: 5 }, () => `${BigInt(rng.int(1, 999999999)) * BigInt(rng.int(1, 999999999)) + BigInt(rng.int(-2, 2))}\n`),
    ];
  },
});

def({
  slug: 'search-insert-position',
  title: 'Search Insert Position',
  titleVi: 'Vị trí chèn giữ nguyên thứ tự tăng',
  difficulty: 'Easy',
  topic: 'Binary Search',
  tags: ['binary-search'],
  statementEn: 'Given a strictly increasing array a[0..n-1] and target, return the index if target is found, or the 0-based index where it would be inserted in order.',
  statementVi: 'Cho mảng tăng nghiêm ngặt a[0..n-1] và target. Trả về chỉ số của target hoặc vị trí 0-based cần chèn để mảng vẫn giữ thứ tự tăng.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n strictly increasing integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên tăng nghiêm ngặt.',
  outputFormatEn: '0-based insert index in [0, n].',
  outputFormatVi: 'Chỉ số chèn thuộc đoạn [0, n].',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i], target <= 10^9',
  examples: [{ input: '4 5\n1 3 5 6\n' }, { input: '4 7\n1 3 5 6\n' }],
  hintsEn: ['Standard lower_bound: smallest index i in [0, n] with a[i] >= target (n if all < target).', 'Initialize lo = 0, hi = n.'],
  hintsVi: ['Chính là phép lower_bound: chỉ số nhỏ nhất i thuộc [0, n] thỏa a[i] >= target.', 'Khởi tạo lo = 0, hi = n.'],
  targetComplexity: { time: 'O(log n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], x = t[1], a = t.slice(2, 2 + n);
    let lo = 0, hi = n;
    while (lo < hi) { const m = (lo + hi) >>> 1; if (a[m] < x) lo = m + 1; else hi = m; }
    return String(lo);
  },
  gen(rng) {
    const cases = ['3 -10\n1 3 5\n', '3 10\n1 3 5\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70), a = rng.distinctArr(n, -100, 100).sort((x, y) => x - y);
      cases.push(`${n} ${rng.int(-110, 110)}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'search-2d-sorted-matrix',
  title: 'Search a 2D Row-Major Sorted Matrix',
  titleVi: 'Tìm kiếm trên ma trận tăng dần toàn cục',
  difficulty: 'Medium',
  topic: 'Binary Search',
  tags: ['binary-search', 'matrix'],
  statementEn: 'Given an r x c matrix where each row is non-decreasing and the first integer of each row is greater than the last integer of the previous row, determine if target exists.',
  statementVi: 'Cho ma trận r x c có mỗi hàng tăng dần và phần tử đầu hàng sau lớn hơn phần tử cuối hàng trước. Kiểm tra target có tồn tại trong ma trận không.',
  inputFormatEn: 'Line 1: r, c, and target.\nNext r lines: c integers.',
  inputFormatVi: 'Dòng 1: r, c và target.\nr dòng sau: mỗi dòng c số nguyên.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= r, c <= 500\n-10^9 <= m[i][j], target <= 10^9',
  examples: [{ input: '3 4 3\n1 3 5 7\n10 11 16 20\n23 30 34 60\n' }, { input: '3 4 13\n1 3 5 7\n10 11 16 20\n23 30 34 60\n' }],
  hintsEn: ['Treat the matrix as a virtual 1D sorted array of length r * c.', 'Index mid maps to row Math.floor(mid / c) and column mid % c.'],
  hintsVi: ['Xem ma trận như mảng 1 chiều tăng dần độ dài r * c.', 'Ánh xạ mid sang hàng mid / c và cột mid % c.'],
  targetComplexity: { time: 'O(log(r * c))', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1], x = t[2], a = t.slice(3, 3 + r * c);
    let lo = 0, hi = r * c - 1;
    while (lo <= hi) {
      const m = (lo + hi) >>> 1;
      if (a[m] === x) return 'YES';
      if (a[m] < x) lo = m + 1; else hi = m - 1;
    }
    return 'NO';
  },
  gen(rng) {
    const cases = ['1 1 5\n5\n', '1 1 4\n5\n'];
    for (let k = 0; k < 8; k++) {
      const r = rng.int(2, 10), c = rng.int(2, 10);
      const a = rng.distinctArr(r * c, -300, 300).sort((x, y) => x - y);
      const x = k % 2 === 0 ? rng.pick(a) : rng.int(-310, 310);
      const rows = Array.from({ length: r }, (_, i) => a.slice(i * c, (i + 1) * c).join(' '));
      cases.push(`${r} ${c} ${x}\n${rows.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'minimum-eating-speed-bananas',
  title: 'Minimum Processing Rate Within H Hours',
  titleVi: 'Tốc độ tối thiểu hoàn thành công việc trong H giờ',
  difficulty: 'Medium',
  topic: 'Binary Search',
  tags: ['binary-search', 'parametric-search'],
  statementEn: 'Given n piles p[0..n-1] and total hours H (H >= n), each hour you process up to k items from a single pile. Find the minimum positive integer speed k to finish all piles within H hours.',
  statementVi: 'Cho n đống công việc p[0..n-1] và tổng số giờ H (H >= n). Mỗi giờ xử lý tối đa k đơn vị của một đống duy nhất. Tìm tốc độ nguyên dương k nhỏ nhất để hoàn tất trong H giờ.',
  inputFormatEn: 'Line 1: n and H.\nLine 2: n positive integers p[0..n-1].',
  inputFormatVi: 'Dòng 1: n và H.\nDòng 2: n số nguyên dương p[0..n-1].',
  outputFormatEn: 'Minimum integer rate k.',
  outputFormatVi: 'Tốc độ nguyên nhỏ nhất k.',
  constraints: '1 <= n <= 10^5\nn <= H <= 10^9\n1 <= p[i] <= 10^9',
  examples: [{ input: '4 8\n3 6 7 11\n' }, { input: '5 5\n30 11 23 4 20\n' }],
  hintsEn: ['Feasibility is monotonic in k: totalHours(k) = sum(ceil(p[i] / k)) <= H.', 'Binary search k in [1, max(p)].'],
  hintsVi: ['Tính khả thi đơn điệu theo k: tổng giờ sum((p[i] + k - 1) / k) <= H.', 'Chặt nhị phân k trên đoạn [1, max(p)].'],
  targetComplexity: { time: 'O(n log(max P))', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], H = t[1], p = t.slice(2, 2 + n);
    let lo = 1, hi = Math.max(...p);
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      let hrs = 0;
      for (const x of p) hrs += Math.ceil(x / mid);
      if (hrs <= H) hi = mid; else lo = mid + 1;
    }
    return String(lo);
  },
  gen(rng) {
    const cases = ['1 1000000000\n1000000000\n', '3 3\n10 20 30\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 60), H = rng.int(n, n * 10);
      cases.push(`${n} ${H}\n${rng.arr(n, 1, 500).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'minimum-in-rotated-sorted-array',
  title: 'Minimum in Rotated Sorted Array',
  titleVi: 'Giá trị nhỏ nhất trong mảng xoay',
  difficulty: 'Medium',
  topic: 'Binary Search',
  tags: ['binary-search', 'array'],
  statementEn: 'A strictly increasing array of n elements was rotated between 1 and n times. Find the minimum element in O(log n) time.',
  statementVi: 'Một mảng tăng nghiêm ngặt gồm n phần tử đã bị xoay vòng từ 1 đến n lần. Tìm phần tử nhỏ nhất trong thời gian O(log n).',
  inputFormatEn: 'Line 1: n.\nLine 2: n distinct integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên phân biệt.',
  outputFormatEn: 'Minimum element.',
  outputFormatVi: 'Giá trị nhỏ nhất.',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [{ input: '5\n3 4 5 1 2\n' }, { input: '7\n4 5 6 7 0 1 2\n' }],
  hintsEn: ['Compare a[mid] against a[hi].', 'If a[mid] > a[hi], minimum is in [mid + 1, hi]; otherwise in [lo, mid].'],
  hintsVi: ['So sánh a[mid] với phần tử biên phải a[hi].', 'Nếu a[mid] > a[hi], cực tiểu nằm ở [mid + 1, hi]; ngược lại nằm ở [lo, mid].'],
  targetComplexity: { time: 'O(log n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], a = t.slice(1, 1 + n);
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (a[m] > a[hi]) lo = m + 1; else hi = m;
    }
    return String(a[lo]);
  },
  gen(rng) {
    const cases = ['1\n42\n', '4\n1 2 3 4\n', '2\n2 1\n'];
    for (let c = 0; c < 7; c++) {
      const n = rng.int(4, 70), sorted = rng.distinctArr(n, -200, 200).sort((x, y) => x - y);
      const rot = rng.int(0, n - 1);
      cases.push(`${n}\n${sorted.slice(rot).concat(sorted.slice(0, rot)).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'search-in-rotated-sorted-array',
  title: 'Search in Rotated Sorted Array',
  titleVi: 'Tìm phần tử trong mảng xoay',
  difficulty: 'Medium',
  topic: 'Binary Search',
  tags: ['binary-search', 'array'],
  statementEn: 'Given a rotated strictly increasing array of n distinct integers and target, return the 0-based index of target or -1.',
  statementVi: 'Cho mảng tăng nghiêm ngặt gồm n phần tử phân biệt đã bị xoay vòng và số nguyên target. In chỉ số 0-based của target hoặc -1.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n distinct integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên phân biệt.',
  outputFormatEn: '0-based index or -1.',
  outputFormatVi: 'Chỉ số 0-based hoặc -1.',
  constraints: '1 <= n <= 2 * 10^5\n-10^9 <= a[i], target <= 10^9',
  examples: [{ input: '7 0\n4 5 6 7 0 1 2\n' }, { input: '7 3\n4 5 6 7 0 1 2\n' }],
  hintsEn: ['At any mid, at least one half [lo..mid] or [mid..hi] is monotonically sorted.', 'Check whether target falls inside the sorted half; narrow accordingly.'],
  hintsVi: ['Tại mọi bước, ít nhất một trong hai nửa [lo..mid] hoặc [mid..hi] được sắp tăng hoàn chỉnh.', 'Kiểm tra target có thuộc nửa tăng đó không để chọn hướng thu hẹp.'],
  targetComplexity: { time: 'O(log n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], x = t[1], a = t.slice(2, 2 + n);
    let lo = 0, hi = n - 1;
    while (lo <= hi) {
      const m = (lo + hi) >>> 1;
      if (a[m] === x) return String(m);
      if (a[lo] <= a[m]) {
        if (a[lo] <= x && x < a[m]) hi = m - 1; else lo = m + 1;
      } else {
        if (a[m] < x && x <= a[hi]) lo = m + 1; else hi = m - 1;
      }
    }
    return '-1';
  },
  gen(rng) {
    const cases = ['1 1\n1\n', '2 1\n3 1\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70), sorted = rng.distinctArr(n, -200, 200).sort((x, y) => x - y);
      const rot = rng.int(0, n - 1), a = sorted.slice(rot).concat(sorted.slice(0, rot));
      cases.push(`${n} ${c % 2 === 0 ? rng.pick(a) : 999}\n${a.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'capacity-to-ship-packages',
  title: 'Capacity to Ship Packages Within D Days',
  titleVi: 'Tải trọng tàu nhỏ nhất giao hàng trong D ngày',
  difficulty: 'Medium',
  topic: 'Binary Search',
  tags: ['binary-search', 'greedy'],
  statementEn: 'Packages on a conveyor belt have weights w[0..n-1] and must be shipped in exact belt order within D days. Find the least ship weight capacity required.',
  statementVi: 'Các kiện hàng trên băng chuyền có khối lượng w[0..n-1] phải được chở theo đúng thứ tự trong tối đa D ngày. Tìm tải trọng tàu nhỏ nhất cần thiết.',
  inputFormatEn: 'Line 1: n and D.\nLine 2: n positive integers w[0..n-1].',
  inputFormatVi: 'Dòng 1: n và D.\nDòng 2: n số nguyên dương w[0..n-1].',
  outputFormatEn: 'Minimum ship capacity.',
  outputFormatVi: 'Tải trọng nhỏ nhất.',
  constraints: '1 <= D <= n <= 2 * 10^5\n1 <= w[i] <= 10^6',
  examples: [{ input: '10 5\n1 2 3 4 5 6 7 8 9 10\n' }, { input: '6 3\n3 2 2 4 1 4\n' }],
  hintsEn: ['Binary search capacity C in [max(w), sum(w)].', 'Greedily pack consecutive items per day to count daysNeeded(C) <= D.'],
  hintsVi: ['Chặt nhị phân tải trọng C trên đoạn [max(w), sum(w)].', 'Gom tham lam theo thứ tự để kiểm tra số ngày cần dùng có <= D hay không.'],
  targetComplexity: { time: 'O(n log(sum W))', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], D = t[1], w = t.slice(2, 2 + n);
    let lo = Math.max(...w), hi = w.reduce((a, b) => a + b, 0);
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      let days = 1, cur = 0;
      for (const x of w) { if (cur + x > mid) { days++; cur = x; } else cur += x; }
      if (days <= D) hi = mid; else lo = mid + 1;
    }
    return String(lo);
  },
  gen(rng) {
    const cases = ['4 1\n5 5 5 5\n', '4 4\n5 8 2 9\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70), D = rng.int(1, n);
      cases.push(`${n} ${D}\n${rng.arr(n, 1, 200).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'aggressive-cows-max-min-distance',
  title: 'Maximize Minimum Distance Between K Placements',
  titleVi: 'Đặt K trạm sao cho khoảng cách gần nhất là lớn nhất',
  difficulty: 'Medium',
  topic: 'Binary Search',
  tags: ['binary-search', 'greedy', 'sorting'],
  statementEn: 'Given n distinct coordinates x[0..n-1] on a line and integer k (2 <= k <= n), choose k coordinates so that the minimum distance between any two chosen coordinates is maximized.',
  statementVi: 'Cho n tọa độ phân biệt x[0..n-1] trên trục số và số nguyên k (2 <= k <= n). Chọn k tọa độ sao cho khoảng cách nhỏ nhất giữa hai tọa độ bất kỳ được chọn là lớn nhất.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n distinct integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên phân biệt.',
  outputFormatEn: 'Maximum achievable minimum separation.',
  outputFormatVi: 'Khoảng cách nhỏ nhất cực đại đạt được.',
  constraints: '2 <= k <= n <= 2 * 10^5\n0 <= x[i] <= 10^9',
  examples: [{ input: '5 3\n1 2 8 4 9\n' }, { input: '6 2\n5 4 3 2 1 1000000000\n' }],
  hintsEn: ['Sort coordinates first; binary search separation d in [1, x[n-1] - x[0]].', 'Greedily place the first item at x[0] and each next item at the earliest x[i] >= last + d.'],
  hintsVi: ['Sắp xếp tọa độ tăng dần rồi chặt nhị phân khoảng cách d trên [1, x[n-1] - x[0]].', 'Đặt tham lam từ x[0], mỗi bước chọn vị trí đầu tiên >= vị_trí_trước + d.'],
  targetComplexity: { time: 'O(n log X)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], k = t[1], x = t.slice(2, 2 + n).sort((a, b) => a - b);
    let lo = 1, hi = x[n - 1] - x[0];
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      let cnt = 1, last = x[0];
      for (let i = 1; i < n; i++) if (x[i] - last >= mid) { cnt++; last = x[i]; }
      if (cnt >= k) lo = mid; else hi = mid - 1;
    }
    return String(lo);
  },
  gen(rng) {
    const cases = ['2 2\n0 100\n', '4 4\n10 20 30 40\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70), k = rng.int(2, n);
      cases.push(`${n} ${k}\n${rng.distinctArr(n, 0, 1000).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'split-array-largest-sum',
  title: 'Split Array Largest Sum',
  titleVi: 'Chia mảng thành K đoạn cực tiểu hóa tổng lớn nhất',
  difficulty: 'Hard',
  topic: 'Binary Search',
  tags: ['binary-search', 'dp', 'greedy'],
  statementEn: 'Split an array of n non-negative integers into k non-empty contiguous subarrays so that the largest sum among these k subarrays is minimized.',
  statementVi: 'Chia mảng n số nguyên không âm thành k đoạn liên tiếp khác rỗng sao cho tổng lớn nhất trong k đoạn này là nhỏ nhất có thể.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Minimized largest subarray sum (64-bit integer).',
  outputFormatVi: 'Giá trị nhỏ nhất của tổng đoạn lớn nhất.',
  constraints: '1 <= k <= n <= 2 * 10^5\n0 <= a[i] <= 10^9',
  examples: [{ input: '5 2\n7 2 5 10 8\n' }, { input: '5 2\n1 2 3 4 5\n' }],
  hintsEn: ['Binary search bound M in [max(a), sum(a)].', 'Count minimum contiguous segments needed when no segment exceeds M; valid iff segments <= k.'],
  hintsVi: ['Chặt nhị phân ngưỡng M trên đoạn [max(a), sum(a)].', 'Đếm số đoạn liên tiếp ít nhất cần chia sao cho không đoạn nào vượt M; hợp lệ khi số đoạn <= k.'],
  targetComplexity: { time: 'O(n log(sum A))', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp), n = Number(t[0]), k = Number(t[1]);
    const a = t.slice(2, 2 + n).map(BigInt);
    let lo = 0n, hi = 0n;
    for (const x of a) { if (x > lo) lo = x; hi += x; }
    while (lo < hi) {
      const mid = (lo + hi) >> 1n;
      let parts = 1, cur = 0n;
      for (const x of a) { if (cur + x > mid) { parts++; cur = x; } else cur += x; }
      if (parts <= k) hi = mid; else lo = mid + 1n;
    }
    return String(lo);
  },
  gen(rng) {
    const cases = ['3 3\n0 0 0\n', '4 2\n1000000000 1000000000 1000000000 1000000000\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 70), k = rng.int(1, n);
      cases.push(`${n} ${k}\n${rng.arr(n, 0, 500).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'median-of-two-sorted-arrays-doubled',
  title: 'Median of Two Sorted Arrays (Doubled)',
  titleVi: 'Trung vị của hai mảng đã sắp xếp (Nhân đôi)',
  difficulty: 'Hard',
  topic: 'Binary Search',
  tags: ['binary-search', 'divide-and-conquer'],
  statementEn: 'Given two sorted arrays A (size n) and B (size m) with n + m >= 1, compute TWICE the median of their combined sorted sequence (so the output is always an exact integer) in O(log(min(n, m))) time.',
  statementVi: 'Cho hai mảng không giảm A (cỡ n) và B (cỡ m) với n + m >= 1. Tính HAI LẦN trung vị của dãy gộp (kết quả luôn là số nguyên chính xác) trong thời gian O(log(min(n, m))).',
  inputFormatEn: 'Line 1: n and m.\nLine 2: n integers of A (blank line or omitted if n=0 — tokens follow sequentially).\nNext: m integers of B.',
  inputFormatVi: 'Dòng 1: n và m.\nTiếp theo: n số nguyên của A rồi đến m số nguyên của B.',
  outputFormatEn: 'Exact integer equal to 2 * median.',
  outputFormatVi: 'Số nguyên chính xác bằng 2 * trung_vị.',
  constraints: '0 <= n, m <= 10^5, n + m >= 1\n-10^8 <= A[i], B[j] <= 10^8',
  examples: [{ input: '2 1\n1 3\n2\n' }, { input: '2 2\n1 2\n3 4\n' }],
  hintsEn: ['Binary search partition i in the shorter array A so i + j == floor((n + m + 1) / 2).', 'Valid cut satisfies A[i-1] <= B[j] and B[j-1] <= A[i].'],
  hintsVi: ['Chặt nhị phân vách ngăn i trên mảng ngắn hơn sao cho i + j == floor((n + m + 1) / 2).', 'Vách hợp lệ khi max_trái <= min_phải ở cả hai mảng.'],
  targetComplexity: { time: 'O(log(min(n, m)))', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const all = t.slice(2, 2 + n + m).sort((a, b) => a - b);
    const L = all.length;
    return L % 2 === 1 ? String(2 * all[L >> 1]) : String(all[(L >> 1) - 1] + all[L >> 1]);
  },
  gen(rng) {
    const cases = ['0 3\n\n1 2 3\n', '4 0\n2 4 6 8\n\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(1, 40), m = rng.int(1, 40);
      const a = rng.arr(n, -100, 100).sort((x, y) => x - y);
      const b = rng.arr(m, -100, 100).sort((x, y) => x - y);
      cases.push(`${n} ${m}\n${a.join(' ')}\n${b.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'kth-smallest-pair-distance',
  title: 'K-th Smallest Pair Distance',
  titleVi: 'Khoảng cách cặp phần tử nhỏ thứ K',
  difficulty: 'Hard',
  topic: 'Binary Search',
  tags: ['binary-search', 'two-pointers', 'sorting'],
  statementEn: 'Given n integers a[0..n-1] and integer k (1 <= k <= n*(n-1)/2), find the k-th smallest absolute difference |a[i] - a[j]| among all pairs 0 <= i < j < n.',
  statementVi: 'Cho n số nguyên a[0..n-1] và k (1 <= k <= n*(n-1)/2). Tìm khoảng cách tuyệt đối |a[i] - a[j]| nhỏ thứ k trong tất cả các cặp chỉ số 0 <= i < j < n.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'k-th smallest pair distance.',
  outputFormatVi: 'Khoảng cách cặp nhỏ thứ k.',
  constraints: '2 <= n <= 10^5\n1 <= k <= n*(n-1)/2\n0 <= a[i] <= 10^6',
  examples: [{ input: '3 1\n1 3 1\n' }, { input: '3 3\n1 6 1\n' }],
  hintsEn: ['Sort a[], then binary search distance d in [0, a[n-1] - a[0]].', 'Count pairs with a[r] - a[l] <= d in O(n) using two pointers.'],
  hintsVi: ['Sắp xếp mảng a[], sau đó chặt nhị phân khoảng cách d trên đoạn [0, a[n-1] - a[0]].', 'Đếm số cặp thỏa a[r] - a[l] <= d trong O(n) bằng hai con trỏ.'],
  targetComplexity: { time: 'O(n log n + n log W)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp), n = Number(t[0]), k = BigInt(t[1]);
    const a = t.slice(2, 2 + n).map(Number).sort((x, y) => x - y);
    let lo = 0, hi = a[n - 1] - a[0];
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      let l = 0, cnt = 0n;
      for (let r = 0; r < n; r++) {
        while (a[r] - a[l] > mid) l++;
        cnt += BigInt(r - l);
      }
      if (cnt >= k) hi = mid; else lo = mid + 1;
    }
    return String(lo);
  },
  gen(rng) {
    const cases = ['2 1\n5 5\n', '4 6\n1 10 20 30\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 60), total = (n * (n - 1)) / 2, k = rng.int(1, total);
      cases.push(`${n} ${k}\n${rng.arr(n, 0, 300).join(' ')}\n`);
    }
    return cases;
  },
});

// ============================================================================
// TOPIC 6: Linked List (10 problems: 65..74)
// ============================================================================

def({
  slug: 'reverse-linked-list',
  title: 'Reverse Singly Linked List',
  titleVi: 'Đảo ngược danh sách liên kết đơn',
  difficulty: 'Easy',
  topic: 'Linked List',
  tags: ['linked-list', 'two-pointers'],
  statementEn: 'Construct a singly linked list from n integers, reverse its pointers in O(1) extra space, and print the resulting list values (or EMPTY if n == 0).',
  statementVi: 'Dựng danh sách liên kết đơn gồm n phần tử, đảo ngược chiều liên kết tại chỗ và in dãy giá trị kết quả (hoặc in EMPTY nếu n == 0).',
  inputFormatEn: 'Line 1: n.\nLine 2 (if n > 0): n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2 (nếu n > 0): n số nguyên.',
  outputFormatEn: 'Space-separated values, or EMPTY.',
  outputFormatVi: 'Các giá trị cách nhau bởi dấu cách, hoặc EMPTY.',
  constraints: '0 <= n <= 10^5\n-10^9 <= v[i] <= 10^9',
  examples: [{ input: '5\n1 2 3 4 5\n' }, { input: '0\n' }],
  hintsEn: ['Maintain prev = null and cur = head; save next = cur.next, set cur.next = prev, advance.', 'Handle n == 0 cleanly.'],
  hintsVi: ['Duy trì hai con trỏ prev = null, cur = head; lưu next = cur.next, đảo cur.next = prev rồi tiến lên.', 'Xử lý riêng trường hợp danh sách rỗng n == 0.'],
  targetComplexity: { time: 'O(n)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    return n === 0 ? 'EMPTY' : t.slice(1, 1 + n).reverse().join(' ');
  },
  gen(rng) {
    const cases = ['1\n42\n', '2\n1 2\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 60);
      cases.push(`${n}\n${rng.arr(n, -100, 100).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'merge-two-sorted-lists',
  title: 'Merge Two Sorted Linked Lists',
  titleVi: 'Trộn hai danh sách liên kết không giảm',
  difficulty: 'Easy',
  topic: 'Linked List',
  tags: ['linked-list', 'two-pointers'],
  statementEn: 'Merge two sorted linked lists of lengths n and m into one sorted list by splicing nodes. Print EMPTY if both lists are empty.',
  statementVi: 'Trộn hai danh sách liên kết không giảm độ dài n và m thành một danh sách không giảm duy nhất. In EMPTY nếu cả hai cùng rỗng.',
  inputFormatEn: 'Line 1: n and m.\nRemaining tokens: n sorted integers of list 1 followed by m sorted integers of list 2.',
  inputFormatVi: 'Dòng 1: n và m.\nTiếp theo: n số không giảm của danh sách 1 và m số không giảm của danh sách 2.',
  outputFormatEn: 'Merged sorted values, or EMPTY.',
  outputFormatVi: 'Dãy sau khi trộn, hoặc EMPTY.',
  constraints: '0 <= n, m <= 10^5',
  examples: [{ input: '3 3\n1 2 4\n1 3 4\n' }, { input: '0 0\n' }],
  hintsEn: ['Use a dummy head node and attach the smaller of l1 and l2 at each step.', 'Attach whichever non-empty tail remains at the end.'],
  hintsVi: ['Dùng nút giả (dummy head) nối dần nút có giá trị nhỏ hơn giữa l1 và l2.', 'Nối phần đuôi còn dư vào cuối danh sách.'],
  targetComplexity: { time: 'O(n + m)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    if (n + m === 0) return 'EMPTY';
    return t.slice(2, 2 + n + m).sort((a, b) => a - b).join(' ');
  },
  gen(rng) {
    const cases = ['0 2\n5 9\n', '3 0\n1 2 3\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(1, 35), m = rng.int(1, 35);
      cases.push(`${n} ${m}\n${rng.arr(n, -50, 50).sort((a, b) => a - b).join(' ')}\n${rng.arr(m, -50, 50).sort((a, b) => a - b).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'middle-node-linked-list',
  title: 'Middle Suffix of Linked List',
  titleVi: 'Nửa sau tính từ nút giữa danh sách liên kết',
  difficulty: 'Easy',
  topic: 'Linked List',
  tags: ['linked-list', 'fast-slow-pointers'],
  statementEn: 'Given a non-empty linked list of n nodes, find the middle node (the second middle node at 0-based index floor(n / 2) if n is even) using fast/slow pointers and print values from the middle node to the tail.',
  statementVi: 'Cho danh sách liên kết gồm n nút (n >= 1). Dùng con trỏ nhanh/chậm tìm nút giữa (nếu n chẵn lấy nút giữa thứ hai tại chỉ số floor(n / 2)) và in dãy giá trị từ nút đó đến cuối.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Space-separated values from middle to end.',
  outputFormatVi: 'Các giá trị từ nút giữa tới cuối.',
  constraints: '1 <= n <= 10^5',
  examples: [{ input: '5\n1 2 3 4 5\n' }, { input: '6\n1 2 3 4 5 6\n' }],
  hintsEn: ['Advance slow by 1 step and fast by 2 steps while fast != null && fast.next != null.', 'When the loop finishes, slow points directly at index floor(n / 2).'],
  hintsVi: ['Cho slow tiến 1 bước và fast tiến 2 bước chừng nào fast != null && fast.next != null.', 'Khi dừng vòng lặp, slow trỏ đúng vào vị trí floor(n / 2).'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    return t.slice(1 + Math.floor(n / 2), 1 + n).join(' ');
  },
  gen(rng) {
    const cases = ['1\n9\n', '2\n4 8\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 60);
      cases.push(`${n}\n${rng.arr(n, 1, 100).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'floyd-cycle-entry-detection',
  title: 'Linked List Cycle Entry (Floyd Tortoise & Hare)',
  titleVi: 'Tìm nút bắt đầu chu trình (Thuật toán Floyd)',
  difficulty: 'Medium',
  topic: 'Linked List',
  tags: ['linked-list', 'fast-slow-pointers'],
  statementEn: 'Given n nodes indexed 0..n-1 where each node i has explicit next-pointer next[i] (-1 for null), traverse starting from head node 0 using O(1) memory (Floyd cycle detection) and output the 0-based index of the first node on the cycle, or -1 if the path terminates at -1.',
  statementVi: 'Cho n nút đánh số 0..n-1 với con trỏ kế tiếp next[i] (-1 là null). Bắt đầu từ nút đầu 0 với bộ nhớ phụ O(1) (thuật toán Floyd), hãy tìm chỉ số nút đầu tiên thuộc chu trình, hoặc in -1 nếu danh sách kết thúc tại -1.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers next[0..n-1] (each in [-1, n-1]).',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên next[0..n-1] (thuộc [-1, n-1]).',
  outputFormatEn: '0-based cycle entry node index, or -1.',
  outputFormatVi: 'Chỉ số nút vào chu trình (0-based), hoặc -1.',
  constraints: '1 <= n <= 2 * 10^5',
  examples: [{ input: '4\n1 2 3 1\n' }, { input: '3\n1 2 -1\n' }],
  hintsEn: ['Phase 1: advance slow = next[slow], fast = next[next[fast]] until they meet or hit -1.', 'Phase 2: reset ptr = 0 and step both ptr and slow by 1 until ptr == slow — that node is the cycle entry!'],
  hintsVi: ['Pha 1: cho slow đi 1 bước, fast đi 2 bước đến khi gặp nhau hoặc chạm -1.', 'Pha 2: đưa một con trỏ về 0 rồi cùng tiến từng bước với slow cho tới khi chạm nhau tại điểm vào chu trình.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], nx = t.slice(1, 1 + n);
    let slow = 0, fast = 0;
    while (true) {
      slow = slow === -1 ? -1 : nx[slow];
      fast = fast === -1 || nx[fast] === -1 ? -1 : nx[nx[fast]];
      if (fast === -1 || slow === fast) break;
    }
    if (fast === -1) return '-1';
    let p = 0;
    while (p !== slow) { p = nx[p]; slow = nx[slow]; }
    return String(p);
  },
  gen(rng) {
    const cases = ['1\n0\n', '1\n-1\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(4, 50);
      const order = [0, ...rng.shuffle([...Array(n - 1)].map((_, i) => i + 1))];
      const nx = new Array(n).fill(-1);
      for (let i = 0; i < n - 1; i++) nx[order[i]] = order[i + 1];
      if (c % 2 === 0) nx[order[n - 1]] = order[rng.int(0, n - 1)];
      cases.push(`${n}\n${nx.join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'remove-nth-node-from-end',
  title: 'Remove K-th Node From End of List',
  titleVi: 'Xóa nút thứ K tính từ cuối danh sách',
  difficulty: 'Medium',
  topic: 'Linked List',
  tags: ['linked-list', 'two-pointers'],
  statementEn: 'Given n node values and k (1 <= k <= n), remove the k-th node from the end in a single pass and print remaining values (or EMPTY if the list becomes empty).',
  statementVi: 'Cho danh sách gồm n nút và số nguyên k (1 <= k <= n). Xóa nút thứ k tính từ cuối trong một lượt duyệt và in dãy còn lại (hoặc EMPTY nếu rỗng).',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Remaining list values, or EMPTY.',
  outputFormatVi: 'Dãy giá trị còn lại, hoặc EMPTY.',
  constraints: '1 <= k <= n <= 10^5',
  examples: [{ input: '5 2\n1 2 3 4 5\n' }, { input: '1 1\n1\n' }],
  hintsEn: ['Advance a lead pointer k steps ahead of a lag pointer starting from a dummy head.', 'Move both together until lead reaches the tail, then unlink lag.next.'],
  hintsVi: ['Cho con trỏ trước tiến trước k bước so với con trỏ sau xuất phát từ nút giả (dummy).', 'Di chuyển song song đến cuối rồi bỏ liên kết lag.next.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], k = t[1], a = t.slice(2, 2 + n);
    a.splice(n - k, 1);
    return a.length ? a.join(' ') : 'EMPTY';
  },
  gen(rng) {
    const cases = ['2 2\n10 20\n', '2 1\n10 20\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 60), k = rng.int(1, n);
      cases.push(`${n} ${k}\n${rng.arr(n, -50, 50).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'reorder-linked-list-alternating',
  title: 'Reorder Linked List (L0, Ln-1, L1, Ln-2, ...)',
  titleVi: 'Sắp xếp đan xen đầu-cuối danh sách liên kết',
  difficulty: 'Medium',
  topic: 'Linked List',
  tags: ['linked-list', 'two-pointers'],
  statementEn: 'Reorder a list L0 -> L1 -> ... -> Ln-1 into L0 -> Ln-1 -> L1 -> Ln-2 -> L2 -> ... in O(1) extra space.',
  statementVi: 'Sắp xếp lại danh sách L0 -> L1 -> ... -> Ln-1 thành L0 -> Ln-1 -> L1 -> Ln-2 -> L2 -> ... với bộ nhớ phụ O(1).',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Reordered n integers.',
  outputFormatVi: 'n số nguyên sau khi đan xen.',
  constraints: '1 <= n <= 10^5',
  examples: [{ input: '4\n1 2 3 4\n' }, { input: '5\n1 2 3 4 5\n' }],
  hintsEn: ['1) Find middle via fast/slow; 2) Reverse the second half; 3) Interleave nodes of the two halves.', 'All three steps run in O(n) time and O(1) memory.'],
  hintsVi: ['1) Tìm điểm giữa; 2) Đảo ngược nửa sau; 3) Trộn xen kẽ hai nửa danh sách.', 'Cả ba bước đều tốn O(n) thời gian và O(1) bộ nhớ phụ.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], a = t.slice(1, 1 + n);
    const out = [];
    let l = 0, r = n - 1;
    while (l <= r) { out.push(a[l++]); if (l <= r) out.push(a[r--]); }
    return out.join(' ');
  },
  gen(rng) {
    const cases = ['1\n7\n', '2\n1 9\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 60);
      cases.push(`${n}\n${rng.arr(n, 1, 99).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'add-two-numbers-reverse-lists',
  title: 'Add Two Numbers (Reverse-Order Digit Lists)',
  titleVi: 'Cộng hai số lớn biểu diễn bằng danh sách chữ số ngược',
  difficulty: 'Medium',
  topic: 'Linked List',
  tags: ['linked-list', 'math'],
  statementEn: 'Two non-negative integers are stored in reverse digit order (least significant digit first) in lists of lengths n and m. Output the sum in the same reverse digit order.',
  statementVi: 'Hai số nguyên không âm được lưu theo thứ tự chữ số ngược (hàng đơn vị đứng đầu) có độ dài n và m. Tính tổng và in ra theo đúng thứ tự chữ số ngược.',
  inputFormatEn: 'Line 1: n and m.\nLine 2: n digits (0..9).\nLine 3: m digits (0..9).',
  inputFormatVi: 'Dòng 1: n và m.\nDòng 2: n chữ số.\nDòng 3: m chữ số.',
  outputFormatEn: 'Space-separated digits of sum in reverse order.',
  outputFormatVi: 'Các chữ số của tổng theo thứ tự ngược.',
  constraints: '1 <= n, m <= 10^5',
  examples: [{ input: '3 3\n2 4 3\n5 6 4\n' }, { input: '7 4\n9 9 9 9 9 9 9\n9 9 9 9\n' }],
  hintsEn: ['Walk both lists simultaneously maintaining carry = Math.floor(sum / 10).', 'Do not forget to append a final node if carry == 1 after both lists end!'],
  hintsVi: ['Duyệt đồng thời hai danh sách kèm biến nhớ carry = sum / 10.', 'Đừng quên thêm nút cuối nếu kết thúc duyệt vẫn còn carry == 1!'],
  targetComplexity: { time: 'O(max(n, m))', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const a = t.slice(2, 2 + n), b = t.slice(2 + n, 2 + n + m);
    const out = [];
    let carry = 0;
    for (let i = 0; i < Math.max(n, m) || carry; i++) {
      const s = (a[i] || 0) + (b[i] || 0) + carry;
      out.push(s % 10);
      carry = Math.floor(s / 10);
    }
    return out.join(' ');
  },
  gen(rng) {
    const cases = ['1 1\n0\n0\n', '1 1\n5\n5\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(2, 40), m = rng.int(2, 40);
      const mk = (L) => [...rng.arr(L - 1, 0, 9), rng.int(1, 9)];
      cases.push(`${n} ${m}\n${mk(n).join(' ')}\n${mk(m).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'lru-cache-doubly-linked-list',
  title: 'LRU Cache O(1) Operations',
  titleVi: 'Bộ nhớ đệm LRU (Danh sách liên kết đôi + Bảng băm)',
  difficulty: 'Medium',
  topic: 'Linked List',
  tags: ['linked-list', 'hash-table', 'design'],
  statementEn: 'Design an LRU Cache of positive capacity C supporting q operations:\n- PUT key val: insert/update key and mark most-recently-used (evicting least-recently-used if over capacity)\n- GET key: print val (marking MRU) or -1 if absent.',
  statementVi: 'Thiết kế bộ nhớ đệm LRU sức chứa C hỗ trợ q thao tác O(1):\n- PUT key val: thêm/cập nhật khóa và đánh dấu vừa dùng (đuổi khóa ít dùng gần đây nhất nếu đầy)\n- GET key: in giá trị của khóa (cập nhật vừa dùng) hoặc -1 nếu không có.',
  inputFormatEn: 'Line 1: C and q.\nNext q lines: PUT k v or GET k.',
  inputFormatVi: 'Dòng 1: C và q.\nq dòng tiếp theo: PUT k v hoặc GET k.',
  outputFormatEn: 'One line per GET operation.',
  outputFormatVi: 'Mỗi truy vấn GET in kết quả trên một dòng.',
  constraints: '1 <= C <= 10^4, 1 <= q <= 10^5\n0 <= key, val <= 10^6',
  examples: [{ input: '2 9\nPUT 1 1\nPUT 2 2\nGET 1\nPUT 3 3\nGET 2\nPUT 4 4\nGET 1\nGET 3\nGET 4\n' }],
  hintsEn: ['Combine a hash map key -> Node with an intrusive doubly linked list ordered from MRU to LRU.', 'Updating an existing key moves its node to the head without evicting anything.'],
  hintsVi: ['Kết hợp bảng băm key -> Node với danh sách liên kết đôi xếp từ mới dùng nhất tới cũ nhất.', 'Cập nhật khóa đã có chỉ đưa nút lên đầu danh sách chứ không đuổi phần tử khác.'],
  targetComplexity: { time: 'O(q)', space: 'O(C)' },
  solve(inp) {
    const ls = lines(inp);
    const [C, q] = ls[0].trim().split(/\s+/).map(Number);
    const map = new Map();
    const out = [];
    for (let i = 1; i <= q; i++) {
      const p = ls[i].trim().split(/\s+/);
      if (p[0] === 'GET') {
        const k = Number(p[1]);
        if (!map.has(k)) out.push('-1');
        else { const v = map.get(k); map.delete(k); map.set(k, v); out.push(String(v)); }
      } else {
        const k = Number(p[1]), v = Number(p[2]);
        if (map.has(k)) map.delete(k);
        map.set(k, v);
        if (map.size > C) map.delete(map.keys().next().value);
      }
    }
    return out.join('\n');
  },
  gen(rng) {
    const cases = [];
    for (let c = 0; c < 10; c++) {
      const C = rng.int(1, 6), q = rng.int(8, 35);
      const ops = [];
      let gets = 0;
      for (let i = 0; i < q; i++) {
        if (rng.next() < 0.55) ops.push(`PUT ${rng.int(1, 9)} ${rng.int(10, 99)}`);
        else { ops.push(`GET ${rng.int(1, 9)}`); gets++; }
      }
      if (!gets) ops.push('GET 1');
      cases.push(`${C} ${ops.length}\n${ops.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'merge-k-sorted-lists',
  title: 'Merge K Sorted Lists',
  titleVi: 'Trộn K danh sách đã sắp xếp',
  difficulty: 'Hard',
  topic: 'Linked List',
  tags: ['linked-list', 'heap', 'divide-and-conquer'],
  statementEn: 'Given k sorted lists (each preceded by its length len_i), merge all elements into one sorted sequence in O(N log k) time. Print EMPTY if total elements N == 0.',
  statementVi: 'Cho k danh sách không giảm (mỗi dòng bắt đầu bởi độ dài len_i rồi đến len_i số nguyên). Trộn toàn bộ thành một dãy không giảm trong O(N log k). Nếu tổng số phần tử bằng 0, in EMPTY.',
  inputFormatEn: 'Line 1: k.\nNext k lines: len_i followed by len_i non-decreasing integers.',
  inputFormatVi: 'Dòng 1: k.\nk dòng tiếp theo: len_i theo sau bởi len_i số không giảm.',
  outputFormatEn: 'Merged sorted elements, or EMPTY.',
  outputFormatVi: 'Dãy sau khi trộn, hoặc EMPTY.',
  constraints: '0 <= k <= 10^4, sum(len_i) <= 2 * 10^5',
  examples: [{ input: '3\n3 1 4 5\n3 1 3 4\n2 2 6\n' }, { input: '2\n0\n0\n' }],
  hintsEn: ['Push the head of each non-empty list into a min-heap of size <= k, or merge lists pairwise via divide-and-conquer.', 'Avoid sequential two-way merging into an accumulator which degrades to O(N * k).'],
  hintsVi: ['Đưa đầu mỗi danh sách khác rỗng vào Min-Heap cỡ <= k, hoặc trộn chia để trị theo cặp.', 'Không gộp tuần tự từng danh sách vào mảng tích lũy vì sẽ suy biến thành O(N * k).'],
  targetComplexity: { time: 'O(N log k)', space: 'O(k)' },
  solve(inp) {
    const t = tok(inp).map(Number), k = t[0];
    const all = [];
    let p = 1;
    for (let i = 0; i < k; i++) { const len = t[p++]; for (let j = 0; j < len; j++) all.push(t[p++]); }
    return all.length ? all.sort((a, b) => a - b).join(' ') : 'EMPTY';
  },
  gen(rng) {
    const cases = ['0\n', '3\n0\n2 -5 5\n0\n'];
    for (let c = 0; c < 8; c++) {
      const k = rng.int(2, 10);
      const rows = Array.from({ length: k }, () => {
        const len = rng.int(0, 12);
        const arr = rng.arr(len, -50, 50).sort((a, b) => a - b);
        return len ? `${len} ${arr.join(' ')}` : '0';
      });
      cases.push(`${k}\n${rows.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'reverse-nodes-in-k-group',
  title: 'Reverse Nodes in K-Group',
  titleVi: 'Đảo ngược danh sách theo từng nhóm K nút',
  difficulty: 'Hard',
  topic: 'Linked List',
  tags: ['linked-list'],
  statementEn: 'Given n list elements and integer k (1 <= k <= n), reverse the nodes of the list k at a time; if the final group has fewer than k nodes, leave its order unchanged.',
  statementVi: 'Cho danh sách gồm n phần tử và số nguyên k (1 <= k <= n). Đảo ngược từng cụm liên tiếp gồm đúng k nút; nếu cụm cuối còn ít hơn k nút thì giữ nguyên thứ tự cụm đó.',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'n space-separated integers.',
  outputFormatVi: 'n số nguyên sau khi đảo theo nhóm k.',
  constraints: '1 <= k <= n <= 10^5',
  examples: [{ input: '5 2\n1 2 3 4 5\n' }, { input: '5 3\n1 2 3 4 5\n' }],
  hintsEn: ['Verify k nodes remain ahead before reversing each block in-place.', 'Reconnect groupPrev.next to the new block head and advance groupPrev to the old block head.'],
  hintsVi: ['Kiểm tra còn đủ k nút phía trước rồi mới đảo con trỏ tại chỗ của khối đó.', 'Nối đuôi khối trước vào đầu mới của khối hiện tại rồi tiến sang khối kế tiếp.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], k = t[1], a = t.slice(2, 2 + n);
    for (let i = 0; i + k <= n; i += k) {
      let l = i, r = i + k - 1;
      while (l < r) { const tmp = a[l]; a[l++] = a[r]; a[r--] = tmp; }
    }
    return a.join(' ');
  },
  gen(rng) {
    const cases = ['4 1\n1 2 3 4\n', '4 4\n1 2 3 4\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(3, 60), k = rng.int(1, n);
      cases.push(`${n} ${k}\n${rng.arr(n, 1, 99).join(' ')}\n`);
    }
    return cases;
  },
});

// ============================================================================
// TOPIC 7: Trees & BST (14 problems: 75..88)
// Standard tree encoding: n (0 = empty, else root = 1), followed by n lines: val left right (0 = null)
// ============================================================================

function parseBinTree(tokens, offset = 0) {
  const n = Number(tokens[offset++]);
  const val = new Int32Array(n + 1), L = new Int32Array(n + 1), R = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    val[i] = Number(tokens[offset++]);
    L[i] = Number(tokens[offset++]);
    R[i] = Number(tokens[offset++]);
  }
  return { n, val, L, R, nextOffset: offset };
}

function genRandomBinTree(rng, n, lo = -30, hi = 30) {
  if (n === 0) return '0\n';
  const linesOut = [`${n}`];
  let nextFree = 2;
  const q = [1];
  const L = new Int32Array(n + 1), R = new Int32Array(n + 1);
  while (q.length && nextFree <= n) {
    const idx = rng.int(0, q.length - 1);
    const u = q[idx];
    q.splice(idx, 1);
    if (nextFree <= n && (rng.next() < 0.75 || q.length === 0)) { L[u] = nextFree; q.push(nextFree++); }
    if (nextFree <= n && (rng.next() < 0.75 || q.length === 0)) { R[u] = nextFree; q.push(nextFree++); }
  }
  for (let i = 1; i <= n; i++) linesOut.push(`${rng.int(lo, hi)} ${L[i]} ${R[i]}`);
  return `${linesOut.join('\n')}\n`;
}

def({
  slug: 'maximum-depth-binary-tree',
  title: 'Maximum Depth of Binary Tree',
  titleVi: 'Chiều cao tối đa của cây nhị phân',
  difficulty: 'Easy',
  topic: 'Trees & BST',
  tags: ['tree', 'dfs', 'bfs'],
  statementEn: 'Given a binary tree of n nodes (1..n, root = 1; 0 denotes null child; n = 0 means empty tree), compute the maximum number of nodes along any path from root to leaf.',
  statementVi: 'Cho cây nhị phân gồm n nút (1..n, gốc là 1; con bằng 0 nghĩa là null; n = 0 là cây rỗng). Tính số nút tối đa trên một đường đi từ gốc tới lá.',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right (0 for null).',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right (0 là null).',
  outputFormatEn: 'Maximum depth.',
  outputFormatVi: 'Chiều cao tối đa.',
  constraints: '0 <= n <= 10^5',
  examples: [{ input: '5\n3 2 3\n9 0 0\n20 4 5\n15 0 0\n7 0 0\n' }, { input: '0\n' }],
  hintsEn: ['depth(0) = 0; depth(u) = 1 + max(depth(left[u]), depth(right[u])).', 'Use iterative DFS/BFS if tree height can approach 10^5 to avoid call-stack overflow.'],
  hintsVi: ['depth(0) = 0; depth(u) = 1 + max(depth(left[u]), depth(right[u])).', 'Dùng BFS hoặc DFS khử đệ quy khi cây suy biến sâu tới 10^5.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const { n, L, R } = parseBinTree(tok(inp));
    if (n === 0) return '0';
    let best = 0;
    const st = [[1, 1]];
    while (st.length) {
      const [u, d] = st.pop();
      if (d > best) best = d;
      if (L[u]) st.push([L[u], d + 1]);
      if (R[u]) st.push([R[u], d + 1]);
    }
    return String(best);
  },
  gen(rng) {
    return ['1\n10 0 0\n', ...Array.from({ length: 9 }, () => genRandomBinTree(rng, rng.int(2, 35)))];
  },
});

def({
  slug: 'diameter-of-binary-tree',
  title: 'Diameter of Binary Tree',
  titleVi: 'Đường kính của cây nhị phân',
  difficulty: 'Easy',
  topic: 'Trees & BST',
  tags: ['tree', 'dfs'],
  statementEn: 'Compute the diameter of a binary tree: the maximum number of EDGES on the simple path between any two nodes in the tree (0 if n <= 1).',
  statementVi: 'Tính đường kính của cây nhị phân: số CẠNH lớn nhất trên đường đi đơn giữa hai nút bất kỳ trong cây (bằng 0 nếu n <= 1).',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right.',
  outputFormatEn: 'Maximum edge length between two nodes.',
  outputFormatVi: 'Số cạnh trên đường kính.',
  constraints: '0 <= n <= 10^5',
  examples: [{ input: '5\n1 2 3\n2 4 5\n3 0 0\n4 0 0\n5 0 0\n' }, { input: '2\n1 2 0\n2 0 0\n' }],
  hintsEn: ['At every node u, the longest path whose highest point is u has length height(left) + height(right).', 'Compute bottom-up heights in postorder and track global maximum.'],
  hintsVi: ['Tại mỗi nút u, đường dài nhất vắt qua u có độ dài height(left) + height(right).', 'Tính chiều cao từ dưới lên theo duyệt hậu thứ tự và cập nhật cực đại.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const { n, L, R } = parseBinTree(tok(inp));
    if (n <= 1) return '0';
    const order = [], st = [1];
    while (st.length) { const u = st.pop(); order.push(u); if (L[u]) st.push(L[u]); if (R[u]) st.push(R[u]); }
    const h = new Int32Array(n + 1);
    let diam = 0;
    for (let i = order.length - 1; i >= 0; i--) {
      const u = order[i], lh = L[u] ? h[L[u]] : 0, rh = R[u] ? h[R[u]] : 0;
      if (lh + rh > diam) diam = lh + rh;
      h[u] = 1 + Math.max(lh, rh);
    }
    return String(diam);
  },
  gen(rng) {
    return ['0\n', '1\n5 0 0\n', ...Array.from({ length: 8 }, () => genRandomBinTree(rng, rng.int(3, 35)))];
  },
});

def({
  slug: 'height-balanced-binary-tree',
  title: 'Height-Balanced Binary Tree Check',
  titleVi: 'Kiểm tra cây nhị phân cân bằng chiều cao',
  difficulty: 'Easy',
  topic: 'Trees & BST',
  tags: ['tree', 'dfs'],
  statementEn: 'Determine if a binary tree is height-balanced: for EVERY node, the heights of its left and right subtrees differ by at most 1.',
  statementVi: 'Kiểm tra cây nhị phân có cân bằng chiều cao hay không: tại MỌI nút, chênh lệch chiều cao cây con trái và phải không vượt quá 1.',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '0 <= n <= 10^5',
  examples: [{ input: '5\n3 2 3\n9 0 0\n20 4 5\n15 0 0\n7 0 0\n' }, { input: '4\n1 2 0\n2 3 0\n3 4 0\n4 0 0\n' }],
  hintsEn: ['Return -1 sentinel from subtree height helper as soon as |lh - rh| > 1.', 'Runs in single O(n) postorder traversal instead of O(n^2) top-down recomputation.'],
  hintsVi: ['Trả về giá trị báo lỗi -1 ngay khi phát hiện |lh - rh| > 1 ở bất kỳ nút con nào.', 'Đạt O(n) thay vì tính lại chiều cao nhiều lần O(n^2).'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const { n, L, R } = parseBinTree(tok(inp));
    if (n <= 2) return 'YES';
    const order = [], st = [1];
    while (st.length) { const u = st.pop(); order.push(u); if (L[u]) st.push(L[u]); if (R[u]) st.push(R[u]); }
    const h = new Int32Array(n + 1);
    for (let i = order.length - 1; i >= 0; i--) {
      const u = order[i], lh = L[u] ? h[L[u]] : 0, rh = R[u] ? h[R[u]] : 0;
      if (Math.abs(lh - rh) > 1) return 'NO';
      h[u] = 1 + Math.max(lh, rh);
    }
    return 'YES';
  },
  gen(rng) {
    const complete = '7\n1 2 3\n2 4 5\n3 6 7\n4 0 0\n5 0 0\n6 0 0\n7 0 0\n';
    return ['0\n', complete, ...Array.from({ length: 8 }, () => genRandomBinTree(rng, rng.int(3, 25)))];
  },
});

def({
  slug: 'same-binary-tree-check',
  title: 'Same Structure and Values Tree Check',
  titleVi: 'Kiểm tra hai cây nhị phân đồng nhất',
  difficulty: 'Easy',
  topic: 'Trees & BST',
  tags: ['tree', 'dfs'],
  statementEn: 'Given two binary trees T1 and T2 (each rooted at node 1 if non-empty), output YES if they are structurally identical and corresponding nodes carry equal values, otherwise NO.',
  statementVi: 'Cho hai cây nhị phân T1 và T2. In YES nếu hai cây có cùng cấu trúc hình học và các nút tương ứng có giá trị bằng nhau, ngược lại in NO.',
  inputFormatEn: 'Tree 1 block (n1 followed by n1 lines), then Tree 2 block (n2 followed by n2 lines).',
  inputFormatVi: 'Khối mô tả cây T1, tiếp theo là khối mô tả cây T2.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '0 <= n1, n2 <= 10^5',
  examples: [{ input: '3\n1 2 3\n2 0 0\n3 0 0\n3\n1 2 3\n2 0 0\n3 0 0\n' }, { input: '2\n1 2 0\n2 0 0\n2\n1 0 2\n2 0 0\n' }],
  hintsEn: ['Traverse both roots in lockstep: both null -> match; one null or values differ -> mismatch.', 'Compare left children together and right children together.'],
  hintsVi: ['Duyệt song song hai gốc: cùng null -> khớp; một bên null hoặc lệch giá trị -> sai.', 'Đệ quy/ngăn xếp kiểm tra cặp con trái và cặp con phải.'],
  targetComplexity: { time: 'O(min(n1, n2))', space: 'O(h)' },
  solve(inp) {
    const tk = tok(inp);
    const t1 = parseBinTree(tk, 0), t2 = parseBinTree(tk, t1.nextOffset);
    if (t1.n !== t2.n) return 'NO';
    if (t1.n === 0) return 'YES';
    const st = [[1, 1]];
    while (st.length) {
      const [u, v] = st.pop();
      if ((u === 0) !== (v === 0)) return 'NO';
      if (u === 0) continue;
      if (t1.val[u] !== t2.val[v]) return 'NO';
      st.push([t1.L[u], t2.L[v]], [t1.R[u], t2.R[v]]);
    }
    return 'YES';
  },
  gen(rng) {
    const cases = ['0\n0\n', '1\n5 0 0\n1\n6 0 0\n'];
    for (let c = 0; c < 8; c++) {
      const t = genRandomBinTree(rng, rng.int(2, 20));
      cases.push(c % 2 === 0 ? `${t}${t}` : `${t}${genRandomBinTree(rng, rng.int(2, 20))}`);
    }
    return cases;
  },
});

def({
  slug: 'symmetric-mirror-binary-tree',
  title: 'Symmetric Mirror Binary Tree',
  titleVi: 'Kiểm tra cây nhị phân đối xứng gương',
  difficulty: 'Easy',
  topic: 'Trees & BST',
  tags: ['tree', 'dfs'],
  statementEn: 'Determine whether a binary tree is a mirror reflection of itself around its root.',
  statementVi: 'Kiểm tra xem cây nhị phân có đối xứng gương qua gốc của nó hay không.',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '0 <= n <= 10^5',
  examples: [{ input: '7\n1 2 3\n2 4 5\n3 6 7\n3 0 0\n4 0 0\n4 0 0\n3 0 0\n' }, { input: '3\n1 2 3\n2 0 0\n3 0 0\n' }],
  hintsEn: ['Write isMirror(u, v): checks val[u] == val[v], isMirror(L[u], R[v]), and isMirror(R[u], L[v]).', 'Call isMirror(L[1], R[1]) from root 1.'],
  hintsVi: ['Kiểm tra đối xứng cặp (u, v): val[u] == val[v], đối xứng (L[u], R[v]) và (R[u], L[v]).', 'Xuất phát từ cặp con của gốc (L[1], R[1]).'],
  targetComplexity: { time: 'O(n)', space: 'O(h)' },
  solve(inp) {
    const { n, val, L, R } = parseBinTree(tok(inp));
    if (n <= 1) return 'YES';
    const st = [[L[1], R[1]]];
    while (st.length) {
      const [u, v] = st.pop();
      if (u === 0 && v === 0) continue;
      if (u === 0 || v === 0 || val[u] !== val[v]) return 'NO';
      st.push([L[u], R[v]], [R[u], L[v]]);
    }
    return 'YES';
  },
  gen(rng) {
    const sym3 = '3\n1 2 3\n5 0 0\n5 0 0\n';
    const sym5 = '5\n9 2 3\n4 4 0\n4 0 5\n8 0 0\n8 0 0\n';
    return ['0\n', '1\n1 0 0\n', sym3, sym5, ...Array.from({ length: 6 }, () => genRandomBinTree(rng, rng.int(3, 20)))];
  },
});

def({
  slug: 'binary-tree-level-order-traversal',
  title: 'Binary Tree Level Order Traversal',
  titleVi: 'Duyệt cây nhị phân theo từng mức (BFS)',
  difficulty: 'Medium',
  topic: 'Trees & BST',
  tags: ['tree', 'bfs'],
  statementEn: 'Output the node values of a binary tree level by level from top to bottom, left to right within each level (one line per level; print EMPTY if n == 0).',
  statementVi: 'In các giá trị nút của cây nhị phân theo từng mức từ trên xuống dưới, mỗi mức từ trái qua phải trên một dòng (in EMPTY nếu n == 0).',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right.',
  outputFormatEn: 'One line per tree depth, or EMPTY.',
  outputFormatVi: 'Mỗi tầng trên một dòng, hoặc EMPTY.',
  constraints: '0 <= n <= 10^5',
  examples: [{ input: '5\n3 2 3\n9 0 0\n20 4 5\n15 0 0\n7 0 0\n' }, { input: '0\n' }],
  hintsEn: ['Run a queue-based BFS processing `levelSize = queue.length` nodes per iteration.', 'Join each level values with spaces.'],
  hintsVi: ['Dùng hàng đợi BFS, ở mỗi vòng lặp lấy đúng `levelSize` nút của tầng hiện tại.', 'In mỗi tầng trên một dòng riêng biệt.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const { n, val, L, R } = parseBinTree(tok(inp));
    if (n === 0) return 'EMPTY';
    let cur = [1];
    const out = [];
    while (cur.length) {
      out.push(cur.map((u) => val[u]).join(' '));
      const nxt = [];
      for (const u of cur) { if (L[u]) nxt.push(L[u]); if (R[u]) nxt.push(R[u]); }
      cur = nxt;
    }
    return out.join('\n');
  },
  gen(rng) {
    return ['1\n42 0 0\n', ...Array.from({ length: 9 }, () => genRandomBinTree(rng, rng.int(2, 30)))];
  },
});

def({
  slug: 'binary-tree-right-side-view',
  title: 'Binary Tree Right Side View',
  titleVi: 'Các nút nhìn thấy từ phía bên phải cây',
  difficulty: 'Medium',
  topic: 'Trees & BST',
  tags: ['tree', 'bfs', 'dfs'],
  statementEn: 'Imagine standing on the right side of a binary tree; return the values of the rightmost node at each depth from top to bottom (or EMPTY if n == 0).',
  statementVi: 'Đứng nhìn cây nhị phân từ phía bên phải, hãy in giá trị nút ngoài cùng bên phải ở mỗi độ sâu từ gốc xuống dưới (hoặc EMPTY nếu n == 0).',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right.',
  outputFormatEn: 'Space-separated rightmost values per depth, or EMPTY.',
  outputFormatVi: 'Các giá trị nhìn thấy cách nhau bởi dấu cách, hoặc EMPTY.',
  constraints: '0 <= n <= 10^5',
  examples: [{ input: '5\n1 2 3\n2 0 5\n3 0 4\n4 0 0\n5 0 0\n' }, { input: '3\n1 2 3\n2 4 0\n3 0 0\n' }].map((e, idx) => idx === 1 ? { input: '4\n1 2 3\n2 4 0\n3 0 0\n4 0 0\n' } : e),
  hintsEn: ['Remember a deeper left branch is visible if the right branch ends earlier!', 'Take the last node of each BFS level, or visit right child before left child in DFS recording first node at each depth.'],
  hintsVi: ['Nhánh trái sâu hơn vẫn nhìn thấy từ bên phải nếu nhánh phải kết thúc sớm hơn!', 'Lấy nút cuối mỗi tầng BFS, hoặc DFS ưu tiên con phải trước con trái.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const { n, val, L, R } = parseBinTree(tok(inp));
    if (n === 0) return 'EMPTY';
    let cur = [1];
    const out = [];
    while (cur.length) {
      out.push(val[cur[cur.length - 1]]);
      const nxt = [];
      for (const u of cur) { if (L[u]) nxt.push(L[u]); if (R[u]) nxt.push(R[u]); }
      cur = nxt;
    }
    return out.join(' ');
  },
  gen(rng) {
    return ['0\n', '1\n7 0 0\n', ...Array.from({ length: 8 }, () => genRandomBinTree(rng, rng.int(3, 30)))];
  },
});

def({
  slug: 'count-good-nodes-binary-tree',
  title: 'Count Good Nodes on Root-to-Node Paths',
  titleVi: 'Đếm nút không nhỏ hơn mọi tổ tiên từ gốc',
  difficulty: 'Medium',
  topic: 'Trees & BST',
  tags: ['tree', 'dfs'],
  statementEn: 'A node X in a binary tree is called GOOD if on the path from root (1) to X there is no node with value strictly greater than val[X]. Count good nodes.',
  statementVi: 'Nút X trong cây nhị phân được gọi là TỐT nếu trên đường đi từ gốc (1) tới X không có nút nào có giá trị lớn hơn nghiêm ngặt val[X]. Đếm số nút tốt.',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right.',
  outputFormatEn: 'Number of good nodes.',
  outputFormatVi: 'Số lượng nút tốt.',
  constraints: '1 <= n <= 10^5\n-10^9 <= val[i] <= 10^9',
  examples: [{ input: '6\n3 2 3\n1 4 0\n4 5 6\n3 0 0\n1 0 0\n5 0 0\n' }, { input: '3\n3 2 0\n3 3 0\n2 0 0\n' }],
  hintsEn: ['Pass `pathMax` down the DFS from root.', 'Node u is good iff val[u] >= pathMax; recurse with max(pathMax, val[u]).'],
  hintsVi: ['Truyền giá trị lớn nhất trên đường đi `pathMax` từ gốc xuống.', 'Nút u tốt khi val[u] >= pathMax; truyền tiếp max(pathMax, val[u]) xuống hai con.'],
  targetComplexity: { time: 'O(n)', space: 'O(h)' },
  solve(inp) {
    const { n, val, L, R } = parseBinTree(tok(inp));
    if (n === 0) return '0';
    let good = 0;
    const st = [[1, val[1]]];
    while (st.length) {
      const [u, mx] = st.pop();
      if (val[u] >= mx) good++;
      const nmx = Math.max(mx, val[u]);
      if (L[u]) st.push([L[u], nmx]);
      if (R[u]) st.push([R[u], nmx]);
    }
    return String(good);
  },
  gen(rng) {
    return ['1\n-5 0 0\n', ...Array.from({ length: 9 }, () => genRandomBinTree(rng, rng.int(2, 35)))];
  },
});

def({
  slug: 'validate-binary-search-tree',
  title: 'Validate Strict Binary Search Tree',
  titleVi: 'Kiểm tra tính chất Cây tìm kiếm nhị phân (BST)',
  difficulty: 'Medium',
  topic: 'Trees & BST',
  tags: ['tree', 'bst', 'dfs'],
  statementEn: 'Determine if a binary tree is a valid strict Binary Search Tree: all keys in left[u] are strictly < val[u] and all keys in right[u] are strictly > val[u].',
  statementVi: 'Kiểm tra cây nhị phân có thỏa tính chất BST nghiêm ngặt hay không: mọi khóa bên cây con trái nhỏ hơn nghiêm ngặt val[u] và mọi khóa bên cây con phải lớn hơn nghiêm ngặt val[u].',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= n <= 10^5\n-2^31 <= val[i] <= 2^31 - 1',
  examples: [{ input: '3\n2 2 3\n1 0 0\n3 0 0\n' }, { input: '5\n5 2 3\n1 0 0\n4 4 5\n3 0 0\n6 0 0\n' }],
  hintsEn: ['Checking only immediate children is WRONG (e.g. right-left grandchild < root).', 'Propagate 64-bit open interval (low, high) down the tree, or check inorder traversal is strictly increasing.'],
  hintsVi: ['Chỉ so sánh với con trực tiếp là SAI (cháu trái của con phải có thể nhỏ hơn gốc).', 'Truyền khoảng mở 64-bit (low, high) xuống dưới hoặc kiểm tra duyệt trung thứ tự tăng nghiêm ngặt.'],
  targetComplexity: { time: 'O(n)', space: 'O(h)' },
  solve(inp) {
    const { n, val, L, R } = parseBinTree(tok(inp));
    const st = [[1, -Infinity, Infinity]];
    while (st.length) {
      const [u, lo, hi] = st.pop();
      if (!u) continue;
      if (val[u] <= lo || val[u] >= hi) return 'NO';
      st.push([L[u], lo, val[u]], [R[u], val[u], hi]);
    }
    return 'YES';
  },
  gen(rng) {
    const trap = '4\n10 2 3\n5 0 0\n15 4 0\n6 0 0\n';
    const valid = '5\n10 2 3\n5 0 0\n15 4 5\n12 0 0\n20 0 0\n';
    const eqTrap = '2\n2147483647 2 0\n2147483647 0 0\n';
    return [trap, valid, eqTrap, ...Array.from({ length: 7 }, () => genRandomBinTree(rng, rng.int(2, 20)))];
  },
});

def({
  slug: 'kth-smallest-element-in-bst',
  title: 'K-th Smallest Element in a BST',
  titleVi: 'Phần tử nhỏ thứ K trong cây BST',
  difficulty: 'Medium',
  topic: 'Trees & BST',
  tags: ['tree', 'bst', 'inorder'],
  statementEn: 'Given a valid BST of n nodes and integer k (1 <= k <= n), output the k-th smallest value (1-indexed) in the BST.',
  statementVi: 'Cho cây tìm kiếm nhị phân hợp lệ gồm n nút và số nguyên k (1 <= k <= n). Tìm giá trị nhỏ thứ k (tính từ 1) trong cây.',
  inputFormatEn: 'Line 1: n and k.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n và k.\nn dòng sau: val left right.',
  outputFormatEn: 'k-th smallest key.',
  outputFormatVi: 'Giá trị nhỏ thứ k.',
  constraints: '1 <= k <= n <= 10^5',
  examples: [{ input: '4 1\n3 2 3\n1 0 4\n4 0 0\n2 0 0\n' }, { input: '6 3\n5 2 3\n3 4 5\n6 0 0\n2 6 0\n4 0 0\n1 0 0\n' }],
  hintsEn: ['Inorder traversal of a BST visits keys in sorted order.', 'Use an explicit stack to stop immediately after popping the k-th node in O(h + k) time.'],
  hintsVi: ['Duyệt trung thứ tự (Inorder: trái - gốc - phải) của BST luôn cho dãy tăng dần.', 'Dùng ngăn xếp lặp và dừng ngay tại nút thứ k trong thời gian O(h + k).'],
  targetComplexity: { time: 'O(h + k)', space: 'O(h)' },
  solve(inp) {
    const tk = tok(inp), n = Number(tk[0]), k = Number(tk[1]);
    const val = new Int32Array(n + 1), L = new Int32Array(n + 1), R = new Int32Array(n + 1);
    let p = 2;
    for (let i = 1; i <= n; i++) { val[i] = Number(tk[p++]); L[i] = Number(tk[p++]); R[i] = Number(tk[p++]); }
    const st = [];
    let cur = 1, cnt = 0;
    while (cur || st.length) {
      while (cur) { st.push(cur); cur = L[cur]; }
      cur = st.pop();
      if (++cnt === k) return String(val[cur]);
      cur = R[cur];
    }
    return '0';
  },
  gen(rng) {
    const mkBst = (n, k) => {
      const keys = rng.distinctArr(n, 1, 500).sort((a, b) => a - b);
      const nodes = [];
      const build = (lo, hi) => {
        if (lo > hi) return 0;
        const mid = rng.int(lo, hi);
        const id = nodes.length + 1;
        nodes.push([keys[mid], 0, 0]);
        nodes[id - 1][1] = build(lo, mid - 1);
        nodes[id - 1][2] = build(mid + 1, hi);
        return id;
      };
      build(0, n - 1);
      return `${n} ${k}\n${nodes.map((x) => x.join(' ')).join('\n')}\n`;
    };
    return Array.from({ length: 10 }, () => { const n = rng.int(1, 30); return mkBst(n, rng.int(1, n)); });
  },
});

def({
  slug: 'lowest-common-ancestor-binary-tree',
  title: 'Lowest Common Ancestor in Binary Tree',
  titleVi: 'Tổ tiên chung gần nhất (LCA) trên cây nhị phân',
  difficulty: 'Medium',
  topic: 'Trees & BST',
  tags: ['tree', 'dfs', 'lca'],
  statementEn: 'Given a binary tree of n nodes (rooted at 1) and two node IDs u and v (1 <= u, v <= n), output the node ID of their Lowest Common Ancestor.',
  statementVi: 'Cho cây nhị phân gồm n nút (gốc tại 1) và hai mã nút u, v (1 <= u, v <= n). Tìm mã nút là Tổ tiên chung gần nhất (LCA) của u và v.',
  inputFormatEn: 'Line 1: n, u, and v.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n, u và v.\nn dòng sau: val left right.',
  outputFormatEn: '1-based node ID of LCA(u, v).',
  outputFormatVi: 'Mã nút 1-based của LCA(u, v).',
  constraints: '1 <= n <= 10^5',
  examples: [{ input: '5 2 3\n3 2 3\n5 0 0\n1 4 5\n0 0 0\n8 0 0\n' }, { input: '5 3 5\n3 2 3\n5 0 0\n1 4 5\n0 0 0\n8 0 0\n' }],
  hintsEn: ['If root == 0 || root == u || root == v return root.', 'Recurse left and right: if both return non-zero, current node is the LCA; else return whichever is non-zero.'],
  hintsVi: ['Nếu cur == 0 || cur == u || cur == v thì trả về cur.', 'Gọi hai nhánh trái và phải: nếu cả hai khác 0 thì nút hiện tại là LCA; ngược lại trả về nhánh khác 0.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const tk = tok(inp).map(Number), n = tk[0], u = tk[1], v = tk[2];
    const par = new Int32Array(n + 1);
    let p = 3;
    for (let i = 1; i <= n; i++) { p++; const l = tk[p++], r = tk[p++]; if (l) par[l] = i; if (r) par[r] = i; }
    const seen = new Uint8Array(n + 1);
    for (let x = u; x; x = par[x]) seen[x] = 1;
    for (let x = v; x; x = par[x]) if (seen[x]) return String(x);
    return '1';
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 35);
      const t = genRandomBinTree(rng, n).split('\n').slice(1);
      return `${n} ${rng.int(1, n)} ${rng.int(1, n)}\n${t.join('\n')}`;
    });
  },
});

def({
  slug: 'binary-tree-maximum-path-sum',
  title: 'Binary Tree Maximum Path Sum',
  titleVi: 'Đường đi có tổng giá trị nút lớn nhất trên cây',
  difficulty: 'Hard',
  topic: 'Trees & BST',
  tags: ['tree', 'dp', 'dfs'],
  statementEn: 'Find the maximum sum of values along any NON-EMPTY simple path between two nodes in a binary tree (a path may consist of a single node and need not pass through the root).',
  statementVi: 'Tìm tổng giá trị nút lớn nhất của một đường đi đơn KHÁC RỖNG bất kỳ trên cây nhị phân (đường đi có thể chỉ gồm 1 nút và không bắt buộc đi qua gốc).',
  inputFormatEn: 'Line 1: n.\nNext n lines: val left right.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: val left right.',
  outputFormatEn: 'Maximum non-empty path sum.',
  outputFormatVi: 'Tổng đường đi lớn nhất.',
  constraints: '1 <= n <= 10^5\n-10^4 <= val[i] <= 10^4',
  examples: [{ input: '3\n1 2 3\n2 0 0\n3 0 0\n' }, { input: '5\n-10 2 3\n9 0 0\n20 4 5\n15 0 0\n7 0 0\n' }],
  hintsEn: ['Downward gain from child c is max(0, bestDown[c]) — clamp negative branches to 0.', 'Update global answer with val[u] + leftGain + rightGain, while returning val[u] + max(leftGain, rightGain) upward.'],
  hintsVi: ['Đóng góp đi xuống của cây con c là max(0, bestDown[c]) — bỏ qua nhánh tổng âm.', 'Cập nhật đáp án toàn cục bằng val[u] + leftGain + rightGain, nhưng chỉ trả lên cha val[u] + max(leftGain, rightGain).'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const { n, val, L, R } = parseBinTree(tok(inp));
    const order = [], st = [1];
    while (st.length) { const u = st.pop(); order.push(u); if (L[u]) st.push(L[u]); if (R[u]) st.push(R[u]); }
    const gain = new Float64Array(n + 1);
    let best = -Infinity;
    for (let i = order.length - 1; i >= 0; i--) {
      const u = order[i];
      const lg = L[u] ? Math.max(0, gain[L[u]]) : 0;
      const rg = R[u] ? Math.max(0, gain[R[u]]) : 0;
      best = Math.max(best, val[u] + lg + rg);
      gain[u] = val[u] + Math.max(lg, rg);
    }
    return String(best);
  },
  gen(rng) {
    const allNeg = '3\n-5 2 3\n-2 0 0\n-8 0 0\n';
    return ['1\n-42 0 0\n', allNeg, ...Array.from({ length: 8 }, () => genRandomBinTree(rng, rng.int(2, 35), -50, 50))];
  },
});

def({
  slug: 'reconstruct-postorder-from-preorder-inorder',
  title: 'Reconstruct Postorder From Preorder & Inorder',
  titleVi: 'Dựng duyệt hậu thứ tự từ tiền thứ tự và trung thứ tự',
  difficulty: 'Hard',
  topic: 'Trees & BST',
  tags: ['tree', 'divide-and-conquer', 'hash-table'],
  statementEn: 'Given the preorder and inorder traversals of a binary tree containing n distinct keys, output its postorder traversal.',
  statementVi: 'Cho dãy duyệt tiền thứ tự (Preorder) và trung thứ tự (Inorder) của một cây nhị phân gồm n khóa phân biệt. Hãy tìm dãy duyệt hậu thứ tự (Postorder).',
  inputFormatEn: 'Line 1: n.\nLine 2: n distinct preorder integers.\nLine 3: n distinct inorder integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số Preorder.\nDòng 3: n số Inorder.',
  outputFormatEn: 'n space-separated postorder integers.',
  outputFormatVi: 'n số Postorder cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 10^5',
  examples: [{ input: '5\n3 9 20 15 7\n9 3 15 20 7\n' }, { input: '1\n42\n42\n' }],
  hintsEn: ['Precompute a hash map from key -> inorder index for O(1) root splits.', 'Subtree sizes determine exact slices in preorder without copying subarrays.'],
  hintsVi: ['Ánh xạ sẵn mỗi khóa sang vị trí trong mảng Inorder bằng bảng băm để chia gốc trong O(1).', 'Dùng kích thước cây con trái để tính biên trên mảng Preorder mà không cần sao chép mảng.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    const pre = t.slice(1, 1 + n), ino = t.slice(1 + n, 1 + 2 * n);
    const pos = new Map();
    for (let i = 0; i < n; i++) pos.set(ino[i], i);
    const post = [];
    const go = (pL, pR, iL, iR) => {
      if (pL > pR) return;
      const root = pre[pL], mid = pos.get(root), leftSz = mid - iL;
      go(pL + 1, pL + leftSz, iL, mid - 1);
      go(pL + leftSz + 1, pR, mid + 1, iR);
      post.push(root);
    };
    go(0, n - 1, 0, n - 1);
    return post.join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 35);
      const raw = genRandomBinTree(rng, n);
      const { L, R } = parseBinTree(tok(raw));
      const keys = rng.distinctArr(n, 1, 500);
      const pre = [], ino = [];
      const dfs = (u) => { if (!u) return; pre.push(keys[u - 1]); dfs(L[u]); ino.push(keys[u - 1]); dfs(R[u]); };
      dfs(1);
      return `${n}\n${pre.join(' ')}\n${ino.join(' ')}\n`;
    });
  },
});

def({
  slug: 'tree-distance-queries-binary-lifting',
  title: 'Tree Distance Queries (Binary Lifting LCA)',
  titleVi: 'Truy vấn khoảng cách trên cây (Nâng nhị phân LCA)',
  difficulty: 'Hard',
  topic: 'Trees & BST',
  tags: ['tree', 'binary-lifting', 'lca'],
  statementEn: 'Given an unrooted tree of n vertices (1..n) and q queries (u, v), output the number of edges on the unique path between u and v for each query.',
  statementVi: 'Cho cây vô hướng gồm n đỉnh (1..n) và q truy vấn cặp đỉnh (u, v). Với mỗi truy vấn, in số cạnh trên đường đi duy nhất giữa u và v.',
  inputFormatEn: 'Line 1: n and q.\nNext n - 1 lines: u v.\nNext q lines: a b.',
  inputFormatVi: 'Dòng 1: n và q.\nn - 1 dòng tiếp: cạnh u v.\nq dòng tiếp: truy vấn a b.',
  outputFormatEn: 'q lines, one edge distance per query.',
  outputFormatVi: 'q dòng, mỗi dòng một khoảng cách.',
  constraints: '1 <= n, q <= 10^5',
  examples: [{ input: '5 3\n1 2\n1 3\n3 4\n3 5\n2 4\n4 5\n1 1\n' }],
  hintsEn: ['Root the tree at 1 and precompute depth[u] plus 2^k jump table up[k][u] in O(n log n).', 'dist(u, v) = depth[u] + depth[v] - 2 * depth[lca(u, v)].'],
  hintsVi: ['Chọn đỉnh 1 làm gốc, tính trước depth[u] và bảng nhảy nhị phân up[k][u] trong O(n log n).', 'Áp dụng công thức dist(u, v) = depth[u] + depth[v] - 2 * depth[lca(u, v)].'],
  targetComplexity: { time: 'O((n + q) log n)', space: 'O(n log n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], q = t[1];
    const adj = Array.from({ length: n + 1 }, () => []);
    let p = 2;
    for (let i = 0; i < n - 1; i++) { const u = t[p++], v = t[p++]; adj[u].push(v); adj[v].push(u); }
    const LOG = 17;
    const up = Array.from({ length: LOG }, () => new Int32Array(n + 1));
    const dep = new Int32Array(n + 1);
    const bfs = [1], vis = new Uint8Array(n + 1);
    vis[1] = 1;
    for (let head = 0; head < bfs.length; head++) {
      const u = bfs[head];
      for (const v of adj[u]) if (!vis[v]) { vis[v] = 1; dep[v] = dep[u] + 1; up[0][v] = u; bfs.push(v); }
    }
    for (let k = 1; k < LOG; k++) for (let v = 1; v <= n; v++) up[k][v] = up[k - 1][up[k - 1][v]];
    const lca = (a, b) => {
      if (dep[a] < dep[b]) [a, b] = [b, a];
      let d = dep[a] - dep[b];
      for (let k = 0; k < LOG; k++) if ((d >> k) & 1) a = up[k][a];
      if (a === b) return a;
      for (let k = LOG - 1; k >= 0; k--) if (up[k][a] !== up[k][b]) { a = up[k][a]; b = up[k][b]; }
      return up[0][a];
    };
    const out = [];
    for (let i = 0; i < q; i++) {
      const a = t[p++], b = t[p++], c = lca(a, b);
      out.push(String(dep[a] + dep[b] - 2 * dep[c]));
    }
    return out.join('\n');
  },
  gen(rng) {
    const cases = ['1 2\n1 1\n1 1\n'];
    for (let c = 0; c < 9; c++) {
      const n = rng.int(3, 40), q = rng.int(3, 20);
      const edges = [];
      for (let v = 2; v <= n; v++) edges.push(`${rng.int(1, v - 1)} ${v}`);
      const qs = Array.from({ length: q }, () => `${rng.int(1, n)} ${rng.int(1, n)}`);
      cases.push(`${n} ${q}\n${edges.join('\n')}\n${qs.join('\n')}\n`);
    }
    return cases;
  },
});

// ============================================================================
// TOPIC 8: Tries (8 problems: 89..96)
// ============================================================================

def({
  slug: 'prefix-trie-operations',
  title: 'Prefix Trie Operations (Insert, Search, StartsWith)',
  titleVi: 'Cài đặt cây tiền tố Trie cơ bản',
  difficulty: 'Easy',
  topic: 'Tries',
  tags: ['trie', 'string'],
  statementEn: 'Maintain a dictionary of lowercase strings supporting q commands:\n- ADD w: insert word w\n- FIND w: print YES if w was inserted, else NO\n- PRE p: print YES if at least one inserted word starts with prefix p, else NO.',
  statementVi: 'Duy trì từ điển các xâu chữ thường hỗ trợ q lệnh:\n- ADD w: thêm từ w\n- FIND w: in YES nếu w đã được thêm, ngược lại NO\n- PRE p: in YES nếu có ít nhất một từ bắt đầu bằng tiền tố p, ngược lại NO.',
  inputFormatEn: 'Line 1: q.\nNext q lines: command and string.',
  inputFormatVi: 'Dòng 1: q.\nq dòng sau: lệnh và xâu.',
  outputFormatEn: 'YES or NO for each FIND and PRE command.',
  outputFormatVi: 'YES hoặc NO cho mỗi truy vấn FIND và PRE.',
  constraints: '1 <= q <= 5 * 10^4\nTotal string length <= 3 * 10^5',
  examples: [{ input: '6\nADD apple\nFIND apple\nFIND app\nPRE app\nADD app\nFIND app\n' }],
  hintsEn: ['Each Trie node has 26 child indices and a boolean `isWord` flag.', 'PRE succeeds whenever walking `p` never hits a missing transition; FIND additionally checks `isWord`.'],
  hintsVi: ['Mỗi nút Trie có 26 nhánh con và cờ `isWord` đánh dấu kết thúc từ.', 'PRE đúng khi đi hết các ký tự của p không bị đứt nhánh; FIND kiểm tra thêm cờ `isWord`.'],
  targetComplexity: { time: 'O(sum |w|)', space: 'O(26 * nodes)' },
  solve(inp) {
    const ls = lines(inp), q = Number(ls[0]);
    const words = new Set(), prefs = new Set();
    const out = [];
    for (let i = 1; i <= q; i++) {
      const [op, w] = ls[i].trim().split(/\s+/);
      if (op === 'ADD') { words.add(w); for (let k = 1; k <= w.length; k++) prefs.add(w.slice(0, k)); }
      else if (op === 'FIND') out.push(words.has(w) ? 'YES' : 'NO');
      else out.push(prefs.has(w) ? 'YES' : 'NO');
    }
    return out.join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const q = rng.int(8, 30), ops = [];
      let qs = 0;
      for (let i = 0; i < q; i++) {
        const w = rng.str(rng.int(1, 6), 'abcde');
        const r = rng.next();
        if (r < 0.45) ops.push(`ADD ${w}`);
        else if (r < 0.75) { ops.push(`FIND ${w}`); qs++; }
        else { ops.push(`PRE ${w.slice(0, rng.int(1, w.length))}`); qs++; }
      }
      if (!qs) ops.push('PRE a');
      return `${ops.length}\n${ops.join('\n')}\n`;
    });
  },
});

def({
  slug: 'longest-common-prefix-dictionary',
  title: 'Longest Common Prefix of Word List',
  titleVi: 'Tiền tố chung dài nhất của tập xâu',
  difficulty: 'Easy',
  topic: 'Tries',
  tags: ['trie', 'string'],
  statementEn: 'Given n non-empty lowercase strings, find their longest common prefix, or print EMPTY if the common prefix has length 0.',
  statementVi: 'Cho n xâu chữ thường khác rỗng. Tìm tiền tố chung dài nhất của cả n xâu, hoặc in EMPTY nếu tiền tố chung rỗng.',
  inputFormatEn: 'Line 1: n.\nNext n lines: one lowercase string.',
  inputFormatVi: 'Dòng 1: n.\nn dòng sau: mỗi dòng một xâu.',
  outputFormatEn: 'Longest common prefix, or EMPTY.',
  outputFormatVi: 'Tiền tố chung dài nhất, hoặc EMPTY.',
  constraints: '1 <= n <= 5 * 10^4\nsum(|s_i|) <= 3 * 10^5',
  examples: [{ input: '3\nflower\nflow\nflight\n' }, { input: '3\ndog\nracecar\ncar\n' }],
  hintsEn: ['Scan column by column up to the shortest string length, or compare min(s) and max(s) lexicographically.', 'Stop at the first mismatched index.'],
  hintsVi: ['So sánh từng cột ký tự hoặc chỉ cần so khớp xâu nhỏ nhất và xâu lớn nhất theo thứ tự từ điển.', 'Dừng ngay tại vị trí đầu tiên khác nhau.'],
  targetComplexity: { time: 'O(sum |s|)', space: 'O(1)' },
  solve(inp) {
    const tk = tok(inp), n = Number(tk[0]), arr = tk.slice(1, 1 + n).sort();
    const a = arr[0], b = arr[arr.length - 1];
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i === 0 ? 'EMPTY' : a.slice(0, i);
  },
  gen(rng) {
    const cases = ['1\nsolo\n', '2\nabc\nxyz\n'];
    for (let c = 0; c < 8; c++) {
      const pref = rng.str(rng.int(0, 5), 'abcdef');
      const n = rng.int(2, 15);
      const ws = Array.from({ length: n }, () => pref + rng.str(rng.int(1, 6), 'abcdef'));
      cases.push(`${n}\n${ws.join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'wildcard-word-dictionary',
  title: 'Wildcard Word Dictionary (. Match)',
  titleVi: 'Từ điển hỗ trợ ký tự đại diện dấu chấm',
  difficulty: 'Medium',
  topic: 'Tries',
  tags: ['trie', 'dfs', 'string'],
  statementEn: 'Process q commands:\n- ADD w: add lowercase word w\n- MATCH pat: print YES if any added word has the exact length of pat and matches every character (where "." matches any single letter), else NO.',
  statementVi: 'Xử lý q lệnh:\n- ADD w: thêm từ chữ thường w\n- MATCH pat: in YES nếu có từ đã thêm cùng độ dài và khớp từng vị trí với pat (dấu "." khớp chữ cái bất kỳ), ngược lại NO.',
  inputFormatEn: 'Line 1: q.\nNext q lines: ADD w or MATCH pat.',
  inputFormatVi: 'Dòng 1: q.\nq dòng sau: ADD w hoặc MATCH pat.',
  outputFormatEn: 'YES or NO per MATCH query.',
  outputFormatVi: 'YES hoặc NO cho mỗi truy vấn MATCH.',
  constraints: '1 <= q <= 10^4\n1 <= |w|, |pat| <= 25 (at most 3 dots per pattern)',
  examples: [{ input: '7\nADD bad\nADD dad\nADD mad\nMATCH pad\nMATCH bad\nMATCH .ad\nMATCH b..\n' }],
  hintsEn: ['Insert words into a Trie.', 'On MATCH, run DFS down the Trie: on a normal char follow 1 branch; on "." try all existing child branches.'],
  hintsVi: ['Lưu các từ vào cây Trie.', 'Khi gặp dấu ".", nhánh DFS thử tất cả các con khác null ở tầng hiện tại.'],
  targetComplexity: { time: 'O(26^dots * |pat|)', space: 'O(sum |w|)' },
  solve(inp) {
    const ls = lines(inp), q = Number(ls[0]);
    const byLen = new Map(), out = [];
    for (let i = 1; i <= q; i++) {
      const [op, w] = ls[i].trim().split(/\s+/);
      if (op === 'ADD') {
        if (!byLen.has(w.length)) byLen.set(w.length, new Set());
        byLen.get(w.length).add(w);
      } else {
        const re = new RegExp(`^${w}$`);
        let ok = false;
        for (const cand of byLen.get(w.length) || []) if (re.test(cand)) { ok = true; break; }
        out.push(ok ? 'YES' : 'NO');
      }
    }
    return out.join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const ops = [];
      let m = 0;
      for (let i = 0; i < rng.int(10, 28); i++) {
        if (rng.next() < 0.5) ops.push(`ADD ${rng.str(rng.int(2, 6), 'abcdef')}`);
        else {
          const chars = [...rng.str(rng.int(2, 6), 'abcdef')];
          for (let d = 0; d < 2; d++) if (rng.next() < 0.5) chars[rng.int(0, chars.length - 1)] = '.';
          ops.push(`MATCH ${chars.join('')}`);
          m++;
        }
      }
      if (!m) ops.push('MATCH ...');
      return `${ops.length}\n${ops.join('\n')}\n`;
    });
  },
});

def({
  slug: 'trie-prefix-counts-and-erase',
  title: 'Trie Prefix Counts With Multiset Erase',
  titleVi: 'Trie đếm số lần xuất hiện theo tiền tố có hỗ trợ xóa',
  difficulty: 'Medium',
  topic: 'Tries',
  tags: ['trie', 'design'],
  statementEn: 'Maintain a multiset of lowercase words supporting q commands:\n- ADD w: insert one copy of w\n- DEL w: remove one copy of w if present (no-op if absent)\n- EQ w: print exact count of w\n- PRE p: print count of words starting with p.',
  statementVi: 'Duy trì đa tập các từ chữ thường với q thao tác:\n- ADD w: thêm một bản sao của w\n- DEL w: xóa một bản sao của w (nếu không có thì bỏ qua)\n- EQ w: in số bản sao đúng bằng w\n- PRE p: in số từ bắt đầu bằng tiền tố p.',
  inputFormatEn: 'Line 1: q.\nNext q lines: command and word.',
  inputFormatVi: 'Dòng 1: q.\nq dòng sau: lệnh và xâu.',
  outputFormatEn: 'One integer per EQ or PRE query.',
  outputFormatVi: 'Một số nguyên trên mỗi dòng cho truy vấn EQ và PRE.',
  constraints: '1 <= q <= 5 * 10^4\nsum(|w|) <= 2 * 10^5',
  examples: [{ input: '7\nADD apple\nADD apple\nEQ apple\nPRE app\nDEL apple\nEQ apple\nDEL banana\n' }],
  hintsEn: ['Store `passCount` and `endCount` on every Trie node.', 'Before DEL w, verify `EQ w > 0` first so `passCount` is only decremented when w actually exists!'],
  hintsVi: ['Lưu `passCount` (số từ đi qua nút) và `endCount` (số từ kết thúc tại nút).', 'Trước khi DEL w, kiểm tra `EQ w > 0` rồi mới giảm bộ đếm trên đường đi!'],
  targetComplexity: { time: 'O(sum |w|)', space: 'O(sum |w|)' },
  solve(inp) {
    const ls = lines(inp), q = Number(ls[0]);
    const eq = new Map(), pre = new Map(), out = [];
    for (let i = 1; i <= q; i++) {
      const [op, w] = ls[i].trim().split(/\s+/);
      if (op === 'ADD') {
        eq.set(w, (eq.get(w) || 0) + 1);
        for (let k = 1; k <= w.length; k++) { const p = w.slice(0, k); pre.set(p, (pre.get(p) || 0) + 1); }
      } else if (op === 'DEL') {
        if ((eq.get(w) || 0) > 0) {
          eq.set(w, eq.get(w) - 1);
          for (let k = 1; k <= w.length; k++) { const p = w.slice(0, k); pre.set(p, pre.get(p) - 1); }
        }
      } else if (op === 'EQ') out.push(String(eq.get(w) || 0));
      else out.push(String(pre.get(w) || 0));
    }
    return out.join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const ops = [];
      let qs = 0;
      for (let i = 0; i < rng.int(10, 30); i++) {
        const w = rng.str(rng.int(1, 5), 'abcd');
        const r = rng.next();
        if (r < 0.4) ops.push(`ADD ${w}`);
        else if (r < 0.6) ops.push(`DEL ${w}`);
        else if (r < 0.8) { ops.push(`EQ ${w}`); qs++; }
        else { ops.push(`PRE ${w.slice(0, rng.int(1, w.length))}`); qs++; }
      }
      if (!qs) ops.push('PRE a');
      return `${ops.length}\n${ops.join('\n')}\n`;
    });
  },
});

def({
  slug: 'replace-words-shortest-root',
  title: 'Replace Words With Shortest Dictionary Root',
  titleVi: 'Thay từ bằng gốc tiền tố ngắn nhất trong từ điển',
  difficulty: 'Medium',
  topic: 'Tries',
  tags: ['trie', 'string'],
  statementEn: 'Given d dictionary roots and a sentence of m lowercase words, replace every word in the sentence that starts with one or more dictionary roots by its SHORTEST matching root.',
  statementVi: 'Cho d từ gốc trong từ điển và câu gồm m từ chữ thường. Thay mỗi từ trong câu có tiền tố thuộc từ điển bằng từ gốc NGẮN NHẤT khớp với nó.',
  inputFormatEn: 'Line 1: d and m.\nLine 2: d space-separated roots.\nLine 3: m space-separated words.',
  inputFormatVi: 'Dòng 1: d và m.\nDòng 2: d từ gốc.\nDòng 3: m từ của câu.',
  outputFormatEn: 'Space-separated transformed sentence.',
  outputFormatVi: 'Câu sau khi rút gọn về gốc.',
  constraints: '1 <= d <= 10^4, 1 <= m <= 2 * 10^4',
  examples: [{ input: '3 4\ncat bat rat\nthe cattle was rattled\n' }, { input: '4 3\na aa aaa aaaa\na aa aaaa\n' }],
  hintsEn: ['Insert all roots into a Trie.', 'For each sentence word, walk the Trie and stop at the VERY FIRST node marked `isRoot`.'],
  hintsVi: ['Đưa toàn bộ từ gốc vào Trie.', 'Khi tra mỗi từ trong câu, dừng ngay tại nút ĐẦU TIÊN có gắn cờ kết thúc gốc.'],
  targetComplexity: { time: 'O(sum |root| + sum |word|)', space: 'O(sum |root|)' },
  solve(inp) {
    const tk = tok(inp), d = Number(tk[0]), m = Number(tk[1]);
    const roots = new Set(tk.slice(2, 2 + d));
    const out = [];
    for (let i = 0; i < m; i++) {
      const w = tk[2 + d + i];
      let rep = w;
      for (let k = 1; k <= w.length; k++) if (roots.has(w.slice(0, k))) { rep = w.slice(0, k); break; }
      out.push(rep);
    }
    return out.join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const d = rng.int(2, 10), m = rng.int(3, 15);
      const roots = Array.from({ length: d }, () => rng.str(rng.int(1, 4), 'abcdef'));
      const words = Array.from({ length: m }, () => (rng.next() < 0.6 ? rng.pick(roots) : '') + rng.str(rng.int(1, 5), 'abcdef'));
      return `${d} ${m}\n${roots.join(' ')}\n${words.join(' ')}\n`;
    });
  },
});

def({
  slug: 'autocomplete-top-three-suggestions',
  title: 'Search Autocomplete Top-3 Suggestions',
  titleVi: 'Gợi ý tự động hoàn thành 3 từ đầu tiên',
  difficulty: 'Medium',
  topic: 'Tries',
  tags: ['trie', 'binary-search', 'sorting'],
  statementEn: 'Given n product names (distinct or duplicate; deduplicate unique products first!) and a query word q, for each prefix q[0..i] (i = 0..|q|-1), output up to 3 lexicographically smallest unique products starting with that prefix (or "-" if none).',
  statementVi: 'Cho n tên sản phẩm chữ thường (lọc trùng giữ tập phân biệt) và từ khóa q. Với mỗi tiền tố q[0..i] (i = 0..|q|-1), in trên một dòng tối đa 3 sản phẩm nhỏ nhất theo từ điển có tiền tố đó (hoặc in "-" nếu không có).',
  inputFormatEn: 'Line 1: n and query q.\nLine 2: n lowercase words.',
  inputFormatVi: 'Dòng 1: n và từ khóa q.\nDòng 2: n từ chữ thường.',
  outputFormatEn: '|q| lines, each containing up to 3 space-separated matches or "-".',
  outputFormatVi: '|q| dòng, mỗi dòng tối đa 3 từ hoặc "-".',
  constraints: '1 <= n <= 2 * 10^4\n1 <= |q| <= 1000',
  examples: [{ input: '5 mouse\nmobile mouse moneypot monitor mousepad\n' }, { input: '2 xyz\nabc def\n' }],
  hintsEn: ['Sort unique products lexicographically and store up to 3 indices per Trie node, OR use lower_bound on the sorted array for each prefix!', 'Both approaches run in near-linear time.'],
  hintsVi: ['Sắp xếp tập sản phẩm phân biệt rồi lưu tối đa 3 từ đầu tại mỗi nút Trie, HOẶC chặt nhị phân lower_bound cho từng tiền tố.', 'Cả hai cách đều cực gọn và nhanh.'],
  targetComplexity: { time: 'O(N log N + |q| log N)', space: 'O(N)' },
  solve(inp) {
    const tk = tok(inp), n = Number(tk[0]), q = tk[1];
    const prods = [...new Set(tk.slice(2, 2 + n))].sort();
    const out = [];
    for (let i = 1; i <= q.length; i++) {
      const pref = q.slice(0, i);
      const hits = prods.filter((w) => w.startsWith(pref)).slice(0, 3);
      out.push(hits.length ? hits.join(' ') : '-');
    }
    return out.join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const q = rng.str(rng.int(2, 7), 'abcdef');
      const n = rng.int(3, 18);
      const ws = Array.from({ length: n }, () => q.slice(0, rng.int(0, q.length)) + rng.str(rng.int(1, 5), 'abcdef'));
      return `${n} ${q}\n${ws.join(' ')}\n`;
    });
  },
});

def({
  slug: 'maximum-xor-of-two-numbers',
  title: 'Maximum XOR of Two Numbers in an Array',
  titleVi: 'Giá trị XOR lớn nhất của hai phần tử (Trie nhị phân)',
  difficulty: 'Hard',
  topic: 'Tries',
  tags: ['trie', 'bit-manipulation'],
  statementEn: 'Given n non-negative 31-bit integers a[0..n-1], find max(a[i] ^ a[j]) over all 0 <= i, j < n.',
  statementVi: 'Cho n số nguyên không âm 31-bit a[0..n-1]. Tìm giá trị lớn nhất của phép XOR a[i] ^ a[j] với mọi 0 <= i, j < n.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers (0 <= a[i] < 2^31).',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm (< 2^31).',
  outputFormatEn: 'Maximum pairwise XOR.',
  outputFormatVi: 'Giá trị XOR lớn nhất.',
  constraints: '1 <= n <= 2 * 10^5\n0 <= a[i] < 2^31',
  examples: [{ input: '6\n3 10 5 25 2 8\n' }, { input: '1\n14\n' }],
  hintsEn: ['Insert the 31-bit binary representation (MSB bit 30 down to bit 0) of each number into a binary Trie.', 'To maximize x ^ y, greedily follow child (1 - bit) whenever present.'],
  hintsVi: ['Chèn biểu diễn nhị phân 31-bit (từ bit 30 xuống bit 0) của từng số vào Trie nhị phân.', 'Với mỗi x, ưu tiên rẽ sang nhánh bit ngược dấu (1 - bit) từ cao xuống thấp.'],
  targetComplexity: { time: 'O(31 * n)', space: 'O(31 * n)' },
  solve(inp) {
    const tk = tok(inp).map(Number), n = tk[0], a = tk.slice(1, 1 + n);
    let ans = 0, mask = 0;
    for (let bit = 30; bit >= 0; bit--) {
      mask |= 1 << bit;
      const prefixes = new Set();
      for (const x of a) prefixes.add(x & mask);
      const cand = ans | (1 << bit);
      for (const p of prefixes) if (prefixes.has((p ^ cand) | 0)) { ans = cand; break; }
    }
    return String(ans >>> 0);
  },
  gen(rng) {
    const cases = ['2\n2147483647 0\n', '3\n7 7 7\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(2, 70);
      cases.push(`${n}\n${rng.arr(n, 0, 1000000000).join(' ')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'boggle-grid-word-search-trie',
  title: 'Word Search II (2D Grid Dictionary Match)',
  titleVi: 'Tìm tập từ điển trên bảng chữ cái 2D (Trie + Quay lui)',
  difficulty: 'Hard',
  topic: 'Tries',
  tags: ['trie', 'backtracking', 'matrix'],
  statementEn: 'Given an r x c board of lowercase letters and d distinct words, find all words constructible from 4-directionally adjacent cells without reusing the same cell in one word. Output found words in lexicographical order, or NONE.',
  statementVi: 'Cho bảng ký tự r x c và d từ phân biệt. Tìm tất cả các từ ghép được từ chuỗi ô kề cạnh (4 hướng) mà không lặp lại cùng một ô trong một từ. In các từ tìm thấy theo thứ tự từ điển tăng dần, hoặc NONE.',
  inputFormatEn: 'Line 1: r, c, and d.\nNext r lines: string of length c.\nNext line: d space-separated words.',
  inputFormatVi: 'Dòng 1: r, c và d.\nr dòng tiếp: mỗi dòng một xâu độ dài c.\nDòng cuối: d từ cần tìm.',
  outputFormatEn: 'Space-separated matched words in sorted order, or NONE.',
  outputFormatVi: 'Các từ tìm thấy theo thứ tự từ điển cách nhau bởi dấu cách, hoặc NONE.',
  constraints: '1 <= r, c <= 10\n1 <= d <= 5000, 1 <= |w| <= 10',
  examples: [{ input: '4 4 4\noaan\netae\nihkr\niflv\noath pea eat rain\n' }, { input: '2 2 1\nab\ncd\nabcb\n' }],
  hintsEn: ['Build a Trie over all d words instead of running separate DFS per word.', 'Prune Trie branches once all words in a subtree have been collected!'],
  hintsVi: ['Xây một cây Trie chung cho cả d từ rồi duyệt DFS đồng thời trên bảng và Trie.', 'Cắt tỉa ngay nhánh Trie khi các từ dưới nhánh đó đã được thu thập xong!'],
  targetComplexity: { time: 'O(r * c * 4 * 3^(L-1))', space: 'O(sum |w|)' },
  solve(inp) {
    const tk = tok(inp), r = Number(tk[0]), c = Number(tk[1]), d = Number(tk[2]);
    const grid = tk.slice(3, 3 + r).map((s) => [...s]);
    const words = tk.slice(3 + r, 3 + r + d);
    const root = { ch: new Map(), word: null };
    for (const w of words) {
      let cur = root;
      for (const ch of w) { if (!cur.ch.has(ch)) cur.ch.set(ch, { ch: new Map(), word: null }); cur = cur.ch.get(ch); }
      cur.word = w;
    }
    const found = [];
    const dfs = (i, j, node) => {
      const ch = grid[i][j], nxt = node.ch.get(ch);
      if (!nxt) return;
      if (nxt.word) { found.push(nxt.word); nxt.word = null; }
      grid[i][j] = '#';
      if (i > 0 && grid[i - 1][j] !== '#') dfs(i - 1, j, nxt);
      if (i + 1 < r && grid[i + 1][j] !== '#') dfs(i + 1, j, nxt);
      if (j > 0 && grid[i][j - 1] !== '#') dfs(i, j - 1, nxt);
      if (j + 1 < c && grid[i][j + 1] !== '#') dfs(i, j + 1, nxt);
      grid[i][j] = ch;
    };
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) dfs(i, j, root);
    return found.length ? found.sort().join(' ') : 'NONE';
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const r = rng.int(2, 5), c = rng.int(2, 5), d = rng.int(3, 12);
      const grid = Array.from({ length: r }, () => rng.str(c, 'abcdef'));
      const words = [...new Set(Array.from({ length: d }, () => rng.str(rng.int(2, 5), 'abcdef')))];
      return `${r} ${c} ${words.length}\n${grid.join('\n')}\n${words.join(' ')}\n`;
    });
  },
});

// ============================================================================
// TOPIC 9: Heap / Priority Queue (11 problems: 97..107)
// ============================================================================

def({
  slug: 'kth-largest-in-stream',
  title: 'K-th Largest Element in a Stream',
  titleVi: 'Phần tử lớn thứ K trong luồng dữ liệu',
  difficulty: 'Easy',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'stream'],
  statementEn: 'Initialized with n integers (possibly < k) and parameter k, process q stream arrivals (each guaranteed to make total size >= k) and output the k-th largest element after each arrival.',
  statementVi: 'Khởi tạo với n số nguyên ban đầu và tham số k, lần lượt nhận thêm q số nguyên từ luồng (đảm bảo tổng số phần tử >= k) và in phần tử lớn thứ k sau mỗi lần thêm.',
  inputFormatEn: 'Line 1: k, n, and q.\nLine 2: n initial integers (if n > 0).\nLine 3: q stream integers.',
  inputFormatVi: 'Dòng 1: k, n và q.\nTiếp theo: n số khởi tạo rồi đến q số thêm mới.',
  outputFormatEn: 'q space-separated k-th largest answers.',
  outputFormatVi: 'q số nguyên cách nhau bởi dấu cách.',
  constraints: '1 <= k <= 10^4, 0 <= n <= 10^4, 1 <= q <= 10^4',
  examples: [{ input: '3 4 5\n4 5 8 2\n3 5 10 9 4\n' }],
  hintsEn: ['Maintain a MIN-heap of size at most k containing the k largest elements seen so far.', 'The heap top is always the k-th largest element!'],
  hintsVi: ['Duy trì một Min-Heap kích thước tối đa k chứa k phần tử lớn nhất từng gặp.', 'Đỉnh của Min-Heap luôn chính là phần tử lớn thứ k!'],
  targetComplexity: { time: 'O((n + q) log k)', space: 'O(k)' },
  solve(inp) {
    const t = tok(inp).map(Number), k = t[0], n = t[1], q = t[2];
    const cur = t.slice(3, 3 + n), out = [];
    for (let i = 0; i < q; i++) {
      cur.push(t[3 + n + i]);
      cur.sort((a, b) => b - a);
      out.push(cur[k - 1]);
    }
    return out.join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const k = rng.int(1, 8), n = rng.int(k - 1, k + 8), q = rng.int(3, 15);
      return `${k} ${n} ${q}\n${rng.arr(n, -50, 50).join(' ')}\n${rng.arr(q, -50, 50).join(' ')}\n`;
    });
  },
});

def({
  slug: 'last-stone-weight-smash',
  title: 'Last Stone Weight',
  titleVi: 'Trò chơi đập hai viên đá nặng nhất',
  difficulty: 'Easy',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'simulation'],
  statementEn: 'Repeatedly pick the two heaviest stones y >= x from n stones: if x == y both shatter; otherwise a stone of weight y - x remains. Output the last remaining stone weight or 0 if none remain.',
  statementVi: 'Mỗi lượt lấy ra hai viên đá nặng nhất y >= x: nếu x == y cả hai vỡ vụn; nếu x < y còn lại viên nặng y - x. In trọng lượng viên cuối cùng hoặc 0 nếu không còn viên nào.',
  inputFormatEn: 'Line 1: n.\nLine 2: n positive integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên dương.',
  outputFormatEn: 'Final weight (or 0).',
  outputFormatVi: 'Trọng lượng cuối cùng (hoặc 0).',
  constraints: '1 <= n <= 10^5\n1 <= w[i] <= 10^9',
  examples: [{ input: '6\n2 7 4 1 8 1\n' }, { input: '2\n5 5\n' }],
  hintsEn: ['Use a max-heap: pop two largest, push y - x if positive.', 'At most n - 1 smashes occur, taking O(n log n) total time.'],
  hintsVi: ['Dùng Max-Heap: lấy hai phần tử lớn nhất, nếu hiệu dương thì đẩy lại vào Heap.', 'Có tối đa n - 1 lần va chạm trong tổng thời gian O(n log n).'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), a = t.slice(1, 1 + t[0]);
    while (a.length > 1) {
      a.sort((x, y) => x - y);
      const y = a.pop(), x = a.pop();
      if (y > x) a.push(y - x);
    }
    return String(a[0] || 0);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const n = rng.int(1, 40); return `${n}\n${rng.arr(n, 1, 200).join(' ')}\n`; });
  },
});

def({
  slug: 'minimum-cost-connect-ropes',
  title: 'Minimum Cost to Connect Ropes (Huffman Merge)',
  titleVi: 'Chi phí nhỏ nhất nối các sợi dây (Huffman)',
  difficulty: 'Medium',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'greedy'],
  statementEn: 'Connecting two ropes of lengths a and b costs a + b and produces one rope of length a + b. Given n ropes, find the minimum total cost to connect all ropes into one (0 if n == 1).',
  statementVi: 'Nối hai sợi dây độ dài a và b tốn chi phí a + b và tạo ra sợi dây mới dài a + b. Cho n sợi dây, tìm tổng chi phí nhỏ nhất để nối tất cả thành một sợi duy nhất (bằng 0 nếu n == 1).',
  inputFormatEn: 'Line 1: n.\nLine 2: n positive integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên dương.',
  outputFormatEn: 'Minimum total cost (64-bit integer).',
  outputFormatVi: 'Tổng chi phí nhỏ nhất (số nguyên 64-bit).',
  constraints: '1 <= n <= 10^5\n1 <= len[i] <= 10^9',
  examples: [{ input: '4\n4 3 2 6\n' }, { input: '1\n10\n' }],
  hintsEn: ['Optimal Huffman tree strategy: always merge the TWO SHORTEST ropes currently in a min-heap.', 'Use 64-bit integers for both merged lengths and cumulative cost.'],
  hintsVi: ['Tham lam Huffman tối ưu: luôn lấy HAI SỢI NGẮN NHẤT trong Min-Heap để nối trước.', 'Dùng số nguyên 64-bit cho cả độ dài gộp và tổng chi phí.'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp), n = Number(t[0]), a = t.slice(1, 1 + n).map(BigInt);
    let cost = 0n;
    while (a.length > 1) {
      a.sort((x, y) => (x > y ? -1 : x < y ? 1 : 0));
      const s = a.pop() + a.pop();
      cost += s;
      a.push(s);
    }
    return String(cost);
  },
  gen(rng) {
    return ['3\n1000000000 1000000000 1000000000\n', ...Array.from({ length: 9 }, () => { const n = rng.int(2, 35); return `${n}\n${rng.arr(n, 1, 500).join(' ')}\n`; })];
  },
});

def({
  slug: 'k-closest-points-to-origin',
  title: 'K Closest Points to Origin',
  titleVi: 'K điểm gần gốc tọa độ nhất',
  difficulty: 'Medium',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'geometry', 'sorting'],
  statementEn: 'Given n points (x, y) on the 2D plane and integer k, output the k points closest to (0, 0) ordered by squared Euclidean distance x^2 + y^2 ascending (tie-break by smaller x, then smaller y).',
  statementVi: 'Cho n điểm (x, y) trên mặt phẳng và số nguyên k. In ra k điểm gần gốc (0, 0) nhất theo thứ tự khoảng cách bình phương x^2 + y^2 tăng dần (nếu bằng nhau ưu tiên x nhỏ hơn, rồi y nhỏ hơn).',
  inputFormatEn: 'Line 1: n and k.\nNext n lines: x y.',
  inputFormatVi: 'Dòng 1: n và k.\nn dòng tiếp: tọa độ x y.',
  outputFormatEn: 'k lines: x y.',
  outputFormatVi: 'k dòng: x y.',
  constraints: '1 <= k <= n <= 10^5\n-10^4 <= x, y <= 10^4',
  examples: [{ input: '2 1\n1 3\n-2 2\n' }, { input: '3 2\n3 3\n5 -1\n-2 4\n' }],
  hintsEn: ['Compare exact integer squared distances x*x + y*y without calling sqrt().', 'Maintain a size-k max-heap (evicting farthest) then sort the k winners for output.'],
  hintsVi: ['So sánh trực tiếp bình phương khoảng cách nguyên x*x + y*y, không cần lấy căn.', 'Dùng Max-Heap cỡ k giữ k điểm gần nhất rồi sắp xếp k điểm kết quả.'],
  targetComplexity: { time: 'O(n log k)', space: 'O(k)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], k = t[1], pts = [];
    for (let i = 0; i < n; i++) pts.push([t[2 + 2 * i], t[3 + 2 * i]]);
    pts.sort((a, b) => (a[0] * a[0] + a[1] * a[1]) - (b[0] * b[0] + b[1] * b[1]) || a[0] - b[0] || a[1] - b[1]);
    return pts.slice(0, k).map((p) => `${p[0]} ${p[1]}`).join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 35), k = rng.int(1, n);
      const rows = Array.from({ length: n }, () => `${rng.int(-30, 30)} ${rng.int(-30, 30)}`);
      return `${n} ${k}\n${rows.join('\n')}\n`;
    });
  },
});

def({
  slug: 'kth-largest-element-array',
  title: 'K-th Largest Element in an Array',
  titleVi: 'Phần tử lớn thứ K trong mảng',
  difficulty: 'Medium',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'quickselect'],
  statementEn: 'Given n integers and k (1 <= k <= n), find the k-th largest element in sorted order (not the k-th distinct element).',
  statementVi: 'Cho mảng n số nguyên và k (1 <= k <= n). Tìm phần tử lớn thứ k khi sắp xếp giảm dần (tính cả các phần tử trùng nhau).',
  inputFormatEn: 'Line 1: n and k.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n và k.\nDòng 2: n số nguyên.',
  outputFormatEn: 'k-th largest value.',
  outputFormatVi: 'Giá trị lớn thứ k.',
  constraints: '1 <= k <= n <= 2 * 10^5\n-10^9 <= a[i] <= 10^9',
  examples: [{ input: '6 2\n3 2 1 5 6 4\n' }, { input: '9 4\n3 2 3 1 2 4 5 5 6\n' }],
  hintsEn: ['Either maintain a min-heap of size k in O(n log k), or use randomized 3-way Quickselect for expected O(n).', '3-way partition avoids O(n^2) worst case on arrays with many equal elements!'],
  hintsVi: ['Dùng Min-Heap kích thước k trong O(n log k), hoặc Quickselect phân hoạch 3 chiều đạt kỳ vọng O(n).', 'Phân hoạch 3 chiều tránh suy biến O(n^2) khi mảng có nhiều phần tử bằng nhau!'],
  targetComplexity: { time: 'O(n) average / O(n log k) worst', space: 'O(k)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], k = t[1];
    return String(t.slice(2, 2 + n).sort((a, b) => b - a)[k - 1]);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const n = rng.int(1, 70), k = rng.int(1, n); return `${n} ${k}\n${rng.arr(n, -100, 100).join(' ')}\n`; });
  },
});

def({
  slug: 'task-scheduler-cooldown',
  title: 'Task Scheduler With Cooldown K',
  titleVi: 'Lập lịch tác vụ CPU với thời gian nghỉ K',
  difficulty: 'Medium',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'greedy', 'math'],
  statementEn: 'Given uppercase task letters A..Z and cooldown k (identical tasks must be separated by at least k intervals; CPU may idle or run other tasks), find the minimum total CPU intervals needed.',
  statementVi: 'Cho xâu chữ hoa A..Z biểu diễn các tác vụ và chu kỳ nghỉ k (hai tác vụ cùng loại phải cách nhau ít nhất k nhịp). Tìm tổng số nhịp CPU tối thiểu để hoàn thành toàn bộ.',
  inputFormatEn: 'Line 1: k.\nLine 2: uppercase string tasks.',
  inputFormatVi: 'Dòng 1: k.\nDòng 2: xâu chữ hoa các tác vụ.',
  outputFormatEn: 'Minimum CPU intervals.',
  outputFormatVi: 'Số nhịp CPU ít nhất.',
  constraints: '0 <= k <= 10^5\n1 <= |tasks| <= 2 * 10^5',
  examples: [{ input: '2\nAAABBB\n' }, { input: '0\nAAABBB\n' }, { input: '2\nAAAAAABCDEFG\n' }],
  hintsEn: ['Let maxFreq be the highest task count and numMax be how many distinct tasks tie for maxFreq.', 'Answer is max(|tasks|, (maxFreq - 1) * (k + 1) + numMax).'],
  hintsVi: ['Gọi maxFreq là tần suất lớn nhất và numMax là số loại tác vụ cùng đạt maxFreq.', 'Đáp án chính xác bằng max(|tasks|, (maxFreq - 1) * (k + 1) + numMax).'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const [ks, s] = tok(inp), k = Number(ks), cnt = new Int32Array(26);
    for (let i = 0; i < s.length; i++) cnt[s.charCodeAt(i) - 65]++;
    const mx = Math.max(...cnt), numMax = cnt.filter((x) => x === mx).length;
    return String(Math.max(s.length, (mx - 1) * (k + 1) + numMax));
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => `${rng.int(0, 8)}\n${rng.str(rng.int(3, 60), 'ABCDEF')}\n`);
  },
});

def({
  slug: 'furthest-building-bricks-ladders',
  title: 'Furthest Building Reachable (Bricks & Ladders)',
  titleVi: 'Tòa nhà xa nhất đi tới bằng gạch và thang',
  difficulty: 'Medium',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'greedy'],
  statementEn: 'Starting at building 0 among heights h[0..n-1] with `bricks` bricks and `ladders` ladders: moving down or equal is free; climbing dh = h[i+1] - h[i] > 0 uses either dh bricks OR 1 ladder. Return the furthest 0-based index reachable.',
  statementVi: 'Xuất phát từ tòa nhà 0 trong dãy độ cao h[0..n-1] với số gạch `bricks` và số thang `ladders`: đi xuống hoặc ngang không tốn gì; leo lên dh = h[i+1] - h[i] > 0 tốn dh viên gạch HOẶC 1 chiếc thang. Tìm chỉ số xa nhất tới được.',
  inputFormatEn: 'Line 1: n, bricks, and ladders.\nLine 2: n positive integers h[0..n-1].',
  inputFormatVi: 'Dòng 1: n, bricks và ladders.\nDòng 2: n độ cao h[0..n-1].',
  outputFormatEn: 'Furthest 0-based building index.',
  outputFormatVi: 'Chỉ số tòa nhà xa nhất (0-based).',
  constraints: '1 <= n <= 10^5\n0 <= bricks <= 10^9, 0 <= ladders <= n',
  examples: [{ input: '7 5 1\n4 2 7 6 9 14 12\n' }, { input: '4 10 2\n4 12 2 7\n' }],
  hintsEn: ['Reserve ladders for the `ladders` LARGEST positive climbs seen so far using a min-heap.', 'Whenever heap size exceeds `ladders`, pay the smallest climb in the heap using bricks; stop when bricks < 0.'],
  hintsVi: ['Dành thang cho `ladders` bước leo CAO NHẤT bằng một Min-Heap.', 'Khi kích thước Heap vượt `ladders`, lấy bước leo nhỏ nhất ra trả bằng gạch; dừng ngay khi gạch âm.'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    let bricks = t[1];
    const ladders = t[2], h = t.slice(3, 3 + n), climbs = [];
    for (let i = 0; i < n - 1; i++) {
      const dh = h[i + 1] - h[i];
      if (dh <= 0) continue;
      climbs.push(dh);
      climbs.sort((a, b) => b - a);
      if (climbs.length > ladders) {
        bricks -= climbs.pop();
        if (bricks < 0) return String(i);
      }
    }
    return String(n - 1);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 45);
      return `${n} ${rng.int(0, 80)} ${rng.int(0, 5)}\n${rng.arr(n, 1, 50).join(' ')}\n`;
    });
  },
});

def({
  slug: 'k-smallest-pair-sums',
  title: 'K Smallest Pair Sums From Two Sorted Arrays',
  titleVi: 'K tổng cặp nhỏ nhất từ hai mảng tăng',
  difficulty: 'Medium',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'array'],
  statementEn: 'Given two non-decreasing arrays A (size n) and B (size m) and integer k (1 <= k <= n * m), output the k smallest sums A[i] + B[j] in non-decreasing order.',
  statementVi: 'Cho hai mảng không giảm A (cỡ n) và B (cỡ m) cùng số nguyên k (1 <= k <= n * m). In ra k tổng A[i] + B[j] nhỏ nhất theo thứ tự không giảm.',
  inputFormatEn: 'Line 1: n, m, and k.\nLine 2: n sorted integers.\nLine 3: m sorted integers.',
  inputFormatVi: 'Dòng 1: n, m và k.\nDòng 2: n số của A.\nDòng 3: m số của B.',
  outputFormatEn: 'k space-separated sums.',
  outputFormatVi: 'k tổng nhỏ nhất cách nhau bởi dấu cách.',
  constraints: '1 <= n, m <= 5 * 10^4\n1 <= k <= min(10^5, n * m)',
  examples: [{ input: '3 3 3\n1 7 11\n2 4 6\n' }, { input: '2 2 4\n1 1\n2 3\n' }],
  hintsEn: ['Seed a min-heap with (A[i] + B[0], i, 0) for i = 0..min(n - 1, k - 1).', 'When popping (sum, i, j), push (A[i] + B[j + 1], i, j + 1) if j + 1 < m.'],
  hintsVi: ['Khởi tạo Min-Heap với các bộ (A[i] + B[0], i, 0) cho i = 0..min(n - 1, k - 1).', 'Mỗi lần lấy (sum, i, j) ra, đẩy tiếp (A[i] + B[j + 1], i, j + 1) nếu j + 1 < m.'],
  targetComplexity: { time: 'O(k log(min(n, k)))', space: 'O(min(n, k))' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], k = t[2];
    const a = t.slice(3, 3 + n), b = t.slice(3 + n, 3 + n + m), sums = [];
    for (let i = 0; i < Math.min(n, k); i++) for (let j = 0; j < Math.min(m, k); j++) sums.push(a[i] + b[j]);
    sums.sort((x, y) => x - y);
    return sums.slice(0, k).join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 20), m = rng.int(2, 20), k = rng.int(1, Math.min(30, n * m));
      return `${n} ${m} ${k}\n${rng.arr(n, -30, 30).sort((a, b) => a - b).join(' ')}\n${rng.arr(m, -30, 30).sort((a, b) => a - b).join(' ')}\n`;
    });
  },
});

def({
  slug: 'running-median-stream-doubled',
  title: 'Running Median of Data Stream (Doubled)',
  titleVi: 'Trung vị động của luồng dữ liệu (Hai Heap)',
  difficulty: 'Hard',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'two-heaps', 'stream'],
  statementEn: 'As n integers arrive one by one, output TWICE the median of the prefix a[0..i] after each element i (always an exact integer).',
  statementVi: 'Khi n số nguyên lần lượt đi vào luồng, sau mỗi phần tử thứ i hãy in HAI LẦN trung vị của dãy a[0..i] (luôn là số nguyên chính xác).',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'n space-separated doubled medians.',
  outputFormatVi: 'n giá trị 2 * trung_vị cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 10^5\n-10^8 <= a[i] <= 10^8',
  examples: [{ input: '3\n1 2 3\n' }, { input: '4\n5 15 1 3\n' }],
  hintsEn: ['Maintain a max-heap `lower` (size ceil(m/2)) and a min-heap `upper` (size floor(m/2)).', 'Rebalance sizes within 1 after every insertion in O(log i).'],
  hintsVi: ['Duy trì Max-Heap cho nửa nhỏ hơn và Min-Heap cho nửa lớn hơn.', 'Cân bằng kích thước hai Heap lệch nhau tối đa 1 phần tử sau mỗi bước trong O(log i).'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], cur = [], out = [];
    for (let i = 0; i < n; i++) {
      cur.push(t[1 + i]);
      cur.sort((a, b) => a - b);
      const L = cur.length;
      out.push(L % 2 === 1 ? 2 * cur[L >> 1] : cur[(L >> 1) - 1] + cur[L >> 1]);
    }
    return out.join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const n = rng.int(1, 45); return `${n}\n${rng.arr(n, -100, 100).join(' ')}\n`; });
  },
});

def({
  slug: 'ipo-maximize-capital-two-heaps',
  title: 'IPO Maximize Final Capital (Two Heaps)',
  titleVi: 'Tối đa hóa vốn đầu tư dự án (Hai Heap)',
  difficulty: 'Hard',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'greedy', 'sorting'],
  statementEn: 'Given at most k project selections, initial capital W, and n projects each requiring minimum capital c[i] to start and yielding pure profit p[i] (added to W upon completion), maximize final capital.',
  statementVi: 'Được chọn thực hiện tối đa k dự án khác nhau với vốn khởi điểm W. Dự án i cần vốn tối thiểu c[i] để bắt đầu và mang lại lợi nhuận ròng p[i] cộng thêm vào vốn. Tìm số vốn lớn nhất đạt được.',
  inputFormatEn: 'Line 1: n, k, and W.\nLine 2: n profits p[0..n-1].\nLine 3: n required capitals c[0..n-1].',
  inputFormatVi: 'Dòng 1: n, k và W.\nDòng 2: n lợi nhuận p[0..n-1].\nDòng 3: n mức vốn yêu cầu c[0..n-1].',
  outputFormatEn: 'Maximum final capital (64-bit integer).',
  outputFormatVi: 'Tổng vốn cuối cùng lớn nhất.',
  constraints: '1 <= n <= 10^5, 1 <= k <= 10^5\n0 <= W, p[i], c[i] <= 10^9',
  examples: [{ input: '3 2 0\n1 2 3\n0 1 1\n' }, { input: '3 3 0\n1 2 3\n0 1 2\n' }],
  hintsEn: ['Sort projects by required capital c[i] ascending.', 'In each of up to k rounds, push all newly affordable projects (c[i] <= W) into a max-heap of profits and pop the highest profit!'],
  hintsVi: ['Sắp xếp dự án tăng dần theo vốn yêu cầu c[i].', 'Ở mỗi vòng (tối đa k vòng), đẩy mọi dự án đủ vốn (c[i] <= W) vào Max-Heap theo lợi nhuận và chọn dự án lãi cao nhất!'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], k = t[1];
    let W = BigInt(t[2]);
    const prj = [];
    for (let i = 0; i < n; i++) prj.push([BigInt(t[3 + n + i]), BigInt(t[3 + i])]);
    prj.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const avail = [];
    let idx = 0;
    for (let step = 0; step < k; step++) {
      while (idx < n && prj[idx][0] <= W) avail.push(prj[idx++][1]);
      if (!avail.length) break;
      avail.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      W += avail.pop();
    }
    return String(W);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 35), k = rng.int(1, n), W = rng.int(0, 15);
      return `${n} ${k} ${W}\n${rng.arr(n, 1, 50).join(' ')}\n${rng.arr(n, 0, 40).join(' ')}\n`;
    });
  },
});

def({
  slug: 'minimum-interval-containing-query',
  title: 'Minimum Interval Containing Each Query',
  titleVi: 'Đoạn ngắn nhất phủ từng điểm truy vấn',
  difficulty: 'Medium',
  topic: 'Heap / Priority Queue',
  tags: ['heap', 'sweep-line', 'sorting'],
  statementEn: 'Given n closed intervals [l_i, r_i] (size = r_i - l_i + 1) and q point queries x_j, output for each query the smallest size of any interval containing x_j, or -1 if none.',
  statementVi: 'Cho n đoạn đóng [l_i, r_i] (độ dài = r_i - l_i + 1) và q điểm truy vấn x_j. Với mỗi x_j, tìm độ dài nhỏ nhất của một đoạn phủ x_j, hoặc -1 nếu không có.',
  inputFormatEn: 'Line 1: n and q.\nNext n lines: l_i r_i.\nLast line: q space-separated queries.',
  inputFormatVi: 'Dòng 1: n và q.\nn dòng tiếp: l_i r_i.\nDòng cuối: q điểm truy vấn.',
  outputFormatEn: 'q space-separated answers.',
  outputFormatVi: 'q kết quả cách nhau bởi dấu cách.',
  constraints: '1 <= n, q <= 10^5\n1 <= l_i <= r_i <= 10^7, 1 <= x_j <= 10^7',
  examples: [{ input: '4 4\n1 4\n2 4\n3 6\n4 4\n2 3 4 5\n' }],
  hintsEn: ['Sort both intervals (by l_i) and offline queries (keeping original indices).', 'Push intervals with l_i <= x into a min-heap keyed by (size, r_i), then pop expired r_i < x before reading the top!'],
  hintsVi: ['Sắp xếp các đoạn theo l_i và sắp xếp offline các điểm truy vấn kèm chỉ số gốc.', 'Đẩy các đoạn có l_i <= x vào Min-Heap theo độ dài, loại các đoạn hết hạn r_i < x ở đỉnh rồi ghi nhận kết quả.'],
  targetComplexity: { time: 'O((n + q) log n)', space: 'O(n + q)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], q = t[1], ivs = [];
    let p = 2;
    for (let i = 0; i < n; i++) ivs.push([t[p++], t[p++]]);
    const out = [];
    for (let j = 0; j < q; j++) {
      const x = t[p++];
      let best = Infinity;
      for (const [l, r] of ivs) if (l <= x && x <= r) best = Math.min(best, r - l + 1);
      out.push(best === Infinity ? -1 : best);
    }
    return out.join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 30), q = rng.int(3, 25);
      const ivs = Array.from({ length: n }, () => { const a = rng.int(1, 50), b = rng.int(1, 50); return `${Math.min(a, b)} ${Math.max(a, b)}`; });
      return `${n} ${q}\n${ivs.join('\n')}\n${rng.arr(q, 1, 55).join(' ')}\n`;
    });
  },
});

// ============================================================================
// TOPIC 10: Backtracking (11 problems: 108..118)
// ============================================================================

def({
  slug: 'binary-strings-without-adjacent-ones',
  title: 'Generate Binary Strings Without Adjacent 1s',
  titleVi: 'Liệt kê xâu nhị phân không có hai số 1 kề nhau',
  difficulty: 'Easy',
  topic: 'Backtracking',
  tags: ['backtracking', 'string'],
  statementEn: 'Given integer n (1 <= n <= 16), output all binary strings of length n with no two adjacent 1s in lexicographical order, one per line.',
  statementVi: 'Cho số nguyên n (1 <= n <= 16). Liệt kê mọi xâu nhị phân độ dài n không chứa hai ký tự 1 liền kề theo thứ tự từ điển tăng dần, mỗi xâu một dòng.',
  inputFormatEn: 'Single integer n.',
  inputFormatVi: 'Một số nguyên n.',
  outputFormatEn: 'Valid binary strings, one per line.',
  outputFormatVi: 'Mỗi dòng một xâu nhị phân hợp lệ.',
  constraints: '1 <= n <= 16',
  examples: [{ input: '3\n' }, { input: '1\n' }],
  hintsEn: ['Branch on "0" first, then branch on "1" only when the previous character is not "1".', 'Count of valid strings equals Fibonacci F_{n+2}.'],
  hintsVi: ['Luôn thử gắn "0" trước, sau đó chỉ gắn "1" nếu ký tự liền trước khác "1".', 'Số lượng xâu sinh ra bằng số Fibonacci F_{n+2}.'],
  targetComplexity: { time: 'O(n * phi^n)', space: 'O(n)' },
  solve(inp) {
    const n = Number(tok(inp)[0]), out = [];
    const go = (s) => { if (s.length === n) { out.push(s); return; } go(s + '0'); if (!s.endsWith('1')) go(s + '1'); };
    go('');
    return out.join('\n');
  },
  gen() { return ['2\n', '4\n', '5\n', '6\n', '7\n', '8\n', '9\n', '10\n', '11\n', '12\n']; },
});

def({
  slug: 'subset-xor-totals-sum',
  title: 'Sum of All Subset XOR Totals',
  titleVi: 'Tổng giá trị XOR của mọi tập con',
  difficulty: 'Easy',
  topic: 'Backtracking',
  tags: ['backtracking', 'bit-manipulation'],
  statementEn: 'Given n non-negative integers, compute the sum of XOR totals over all 2^n subsets (the XOR total of the empty subset is 0).',
  statementVi: 'Cho n số nguyên không âm. Tính tổng giá trị XOR của tất cả 2^n tập con (tập rỗng có XOR bằng 0).',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Sum of subset XORs (64-bit integer).',
  outputFormatVi: 'Tổng XOR của mọi tập con.',
  constraints: '1 <= n <= 18\n0 <= a[i] <= 10^6',
  examples: [{ input: '2\n1 3\n' }, { input: '3\n5 1 6\n' }],
  hintsEn: ['Backtrack include/exclude in O(2^n), or note every bit present in bitwise OR appears in 1-state in exactly 2^(n-1) subsets!', 'Thus sum equals (a[0] | a[1] | ... | a[n-1]) * 2^(n-1).'],
  hintsVi: ['Quay lui chọn/bỏ trong O(2^n), hoặc nhận xét mỗi bit bằng 1 trong phép OR xuất hiện ở đúng 2^(n-1) tập con!', 'Suy ra tổng bằng (OR toàn mảng) * 2^(n-1).'],
  targetComplexity: { time: 'O(2^n) or O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    let orAll = 0n;
    for (let i = 0; i < n; i++) orAll |= BigInt(t[1 + i]);
    return String(orAll << BigInt(n - 1));
  },
  gen(rng) {
    return Array.from({ length: 10 }, (_, i) => { const n = i + 2; return `${n}\n${rng.arr(n, 0, 500).join(' ')}\n`; });
  },
});

def({
  slug: 'unique-subsets-lexicographical',
  title: 'Unique Subsets (Lexicographical Order)',
  titleVi: 'Liệt kê mọi tập con phân biệt',
  difficulty: 'Medium',
  topic: 'Backtracking',
  tags: ['backtracking', 'sorting'],
  statementEn: 'Given n integers (possibly with duplicates), list all unique subsets (each sorted non-decreasingly). Print count k on line 1, then k lines in lexicographical order (use "-" for the empty subset, printed first).',
  statementVi: 'Cho n số nguyên (có thể trùng). Liệt kê mọi tập con phân biệt (mỗi tập viết không giảm). Dòng 1 in số lượng k, dòng 2 in "-" cho tập rỗng, sau đó in các tập con theo thứ tự từ điển số học.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Line 1: k.\nLine 2: -.\nRemaining lines: space-separated subset elements.',
  outputFormatVi: 'Dòng 1: k, dòng 2: -, các dòng tiếp theo là từng tập con.',
  constraints: '1 <= n <= 10\n-20 <= a[i] <= 20',
  examples: [{ input: '3\n1 2 2\n' }, { input: '1\n0\n' }],
  hintsEn: ['Sort a[] ascending first.', 'At recursion depth start, skip i > start when a[i] == a[i - 1] to avoid duplicate subsets.'],
  hintsVi: ['Sắp xếp mảng tăng dần trước khi quay lui.', 'Tại vòng lặp từ `start`, bỏ qua i > start nếu a[i] == a[i - 1] để khử tập con trùng.'],
  targetComplexity: { time: 'O(n * 2^n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], a = t.slice(1, 1 + n).sort((x, y) => x - y);
    const res = ['-'], cur = [];
    const dfs = (st) => {
      for (let i = st; i < n; i++) {
        if (i > st && a[i] === a[i - 1]) continue;
        cur.push(a[i]);
        res.push(cur.join(' '));
        dfs(i + 1);
        cur.pop();
      }
    };
    dfs(0);
    return [String(res.length), ...res].join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const n = rng.int(2, 7); return `${n}\n${rng.arr(n, -5, 5).join(' ')}\n`; });
  },
});

def({
  slug: 'combination-sum-unlimited',
  title: 'Combination Sum (Unlimited Reuse)',
  titleVi: 'Tổ hợp có tổng bằng Target (Chọn lặp)',
  difficulty: 'Medium',
  topic: 'Backtracking',
  tags: ['backtracking'],
  statementEn: 'Given n distinct positive integers and positive target, find all non-decreasing combinations summing to target (elements may be reused unlimited times). Print count k on line 1, followed by k lines in lexicographical order.',
  statementVi: 'Cho n số nguyên dương phân biệt và số dương target. Tìm mọi dãy không giảm có tổng bằng target (mỗi số được chọn lặp tùy ý). Dòng 1 in k, k dòng sau in các tổ hợp theo thứ tự từ điển.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n distinct positive integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên dương phân biệt.',
  outputFormatEn: 'Line 1: k.\nNext k lines: space-separated combination.',
  outputFormatVi: 'Dòng 1: k.\nk dòng tiếp: từng tổ hợp.',
  constraints: '1 <= n <= 15, 2 <= a[i] <= 30, 1 <= target <= 35',
  examples: [{ input: '4 7\n2 3 6 7\n' }, { input: '1 3\n2\n' }],
  hintsEn: ['Sort candidates ascending and prune immediately when a[i] > remaining.', 'Pass `i` (not `i + 1`) when recursing so the same candidate can be picked again.'],
  hintsVi: ['Sắp xếp ứng viên tăng dần và cắt nhánh ngay khi a[i] > phần tổng còn thiếu.', 'Gọi đệ quy giữ nguyên chỉ số `i` để cho phép chọn lặp.'],
  targetComplexity: { time: 'O(N^(T/min))', space: 'O(T)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], target = t[1], a = t.slice(2, 2 + n).sort((x, y) => x - y);
    const res = [], cur = [];
    const go = (st, rem) => {
      if (rem === 0) { res.push(cur.join(' ')); return; }
      for (let i = st; i < n && a[i] <= rem; i++) { cur.push(a[i]); go(i, rem - a[i]); cur.pop(); }
    };
    go(0, target);
    return [String(res.length), ...res].join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 7), a = rng.distinctArr(n, 2, 15), target = rng.int(5, 22);
      return `${n} ${target}\n${a.join(' ')}\n`;
    });
  },
});

def({
  slug: 'combination-sum-single-use',
  title: 'Combination Sum II (Single Use With Duplicates)',
  titleVi: 'Tổ hợp có tổng bằng Target (Mỗi phần tử dùng tối đa 1 lần)',
  difficulty: 'Medium',
  topic: 'Backtracking',
  tags: ['backtracking', 'sorting'],
  statementEn: 'Given n positive integers (with duplicates) and target, find all unique non-decreasing combinations using each array index at most once that sum to target. Print k on line 1, then k lexicographical lines.',
  statementVi: 'Cho n số nguyên dương (có thể trùng) và target. Tìm mọi tổ hợp không giảm phân biệt có tổng bằng target (mỗi vị trí dùng tối đa 1 lần). Dòng 1 in k, tiếp theo in k dòng theo thứ tự từ điển.',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n positive integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên dương.',
  outputFormatEn: 'Line 1: k.\nNext k lines: combination.',
  outputFormatVi: 'Dòng 1: k.\nk dòng tiếp: tổ hợp.',
  constraints: '1 <= n <= 25, 1 <= a[i], target <= 35',
  examples: [{ input: '7 8\n10 1 2 7 6 1 5\n' }, { input: '5 5\n2 5 2 1 2\n' }],
  hintsEn: ['Sort candidates ascending.', 'Skip duplicate values at the same recursion depth (i > start && a[i] == a[i-1]) and recurse with i + 1.'],
  hintsVi: ['Sắp xếp mảng tăng dần.', 'Bỏ qua giá trị trùng ở cùng tầng đệ quy (i > start && a[i] == a[i-1]) và đệ quy sang i + 1.'],
  targetComplexity: { time: 'O(2^n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], target = t[1], a = t.slice(2, 2 + n).sort((x, y) => x - y);
    const res = [], cur = [];
    const go = (st, rem) => {
      if (rem === 0) { res.push(cur.join(' ')); return; }
      for (let i = st; i < n && a[i] <= rem; i++) {
        if (i > st && a[i] === a[i - 1]) continue;
        cur.push(a[i]); go(i + 1, rem - a[i]); cur.pop();
      }
    };
    go(0, target);
    return [String(res.length), ...res].join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(4, 12), target = rng.int(4, 18);
      return `${n} ${target}\n${rng.arr(n, 1, 10).join(' ')}\n`;
    });
  },
});

def({
  slug: 'unique-permutations-lexicographical',
  title: 'Unique Permutations (Lexicographical)',
  titleVi: 'Liệt kê hoán vị phân biệt theo thứ tự từ điển',
  difficulty: 'Medium',
  topic: 'Backtracking',
  tags: ['backtracking'],
  statementEn: 'Given n integers (possibly containing duplicates), output count k on line 1 followed by all unique permutations in lexicographical order.',
  statementVi: 'Cho n số nguyên (có thể trùng). In số lượng hoán vị phân biệt k ở dòng 1, theo sau là k dòng liệt kê các hoán vị theo thứ tự từ điển tăng dần.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Line 1: k.\nNext k lines: permutation.',
  outputFormatVi: 'Dòng 1: k.\nk dòng tiếp: từng hoán vị.',
  constraints: '1 <= n <= 7\n-10 <= a[i] <= 10',
  examples: [{ input: '3\n1 1 2\n' }, { input: '3\n1 2 3\n' }],
  hintsEn: ['Sort a[] ascending and track `used[i]`.', 'Skip index i if `i > 0 && a[i] == a[i-1] && !used[i-1]` — ensures identical elements are placed in canonical index order.'],
  hintsVi: ['Sắp xếp a[] tăng dần và dùng mảng đánh dấu `used[i]`.', 'Bỏ qua i nếu `i > 0 && a[i] == a[i-1] && !used[i-1]` để khử hoán vị trùng.'],
  targetComplexity: { time: 'O(n * n!)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], a = t.slice(1, 1 + n).sort((x, y) => x - y);
    const used = new Uint8Array(n), cur = [], res = [];
    const go = () => {
      if (cur.length === n) { res.push(cur.join(' ')); return; }
      for (let i = 0; i < n; i++) {
        if (used[i] || (i > 0 && a[i] === a[i - 1] && !used[i - 1])) continue;
        used[i] = 1; cur.push(a[i]); go(); cur.pop(); used[i] = 0;
      }
    };
    go();
    return [String(res.length), ...res].join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const n = rng.int(1, 6); return `${n}\n${rng.arr(n, -2, 3).join(' ')}\n`; });
  },
});

def({
  slug: 'generate-well-formed-parentheses',
  title: 'Generate Well-Formed Parentheses',
  titleVi: 'Sinh mọi dãy ngoặc đúng độ dài 2N',
  difficulty: 'Medium',
  topic: 'Backtracking',
  tags: ['backtracking', 'catalan'],
  statementEn: 'Given n pairs of parentheses (1 <= n <= 8), output all valid balanced parenthesis strings in lexicographical order ("(" < ")"), one per line.',
  statementVi: 'Cho n cặp ngoặc đơn (1 <= n <= 8). In mọi dãy ngoặc đúng độ dài 2n theo thứ tự từ điển tăng dần ("(" đứng trước ")"), mỗi dãy một dòng.',
  inputFormatEn: 'Single integer n.',
  inputFormatVi: 'Một số nguyên n.',
  outputFormatEn: 'Valid strings, one per line.',
  outputFormatVi: 'Mỗi dòng một dãy ngoặc đúng.',
  constraints: '1 <= n <= 8',
  examples: [{ input: '3\n' }, { input: '1\n' }],
  hintsEn: ['Track `open` (< n) and `close` (< open).', 'Try appending "(" before ")" so output is naturally lexicographical!'],
  hintsVi: ['Theo dõi số ngoặc mở `open` (< n) và ngoặc đóng `close` (< open).', 'Thử nhánh "(" trước nhánh ")" để tự động đạt thứ tự từ điển!'],
  targetComplexity: { time: 'O(4^n / sqrt(n))', space: 'O(n)' },
  solve(inp) {
    const n = Number(tok(inp)[0]), out = [];
    const go = (s, o, c) => { if (s.length === 2 * n) { out.push(s); return; } if (o < n) go(s + '(', o + 1, c); if (c < o) go(s + ')', o, c + 1); };
    go('', 0, 0);
    return out.join('\n');
  },
  gen() { return ['1\n', '2\n', '3\n', '4\n', '5\n', '6\n', '7\n', '8\n', '2\n', '4\n']; },
});

def({
  slug: 'word-search-2d-board',
  title: 'Word Search on 2D Character Board',
  titleVi: 'Tìm đường ghép từ trên bảng chữ cái 2D',
  difficulty: 'Medium',
  topic: 'Backtracking',
  tags: ['backtracking', 'matrix'],
  statementEn: 'Given an r x c grid of uppercase letters and target word W, determine if W exists along a 4-directionally adjacent path visiting each cell at most once.',
  statementVi: 'Cho bảng chữ cái in hoa kích thước r x c và từ W. Kiểm tra xem có đường đi nối các ô kề cạnh (4 hướng, không thăm lặp ô) tạo thành từ W hay không.',
  inputFormatEn: 'Line 1: r, c, and word W.\nNext r lines: uppercase string of length c.',
  inputFormatVi: 'Dòng 1: r, c và từ W.\nr dòng tiếp: mỗi dòng c chữ cái in hoa.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= r, c <= 6\n1 <= |W| <= 15',
  examples: [{ input: '3 4 ABCCED\nABCE\nSFCS\nADEE\n' }, { input: '3 4 ABCB\nABCE\nSFCS\nADEE\n' }],
  hintsEn: ['Mark visited cells temporarily in-place (e.g., "#") and restore upon backtracking.', 'Prune immediately if board lacks sufficient character counts for W.'],
  hintsVi: ['Đánh dấu ô đang thăm ngay trên bảng (ví dụ "#") và hoàn trả khi quay lui.', 'Cắt tỉa sớm nếu tần suất ký tự trên bảng không đủ cho W.'],
  targetComplexity: { time: 'O(r * c * 3^|W|)', space: 'O(|W|)' },
  solve(inp) {
    const tk = tok(inp), r = Number(tk[0]), c = Number(tk[1]), w = tk[2];
    const g = tk.slice(3, 3 + r).map((s) => [...s]);
    const dfs = (i, j, k) => {
      if (g[i][j] !== w[k]) return false;
      if (k === w.length - 1) return true;
      const tmp = g[i][j]; g[i][j] = '#';
      const ok = (i > 0 && dfs(i - 1, j, k + 1)) || (i + 1 < r && dfs(i + 1, j, k + 1)) || (j > 0 && dfs(i, j - 1, k + 1)) || (j + 1 < c && dfs(i, j + 1, k + 1));
      g[i][j] = tmp;
      return ok;
    };
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) if (dfs(i, j, 0)) return 'YES';
    return 'NO';
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const r = rng.int(2, 5), c = rng.int(2, 5);
      const rows = Array.from({ length: r }, () => rng.str(c, 'ABCD'));
      const w = rng.str(rng.int(2, 7), 'ABCD');
      return `${r} ${c} ${w}\n${rows.join('\n')}\n`;
    });
  },
});

def({
  slug: 'palindrome-partitioning-ways',
  title: 'Palindrome Partitioning Ways',
  titleVi: 'Liệt kê cách phân hoạch xâu đối xứng',
  difficulty: 'Medium',
  topic: 'Backtracking',
  tags: ['backtracking', 'dp', 'string'],
  statementEn: 'Partition lowercase string s into contiguous palindromic substrings in all possible ways. Print count k on line 1, then k lines ordered by cut lengths (trying shorter valid prefixes first).',
  statementVi: 'Phân hoạch xâu chữ thường s thành các đoạn con liên tiếp đều đối xứng. Dòng 1 in số cách k, k dòng sau in các phân hoạch theo thứ tự thử đoạn đầu từ ngắn đến dài.',
  inputFormatEn: 'Single lowercase string s.',
  inputFormatVi: 'Một dòng chứa xâu s.',
  outputFormatEn: 'Line 1: k.\nNext k lines: space-separated palindrome pieces.',
  outputFormatVi: 'Dòng 1: k.\nk dòng tiếp: các mảnh đối xứng cách nhau bởi dấu cách.',
  constraints: '1 <= |s| <= 14',
  examples: [{ input: 'aab\n' }, { input: 'efe\n' }],
  hintsEn: ['Precompute `isPal[i][j]` in O(n^2) DP.', 'Backtrack `end` from `start` to `n - 1` whenever `isPal[start][end]` is true.'],
  hintsVi: ['Tính trước bảng `isPal[i][j]` bằng QHĐ O(n^2).', 'Duyệt `end` tăng dần từ `start` tới `n - 1` mỗi khi `isPal[start][end]` đúng.'],
  targetComplexity: { time: 'O(n * 2^n)', space: 'O(n^2)' },
  solve(inp) {
    const s = tok(inp)[0], n = s.length;
    const isPal = (l, r) => { while (l < r) if (s[l++] !== s[r--]) return false; return true; };
    const res = [], cur = [];
    const go = (st) => {
      if (st === n) { res.push(cur.join(' ')); return; }
      for (let e = st; e < n; e++) if (isPal(st, e)) { cur.push(s.slice(st, e + 1)); go(e + 1); cur.pop(); }
    };
    go(0);
    return [String(res.length), ...res].join('\n');
  },
  gen(rng) { return ['a\n', 'aaaa\n', ...Array.from({ length: 8 }, () => `${rng.str(rng.int(3, 9), 'abc')}\n`)]; },
});

def({
  slug: 'n-queens-solutions-count',
  title: 'N-Queens Distinct Solutions Count',
  titleVi: 'Đếm số cách xếp N quân Hậu không ăn nhau',
  difficulty: 'Hard',
  topic: 'Backtracking',
  tags: ['backtracking', 'bitmask'],
  statementEn: 'Given integer n (1 <= n <= 13), count the number of distinct ways to place n non-attacking queens on an n x n chessboard.',
  statementVi: 'Cho số nguyên n (1 <= n <= 13). Đếm số cách xếp n quân Hậu trên bàn cờ n x n sao cho không có hai quân nào khống chế nhau.',
  inputFormatEn: 'Single integer n.',
  inputFormatVi: 'Một số nguyên n.',
  outputFormatEn: 'Number of valid placements.',
  outputFormatVi: 'Số cấu hình hợp lệ.',
  constraints: '1 <= n <= 13',
  examples: [{ input: '4\n' }, { input: '8\n' }],
  hintsEn: ['Place one queen per row tracking occupied columns and both diagonals as 3 bitmasks: `cols`, `diag1`, `diag2`.', 'Extract lowest available bit via `avail & -avail` for blazing fast bitmask backtracking!'],
  hintsVi: ['Đặt từng hàng một và quản lý cột cùng hai đường chéo bằng 3 bitmask: `cols`, `diag1`, `diag2`.', 'Tách bit thấp nhất còn trống bằng `avail & -avail` để đạt tốc độ cực nhanh.'],
  targetComplexity: { time: 'O(n!)', space: 'O(n)' },
  solve(inp) {
    const n = Number(tok(inp)[0]), full = (1 << n) - 1;
    let ans = 0;
    const dfs = (cols, d1, d2) => {
      if (cols === full) { ans++; return; }
      let avail = full & ~(cols | d1 | d2);
      while (avail) {
        const bit = avail & -avail;
        avail -= bit;
        dfs(cols | bit, (d1 | bit) << 1, (d2 | bit) >>> 1);
      }
    };
    dfs(0, 0, 0);
    return String(ans);
  },
  gen() { return ['1\n', '2\n', '3\n', '5\n', '6\n', '7\n', '9\n', '10\n', '11\n', '12\n']; },
});

def({
  slug: 'sudoku-solver-9x9',
  title: 'Sudoku Solver (9x9 Exact Cover)',
  titleVi: 'Giải bảng Sudoku 9x9',
  difficulty: 'Hard',
  topic: 'Backtracking',
  tags: ['backtracking', 'bitmask'],
  statementEn: 'Given a valid 9x9 Sudoku puzzle with digits 1..9 and "." for empty cells (guaranteed to have a unique solution), output the solved 9x9 grid.',
  statementVi: 'Cho bảng Sudoku 9x9 gồm các chữ số 1..9 và dấu "." biểu thị ô trống (đảm bảo có nghiệm duy nhất). Hãy in bảng 9x9 đã điền hoàn chỉnh.',
  inputFormatEn: '9 lines, each a 9-character string of 1..9 and ".".',
  inputFormatVi: '9 dòng, mỗi dòng 9 ký tự thuộc 1..9 hoặc ".".',
  outputFormatEn: '9 lines of 9 digits each.',
  outputFormatVi: '9 dòng, mỗi dòng 9 chữ số.',
  constraints: 'Grid size is fixed 9 x 9 with unique solution.',
  examples: [{ input: '53..7....\n6..195...\n.98....6.\n8...6...3\n4..8.3..1\n7...2...6\n.6....28.\n...419..5\n....8..79\n' }],
  hintsEn: ['Maintain 9-bit masks for rows[9], cols[9], and boxes[9].', 'Always branch on the empty cell with the FEWEST candidate digits (MRV heuristic) for sub-millisecond solving!'],
  hintsVi: ['Duy trì bitmask 9-bit cho hàng, cột và ô vuông 3x3.', 'Ưu tiên điền ô trống có ÍT ứng viên hợp lệ nhất trước (heuristic MRV) để cắt tỉa tức thì!'],
  targetComplexity: { time: 'O(9^m with MRV)', space: 'O(81)' },
  solve(inp) {
    const g = tok(inp).map((r) => [...r]);
    const row = new Int32Array(9), col = new Int32Array(9), box = new Int32Array(9), emp = [];
    for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
      if (g[r][c] === '.') emp.push([r, c]);
      else { const b = 1 << (Number(g[r][c]) - 1); row[r] |= b; col[c] |= b; box[Math.floor(r / 3) * 3 + Math.floor(c / 3)] |= b; }
    }
    const popcnt = (x) => { let c = 0; while (x) { x &= x - 1; c++; } return c; };
    const dfs = (idx) => {
      if (idx === emp.length) return true;
      let best = idx, bestCnt = 10;
      for (let i = idx; i < emp.length; i++) {
        const [r, c] = emp[i], mask = 0x1ff & ~(row[r] | col[c] | box[Math.floor(r / 3) * 3 + Math.floor(c / 3)]);
        const cnt = popcnt(mask);
        if (cnt < bestCnt) { bestCnt = cnt; best = i; if (cnt <= 1) break; }
      }
      if (bestCnt === 0) return false;
      [emp[idx], emp[best]] = [emp[best], emp[idx]];
      const [r, c] = emp[idx], bx = Math.floor(r / 3) * 3 + Math.floor(c / 3);
      let mask = 0x1ff & ~(row[r] | col[c] | box[bx]);
      while (mask) {
        const bit = mask & -mask; mask -= bit;
        const d = Math.clz32(bit) ^ 31;
        g[r][c] = String(d + 1); row[r] |= bit; col[c] |= bit; box[bx] |= bit;
        if (dfs(idx + 1)) return true;
        row[r] ^= bit; col[c] ^= bit; box[bx] ^= bit; g[r][c] = '.';
      }
      [emp[idx], emp[best]] = [emp[best], emp[idx]];
      return false;
    };
    dfs(0);
    return g.map((r) => r.join('')).join('\n');
  },
  gen(rng) {
    const solved = [
      '534678912', '672195348', '198342567',
      '859761423', '426853791', '713924856',
      '961537284', '287419635', '345286179',
    ];
    return Array.from({ length: 10 }, () => {
      const perm = rng.shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      const board = solved.map((rowStr) => [...rowStr].map((ch) => String(perm[Number(ch) - 1])));
      const cells = rng.shuffle([...Array(81).keys()]).slice(0, rng.int(22, 34));
      for (const idx of cells) board[Math.floor(idx / 9)][idx % 9] = '.';
      return `${board.map((r) => r.join('')).join('\n')}\n`;
    });
  },
});

// ============================================================================
// TOPIC 11: Graphs & BFS/DFS (14 problems: 119..132)
// ============================================================================

def({
  slug: 'number-of-islands-grid',
  title: 'Number of Islands in Binary Grid',
  titleVi: 'Đếm số đảo trên lưới nhị phân',
  difficulty: 'Easy',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'bfs', 'dfs', 'matrix'],
  statementEn: 'Given an r x c grid of "1" (land) and "0" (water), count 4-directionally connected land components.',
  statementVi: 'Cho lưới r x c gồm ký tự "1" (đất) và "0" (nước). Đếm số vùng đất liên thông theo 4 hướng kề cạnh.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: binary string of length c.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: xâu nhị phân độ dài c.',
  outputFormatEn: 'Number of islands.',
  outputFormatVi: 'Số lượng đảo.',
  constraints: '1 <= r, c <= 300',
  examples: [{ input: '4 5\n11110\n11010\n11000\n00000\n' }, { input: '4 5\n11000\n11000\n00100\n00011\n' }],
  hintsEn: ['Whenever cell (i, j) is "1", increment island count and sink its entire component to "0" via BFS/DFS.', 'Iterative BFS avoids recursion stack limits on 300x300 grids.'],
  hintsVi: ['Mỗi khi gặp ô "1", tăng biến đếm và dùng BFS/DFS đổi toàn bộ thành phần liên thông đó thành "0".', 'Dùng BFS hàng đợi tránh tràn ngăn xếp đệ quy trên lưới lớn.'],
  targetComplexity: { time: 'O(r * c)', space: 'O(r * c)' },
  solve(inp) {
    const tk = tok(inp), r = Number(tk[0]), c = Number(tk[1]), g = tk.slice(2, 2 + r).map((s) => [...s]);
    let cnt = 0;
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) if (g[i][j] === '1') {
      cnt++; g[i][j] = '0';
      const q = [[i, j]];
      while (q.length) {
        const [x, y] = q.pop();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && nx < r && ny >= 0 && ny < c && g[nx][ny] === '1') { g[nx][ny] = '0'; q.push([nx, ny]); }
        }
      }
    }
    return String(cnt);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const r = rng.int(2, 15), c = rng.int(2, 15);
      return `${r} ${c}\n${Array.from({ length: r }, () => rng.str(c, '01')).join('\n')}\n`;
    });
  },
});

def({
  slug: 'max-area-of-island',
  title: 'Max Area of Island',
  titleVi: 'Diện tích hòn đảo lớn nhất',
  difficulty: 'Easy',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'bfs', 'dfs', 'matrix'],
  statementEn: 'Given an r x c binary grid of "1"s and "0"s, return the maximum number of cells in any 4-connected island (0 if no land exists).',
  statementVi: 'Cho lưới nhị phân r x c gồm "1" và "0". Tìm số ô lớn nhất của một đảo liên thông 4 hướng (in 0 nếu toàn nước).',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: binary string of length c.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: xâu nhị phân độ dài c.',
  outputFormatEn: 'Maximum island area.',
  outputFormatVi: 'Diện tích đảo lớn nhất.',
  constraints: '1 <= r, c <= 300',
  examples: [{ input: '3 4\n0010\n0111\n0000\n' }, { input: '2 2\n00\n00\n' }],
  hintsEn: ['Run BFS/DFS from each unvisited "1" cell counting visited cells.', 'Track maximum component size.'],
  hintsVi: ['Chạy BFS/DFS từ mỗi ô "1" chưa thăm để đếm số ô của vùng liên thông.', 'Lấy cực đại trên mọi thành phần.'],
  targetComplexity: { time: 'O(r * c)', space: 'O(r * c)' },
  solve(inp) {
    const tk = tok(inp), r = Number(tk[0]), c = Number(tk[1]), g = tk.slice(2, 2 + r).map((s) => [...s]);
    let best = 0;
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) if (g[i][j] === '1') {
      let area = 0; g[i][j] = '0';
      const q = [[i, j]];
      while (q.length) {
        const [x, y] = q.pop(); area++;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && nx < r && ny >= 0 && ny < c && g[nx][ny] === '1') { g[nx][ny] = '0'; q.push([nx, ny]); }
        }
      }
      if (area > best) best = area;
    }
    return String(best);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const r = rng.int(2, 15), c = rng.int(2, 15); return `${r} ${c}\n${Array.from({ length: r }, () => rng.str(c, '01')).join('\n')}\n`; });
  },
});

def({
  slug: 'flood-fill-image',
  title: 'Flood Fill Image',
  titleVi: 'Tô màu vùng liên thông (Flood Fill)',
  difficulty: 'Easy',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'bfs', 'matrix'],
  statementEn: 'Given an r x c integer grid, starting pixel (sr, sc) (0-indexed), and newColor, recolor the 4-connected region sharing grid[sr][sc] initial color to newColor.',
  statementVi: 'Cho lưới số nguyên r x c, ô xuất phát (sr, sc) (0-based) và màu mới newColor. Đổi màu toàn bộ vùng liên thông 4 hướng cùng màu ban đầu với (sr, sc) sang newColor.',
  inputFormatEn: 'Line 1: r, c, sr, sc, newColor.\nNext r lines: c integers.',
  inputFormatVi: 'Dòng 1: r, c, sr, sc, newColor.\nr dòng tiếp: c số nguyên.',
  outputFormatEn: 'r lines of c space-separated integers.',
  outputFormatVi: 'Ma trận r x c sau khi tô.',
  constraints: '1 <= r, c <= 100\n0 <= color <= 10^4',
  examples: [{ input: '3 3 1 1 2\n1 1 1\n1 1 0\n1 0 1\n' }, { input: '2 2 0 0 0\n0 0\n0 0\n' }],
  hintsEn: ['Guard against `origColor == newColor` right away so you never loop infinitely!', 'Run standard 4-neighbor BFS/DFS.'],
  hintsVi: ['Kiểm tra ngay nếu `origColor == newColor` thì dừng luôn để tránh lặp vô hạn!', 'Loang 4 hướng bằng BFS/DFS.'],
  targetComplexity: { time: 'O(r * c)', space: 'O(r * c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1], sr = t[2], sc = t[3], nc = t[4];
    const g = Array.from({ length: r }, (_, i) => t.slice(5 + i * c, 5 + (i + 1) * c));
    const orig = g[sr][sc];
    if (orig !== nc) {
      g[sr][sc] = nc;
      const q = [[sr, sc]];
      while (q.length) {
        const [x, y] = q.pop();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && nx < r && ny >= 0 && ny < c && g[nx][ny] === orig) { g[nx][ny] = nc; q.push([nx, ny]); }
        }
      }
    }
    return g.map((row) => row.join(' ')).join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const r = rng.int(2, 10), c = rng.int(2, 10);
      const rows = Array.from({ length: r }, () => rng.arr(c, 0, 3).join(' '));
      return `${r} ${c} ${rng.int(0, r - 1)} ${rng.int(0, c - 1)} ${rng.int(0, 4)}\n${rows.join('\n')}\n`;
    });
  },
});

def({
  slug: 'find-the-town-judge',
  title: 'Find the Town Judge (Degree Check)',
  titleVi: 'Tìm vị thẩm phán (Bậc vào N-1, Bậc ra 0)',
  difficulty: 'Easy',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'degrees'],
  statementEn: 'Among n people labeled 1..n and m distinct directed trust pairs (a trusts b), find the unique person trusted by everyone else (in-degree n - 1) who trusts nobody (out-degree 0), or -1.',
  statementVi: 'Trong n người đánh số 1..n và m cặp tin tưởng có hướng phân biệt (a tin b), tìm người được tất cả n - 1 người còn lại tin tưởng nhưng không tin ai cả; nếu không có in -1.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: a b.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: a b.',
  outputFormatEn: 'Judge label in 1..n, or -1.',
  outputFormatVi: 'Số hiệu thẩm phán, hoặc -1.',
  constraints: '1 <= n <= 10^4, 0 <= m <= 10^5',
  examples: [{ input: '3 2\n1 3\n2 3\n' }, { input: '3 3\n1 3\n2 3\n3 1\n' }],
  hintsEn: ['Compute `inDeg[b]++` and `outDeg[a]++` (or net `score = inDeg - outDeg == n - 1`).', 'Handle n == 1, m == 0 -> answer is 1.'],
  hintsVi: ['Đếm `inDeg[b]++` và `outDeg[a]++` cho từng đỉnh.', 'Lưu ý trường hợp biên n = 1, m = 0 có đáp án là 1.'],
  targetComplexity: { time: 'O(n + m)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const inD = new Int32Array(n + 1), outD = new Int32Array(n + 1);
    for (let i = 0; i < m; i++) { outD[t[2 + 2 * i]]++; inD[t[3 + 2 * i]]++; }
    for (let u = 1; u <= n; u++) if (inD[u] === n - 1 && outD[u] === 0) return String(u);
    return '-1';
  },
  gen(rng) {
    const cases = ['1 0\n', '2 0\n'];
    for (let c = 0; c < 8; c++) {
      const n = rng.int(2, 15), set = new Set();
      if (c % 2 === 0) {
        const j = rng.int(1, n);
        for (let u = 1; u <= n; u++) if (u !== j) set.add(`${u} ${j}`);
      }
      for (let k = 0; k < rng.int(0, n); k++) {
        const u = rng.int(1, n), v = rng.int(1, n);
        if (u !== v && (c % 2 === 1 || u !== 1)) set.add(`${u} ${v}`);
      }
      cases.push(`${n} ${set.size}\n${[...set].join('\n')}\n`);
    }
    return cases;
  },
});

def({
  slug: 'rotting-oranges-multisource-bfs',
  title: 'Rotting Oranges (Multi-Source BFS)',
  titleVi: 'Cam hỏng lan truyền (BFS đa nguồn)',
  difficulty: 'Medium',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'bfs', 'matrix'],
  statementEn: 'In an r x c grid (0 = empty, 1 = fresh, 2 = rotten), every minute each fresh orange 4-adjacent to a rotten orange rots. Output minimum minutes until no fresh oranges remain, or -1 if impossible.',
  statementVi: 'Trên lưới r x c (0: trống, 1: cam tươi, 2: cam hỏng), mỗi phút cam hỏng lây sang các quả cam tươi kề 4 hướng. Tìm số phút tối thiểu để toàn bộ cam tươi bị hỏng, hoặc -1 nếu còn quả không thể lây tới.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c integers in {0, 1, 2}.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: c số thuộc {0, 1, 2}.',
  outputFormatEn: 'Minimum minutes, or -1.',
  outputFormatVi: 'Số phút ít nhất, hoặc -1.',
  constraints: '1 <= r, c <= 300',
  examples: [{ input: '3 3\n2 1 1\n1 1 0\n0 1 1\n' }, { input: '3 3\n2 1 1\n0 1 1\n1 0 1\n' }],
  hintsEn: ['Enqueue ALL initially rotten cells at distance 0 simultaneously.', 'If freshCount == 0 initially, output 0 immediately!'],
  hintsVi: ['Đưa TẤT CẢ các ô có giá trị 2 vào hàng đợi ngay từ đầu với khoảng cách 0.', 'Nếu ban đầu không có quả tươi nào (fresh == 0) thì đáp án là 0!'],
  targetComplexity: { time: 'O(r * c)', space: 'O(r * c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1];
    const g = Array.from({ length: r }, (_, i) => t.slice(2 + i * c, 2 + (i + 1) * c));
    const q = [];
    let fresh = 0, maxD = 0, head = 0;
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) {
      if (g[i][j] === 2) q.push([i, j, 0]);
      else if (g[i][j] === 1) fresh++;
    }
    while (head < q.length) {
      const [x, y, d] = q[head++];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < r && ny >= 0 && ny < c && g[nx][ny] === 1) {
          g[nx][ny] = 2; fresh--; maxD = d + 1; q.push([nx, ny, d + 1]);
        }
      }
    }
    return fresh === 0 ? String(maxD) : '-1';
  },
  gen(rng) {
    return ['1 2\n0 2\n', ...Array.from({ length: 9 }, () => {
      const r = rng.int(2, 12), c = rng.int(2, 12);
      return `${r} ${c}\n${Array.from({ length: r }, () => rng.arr(c, 0, 2).join(' ')).join('\n')}\n`;
    })];
  },
});

def({
  slug: 'nearest-zero-distance-matrix',
  title: '01 Matrix (Distance to Nearest Zero)',
  titleVi: 'Khoảng cách tới ô 0 gần nhất trên ma trận',
  difficulty: 'Medium',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'bfs', 'matrix'],
  statementEn: 'Given an r x c binary matrix containing at least one 0, compute for each cell the Manhattan distance to its nearest 0.',
  statementVi: 'Cho ma trận nhị phân r x c có ít nhất một ô 0. Với mỗi ô, tính khoảng cách Manhattan ngắn nhất tới ô mang giá trị 0.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c integers in {0, 1}.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: c số thuộc {0, 1}.',
  outputFormatEn: 'r lines of c space-separated distances.',
  outputFormatVi: 'Ma trận khoảng cách r x c.',
  constraints: '1 <= r, c <= 300',
  examples: [{ input: '3 3\n0 0 0\n0 1 0\n1 1 1\n' }],
  hintsEn: ['Initialize dist = 0 for all 0-cells (pushed to BFS queue) and dist = INF for all 1-cells.', 'Multi-source BFS visits each cell once in non-decreasing distance order.'],
  hintsVi: ['Đặt dist = 0 cho mọi ô 0 (đưa vào hàng đợi) và dist = vô cùng cho mọi ô 1.', 'BFS đa nguồn đảm bảo thăm mỗi ô đúng một lần.'],
  targetComplexity: { time: 'O(r * c)', space: 'O(r * c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1];
    const dist = Array.from({ length: r }, () => new Int32Array(c).fill(-1));
    const q = [];
    let head = 0;
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) if (t[2 + i * c + j] === 0) { dist[i][j] = 0; q.push([i, j]); }
    while (head < q.length) {
      const [x, y] = q[head++];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < r && ny >= 0 && ny < c && dist[nx][ny] === -1) { dist[nx][ny] = dist[x][y] + 1; q.push([nx, ny]); }
      }
    }
    return dist.map((row) => [...row].join(' ')).join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const r = rng.int(2, 12), c = rng.int(2, 12);
      const g = Array.from({ length: r }, () => rng.arr(c, 0, 1));
      g[0][0] = 0;
      return `${r} ${c}\n${g.map((row) => row.join(' ')).join('\n')}\n`;
    });
  },
});

def({
  slug: 'surrounded-regions-capture',
  title: 'Surrounded Regions Capture',
  titleVi: 'Bao vây các vùng chữ O không chạm biên',
  difficulty: 'Medium',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'dfs', 'bfs', 'matrix'],
  statementEn: 'Given an r x c board of "X" and "O", flip every 4-connected "O" region that does NOT touch the outer border of the board into "X".',
  statementVi: 'Cho bảng r x c gồm "X" và "O". Biến đổi mọi vùng "O" liên thông 4 hướng KHÔNG chạm biên ngoài của bảng thành "X".',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: string of X and O.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: xâu gồm X và O.',
  outputFormatEn: 'r lines of transformed strings.',
  outputFormatVi: 'Bảng r x c sau khi bao vây.',
  constraints: '1 <= r, c <= 300',
  examples: [{ input: '4 4\nXXXX\nXOOX\nXXOX\nXOXX\n' }],
  hintsEn: ['Start BFS/DFS from all border "O" cells and mark them safe ("S").', 'Afterward, turn remaining "O" -> "X" and restore "S" -> "O".'],
  hintsVi: ['Loang BFS/DFS từ tất cả các chữ "O" nằm trên 4 cạnh biên và đánh dấu an toàn ("S").', 'Quét lại toàn bảng: đổi "O" còn sót thành "X" và trả "S" về "O".'],
  targetComplexity: { time: 'O(r * c)', space: 'O(r * c)' },
  solve(inp) {
    const tk = tok(inp), r = Number(tk[0]), c = Number(tk[1]), g = tk.slice(2, 2 + r).map((s) => [...s]);
    const q = [];
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) if ((i === 0 || i === r - 1 || j === 0 || j === c - 1) && g[i][j] === 'O') { g[i][j] = 'S'; q.push([i, j]); }
    while (q.length) {
      const [x, y] = q.pop();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < r && ny >= 0 && ny < c && g[nx][ny] === 'O') { g[nx][ny] = 'S'; q.push([nx, ny]); }
      }
    }
    return g.map((row) => row.map((ch) => (ch === 'S' ? 'O' : 'X')).join('')).join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const r = rng.int(2, 12), c = rng.int(2, 12); return `${r} ${c}\n${Array.from({ length: r }, () => rng.str(c, 'XO')).join('\n')}\n`; });
  },
});

def({
  slug: 'course-schedule-dag-check',
  title: 'Course Schedule (Directed Cycle Check)',
  titleVi: 'Kiểm tra khả năng hoàn thành môn học (Đồ thị DAG)',
  difficulty: 'Medium',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'topological-sort'],
  statementEn: 'Given n courses (0..n-1) and m prerequisite edges (u v meaning u must be taken before v), print YES if all courses can be finished (no directed cycle), else NO.',
  statementVi: 'Cho n môn học (0..n-1) và m điều kiện tiên quyết có hướng (u v nghĩa là học u trước v). In YES nếu có thể học hết mọi môn (không có chu trình), ngược lại NO.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= n <= 10^5, 0 <= m <= 2 * 10^5',
  examples: [{ input: '2 1\n1 0\n' }, { input: '2 2\n1 0\n0 1\n' }],
  hintsEn: ['Run Kahn in-degree BFS queue (or 3-color DFS cycle check).', 'Graph is a DAG iff Kahn pops all n vertices.'],
  hintsVi: ['Dùng thuật toán Kahn với hàng đợi các đỉnh có bậc vào bằng 0.', 'Không có chu trình khi và chỉ khi lấy ra đủ n đỉnh.'],
  targetComplexity: { time: 'O(V + E)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n }, () => []), indeg = new Int32Array(n);
    for (let i = 0; i < m; i++) { const u = t[2 + 2 * i], v = t[3 + 2 * i]; adj[u].push(v); indeg[v]++; }
    const q = [];
    for (let i = 0; i < n; i++) if (!indeg[i]) q.push(i);
    let cnt = 0;
    while (q.length) { const u = q.pop(); cnt++; for (const v of adj[u]) if (--indeg[v] === 0) q.push(v); }
    return cnt === n ? 'YES' : 'NO';
  },
  gen(rng) {
    return Array.from({ length: 10 }, (_, c) => {
      const n = rng.int(3, 25), m = rng.int(2, 35), edges = [];
      const perm = rng.shuffle([...Array(n).keys()]);
      for (let i = 0; i < m; i++) {
        let a = rng.int(0, n - 1), b = rng.int(0, n - 1);
        if (a === b) b = (a + 1) % n;
        if (c % 2 === 0 && a > b) [a, b] = [b, a];
        edges.push(`${perm[a]} ${perm[b]}`);
      }
      return `${n} ${edges.length}\n${edges.join('\n')}\n`;
    });
  },
});

def({
  slug: 'lexicographically-smallest-toposort',
  title: 'Lexicographically Smallest Topological Ordering',
  titleVi: 'Thứ tự Tô-pô nhỏ nhất theo từ điển',
  difficulty: 'Medium',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'topological-sort', 'heap'],
  statementEn: 'Given a directed graph of n vertices (1..n) and m edges u -> v, output the lexicographically smallest topological ordering of 1..n, or IMPOSSIBLE if a cycle exists.',
  statementVi: 'Cho đồ thị có hướng gồm n đỉnh (1..n) và m cung u -> v. Tìm thứ tự Tô-pô có thứ tự từ điển nhỏ nhất, hoặc in IMPOSSIBLE nếu đồ thị có chu trình.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v.',
  outputFormatEn: 'n space-separated vertices, or IMPOSSIBLE.',
  outputFormatVi: 'n đỉnh theo thứ tự Tô-pô nhỏ nhất, hoặc IMPOSSIBLE.',
  constraints: '1 <= n <= 10^5, 0 <= m <= 2 * 10^5',
  examples: [{ input: '4 4\n1 2\n1 3\n2 4\n3 4\n' }, { input: '3 3\n1 2\n2 3\n3 1\n' }],
  hintsEn: ['Replace the FIFO queue in Kahn algorithm with a MIN-HEAP (priority_queue) of zero-indegree vertices.', 'Always pop the smallest available vertex ID next.'],
  hintsVi: ['Thay hàng đợi thường trong thuật toán Kahn bằng một Min-Heap chứa các đỉnh có bậc vào bằng 0.', 'Mỗi bước luôn lấy đỉnh có số hiệu nhỏ nhất ra trước.'],
  targetComplexity: { time: 'O((V + E) log V)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n + 1 }, () => []), indeg = new Int32Array(n + 1);
    for (let i = 0; i < m; i++) { const u = t[2 + 2 * i], v = t[3 + 2 * i]; adj[u].push(v); indeg[v]++; }
    const avail = [];
    for (let u = 1; u <= n; u++) if (!indeg[u]) avail.push(u);
    const out = [];
    while (avail.length) {
      avail.sort((a, b) => b - a);
      const u = avail.pop();
      out.push(u);
      for (const v of adj[u]) if (--indeg[v] === 0) avail.push(v);
    }
    return out.length === n ? out.join(' ') : 'IMPOSSIBLE';
  },
  gen(rng) {
    return Array.from({ length: 10 }, (_, c) => {
      const n = rng.int(3, 25), m = rng.int(2, 35), perm = rng.shuffle([...Array(n)].map((_, i) => i + 1)), edges = [];
      for (let i = 0; i < m; i++) {
        let a = rng.int(0, n - 1), b = rng.int(0, n - 1);
        if (a === b) b = (a + 1) % n;
        if (c % 3 !== 0 && a > b) [a, b] = [b, a];
        edges.push(`${perm[a]} ${perm[b]}`);
      }
      return `${n} ${edges.length}\n${edges.join('\n')}\n`;
    });
  },
});

def({
  slug: 'bipartite-graph-two-coloring',
  title: 'Is Graph Bipartite (2-Coloring)',
  titleVi: 'Kiểm tra đồ thị hai phía (Tô hai màu)',
  difficulty: 'Medium',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'bfs', 'bipartite'],
  statementEn: 'Given an undirected graph on n vertices (1..n) and m edges, output YES if its vertices can be 2-colored with no monochromatic edge (no odd cycle), else NO.',
  statementVi: 'Cho đồ thị vô hướng n đỉnh (1..n) và m cạnh. In YES nếu đồ thị là đồ thị hai phía (không chứa chu trình lẻ), ngược lại in NO.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= n <= 10^5, 0 <= m <= 2 * 10^5',
  examples: [{ input: '4 4\n1 2\n2 3\n3 4\n4 1\n' }, { input: '3 3\n1 2\n2 3\n3 1\n' }],
  hintsEn: ['Remember the graph may be disconnected — loop over every uncolored vertex 1..n to start BFS.', 'Assign neighbor color = 3 - color[u]; conflict means odd cycle -> NO.'],
  hintsVi: ['Đồ thị có thể không liên thông — cần lặp kiểm tra từ mọi đỉnh chưa tô màu.', 'Tô láng giềng màu ngược lại; nếu đụng hai đầu cùng màu thì kết luận NO.'],
  targetComplexity: { time: 'O(V + E)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n + 1 }, () => []), col = new Uint8Array(n + 1);
    for (let i = 0; i < m; i++) { const u = t[2 + 2 * i], v = t[3 + 2 * i]; adj[u].push(v); adj[v].push(u); }
    for (let s = 1; s <= n; s++) if (!col[s]) {
      col[s] = 1;
      const q = [s];
      while (q.length) {
        const u = q.pop();
        for (const v of adj[u]) {
          if (!col[v]) { col[v] = 3 - col[u]; q.push(v); }
          else if (col[v] === col[u]) return 'NO';
        }
      }
    }
    return 'YES';
  },
  gen(rng) {
    return Array.from({ length: 10 }, (_, c) => {
      const n = rng.int(3, 25), side = rng.arr(n, 0, 1), edges = [];
      for (let i = 0; i < rng.int(2, 30); i++) {
        const u = rng.int(1, n), v = rng.int(1, n);
        if (u !== v && (c % 2 === 1 || side[u - 1] !== side[v - 1])) edges.push(`${u} ${v}`);
      }
      return `${n} ${edges.length}\n${edges.join('\n')}\n`;
    });
  },
});

def({
  slug: 'shortest-path-binary-matrix-8dir',
  title: 'Shortest Path in Binary Matrix (8-Directional)',
  titleVi: 'Đường đi ngắn nhất trên mê cung 8 hướng',
  difficulty: 'Medium',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'bfs', 'matrix'],
  statementEn: 'Given an n x n binary matrix (0 = clear, 1 = blocked), find the minimum number of visited cells on an 8-directionally connected clear path from (0, 0) to (n-1, n-1), or -1 if impossible.',
  statementVi: 'Cho ma trận nhị phân n x n (0: đi được, 1: bị chặn). Tìm số ô ít nhất đi qua trên đường 8 hướng từ (0, 0) đến (n-1, n-1), hoặc -1 nếu không tới được.',
  inputFormatEn: 'Line 1: n.\nNext n lines: n integers in {0, 1}.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: n số thuộc {0, 1}.',
  outputFormatEn: 'Minimum cell count on path, or -1.',
  outputFormatVi: 'Số ô trên đường ngắn nhất, hoặc -1.',
  constraints: '1 <= n <= 300',
  examples: [{ input: '3\n0 0 0\n1 1 0\n1 1 0\n' }, { input: '2\n1 0\n0 0\n' }],
  hintsEn: ['Check g[0][0] == 1 || g[n-1][n-1] == 1 first.', 'Run unweighted BFS over all 8 neighbors (-1..1 x -1..1), starting with cell count 1 at (0, 0).'],
  hintsVi: ['Kiểm tra trước nếu ô đầu hoặc ô đích bằng 1 thì trả về -1.', 'Chạy BFS 8 hướng với độ dài khởi tạo bằng 1 tại (0, 0).'],
  targetComplexity: { time: 'O(n^2)', space: 'O(n^2)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    const g = Array.from({ length: n }, (_, i) => t.slice(1 + i * n, 1 + (i + 1) * n));
    if (g[0][0] === 1 || g[n - 1][n - 1] === 1) return '-1';
    if (n === 1) return '1';
    g[0][0] = 1;
    const q = [[0, 0, 1]];
    let head = 0;
    while (head < q.length) {
      const [x, y, d] = q[head++];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < n && ny >= 0 && ny < n && g[nx][ny] === 0) {
          if (nx === n - 1 && ny === n - 1) return String(d + 1);
          g[nx][ny] = 1; q.push([nx, ny, d + 1]);
        }
      }
    }
    return '-1';
  },
  gen(rng) {
    return ['1\n0\n', ...Array.from({ length: 9 }, () => {
      const n = rng.int(2, 14), g = Array.from({ length: n }, () => Array.from({ length: n }, () => (rng.next() < 0.35 ? 1 : 0)));
      return `${n}\n${g.map((r) => r.join(' ')).join('\n')}\n`;
    })];
  },
});

def({
  slug: 'word-ladder-shortest-transformation',
  title: 'Word Ladder Shortest Transformation',
  titleVi: 'Chuỗi biến đổi từ ngắn nhất (Word Ladder)',
  difficulty: 'Hard',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'bfs', 'string'],
  statementEn: 'Given equal-length lowercase words `begin`, `end`, and a dictionary of n words, each step changes exactly 1 letter to form a word in the dictionary. Return the minimum number of words in the sequence (including begin and end), or 0 if unreachable.',
  statementVi: 'Cho từ bắt đầu `begin`, từ kết thúc `end` và từ điển n từ cùng độ dài. Mỗi bước được đổi đúng 1 ký tự sao cho từ mới thuộc từ điển. Tính tổng số từ ít nhất trên dãy biến đổi (kể cả từ đầu và cuối), hoặc 0 nếu không thể.',
  inputFormatEn: 'Line 1: begin, end, and n.\nLine 2: n space-separated dictionary words.',
  inputFormatVi: 'Dòng 1: begin, end và n.\nDòng 2: n từ của từ điển.',
  outputFormatEn: 'Minimum sequence length, or 0.',
  outputFormatVi: 'Số từ trên đường biến đổi ngắn nhất, hoặc 0.',
  constraints: '1 <= |begin| <= 10, 1 <= n <= 5000',
  examples: [{ input: 'hit cog 6\nhot dot dog lot log cog\n' }, { input: 'hit cog 5\nhot dot dog lot log\n' }],
  hintsEn: ['If `end` is not in the dictionary set, return 0 immediately.', 'Generate 26*L single-char mutations per word during BFS, removing visited words from the hash set immediately.'],
  hintsVi: ['Nếu `end` không thuộc tập từ điển thì kết luận ngay 0.', 'Trong BFS, thử 26*L biến thể một ký tự và xóa ngay từ vừa khớp khỏi Hash Set.'],
  targetComplexity: { time: 'O(N * L * 26)', space: 'O(N * L)' },
  solve(inp) {
    const tk = tok(inp), beg = tk[0], end = tk[1], n = Number(tk[2]);
    const dict = new Set(tk.slice(3, 3 + n));
    if (!dict.has(end)) return '0';
    const q = [[beg, 1]];
    dict.delete(beg);
    let head = 0;
    while (head < q.length) {
      const [w, d] = q[head++];
      if (w === end) return String(d);
      for (let i = 0; i < w.length; i++) {
        for (let c = 97; c <= 122; c++) {
          const nw = w.slice(0, i) + String.fromCharCode(c) + w.slice(i + 1);
          if (dict.has(nw)) { dict.delete(nw); q.push([nw, d + 1]); }
        }
      }
    }
    return '0';
  },
  gen(rng) {
    return Array.from({ length: 10 }, (_, c) => {
      const L = rng.int(3, 4);
      let cur = rng.str(L, 'abcdef');
      const beg = cur, words = new Set();
      for (let s = 0; s < 6; s++) {
        const idx = rng.int(0, L - 1);
        cur = cur.slice(0, idx) + rng.str(1, 'abcdef') + cur.slice(idx + 1);
        words.add(cur);
      }
      const end = c % 3 === 0 ? rng.str(L, 'xyz') : cur;
      for (let i = 0; i < 15; i++) words.add(rng.str(L, 'abcdef'));
      const arr = [...words];
      return `${beg} ${end} ${arr.length}\n${arr.join(' ')}\n`;
    });
  },
});

def({
  slug: 'critical-connections-tarjan-bridges',
  title: 'Critical Connections (Tarjan Bridges)',
  titleVi: 'Tìm các cầu trọng yếu trên mạng (Thuật toán Tarjan)',
  difficulty: 'Hard',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'dfs', 'bridges'],
  statementEn: 'Given a simple undirected graph of n vertices (0..n-1) and m edges, find all bridges (edges whose removal increases the number of connected components). Output bridge count k on line 1, followed by k lines `u v` (u < v) sorted lexicographically.',
  statementVi: 'Cho đồ thị vô hướng đơn gồm n đỉnh (0..n-1) và m cạnh. Tìm tất cả các cạnh cầu. Dòng 1 in số cầu k, k dòng tiếp theo in từng cầu `u v` (u < v) theo thứ tự từ điển tăng dần.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v.',
  outputFormatEn: 'Line 1: k.\nNext k lines: u v.',
  outputFormatVi: 'Dòng 1: k.\nk dòng sau: u v.',
  constraints: '2 <= n <= 10^5, 0 <= m <= 2 * 10^5',
  examples: [{ input: '4 4\n0 1\n1 2\n2 0\n1 3\n' }, { input: '3 3\n0 1\n1 2\n2 0\n' }],
  hintsEn: ['Compute DFS discovery times `tin[u]` and low-link values `low[u]`.', 'Tree edge (u, v) is a bridge iff `low[v] > tin[u]`.'],
  hintsVi: ['Tính thời điểm thăm `tin[u]` và giá trị ngược thấp nhất `low[u]` bằng DFS Tarjan.', 'Cạnh cây (u, v) là cầu khi và chỉ khi `low[v] > tin[u]`.'],
  targetComplexity: { time: 'O(V + E)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n }, () => []);
    for (let i = 0; i < m; i++) { const u = t[2 + 2 * i], v = t[3 + 2 * i]; adj[u].push(v); adj[v].push(u); }
    const tin = new Int32Array(n), low = new Int32Array(n), bridges = [];
    let timer = 1;
    const dfs = (u, p) => {
      tin[u] = low[u] = timer++;
      for (const v of adj[u]) {
        if (v === p) continue;
        if (tin[v]) low[u] = Math.min(low[u], tin[v]);
        else { dfs(v, u); low[u] = Math.min(low[u], low[v]); if (low[v] > tin[u]) bridges.push(u < v ? [u, v] : [v, u]); }
      }
    };
    for (let i = 0; i < n; i++) if (!tin[i]) dfs(i, -1);
    bridges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return [String(bridges.length), ...bridges.map((b) => `${b[0]} ${b[1]}`)].join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 20), set = new Set();
      for (let v = 1; v < n; v++) { const u = rng.int(0, v - 1); set.add(`${u} ${v}`); }
      for (let k = 0; k < rng.int(0, n); k++) {
        let u = rng.int(0, n - 1), v = rng.int(0, n - 1);
        if (u !== v) { if (u > v) [u, v] = [v, u]; set.add(`${u} ${v}`); }
      }
      return `${n} ${set.size}\n${[...set].join('\n')}\n`;
    });
  },
});

def({
  slug: 'strongly-connected-components-tarjan',
  title: 'Strongly Connected Components Count & Max Size',
  titleVi: 'Đếm thành phần liên thông mạnh (SCC) và cỡ lớn nhất',
  difficulty: 'Hard',
  topic: 'Graphs & BFS/DFS',
  tags: ['graph', 'scc', 'tarjan', 'kosaraju'],
  statementEn: 'Given a directed graph of n vertices (1..n) and m edges, output the total number of Strongly Connected Components (SCCs) and the number of vertices in the largest SCC.',
  statementVi: 'Cho đồ thị có hướng n đỉnh (1..n) và m cung. Tìm số lượng Thành phần liên thông mạnh (SCC) và số đỉnh của SCC lớn nhất.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v.',
  outputFormatEn: 'scc_count max_scc_size.',
  outputFormatVi: 'số_scc kích_thước_lớn_nhất.',
  constraints: '1 <= n <= 10^5, 0 <= m <= 2 * 10^5',
  examples: [{ input: '5 5\n1 2\n2 3\n3 1\n3 4\n4 5\n' }, { input: '4 0\n' }],
  hintsEn: ['Run Tarjan low-link stack algorithm or two-pass Kosaraju.', 'When `low[u] == tin[u]`, pop stack up to `u` to form one SCC.'],
  hintsVi: ['Dùng thuật toán ngăn xếp Tarjan hoặc Kosaraju hai lượt DFS.', 'Mỗi khi `low[u] == tin[u]`, lấy các đỉnh trên ngăn xếp cho tới `u` để tạo một SCC.'],
  targetComplexity: { time: 'O(V + E)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n + 1 }, () => []);
    for (let i = 0; i < m; i++) adj[t[2 + 2 * i]].push(t[3 + 2 * i]);
    const tin = new Int32Array(n + 1), low = new Int32Array(n + 1), on = new Uint8Array(n + 1), st = [];
    let timer = 1, sccs = 0, maxSz = 0;
    const dfs = (u) => {
      tin[u] = low[u] = timer++; st.push(u); on[u] = 1;
      for (const v of adj[u]) {
        if (!tin[v]) { dfs(v); low[u] = Math.min(low[u], low[v]); }
        else if (on[v]) low[u] = Math.min(low[u], tin[v]);
      }
      if (low[u] === tin[u]) {
        sccs++; let sz = 0;
        while (true) { const w = st.pop(); on[w] = 0; sz++; if (w === u) break; }
        if (sz > maxSz) maxSz = sz;
      }
    };
    for (let u = 1; u <= n; u++) if (!tin[u]) dfs(u);
    return `${sccs} ${maxSz}`;
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 25), m = rng.int(0, 40);
      const edges = Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)}`);
      return `${n} ${m}\n${edges.join('\n')}\n`;
    });
  },
});

// ============================================================================
// TOPIC 12: Shortest Path (12 problems: 133..144)
// ============================================================================

def({
  slug: 'unweighted-shortest-paths-bfs',
  title: 'Unweighted Shortest Path Distances',
  titleVi: 'Khoảng cách ngắn nhất không trọng số từ đỉnh 1',
  difficulty: 'Easy',
  topic: 'Shortest Path',
  tags: ['graph', 'bfs', 'shortest-path'],
  statementEn: 'Given an undirected graph on n vertices (1..n) and m edges, compute the minimum edge count from vertex 1 to every vertex 1..n (-1 if unreachable).',
  statementVi: 'Cho đồ thị vô hướng n đỉnh (1..n) và m cạnh. Tính khoảng cách theo số cạnh ngắn nhất từ đỉnh 1 tới mọi đỉnh 1..n (in -1 nếu không tới được).',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v.',
  outputFormatEn: 'n space-separated distances.',
  outputFormatVi: 'n khoảng cách từ đỉnh 1.',
  constraints: '1 <= n <= 10^5, 0 <= m <= 2 * 10^5',
  examples: [{ input: '5 4\n1 2\n1 3\n2 4\n3 4\n' }],
  hintsEn: ['Standard FIFO BFS from vertex 1 with dist[1] = 0.', 'Unvisited vertices stay at -1.'],
  hintsVi: ['Chạy BFS chuẩn từ đỉnh 1 với dist[1] = 0.', 'Các đỉnh không thăm được giữ nguyên giá trị -1.'],
  targetComplexity: { time: 'O(V + E)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n + 1 }, () => []), d = new Int32Array(n + 1).fill(-1);
    for (let i = 0; i < m; i++) { const u = t[2 + 2 * i], v = t[3 + 2 * i]; adj[u].push(v); adj[v].push(u); }
    d[1] = 0;
    const q = [1];
    let head = 0;
    while (head < q.length) { const u = q[head++]; for (const v of adj[u]) if (d[v] === -1) { d[v] = d[u] + 1; q.push(v); } }
    return [...d.slice(1)].join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 25), m = rng.int(0, 35);
      return `${n} ${m}\n${Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)}`).join('\n')}\n`;
    });
  },
});

function runDijkstra(n, adj, src = 1) {
  const INF = 10n ** 18n;
  const dist = new Array(n + 1).fill(INF);
  dist[src] = 0n;
  const pq = [[0n, src]];
  while (pq.length) {
    pq.sort((a, b) => (a[0] > b[0] ? -1 : a[0] < b[0] ? 1 : 0));
    const [d, u] = pq.pop();
    if (d !== dist[u]) continue;
    for (const [v, w] of adj[u]) {
      const nd = d + BigInt(w);
      if (nd < dist[v]) { dist[v] = nd; pq.push([nd, v]); }
    }
  }
  return { dist, INF };
}

def({
  slug: 'single-source-dijkstra',
  title: 'Single-Source Dijkstra Shortest Paths',
  titleVi: 'Đường đi ngắn nhất có trọng số không âm (Dijkstra)',
  difficulty: 'Easy',
  topic: 'Shortest Path',
  tags: ['graph', 'dijkstra', 'heap'],
  statementEn: 'Given a directed graph of n vertices (1..n) and m non-negative weighted edges (u, v, w), compute the shortest distance from vertex 1 to every vertex 1..n (-1 if unreachable).',
  statementVi: 'Cho đồ thị có hướng n đỉnh (1..n) và m cung trọng số không âm (u, v, w). Tìm khoảng cách ngắn nhất từ đỉnh 1 tới mọi đỉnh 1..n (in -1 nếu không tới được).',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v w.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v w.',
  outputFormatEn: 'n space-separated 64-bit distances.',
  outputFormatVi: 'n khoảng cách 64-bit.',
  constraints: '1 <= n <= 10^5, 0 <= m <= 2 * 10^5, 0 <= w <= 10^9',
  examples: [{ input: '4 5\n1 2 4\n1 3 1\n3 2 2\n2 4 1\n3 4 5\n' }],
  hintsEn: ['Use a min-heap of (64-bit dist, u) and skip stale heap entries where `d > dist[u]`.', 'Always use 64-bit distances (`long long` / `long`) when weights can be 10^9!'],
  hintsVi: ['Dùng Min-Heap lưu (khoảng_cách_64bit, u) và bỏ qua bản ghi cũ `d > dist[u]`.', 'Luôn dùng số nguyên 64-bit khi trọng số lên tới 10^9!'],
  targetComplexity: { time: 'O((V + E) log V)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n + 1 }, () => []);
    for (let i = 0; i < m; i++) adj[t[2 + 3 * i]].push([t[3 + 3 * i], t[4 + 3 * i]]);
    const { dist, INF } = runDijkstra(n, adj, 1);
    return dist.slice(1).map((x) => (x === INF ? '-1' : String(x))).join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 25), m = rng.int(2, 40);
      return `${n} ${m}\n${Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)} ${rng.int(0, 1000)}`).join('\n')}\n`;
    });
  },
});

def({
  slug: 'network-delay-time',
  title: 'Network Signal Propagation Time',
  titleVi: 'Thời gian lan truyền tín hiệu toàn mạng',
  difficulty: 'Medium',
  topic: 'Shortest Path',
  tags: ['graph', 'dijkstra'],
  statementEn: 'A signal starts at node k (1..n) in a directed weighted network of m edges (u, v, w >= 0). Return the minimum time for ALL n nodes to receive the signal, or -1 if any node is unreachable.',
  statementVi: 'Tín hiệu phát đi từ nút k (1..n) trên mạng có hướng gồm m cung (u, v, w >= 0). Tính thời gian tối thiểu để TẤT CẢ n nút nhận được tín hiệu, hoặc -1 nếu có nút không tới được.',
  inputFormatEn: 'Line 1: n, m, and k.\nNext m lines: u v w.',
  inputFormatVi: 'Dòng 1: n, m và k.\nm dòng tiếp: u v w.',
  outputFormatEn: 'Maximum shortest-path distance from k, or -1.',
  outputFormatVi: 'Thời gian toàn mạng nhận tín hiệu, hoặc -1.',
  constraints: '1 <= k <= n <= 10^4, 0 <= m <= 10^5, 0 <= w <= 10^6',
  examples: [{ input: '4 3 2\n2 1 1\n2 3 1\n3 4 1\n' }, { input: '2 1 2\n1 2 1\n' }],
  hintsEn: ['Run Dijkstra from source k.', 'Answer is max_{u=1..n} dist[u] if all finite, else -1.'],
  hintsVi: ['Chạy Dijkstra xuất phát từ đỉnh k.', 'Đáp án là max(dist[1..n]) nếu mọi đỉnh đều hữu hạn, ngược lại -1.'],
  targetComplexity: { time: 'O((V + E) log V)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], k = t[2];
    const adj = Array.from({ length: n + 1 }, () => []);
    for (let i = 0; i < m; i++) adj[t[3 + 3 * i]].push([t[4 + 3 * i], t[5 + 3 * i]]);
    const { dist, INF } = runDijkstra(n, adj, k);
    let mx = 0n;
    for (let u = 1; u <= n; u++) { if (dist[u] === INF) return '-1'; if (dist[u] > mx) mx = dist[u]; }
    return String(mx);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 20), m = rng.int(n, 35), k = rng.int(1, n);
      return `${n} ${m} ${k}\n${Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)} ${rng.int(1, 50)}`).join('\n')}\n`;
    });
  },
});

def({
  slug: 'cheapest-flights-within-k-stops',
  title: 'Cheapest Flights Within K Intermediate Stops',
  titleVi: 'Chuyến bay rẻ nhất với tối đa K điểm dừng trung gian',
  difficulty: 'Medium',
  topic: 'Shortest Path',
  tags: ['graph', 'bellman-ford', 'dp'],
  statementEn: 'Given n cities (0..n-1), m directed flights (u, v, price), source src, destination dst, and max intermediate stops k (at most k + 1 edges), find the minimum cost from src to dst or -1.',
  statementVi: 'Cho n thành phố (0..n-1), m đường bay có hướng (u, v, giá), điểm đi src, điểm đến dst và tối đa k điểm dừng trung gian (tối đa k + 1 chặng). Tìm tổng chi phí nhỏ nhất hoặc -1.',
  inputFormatEn: 'Line 1: n, m, src, dst, k.\nNext m lines: u v price.',
  inputFormatVi: 'Dòng 1: n, m, src, dst, k.\nm dòng tiếp: u v price.',
  outputFormatEn: 'Minimum cost, or -1.',
  outputFormatVi: 'Chi phí nhỏ nhất, hoặc -1.',
  constraints: '1 <= n <= 500, 0 <= m <= 10^4, 0 <= k < n',
  examples: [{ input: '4 5 0 3 1\n0 1 100\n1 2 100\n2 0 100\n1 3 600\n2 3 200\n' }, { input: '3 3 0 2 0\n0 1 100\n1 2 100\n0 2 500\n' }],
  hintsEn: ['Run k + 1 rounds of Bellman-Ford using a snapshot copy `prevDist` per round so one round never chains multiple edges!', 'Result is dist[dst] after k + 1 relaxations.'],
  hintsVi: ['Chạy k + 1 vòng Bellman-Ford trên bản sao `prevDist` của vòng trước để tránh nối nhiều cạnh trong cùng một vòng!', 'Đáp án nằm tại dist[dst].'],
  targetComplexity: { time: 'O(k * E)', space: 'O(V)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], src = t[2], dst = t[3], k = t[4];
    const edges = [];
    for (let i = 0; i < m; i++) edges.push([t[5 + 3 * i], t[6 + 3 * i], t[7 + 3 * i]]);
    let dist = new Float64Array(n).fill(Infinity);
    dist[src] = 0;
    for (let r = 0; r <= k; r++) {
      const nxt = Float64Array.from(dist);
      for (const [u, v, w] of edges) if (dist[u] + w < nxt[v]) nxt[v] = dist[u] + w;
      dist = nxt;
    }
    return dist[dst] === Infinity ? '-1' : String(dist[dst]);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 15), m = rng.int(3, 30), src = 0, dst = n - 1, k = rng.int(0, 4);
      return `${n} ${m} ${src} ${dst} ${k}\n${Array.from({ length: m }, () => `${rng.int(0, n - 1)} ${rng.int(0, n - 1)} ${rng.int(10, 300)}`).join('\n')}\n`;
    });
  },
});

def({
  slug: 'path-with-minimum-effort-grid',
  title: 'Path With Minimum Effort (Minimax Dijkstra)',
  titleVi: 'Đường đi có chênh lệch độ cao lớn nhất là nhỏ nhất',
  difficulty: 'Medium',
  topic: 'Shortest Path',
  tags: ['graph', 'dijkstra', 'binary-search', 'matrix'],
  statementEn: 'Given an r x c grid of heights, a path effort from (0, 0) to (r-1, c-1) is the MAXIMUM absolute height difference between consecutive 4-adjacent cells on the path (0 if 1x1). Find the minimum possible effort.',
  statementVi: 'Cho lưới độ cao r x c. Độ vất vả của đường đi 4 hướng từ (0, 0) tới (r-1, c-1) là độ chênh lệch |h[u] - h[v]| LỚN NHẤT giữa hai ô kề trên đường đi. Tìm độ vất vả nhỏ nhất.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c positive integers.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: c độ cao.',
  outputFormatEn: 'Minimum minimax effort.',
  outputFormatVi: 'Độ vất vả nhỏ nhất.',
  constraints: '1 <= r, c <= 200\n1 <= h[i][j] <= 10^6',
  examples: [{ input: '3 3\n1 2 2\n3 8 2\n5 3 5\n' }, { input: '1 3\n1 10 6\n' }],
  hintsEn: ['Run minimax Dijkstra relaxing `nd = max(effort[u], |h[u] - h[v]|)`.', 'Stop immediately upon popping target (r-1, c-1) from the min-heap.'],
  hintsVi: ['Chạy biến thể Dijkstra cực tiểu hóa cực đại: `nd = max(effort[u], |h[u] - h[v]|)`.', 'Dừng ngay khi lấy đích (r-1, c-1) ra khỏi Min-Heap.'],
  targetComplexity: { time: 'O(r * c log(r * c))', space: 'O(r * c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1];
    const h = Array.from({ length: r }, (_, i) => t.slice(2 + i * c, 2 + (i + 1) * c));
    const dist = Array.from({ length: r }, () => new Int32Array(c).fill(1e9));
    dist[0][0] = 0;
    const pq = [[0, 0, 0]];
    while (pq.length) {
      pq.sort((a, b) => b[0] - a[0]);
      const [d, x, y] = pq.pop();
      if (x === r - 1 && y === c - 1) return String(d);
      if (d > dist[x][y]) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < r && ny >= 0 && ny < c) {
          const nd = Math.max(d, Math.abs(h[x][y] - h[nx][ny]));
          if (nd < dist[nx][ny]) { dist[nx][ny] = nd; pq.push([nd, nx, ny]); }
        }
      }
    }
    return '0';
  },
  gen(rng) {
    return ['1 1\n5\n', ...Array.from({ length: 9 }, () => {
      const r = rng.int(2, 12), c = rng.int(2, 12);
      return `${r} ${c}\n${Array.from({ length: r }, () => rng.arr(c, 1, 100).join(' ')).join('\n')}\n`;
    })];
  },
});

def({
  slug: 'zero-one-bfs-minimum-obstacles',
  title: 'Minimum Obstacle Removal (0-1 BFS)',
  titleVi: 'Phá ít chướng ngại vật nhất tới đích (0-1 BFS)',
  difficulty: 'Medium',
  topic: 'Shortest Path',
  tags: ['graph', '0-1-bfs', 'deque', 'matrix'],
  statementEn: 'Given an r x c grid of 0 (empty) and 1 (obstacle), moving into a 0-cell costs 0 and moving into a 1-cell costs 1 (removing the obstacle). Find minimum obstacles removed from (0, 0) to (r-1, c-1) (including cell (0,0) if it is 1).',
  statementVi: 'Cho lưới r x c gồm 0 (trống) và 1 (vật cản). Tìm số ô mang giá trị 1 ít nhất trên đường đi 4 hướng từ (0, 0) tới (r-1, c-1) (tính cả hai đầu mút).',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c integers in {0, 1}.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: c số thuộc {0, 1}.',
  outputFormatEn: 'Minimum obstacles removed.',
  outputFormatVi: 'Số vật cản ít nhất cần phá.',
  constraints: '1 <= r, c <= 300',
  examples: [{ input: '3 3\n0 1 1\n1 1 0\n1 1 0\n' }, { input: '3 5\n0 1 0 0 0\n0 1 0 1 0\n0 0 0 1 0\n' }],
  hintsEn: ['Edge weights are in {0, 1} — use a Deque (0-1 BFS) in O(r * c) time!', 'Push 0-cost transitions to the front of the deque and 1-cost transitions to the back.'],
  hintsVi: ['Trọng số bước đi chỉ là 0 hoặc 1 — dùng hàng đợi hai đầu Deque (0-1 BFS) trong O(r * c)!', 'Đẩy cạnh trọng số 0 vào đầu Deque và cạnh trọng số 1 vào cuối Deque.'],
  targetComplexity: { time: 'O(r * c)', space: 'O(r * c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1];
    const g = Array.from({ length: r }, (_, i) => t.slice(2 + i * c, 2 + (i + 1) * c));
    const dist = Array.from({ length: r }, () => new Int32Array(c).fill(1e9));
    dist[0][0] = g[0][0];
    const dq = [[0, 0]];
    while (dq.length) {
      const [x, y] = dq.shift();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < r && ny >= 0 && ny < c) {
          const w = g[nx][ny], nd = dist[x][y] + w;
          if (nd < dist[nx][ny]) { dist[nx][ny] = nd; if (w === 0) dq.unshift([nx, ny]); else dq.push([nx, ny]); }
        }
      }
    }
    return String(dist[r - 1][c - 1]);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const r = rng.int(2, 14), c = rng.int(2, 14); return `${r} ${c}\n${Array.from({ length: r }, () => rng.arr(c, 0, 1).join(' ')).join('\n')}\n`; });
  },
});

def({
  slug: 'all-pairs-shortest-paths-floyd',
  title: 'All-Pairs Shortest Paths (Floyd-Warshall)',
  titleVi: 'Đường đi ngắn nhất mọi cặp đỉnh (Floyd-Warshall)',
  difficulty: 'Medium',
  topic: 'Shortest Path',
  tags: ['graph', 'floyd-warshall', 'dp'],
  statementEn: 'Given an undirected weighted graph of n vertices (1..n), m edges (u, v, w >= 1; multiple edges allowed!), and q queries (a, b), output the shortest distance between a and b (-1 if unreachable) for each query.',
  statementVi: 'Cho đồ thị vô hướng có trọng số dương gồm n đỉnh (1..n), m cạnh (u, v, w >= 1; có thể có đa cạnh!) và q truy vấn (a, b). Với mỗi truy vấn, in khoảng cách ngắn nhất hoặc -1.',
  inputFormatEn: 'Line 1: n, m, and q.\nNext m lines: u v w.\nNext q lines: a b.',
  inputFormatVi: 'Dòng 1: n, m và q.\nm dòng tiếp: u v w.\nq dòng tiếp: a b.',
  outputFormatEn: 'q lines, one 64-bit distance or -1 per line.',
  outputFormatVi: 'q dòng kết quả.',
  constraints: '1 <= n <= 200, 0 <= m <= n^2, 1 <= q <= 5 * 10^4, 1 <= w <= 10^9',
  examples: [{ input: '4 3 3\n1 2 5\n1 3 9\n2 3 3\n1 2\n2 1\n1 4\n' }],
  hintsEn: ['Initialize `d[i][i] = 0` and take `min` when reading parallel edges!', 'Outer loop MUST be intermediate vertex `k = 1..n`, then `i = 1..n`, then `j = 1..n`.'],
  hintsVi: ['Khởi tạo `d[i][i] = 0` và lấy `min` khi gặp nhiều cạnh nối cùng hai đỉnh!', 'Vòng lặp ngoài cùng BẮT BUỘC là đỉnh trung gian `k`, rồi mới đến `i` và `j`.'],
  targetComplexity: { time: 'O(n^3 + q)', space: 'O(n^2)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], q = t[2];
    const INF = 10n ** 18n;
    const d = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (__, j) => (i === j ? 0n : INF)));
    let p = 3;
    for (let i = 0; i < m; i++) {
      const u = t[p++], v = t[p++], w = BigInt(t[p++]);
      if (w < d[u][v]) { d[u][v] = w; d[v][u] = w; }
    }
    for (let k = 1; k <= n; k++) for (let i = 1; i <= n; i++) if (d[i][k] < INF) for (let j = 1; j <= n; j++) {
      const nd = d[i][k] + d[k][j];
      if (nd < d[i][j]) d[i][j] = nd;
    }
    const out = [];
    for (let i = 0; i < q; i++) { const a = t[p++], b = t[p++]; out.push(d[a][b] === INF ? '-1' : String(d[a][b])); }
    return out.join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 18), m = rng.int(2, 30), q = rng.int(3, 15);
      const es = Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)} ${rng.int(1, 200)}`);
      const qs = Array.from({ length: q }, () => `${rng.int(1, n)} ${rng.int(1, n)}`);
      return `${n} ${m} ${q}\n${es.join('\n')}\n${qs.join('\n')}\n`;
    });
  },
});

def({
  slug: 'city-smallest-neighbors-threshold',
  title: 'City With Smallest Reachable Neighbors Within Threshold',
  titleVi: 'Thành phố có ít láng giềng nhất trong bán kính D',
  difficulty: 'Medium',
  topic: 'Shortest Path',
  tags: ['graph', 'floyd-warshall', 'dijkstra'],
  statementEn: 'Given n cities (0..n-1), m undirected weighted roads, and distanceThreshold D, find the city with the fewest other cities reachable at distance <= D. Break ties by choosing the LARGEST city ID.',
  statementVi: 'Cho n thành phố (0..n-1), m con đường hai chiều có trọng số và ngưỡng khoảng cách D. Tìm thành phố tiếp cận được ít thành phố khác nhất trong khoảng cách <= D; nếu bằng nhau chọn chỉ số thành phố LỚN HƠN.',
  inputFormatEn: 'Line 1: n, m, and D.\nNext m lines: u v w.',
  inputFormatVi: 'Dòng 1: n, m và D.\nm dòng tiếp: u v w.',
  outputFormatEn: 'Chosen city index (0..n-1).',
  outputFormatVi: 'Chỉ số thành phố (0..n-1).',
  constraints: '2 <= n <= 100, 0 <= m <= n*(n-1)/2, 1 <= w, D <= 10^4',
  examples: [{ input: '4 4 4\n0 1 3\n1 2 1\n1 3 4\n2 3 1\n' }],
  hintsEn: ['Compute all-pairs shortest distances via Floyd-Warshall in O(n^3).', 'Use `<=` when comparing neighbor counts as city index increases so ties pick the larger ID.'],
  hintsVi: ['Tính khoảng cách mọi cặp đỉnh bằng Floyd-Warshall O(n^3).', 'Dùng dấu `<=` khi cập nhật theo i tăng dần để tự động ưu tiên chỉ số lớn hơn khi hòa.'],
  targetComplexity: { time: 'O(n^3)', space: 'O(n^2)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], D = t[2];
    const d = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => (i === j ? 0 : 1e9)));
    for (let i = 0; i < m; i++) { const u = t[3 + 3 * i], v = t[4 + 3 * i], w = t[5 + 3 * i]; d[u][v] = d[v][u] = Math.min(d[u][v], w); }
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) d[i][j] = Math.min(d[i][j], d[i][k] + d[k][j]);
    let bestCnt = Infinity, ans = 0;
    for (let i = 0; i < n; i++) {
      let cnt = 0;
      for (let j = 0; j < n; j++) if (i !== j && d[i][j] <= D) cnt++;
      if (cnt <= bestCnt) { bestCnt = cnt; ans = i; }
    }
    return String(ans);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 15), m = rng.int(2, 25), D = rng.int(5, 40);
      const es = Array.from({ length: m }, () => { let u = rng.int(0, n - 1), v = rng.int(0, n - 1); if (u === v) v = (u + 1) % n; return `${u} ${v} ${rng.int(1, 20)}`; });
      return `${n} ${m} ${D}\n${es.join('\n')}\n`;
    });
  },
});

def({
  slug: 'swim-in-rising-water',
  title: 'Swim in Rising Water',
  titleVi: 'Bơi qua vùng nước dâng (Minimax Grid)',
  difficulty: 'Hard',
  topic: 'Shortest Path',
  tags: ['graph', 'dijkstra', 'union-find', 'matrix'],
  statementEn: 'Given an n x n elevation grid, at time t water depth is t and you can swim instantaneously across 4-connected cells of elevation <= t. Find minimum t to reach (n-1, n-1) from (0, 0).',
  statementVi: 'Cho lưới độ cao n x n. Ở thời điểm t có thể bơi qua các ô kề 4 hướng có độ cao <= t. Tìm thời điểm nhỏ nhất t để đi từ (0, 0) tới (n-1, n-1).',
  inputFormatEn: 'Line 1: n.\nNext n lines: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: n số nguyên không âm.',
  outputFormatEn: 'Minimum time t.',
  outputFormatVi: 'Thời điểm nhỏ nhất t.',
  constraints: '1 <= n <= 150\n0 <= grid[i][j] <= 10^6',
  examples: [{ input: '2\n0 2\n1 3\n' }, { input: '5\n0 1 2 3 4\n24 23 22 21 5\n12 13 14 15 16\n11 17 18 19 20\n10 9 8 7 6\n' }],
  hintsEn: ['Equivalent to minimizing the maximum cell value along a path from (0, 0) to (n-1, n-1).', 'Seed a min-heap with `(grid[0][0], 0, 0)` and relax `max(t, grid[nx][ny])`.'],
  hintsVi: ['Tương đương tìm đường đi có ô cao nhất là nhỏ nhất từ (0, 0) tới (n-1, n-1).', 'Khởi tạo Min-Heap với `(grid[0][0], 0, 0)` và cập nhật `max(t, grid[nx][ny])`.'],
  targetComplexity: { time: 'O(n^2 log n)', space: 'O(n^2)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    const g = Array.from({ length: n }, (_, i) => t.slice(1 + i * n, 1 + (i + 1) * n));
    const dist = Array.from({ length: n }, () => new Int32Array(n).fill(1e9));
    dist[0][0] = g[0][0];
    const pq = [[g[0][0], 0, 0]];
    while (pq.length) {
      pq.sort((a, b) => b[0] - a[0]);
      const [d, x, y] = pq.pop();
      if (x === n - 1 && y === n - 1) return String(d);
      if (d > dist[x][y]) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < n && ny >= 0 && ny < n) {
          const nd = Math.max(d, g[nx][ny]);
          if (nd < dist[nx][ny]) { dist[nx][ny] = nd; pq.push([nd, nx, ny]); }
        }
      }
    }
    return '0';
  },
  gen(rng) {
    return ['1\n7\n', ...Array.from({ length: 9 }, () => {
      const n = rng.int(2, 12);
      return `${n}\n${Array.from({ length: n }, () => rng.arr(n, 0, 100).join(' ')).join('\n')}\n`;
    })];
  },
});

def({
  slug: 'count-shortest-paths-dijkstra-dp',
  title: 'Count Number of Shortest Paths (Mod 10^9+7)',
  titleVi: 'Đếm số đường đi ngắn nhất (Dijkstra + QHĐ)',
  difficulty: 'Hard',
  topic: 'Shortest Path',
  tags: ['graph', 'dijkstra', 'dp'],
  statementEn: 'Given a directed graph of n vertices (1..n) and m positive-weight edges (u, v, w >= 1), output `min_dist ways_mod` from 1 to n (mod 1,000,000,007), or "-1 0" if n is unreachable.',
  statementVi: 'Cho đồ thị có hướng n đỉnh (1..n) và m cung trọng số dương (u, v, w >= 1). In `khoảng_cách_ngắn_nhất số_đường_đi` từ 1 tới n (số đường theo modulo 1.000.000.007), hoặc "-1 0" nếu không tới được.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v w.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v w.',
  outputFormatEn: 'min_dist ways_mod (or -1 0).',
  outputFormatVi: 'khoảng_cách số_cách (hoặc -1 0).',
  constraints: '1 <= n <= 10^5, 0 <= m <= 2 * 10^5, 1 <= w <= 10^9',
  examples: [{ input: '4 5\n1 4 5\n1 2 2\n2 4 3\n1 3 1\n3 4 4\n' }],
  hintsEn: ['Because w >= 1, shortest-path relaxations form a DAG processed in exact Dijkstra pop order!', 'If nd < dist[v]: dist[v] = nd, ways[v] = ways[u]; else if nd == dist[v]: ways[v] = (ways[v] + ways[u]) % MOD.'],
  hintsVi: ['Vì trọng số dương nghiêm ngặt, thứ tự lấy đỉnh của Dijkstra chính là thứ tự Tô-pô của đồ thị đường ngắn nhất!', 'Nếu nd < dist[v]: gán lại dist và ways[v] = ways[u]; nếu nd == dist[v]: cộng dồn ways[v] += ways[u] mod M.'],
  targetComplexity: { time: 'O((V + E) log V)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n + 1 }, () => []);
    for (let i = 0; i < m; i++) adj[t[2 + 3 * i]].push([t[3 + 3 * i], t[4 + 3 * i]]);
    const INF = 10n ** 18n, dist = new Array(n + 1).fill(INF), ways = new Array(n + 1).fill(0n);
    dist[1] = 0n; ways[1] = 1n;
    const pq = [[0n, 1]];
    while (pq.length) {
      pq.sort((a, b) => (a[0] > b[0] ? -1 : a[0] < b[0] ? 1 : 0));
      const [d, u] = pq.pop();
      if (d !== dist[u]) continue;
      for (const [v, w] of adj[u]) {
        const nd = d + BigInt(w);
        if (nd < dist[v]) { dist[v] = nd; ways[v] = ways[u]; pq.push([nd, v]); }
        else if (nd === dist[v]) ways[v] = (ways[v] + ways[u]) % MOD;
      }
    }
    return dist[n] === INF ? '-1 0' : `${dist[n]} ${ways[n]}`;
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 20), m = rng.int(2, 35);
      return `${n} ${m}\n${Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)} ${rng.int(1, 15)}`).join('\n')}\n`;
    });
  },
});

def({
  slug: 'flight-discount-state-dijkstra',
  title: 'Flight Discount (Half-Price Coupon Dijkstra)',
  titleVi: 'Vé máy bay giảm giá một nửa một chặng (Dijkstra trạng thái)',
  difficulty: 'Hard',
  topic: 'Shortest Path',
  tags: ['graph', 'dijkstra', 'state-space'],
  statementEn: 'Given n cities (1..n) and m one-way flights (u, v, cost), you have ONE coupon that halves the price of at most one flight to floor(cost / 2). Find minimum cost from 1 to n (guaranteed reachable).',
  statementVi: 'Cho n thành phố (1..n) và m đường bay một chiều (u, v, giá). Được dùng tối đa MỘT phiếu giảm giá biến giá một chặng thành floor(giá / 2). Tìm tổng chi phí nhỏ nhất từ 1 tới n (đảm bảo đi tới được).',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v cost.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v cost.',
  outputFormatEn: 'Minimum 64-bit cost.',
  outputFormatVi: 'Chi phí nhỏ nhất.',
  constraints: '2 <= n <= 10^5, 1 <= m <= 2 * 10^5, 1 <= cost <= 10^9',
  examples: [{ input: '3 4\n1 2 3\n2 3 1\n1 3 7\n2 1 5\n' }],
  hintsEn: ['Halving the heaviest edge on the un-discounted shortest path is WRONG!', 'Run 2-state Dijkstra `dist[u][used]` for `used in {0, 1}` (or forward Dijkstra from 1 + reverse Dijkstra from n).'],
  hintsVi: ['Chỉ giảm một nửa cạnh đắt nhất của đường ngắn nhất cũ là SAI!', 'Chạy Dijkstra 2 trạng thái `dist[u][0/1]` tương ứng với chưa dùng và đã dùng phiếu giảm giá.'],
  targetComplexity: { time: 'O((V + E) log V)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const adj = Array.from({ length: n + 1 }, () => []);
    for (let i = 0; i < m; i++) adj[t[2 + 3 * i]].push([t[3 + 3 * i], BigInt(t[4 + 3 * i])]);
    const INF = 10n ** 18n, d0 = new Array(n + 1).fill(INF), d1 = new Array(n + 1).fill(INF);
    d0[1] = 0n; d1[1] = 0n;
    const pq = [[0n, 1, 0]];
    while (pq.length) {
      pq.sort((a, b) => (a[0] > b[0] ? -1 : a[0] < b[0] ? 1 : 0));
      const [d, u, used] = pq.pop();
      if (d !== (used ? d1[u] : d0[u])) continue;
      for (const [v, w] of adj[u]) {
        if (!used) {
          if (d + w < d0[v]) { d0[v] = d + w; pq.push([d0[v], v, 0]); }
          const hw = w / 2n;
          if (d + hw < d1[v]) { d1[v] = d + hw; pq.push([d1[v], v, 1]); }
        } else if (d + w < d1[v]) {
          d1[v] = d + w; pq.push([d1[v], v, 1]);
        }
      }
    }
    return String(d1[n] < d0[n] ? d1[n] : d0[n]);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 20), es = [];
      for (let i = 1; i < n; i++) es.push(`${i} ${i + 1} ${rng.int(2, 200)}`);
      for (let k = 0; k < rng.int(2, 25); k++) es.push(`${rng.int(1, n)} ${rng.int(1, n)} ${rng.int(1, 200)}`);
      return `${n} ${es.length}\n${es.join('\n')}\n`;
    });
  },
});

def({
  slug: 'negative-cycle-detection-bellman-ford',
  title: 'Negative Cycle Detection (Bellman-Ford)',
  titleVi: 'Phát hiện chu trình âm trên đồ thị có hướng',
  difficulty: 'Hard',
  topic: 'Shortest Path',
  tags: ['graph', 'bellman-ford'],
  statementEn: 'Given a directed weighted graph of n vertices (1..n) and m edges (u, v, w, where w may be negative), print YES if ANY negative-weight directed cycle exists anywhere in the graph, else NO.',
  statementVi: 'Cho đồ thị có hướng có trọng số (có thể âm) gồm n đỉnh (1..n) và m cung (u, v, w). In YES nếu tồn tại chu trình âm ở bất kỳ thành phần nào của đồ thị, ngược lại NO.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v w.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v w.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= n <= 2500, 0 <= m <= 5000, -10^9 <= w <= 10^9',
  examples: [{ input: '4 5\n1 2 1\n2 4 1\n3 1 1\n4 1 -3\n4 3 -2\n' }, { input: '3 2\n1 2 -5\n2 3 -5\n' }],
  hintsEn: ['Initialize ALL `dist[1..n] = 0` (equivalent to a super-source with 0-edges to every vertex) so disconnected negative cycles are caught too!', 'A negative cycle exists iff any edge still relaxes on the n-th iteration.'],
  hintsVi: ['Khởi tạo TẤT CẢ `dist[1..n] = 0` (như nối siêu nguồn trọng số 0 tới mọi đỉnh) để bắt được cả chu trình âm không liên thông với đỉnh 1!', 'Đồ thị có chu trình âm khi và chỉ khi ở vòng lặp thứ n vẫn còn cạnh giảm được khoảng cách.'],
  targetComplexity: { time: 'O(V * E)', space: 'O(V)' },
  solve(inp) {
    const t = tok(inp), n = Number(t[0]), m = Number(t[1]), edges = [];
    for (let i = 0; i < m; i++) edges.push([Number(t[2 + 3 * i]), Number(t[3 + 3 * i]), BigInt(t[4 + 3 * i])]);
    const dist = new Array(n + 1).fill(0n);
    for (let it = 1; it <= n; it++) {
      let chg = false;
      for (const [u, v, w] of edges) if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; chg = true; }
      if (!chg) return 'NO';
      if (it === n && chg) return 'YES';
    }
    return 'NO';
  },
  gen(rng) {
    return Array.from({ length: 10 }, (_, c) => {
      const n = rng.int(3, 18), m = rng.int(3, 28);
      const es = Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)} ${rng.int(c % 2 === 0 ? -15 : 0, 25)}`);
      return `${n} ${m}\n${es.join('\n')}\n`;
    });
  },
});

// ============================================================================
// TOPIC 13: Union-Find & MST (11 problems: 145..155)
// ============================================================================

class DSU {
  constructor(n) { this.p = Int32Array.from({ length: n + 1 }, (_, i) => i); this.sz = new Int32Array(n + 1).fill(1); this.comps = n; }
  find(x) { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; } return x; }
  unite(a, b) {
    a = this.find(a); b = this.find(b);
    if (a === b) return false;
    if (this.sz[a] < this.sz[b]) [a, b] = [b, a];
    this.p[b] = a; this.sz[a] += this.sz[b]; this.comps--;
    return true;
  }
}

def({
  slug: 'connected-components-dsu',
  title: 'Connected Components Count (DSU)',
  titleVi: 'Đếm thành phần liên thông bằng DSU',
  difficulty: 'Easy',
  topic: 'Union-Find & MST',
  tags: ['union-find', 'graph'],
  statementEn: 'Given n vertices (0..n-1) and m undirected edges, count the number of connected components.',
  statementVi: 'Cho đồ thị vô hướng n đỉnh (0..n-1) và m cạnh. Đếm số thành phần liên thông của đồ thị.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v.',
  outputFormatEn: 'Connected component count.',
  outputFormatVi: 'Số thành phần liên thông.',
  constraints: '1 <= n <= 2 * 10^5, 0 <= m <= 2 * 10^5',
  examples: [{ input: '5 3\n0 1\n1 2\n3 4\n' }, { input: '4 0\n' }],
  hintsEn: ['Start with `components = n` and decrement whenever `unite(u, v)` merges two distinct roots.', 'Use path compression and union by size/rank.'],
  hintsVi: ['Khởi tạo `components = n` và giảm đi 1 mỗi khi `unite(u, v)` gộp hai gốc khác nhau.', 'Dùng nén đường và hợp theo kích thước.'],
  targetComplexity: { time: 'O((n + m) alpha(n))', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], dsu = new DSU(n);
    for (let i = 0; i < m; i++) dsu.unite(t[2 + 2 * i] + 1, t[3 + 2 * i] + 1);
    return String(dsu.comps);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const n = rng.int(1, 30), m = rng.int(0, 35); return `${n} ${m}\n${Array.from({ length: m }, () => `${rng.int(0, n - 1)} ${rng.int(0, n - 1)}`).join('\n')}\n`; });
  },
});

def({
  slug: 'redundant-connection-first-cycle-edge',
  title: 'Redundant Connection (First Cycle Edge)',
  titleVi: 'Cạnh dư đầu tiên tạo chu trình',
  difficulty: 'Easy',
  topic: 'Union-Find & MST',
  tags: ['union-find', 'tree'],
  statementEn: 'A tree on vertices 1..n had one extra undirected edge added, yielding n edges total. Output the `u v` (as given in input) of the FIRST edge that closes a cycle when edges are processed in input order.',
  statementVi: 'Một cây trên các đỉnh 1..n bị thêm dư một cạnh vô hướng tạo thành n cạnh. Duyệt các cạnh theo thứ tự đầu vào, hãy in cạnh `u v` ĐẦU TIÊN khép kín chu trình.',
  inputFormatEn: 'Line 1: n.\nNext n lines: u v.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: u v.',
  outputFormatEn: 'u v of the redundant edge.',
  outputFormatVi: 'Hai đầu mút u v của cạnh dư.',
  constraints: '3 <= n <= 10^5',
  examples: [{ input: '3\n1 2\n1 3\n2 3\n' }, { input: '5\n1 2\n2 3\n3 4\n1 4\n1 5\n' }],
  hintsEn: ['Call `unite(u, v)` sequentially; the first edge returning `false` already had `find(u) == find(v)`.', 'Runs in near-linear O(n alpha(n)).'],
  hintsVi: ['Thực hiện `unite(u, v)` lần lượt; cạnh đầu tiên có `find(u) == find(v)` chính là đáp án.', 'Chạy trong thời gian O(n alpha(n)).'],
  targetComplexity: { time: 'O(n alpha(n))', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], dsu = new DSU(n);
    for (let i = 0; i < n; i++) {
      const u = t[1 + 2 * i], v = t[2 + 2 * i];
      if (!dsu.unite(u, v)) return `${u} ${v}`;
    }
    return '';
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 25), es = [];
      for (let v = 2; v <= n; v++) es.push([rng.int(1, v - 1), v]);
      let a = rng.int(1, n), b = rng.int(1, n);
      while (a === b || es.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) { a = rng.int(1, n); b = rng.int(1, n); }
      es.push([a, b]);
      const sh = rng.shuffle(es);
      return `${n}\n${sh.map((e) => `${e[0]} ${e[1]}`).join('\n')}\n`;
    });
  },
});

def({
  slug: 'dynamic-connectivity-dsu-queries',
  title: 'Dynamic Connectivity Queries (Union & Find)',
  titleVi: 'Truy vấn hợp nhất và kiểm tra liên thông động',
  difficulty: 'Easy',
  topic: 'Union-Find & MST',
  tags: ['union-find'],
  statementEn: 'Given n elements (1..n) and q operations:\n- UNION u v: merge sets of u and v\n- SAME u v: print YES if u and v belong to the same set, else NO.',
  statementVi: 'Cho n phần tử (1..n) và q thao tác:\n- UNION u v: hợp nhất hai tập chứa u và v\n- SAME u v: in YES nếu u và v cùng tập, ngược lại NO.',
  inputFormatEn: 'Line 1: n and q.\nNext q lines: UNION u v or SAME u v.',
  inputFormatVi: 'Dòng 1: n và q.\nq dòng tiếp: UNION u v hoặc SAME u v.',
  outputFormatEn: 'YES or NO for each SAME query.',
  outputFormatVi: 'YES hoặc NO cho mỗi truy vấn SAME.',
  constraints: '1 <= n, q <= 2 * 10^5',
  examples: [{ input: '4 5\nSAME 1 2\nUNION 1 2\nSAME 1 2\nUNION 2 3\nSAME 1 3\n' }],
  hintsEn: ['Implement path compression + union by size.', 'Amortized time per operation is inverse Ackermann O(alpha(n)).'],
  hintsVi: ['Cài đặt DSU kết hợp nén đường đi và hợp nhất theo kích thước.', 'Mỗi truy vấn tốn thời gian khấu hao O(alpha(n)).'],
  targetComplexity: { time: 'O((n + q) alpha(n))', space: 'O(n)' },
  solve(inp) {
    const ls = lines(inp), [n, q] = ls[0].trim().split(/\s+/).map(Number);
    const dsu = new DSU(n), out = [];
    for (let i = 1; i <= q; i++) {
      const [op, us, vs] = ls[i].trim().split(/\s+/);
      if (op === 'UNION') dsu.unite(Number(us), Number(vs));
      else out.push(dsu.find(Number(us)) === dsu.find(Number(vs)) ? 'YES' : 'NO');
    }
    return out.join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 25), ops = [];
      let s = 0;
      for (let i = 0; i < rng.int(8, 30); i++) {
        if (rng.next() < 0.5) ops.push(`UNION ${rng.int(1, n)} ${rng.int(1, n)}`);
        else { ops.push(`SAME ${rng.int(1, n)} ${rng.int(1, n)}`); s++; }
      }
      if (!s) ops.push('SAME 1 2');
      return `${n} ${ops.length}\n${ops.join('\n')}\n`;
    });
  },
});

def({
  slug: 'minimum-spanning-tree-kruskal',
  title: 'Minimum Spanning Tree Total Weight (Kruskal)',
  titleVi: 'Trọng số cây khung nhỏ nhất (Thuật toán Kruskal)',
  difficulty: 'Medium',
  topic: 'Union-Find & MST',
  tags: ['union-find', 'mst', 'greedy'],
  statementEn: 'Given an undirected weighted graph of n vertices (1..n) and m edges (u, v, w), compute the minimum total weight of a spanning tree, or print IMPOSSIBLE if the graph is disconnected.',
  statementVi: 'Cho đồ thị vô hướng n đỉnh (1..n) và m cạnh (u, v, w). Tìm tổng trọng số cây khung nhỏ nhất, hoặc in IMPOSSIBLE nếu đồ thị không liên thông.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v w.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v w.',
  outputFormatEn: '64-bit MST total weight, or IMPOSSIBLE.',
  outputFormatVi: 'Tổng trọng số MST 64-bit, hoặc IMPOSSIBLE.',
  constraints: '1 <= n <= 10^5, 0 <= m <= 2 * 10^5, 1 <= w <= 10^9',
  examples: [{ input: '5 6\n1 2 3\n2 3 5\n2 4 2\n3 4 8\n5 1 7\n5 4 4\n' }, { input: '4 2\n1 2 3\n3 4 5\n' }],
  hintsEn: ['Sort edges by weight ascending and greedily add edges connecting distinct DSU components.', 'Check `dsu.comps == 1` at the end!'],
  hintsVi: ['Sắp xếp cạnh tăng dần theo trọng số và chọn cạnh nối hai thành phần DSU khác nhau.', 'Cuối cùng kiểm tra đã nối đủ n - 1 cạnh (`comps == 1`) hay chưa!'],
  targetComplexity: { time: 'O(E log E)', space: 'O(V + E)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], es = [];
    for (let i = 0; i < m; i++) es.push([t[2 + 3 * i], t[3 + 3 * i], t[4 + 3 * i]]);
    es.sort((a, b) => a[2] - b[2]);
    const dsu = new DSU(n);
    let sum = 0n;
    for (const [u, v, w] of es) if (dsu.unite(u, v)) sum += BigInt(w);
    return dsu.comps === 1 ? String(sum) : 'IMPOSSIBLE';
  },
  gen(rng) {
    return ['1 0\n', ...Array.from({ length: 9 }, () => {
      const n = rng.int(2, 22), m = rng.int(n - 1, 40);
      return `${n} ${m}\n${Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)} ${rng.int(1, 500)}`).join('\n')}\n`;
    })];
  },
});

def({
  slug: 'min-cost-connect-points-manhattan',
  title: 'Min Cost to Connect All 2D Points (Manhattan MST)',
  titleVi: 'Chi phí nhỏ nhất nối mọi điểm Manhattan (Prim O(N^2))',
  difficulty: 'Medium',
  topic: 'Union-Find & MST',
  tags: ['mst', 'prim', 'geometry'],
  statementEn: 'Given n points (x_i, y_i) on a 2D plane where connecting i and j costs |x_i - x_j| + |y_i - y_j|, find the minimum total cost to connect all points.',
  statementVi: 'Cho n điểm (x_i, y_i) trên mặt phẳng với chi phí nối điểm i và j là |x_i - x_j| + |y_i - y_j|. Tìm tổng chi phí nhỏ nhất để nối liên thông cả n điểm.',
  inputFormatEn: 'Line 1: n.\nNext n lines: x_i y_i.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: x_i y_i.',
  outputFormatEn: 'Minimum Manhattan MST cost.',
  outputFormatVi: 'Tổng chi phí nhỏ nhất.',
  constraints: '1 <= n <= 1500\n-10^6 <= x_i, y_i <= 10^6',
  examples: [{ input: '5\n0 0\n2 2\n3 10\n5 2\n7 0\n' }, { input: '1\n0 0\n' }],
  hintsEn: ['On dense complete graphs, O(n^2) array-based Prim beats O(n^2 log n) Kruskal without allocating n^2 edges!', 'At each of n steps, pick unvisited u with smallest minDist[u] and relax all unvisited v.'],
  hintsVi: ['Trên đồ thị đầy đủ dày đặc, thuật toán Prim mảng O(n^2) nhanh và tiết kiệm bộ nhớ hơn tạo n^2 cạnh cho Kruskal!', 'Mỗi bước chọn đỉnh chưa thăm có minDist nhỏ nhất rồi cập nhật cho các đỉnh còn lại.'],
  targetComplexity: { time: 'O(n^2)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], pts = [];
    for (let i = 0; i < n; i++) pts.push([t[1 + 2 * i], t[2 + 2 * i]]);
    const used = new Uint8Array(n), minD = new Float64Array(n).fill(Infinity);
    minD[0] = 0;
    let ans = 0;
    for (let it = 0; it < n; it++) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!used[i] && (u === -1 || minD[i] < minD[u])) u = i;
      used[u] = 1; ans += minD[u];
      for (let v = 0; v < n; v++) if (!used[v]) {
        const d = Math.abs(pts[u][0] - pts[v][0]) + Math.abs(pts[u][1] - pts[v][1]);
        if (d < minD[v]) minD[v] = d;
      }
    }
    return String(ans);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const n = rng.int(2, 30); return `${n}\n${Array.from({ length: n }, () => `${rng.int(-200, 200)} ${rng.int(-200, 200)}`).join('\n')}\n`; });
  },
});

def({
  slug: 'satisfiability-equality-equations',
  title: 'Satisfiability of Equality & Inequality Equations',
  titleVi: 'Kiểm tra hệ phương trình bằng và khác (==, !=)',
  difficulty: 'Medium',
  topic: 'Union-Find & MST',
  tags: ['union-find', 'string'],
  statementEn: 'Given n equations of the form "a==b" or "a!=b" over lowercase single-letter variables a..z, output YES if there exists an integer assignment satisfying all equations simultaneously, else NO.',
  statementVi: 'Cho n ràng buộc dạng "a==b" hoặc "a!=b" trên các biến một chữ cái thường a..z. In YES nếu tồn tại phép gán số nguyên thỏa mãn đồng thời mọi ràng buộc, ngược lại NO.',
  inputFormatEn: 'Line 1: n.\nNext n lines: 4-character string like x==y or x!=y.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: biểu thức 4 ký tự x==y hoặc x!=y.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= n <= 5 * 10^4',
  examples: [{ input: '2\na==b\nb!=a\n' }, { input: '3\na==b\nb==c\na==c\n' }],
  hintsEn: ['Pass 1: union all "x==y" pairs in a 26-element DSU.', 'Pass 2: verify every "x!=y" has `find(x) != find(y)` (watch `a!=a`!).'],
  hintsVi: ['Lượt 1: gộp mọi cặp "x==y" trong DSU 26 đỉnh.', 'Lượt 2: kiểm tra mọi điều kiện "x!=y" đều có `find(x) != find(y)` (chú ý cả `a!=a`!).'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const tk = tok(inp), n = Number(tk[0]), eqs = tk.slice(1, 1 + n), dsu = new DSU(26);
    for (const s of eqs) if (s[1] === '=') dsu.unite(s.charCodeAt(0) - 96, s.charCodeAt(3) - 96);
    for (const s of eqs) if (s[1] === '!' && dsu.find(s.charCodeAt(0) - 96) === dsu.find(s.charCodeAt(3) - 96)) return 'NO';
    return 'YES';
  },
  gen(rng) {
    return ['1\na!=a\n', ...Array.from({ length: 9 }, () => {
      const n = rng.int(2, 20);
      const eqs = Array.from({ length: n }, () => `${rng.str(1, 'abcdef')}${rng.next() < 0.7 ? '==' : '!='}${rng.str(1, 'abcdef')}`);
      return `${n}\n${eqs.join('\n')}\n`;
    })];
  },
});

def({
  slug: 'road-construction-component-sizes',
  title: 'Road Construction (Online Components & Largest Size)',
  titleVi: 'Xây đường trực tuyến (Số cụm & Cỡ lớn nhất)',
  difficulty: 'Medium',
  topic: 'Union-Find & MST',
  tags: ['union-find'],
  statementEn: 'Initially n cities (1..n) have no roads. As m roads (u, v) are built one by one, print after EACH road the number of connected components and the size of the largest component.',
  statementVi: 'Ban đầu n thành phố (1..n) chưa có đường nối. Khi lần lượt xây m con đường hai chiều (u, v), sau MỖI con đường hãy in số thành phần liên thông và số thành phố của thành phần lớn nhất.',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v.',
  outputFormatEn: 'm lines: num_components max_component_size.',
  outputFormatVi: 'm dòng: số_thành_phần kích_thước_lớn_nhất.',
  constraints: '1 <= n <= 10^5, 1 <= m <= 10^5',
  examples: [{ input: '5 3\n1 2\n1 3\n4 5\n' }],
  hintsEn: ['Maintain `sz[root]` in DSU and update `maxSz = max(maxSz, sz[newRoot])` on each successful merge.', 'O(alpha(n)) per road!'],
  hintsVi: ['Lưu kích thước `sz[root]` trong DSU và cập nhật `maxSz` mỗi khi hai gốc sát nhập.', 'Mỗi bước chỉ tốn O(alpha(n))!'],
  targetComplexity: { time: 'O((n + m) alpha(n))', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], dsu = new DSU(n);
    let mx = 1;
    const out = [];
    for (let i = 0; i < m; i++) {
      const u = t[2 + 2 * i], v = t[3 + 2 * i];
      if (dsu.unite(u, v)) mx = Math.max(mx, dsu.sz[dsu.find(u)]);
      out.push(`${dsu.comps} ${mx}`);
    }
    return out.join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => { const n = rng.int(2, 25), m = rng.int(1, 25); return `${n} ${m}\n${Array.from({ length: m }, () => `${rng.int(1, n)} ${rng.int(1, n)}`).join('\n')}\n`; });
  },
});

def({
  slug: 'most-stones-removed-row-col-dsu',
  title: 'Most Stones Removed With Shared Row or Column',
  titleVi: 'Số quân cờ tối đa lấy đi theo hàng hoặc cột chung',
  difficulty: 'Medium',
  topic: 'Union-Find & MST',
  tags: ['union-find', 'bipartite'],
  statementEn: 'Given n stones at distinct integer coordinates (r_i, c_i), a stone can be removed if another remaining stone shares its row OR column. Find the maximum number of stones that can be removed.',
  statementVi: 'Cho n quân cờ đặt tại các tọa độ nguyên phân biệt (r_i, c_i). Một quân được phép lấy đi nếu trên cùng hàng HOẶC cùng cột với nó vẫn còn ít nhất một quân khác. Tìm số quân lấy đi được nhiều nhất.',
  inputFormatEn: 'Line 1: n.\nNext n lines: r_i c_i (0 <= r_i, c_i <= 10^4).',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: r_i c_i (0 <= r_i, c_i <= 10^4).',
  outputFormatEn: 'Maximum removable stones.',
  outputFormatVi: 'Số quân cờ lấy đi tối đa.',
  constraints: '1 <= n <= 5 * 10^4',
  examples: [{ input: '6\n0 0\n0 1\n1 0\n1 2\n2 1\n2 2\n' }, { input: '1\n0 0\n' }],
  hintsEn: ['Each connected component of size s can be stripped down to 1 stone (s - 1 removals).', 'Union row node `r` with shifted column node `c + 10001` in DSU; answer is `n - activeComponents`!'],
  hintsVi: ['Mỗi thành phần liên thông cỡ s luôn rút gọn được về đúng 1 quân (lấy đi s - 1 quân).', 'Hợp nhất đỉnh hàng `r` với đỉnh cột dịch chuyển `c + 10001`; đáp án bằng `n - số_thành_phần`!'],
  targetComplexity: { time: 'O(n alpha(n))', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], SHIFT = 10005, dsu = new DSU(20020), touched = new Set();
    for (let i = 0; i < n; i++) {
      const r = t[1 + 2 * i] + 1, c = t[2 + 2 * i] + SHIFT;
      dsu.unite(r, c); touched.add(r); touched.add(c);
    }
    const roots = new Set();
    for (const x of touched) roots.add(dsu.find(x));
    return String(n - roots.size);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const set = new Set();
      while (set.size < rng.int(2, 25)) set.add(`${rng.int(0, 12)} ${rng.int(0, 12)}`);
      return `${set.size}\n${[...set].join('\n')}\n`;
    });
  },
});

def({
  slug: 'number-of-islands-ii-online-dsu',
  title: 'Number of Islands II (Online Land Additions)',
  titleVi: 'Đếm số đảo trực tuyến sau từng lần bồi đất',
  difficulty: 'Hard',
  topic: 'Union-Find & MST',
  tags: ['union-find', 'matrix'],
  statementEn: 'Starting with an r x c all-water grid, process k operations turning cell (x, y) into land (duplicate coordinates may appear!) and output the island count after each operation.',
  statementVi: 'Bắt đầu với lưới toàn nước kích thước r x c, lần lượt thực hiện k thao tác đổ đất tại ô (x, y) (tọa độ có thể lặp lại!) và in số lượng đảo 4 hướng sau mỗi thao tác.',
  inputFormatEn: 'Line 1: r, c, and k.\nNext k lines: x y (0-indexed).',
  inputFormatVi: 'Dòng 1: r, c và k.\nk dòng tiếp: tọa độ x y (0-based).',
  outputFormatEn: 'k space-separated island counts.',
  outputFormatVi: 'k số lượng đảo cách nhau bởi dấu cách.',
  constraints: '1 <= r, c <= 500, 1 <= k <= 10^5',
  examples: [{ input: '3 3 4\n0 0\n0 1\n1 2\n2 1\n' }, { input: '2 2 3\n0 0\n0 0\n0 1\n' }],
  hintsEn: ['Ignore duplicate land cells if already active; otherwise `islands++` and unite with up to 4 active neighbors, decrementing `islands` per merge.', 'Total runtime is O(k alpha(r*c)), independent of r*c if sparse!'],
  hintsVi: ['Nếu ô đã là đất thì giữ nguyên kết quả; nếu mới thì `islands++` rồi gộp với tối đa 4 ô đất kề cạnh (mỗi lần gộp thành công thì `islands--`).', 'Tổng thời gian O(k alpha(r*c)).'],
  targetComplexity: { time: 'O(k alpha(r * c))', space: 'O(r * c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1], k = t[2];
    const land = new Uint8Array(r * c), dsu = new DSU(r * c);
    let cnt = 0;
    const out = [];
    for (let i = 0; i < k; i++) {
      const x = t[3 + 2 * i], y = t[4 + 2 * i], id = x * c + y + 1;
      if (!land[id - 1]) {
        land[id - 1] = 1; cnt++;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && nx < r && ny >= 0 && ny < c && land[nx * c + ny]) if (dsu.unite(id, nx * c + ny + 1)) cnt--;
        }
      }
      out.push(cnt);
    }
    return out.join(' ');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const r = rng.int(2, 12), c = rng.int(2, 12), k = rng.int(3, 30);
      return `${r} ${c} ${k}\n${Array.from({ length: k }, () => `${rng.int(0, r - 1)} ${rng.int(0, c - 1)}`).join('\n')}\n`;
    });
  },
});

def({
  slug: 'distance-limited-paths-offline-dsu',
  title: 'Checking Existence of Edge-Length-Limited Paths',
  titleVi: 'Truy vấn đường đi giới hạn trọng số cạnh (Offline DSU)',
  difficulty: 'Hard',
  topic: 'Union-Find & MST',
  tags: ['union-find', 'offline-queries', 'sorting'],
  statementEn: 'Given an undirected graph of n vertices (0..n-1) and m weighted edges, answer q queries (u, v, limit): print YES if there exists a path between u and v where EVERY edge on the path has weight STRICTLY LESS than limit, else NO.',
  statementVi: 'Cho đồ thị vô hướng n đỉnh (0..n-1) và m cạnh có trọng số. Trả lời q truy vấn (u, v, limit): in YES nếu có đường đi giữa u và v mà MỌI cạnh trên đó có trọng số NHỎ HƠN NGHIÊM NGẶT limit, ngược lại NO.',
  inputFormatEn: 'Line 1: n, m, and q.\nNext m lines: u v w.\nNext q lines: u v limit.',
  inputFormatVi: 'Dòng 1: n, m và q.\nm dòng tiếp: u v w.\nq dòng tiếp: u v limit.',
  outputFormatEn: 'q lines of YES or NO in original query order.',
  outputFormatVi: 'q dòng YES hoặc NO theo đúng thứ tự truy vấn.',
  constraints: '2 <= n <= 10^5, 1 <= m, q <= 10^5, 1 <= w, limit <= 10^9',
  examples: [{ input: '3 4 2\n0 1 2\n1 2 4\n2 0 8\n1 0 16\n0 1 2\n0 2 5\n' }],
  hintsEn: ['Sort queries offline by `limit` ascending and sort edges by `w` ascending.', 'Sweep a pointer adding all edges with `w < query.limit` into DSU before testing `find(u) == find(v)`!'],
  hintsVi: ['Sắp xếp offline các truy vấn tăng dần theo `limit` và các cạnh tăng dần theo `w`.', 'Thêm dần các cạnh có `w < limit` vào DSU rồi kiểm tra `find(u) == find(v)`!'],
  targetComplexity: { time: 'O(m log m + q log q)', space: 'O(n + m + q)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], q = t[2], es = [], qs = [];
    let p = 3;
    for (let i = 0; i < m; i++) es.push([t[p++], t[p++], t[p++]]);
    for (let i = 0; i < q; i++) qs.push([t[p++], t[p++], t[p++], i]);
    es.sort((a, b) => a[2] - b[2]);
    qs.sort((a, b) => a[2] - b[2]);
    const dsu = new DSU(n), ans = new Array(q);
    let ei = 0;
    for (const [u, v, lim, idx] of qs) {
      while (ei < m && es[ei][2] < lim) { dsu.unite(es[ei][0] + 1, es[ei][1] + 1); ei++; }
      ans[idx] = dsu.find(u + 1) === dsu.find(v + 1) ? 'YES' : 'NO';
    }
    return ans.join('\n');
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 20), m = rng.int(3, 30), q = rng.int(3, 15);
      const es = Array.from({ length: m }, () => `${rng.int(0, n - 1)} ${rng.int(0, n - 1)} ${rng.int(1, 50)}`);
      const qs = Array.from({ length: q }, () => `${rng.int(0, n - 1)} ${rng.int(0, n - 1)} ${rng.int(1, 55)}`);
      return `${n} ${m} ${q}\n${es.join('\n')}\n${qs.join('\n')}\n`;
    });
  },
});

def({
  slug: 'critical-and-pseudo-critical-mst-edges',
  title: 'Critical and Pseudo-Critical Edges in MST',
  titleVi: 'Đếm cạnh bắt buộc và cạnh thay thế trong MST',
  difficulty: 'Medium',
  topic: 'Union-Find & MST',
  tags: ['union-find', 'mst'],
  statementEn: 'Given a connected undirected weighted graph on n vertices (0..n-1) and m edges, classify how many edges are CRITICAL (appear in EVERY MST) and how many are PSEUDO-CRITICAL (appear in SOME MST, but not all).',
  statementVi: 'Cho đồ thị vô hướng liên thông n đỉnh (0..n-1) và m cạnh có trọng số. Đếm bao nhiêu cạnh BẮT BUỘC (thuộc MỌI cây khung nhỏ nhất) và bao nhiêu cạnh THAY THẾ (thuộc ÍT NHẤT MỘT nhưng không phải mọi cây khung nhỏ nhất).',
  inputFormatEn: 'Line 1: n and m.\nNext m lines: u v w.',
  inputFormatVi: 'Dòng 1: n và m.\nm dòng tiếp: u v w.',
  outputFormatEn: 'critical_count pseudo_critical_count.',
  outputFormatVi: 'số_cạnh_bắt_buộc số_cạnh_thay_thế.',
  constraints: '2 <= n <= 100, n - 1 <= m <= 200, 1 <= w <= 1000',
  examples: [{ input: '5 7\n0 1 1\n1 2 1\n2 3 2\n0 3 2\n0 4 3\n3 4 3\n1 4 6\n' }, { input: '4 4\n0 1 1\n1 2 1\n2 3 1\n0 3 1\n' }],
  hintsEn: ['First compute `baseMst` weight via Kruskal.', 'Edge e is CRITICAL if MST_without(e) > baseMst (or disconnected); else it is PSEUDO-CRITICAL if MST_forced_with(e) == baseMst!'],
  hintsVi: ['Tính trọng số chuẩn `baseMst` bằng Kruskal.', 'Cạnh e là BẮT BUỘC nếu bỏ e đi làm mất liên thông hoặc tăng trọng số MST; nếu không, kiểm tra ép chọn e trước có đạt đúng `baseMst` không!'],
  targetComplexity: { time: 'O(m^2 alpha(n))', space: 'O(n + m)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1], es = [];
    for (let i = 0; i < m; i++) es.push([t[2 + 3 * i], t[3 + 3 * i], t[4 + 3 * i], i]);
    es.sort((a, b) => a[2] - b[2]);
    const kruskal = (skip, force) => {
      const dsu = new DSU(n);
      let w = 0;
      if (force !== -1) { const e = es[force]; dsu.unite(e[0] + 1, e[1] + 1); w += e[2]; }
      for (let i = 0; i < m; i++) if (i !== skip && i !== force && dsu.unite(es[i][0] + 1, es[i][1] + 1)) w += es[i][2];
      return dsu.comps === 1 ? w : Infinity;
    };
    const base = kruskal(-1, -1);
    let crit = 0, pseudo = 0;
    for (let i = 0; i < m; i++) {
      if (kruskal(i, -1) > base) crit++;
      else if (kruskal(-1, i) === base) pseudo++;
    }
    return `${crit} ${pseudo}`;
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(3, 12), set = new Set(), es = [];
      for (let v = 1; v < n; v++) { const u = rng.int(0, v - 1); set.add(`${u},${v}`); es.push(`${u} ${v} ${rng.int(1, 8)}`); }
      for (let k = 0; k < rng.int(2, 12); k++) {
        let u = rng.int(0, n - 1), v = rng.int(0, n - 1);
        if (u > v) [u, v] = [v, u];
        if (u !== v && !set.has(`${u},${v}`)) { set.add(`${u},${v}`); es.push(`${u} ${v} ${rng.int(1, 8)}`); }
      }
      return `${n} ${es.length}\n${es.join('\n')}\n`;
    });
  },
});

// ============================================================================
// TOPIC 14: 1D Dynamic Programming (15 problems: 156..170 — 6E, 7M, 2H)
// ============================================================================

def({
  slug: 'climbing-stairs-ways-mod',
  title: 'Climbing Stairs (Mod 10^9+7)',
  titleVi: 'Đếm cách leo cầu thang (Modulo 10^9+7)',
  difficulty: 'Easy',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'fibonacci'],
  statementEn: 'You can climb 1 or 2 steps at a time. Given n steps (1 <= n <= 2 * 10^5), compute distinct ways to reach the top modulo 1,000,000,007.',
  statementVi: 'Mỗi bước leo được 1 hoặc 2 bậc thang. Cho n bậc (1 <= n <= 2 * 10^5), tính số cách lên đỉnh theo modulo 1.000.000.007.',
  inputFormatEn: 'Single integer n.',
  inputFormatVi: 'Một số nguyên n.',
  outputFormatEn: 'Ways modulo 1,000,000,007.',
  outputFormatVi: 'Số cách theo modulo 1.000.000.007.',
  constraints: '1 <= n <= 2 * 10^5',
  examples: [{ input: '2\n' }, { input: '5\n' }],
  hintsEn: ['dp[i] = (dp[i-1] + dp[i-2]) % MOD with dp[0] = 1, dp[1] = 1.', 'Keep only the last two variables for O(1) memory.'],
  hintsVi: ['dp[i] = (dp[i-1] + dp[i-2]) % MOD với dp[0] = 1, dp[1] = 1.', 'Chỉ cần lưu 2 biến gần nhất với bộ nhớ O(1).'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const n = Number(tok(inp)[0]);
    let a = 1, b = 1;
    for (let i = 2; i <= n; i++) { const c = (a + b) % MOD_NUM; a = b; b = c; }
    return String(b);
  },
  gen() { return ['1\n', '3\n', '4\n', '10\n', '45\n', '100\n', '1000\n', '9999\n', '50000\n', '200000\n']; },
});

def({
  slug: 'min-cost-climbing-stairs',
  title: 'Min Cost Climbing Stairs',
  titleVi: 'Chi phí nhỏ nhất leo hết cầu thang',
  difficulty: 'Easy',
  topic: '1D Dynamic Programming',
  tags: ['dp'],
  statementEn: 'Given step costs c[0..n-1] (n >= 2), paying c[i] lets you advance 1 or 2 steps, and you may start at index 0 or 1. Find minimum cost to reach index n (top).',
  statementVi: 'Cho chi phí bậc thang c[0..n-1] (n >= 2). Trả c[i] được bước tiếp 1 hoặc 2 bậc; được bắt đầu từ bậc 0 hoặc 1. Tìm tổng chi phí nhỏ nhất để lên tới đỉnh n.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Minimum cost (64-bit integer).',
  outputFormatVi: 'Chi phí nhỏ nhất.',
  constraints: '2 <= n <= 2 * 10^5, 0 <= c[i] <= 10^6',
  examples: [{ input: '3\n10 15 20\n' }, { input: '10\n1 100 1 1 1 100 1 1 100 1\n' }],
  hintsEn: ['dp[i] = min(dp[i-1] + c[i-1], dp[i-2] + c[i-2]) with dp[0] = dp[1] = 0.', 'Answer is dp[n].'],
  hintsVi: ['dp[i] = min(dp[i-1] + c[i-1], dp[i-2] + c[i-2]) với dp[0] = dp[1] = 0.', 'Kết quả là dp[n].'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    let p2 = 0, p1 = 0;
    for (let i = 2; i <= n; i++) { const cur = Math.min(p1 + t[i], p2 + t[i - 1]); p2 = p1; p1 = cur; }
    return String(p1);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(2, 60); return `${n}\n${rng.arr(n, 0, 200).join(' ')}\n`; }); },
});

def({
  slug: 'house-robber-linear',
  title: 'House Robber (Maximum Non-Adjacent Sum)',
  titleVi: 'Tổng tập con lớn nhất không chọn hai phần tử kề nhau',
  difficulty: 'Easy',
  topic: '1D Dynamic Programming',
  tags: ['dp'],
  statementEn: 'Given n non-negative values a[0..n-1] along a street, maximize the sum of chosen elements such that no two adjacent elements are chosen.',
  statementVi: 'Cho n giá trị không âm a[0..n-1] dọc theo dãy phố. Tìm tổng lớn nhất của tập phần tử được chọn sao cho không có hai phần tử liền kề nhau.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Maximum non-adjacent sum (64-bit integer).',
  outputFormatVi: 'Tổng lớn nhất.',
  constraints: '1 <= n <= 2 * 10^5, 0 <= a[i] <= 10^9',
  examples: [{ input: '4\n1 2 3 1\n' }, { input: '5\n2 7 9 3 1\n' }],
  hintsEn: ['Maintain `prev2` and `prev1`: `cur = max(prev1, prev2 + a[i])`.', 'Use 64-bit integers.'],
  hintsVi: ['Duy trì hai trạng thái `prev2` và `prev1`: `cur = max(prev1, prev2 + a[i])`.', 'Dùng kiểu nguyên 64-bit.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp), n = Number(t[0]);
    let p2 = 0n, p1 = 0n;
    for (let i = 0; i < n; i++) { const v = p2 + BigInt(t[1 + i]); const cur = v > p1 ? v : p1; p2 = p1; p1 = cur; }
    return String(p1);
  },
  gen(rng) { return ['1\n99\n', ...Array.from({ length: 9 }, () => { const n = rng.int(2, 60); return `${n}\n${rng.arr(n, 0, 500).join(' ')}\n`; })]; },
});

def({
  slug: 'maximum-subarray-kadane',
  title: 'Maximum Subarray Sum (Kadane)',
  titleVi: 'Tổng đoạn con liên tiếp lớn nhất (Thuật toán Kadane)',
  difficulty: 'Easy',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'kadane', 'array'],
  statementEn: 'Given n integers (possibly all negative), find the maximum sum of any NON-EMPTY contiguous subarray.',
  statementVi: 'Cho mảng n số nguyên (có thể toàn số âm). Tìm tổng lớn nhất của một đoạn con liên tiếp KHÁC RỖNG.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'Maximum non-empty subarray sum (64-bit integer).',
  outputFormatVi: 'Tổng đoạn con lớn nhất.',
  constraints: '1 <= n <= 2 * 10^5, -10^9 <= a[i] <= 10^9',
  examples: [{ input: '9\n-2 1 -3 4 -1 2 1 -5 4\n' }, { input: '3\n-5 -2 -9\n' }],
  hintsEn: ['`cur = max(a[i], cur + a[i]); best = max(best, cur)` initialized at `a[0]`.', 'Never clamp `best` to 0 when all elements are negative!'],
  hintsVi: ['Khởi tạo tại `a[0]`: `cur = max(a[i], cur + a[i]); best = max(best, cur)`.', 'Không gán khởi tạo `best = 0` vì mảng toàn âm sẽ có đáp án âm!'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp), n = Number(t[0]);
    let cur = BigInt(t[1]), best = cur;
    for (let i = 1; i < n; i++) { const x = BigInt(t[1 + i]); cur = cur + x > x ? cur + x : x; if (cur > best) best = cur; }
    return String(best);
  },
  gen(rng) { return ['4\n-10 -3 -7 -4\n', ...Array.from({ length: 9 }, () => { const n = rng.int(2, 70); return `${n}\n${rng.arr(n, -100, 100).join(' ')}\n`; })]; },
});

def({
  slug: 'nth-tribonacci-mod',
  title: 'N-th Tribonacci Number (Mod 10^9+7)',
  titleVi: 'Số Tribonacci thứ N (Modulo 10^9+7)',
  difficulty: 'Easy',
  topic: '1D Dynamic Programming',
  tags: ['dp'],
  statementEn: 'Defined by T_0 = 0, T_1 = 1, T_2 = 1, and T_n = T_{n-1} + T_{n-2} + T_{n-3} for n >= 3. Given n, output T_n mod 1,000,000,007.',
  statementVi: 'Cho dãy Tribonacci T_0 = 0, T_1 = 1, T_2 = 1 và T_n = T_{n-1} + T_{n-2} + T_{n-3} với n >= 3. Tính T_n mod 1.000.000.007.',
  inputFormatEn: 'Single integer n (0 <= n <= 2 * 10^5).',
  inputFormatVi: 'Một số nguyên n.',
  outputFormatEn: 'T_n mod 1,000,000,007.',
  outputFormatVi: 'T_n mod 1.000.000.007.',
  constraints: '0 <= n <= 2 * 10^5',
  examples: [{ input: '4\n' }, { input: '25\n' }],
  hintsEn: ['Roll three integers (t0, t1, t2) forward n steps.', 'Take modulo 1,000,000,007 at each addition.'],
  hintsVi: ['Cuốn chiếu 3 biến (t0, t1, t2) qua từng bước.', 'Lấy modulo 1.000.000.007 sau mỗi phép cộng.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const n = Number(tok(inp)[0]);
    if (n === 0) return '0';
    if (n <= 2) return '1';
    let a = 0, b = 1, c = 1;
    for (let i = 3; i <= n; i++) { const d = ((a + b) % MOD_NUM + c) % MOD_NUM; a = b; b = c; c = d; }
    return String(c);
  },
  gen() { return ['0\n', '1\n', '2\n', '3\n', '10\n', '37\n', '100\n', '5000\n', '50000\n', '200000\n']; },
});

def({
  slug: 'counting-bits-array',
  title: 'Counting Set Bits 0..N',
  titleVi: 'Đếm số bit 1 cho mọi số từ 0 đến N',
  difficulty: 'Easy',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'bit-manipulation'],
  statementEn: 'Given integer n (0 <= n <= 10^5), output n + 1 integers where the i-th integer is the number of 1-bits in the binary representation of i.',
  statementVi: 'Cho số nguyên không âm n (0 <= n <= 10^5). In ra n + 1 số nguyên là số lượng bit 1 trong biểu diễn nhị phân của 0, 1, ..., n.',
  inputFormatEn: 'Single integer n.',
  inputFormatVi: 'Một số nguyên n.',
  outputFormatEn: 'n + 1 space-separated counts.',
  outputFormatVi: 'n + 1 số nguyên cách nhau bởi dấu cách.',
  constraints: '0 <= n <= 10^5',
  examples: [{ input: '2\n' }, { input: '5\n' }],
  hintsEn: ['Use bit DP recurrence `bits[i] = bits[i >> 1] + (i & 1)` in O(n) total time.', 'Or `bits[i] = bits[i & (i - 1)] + 1`.'],
  hintsVi: ['Dùng công thức QHĐ `bits[i] = bits[i >> 1] + (i & 1)` trong O(n).', 'Hoặc `bits[i] = bits[i & (i - 1)] + 1`.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const n = Number(tok(inp)[0]), b = new Int32Array(n + 1);
    for (let i = 1; i <= n; i++) b[i] = b[i >> 1] + (i & 1);
    return [...b].join(' ');
  },
  gen() { return ['0\n', '1\n', '7\n', '8\n', '15\n', '16\n', '31\n', '64\n', '127\n', '256\n']; },
});

def({
  slug: 'house-robber-circular',
  title: 'House Robber II (Circular Street)',
  titleVi: 'Kẻ trộm trên dãy phố vòng tròn',
  difficulty: 'Medium',
  topic: '1D Dynamic Programming',
  tags: ['dp'],
  statementEn: 'Houses 0..n-1 are arranged in a circle (house 0 and house n-1 are adjacent when n >= 2). Maximize total non-adjacent loot.',
  statementVi: 'n ngôi nhà 0..n-1 xếp thành vòng tròn (nhà 0 kề nhà n-1 khi n >= 2). Tìm tổng tài sản lớn nhất lấy được mà không chọn hai nhà kề nhau.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Maximum circular non-adjacent sum.',
  outputFormatVi: 'Tổng lớn nhất.',
  constraints: '1 <= n <= 2 * 10^5, 0 <= a[i] <= 10^9',
  examples: [{ input: '3\n2 3 2\n' }, { input: '4\n1 2 3 1\n' }],
  hintsEn: ['Handle n == 1 -> a[0] first!', 'Otherwise house 0 and n-1 cannot both be robbed: answer is max(robLinear(0..n-2), robLinear(1..n-1)).'],
  hintsVi: ['Xử lý riêng n == 1 trả về a[0]!', 'Khi n >= 2, tách thành 2 bài toán thẳng: max(rob(0..n-2), rob(1..n-1)).'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp), n = Number(t[0]), a = t.slice(1, 1 + n).map(BigInt);
    if (n === 1) return String(a[0]);
    const lin = (l, r) => { let p2 = 0n, p1 = 0n; for (let i = l; i <= r; i++) { const v = p2 + a[i]; const c = v > p1 ? v : p1; p2 = p1; p1 = c; } return p1; };
    const x = lin(0, n - 2), y = lin(1, n - 1);
    return String(x > y ? x : y);
  },
  gen(rng) { return ['1\n15\n', '2\n10 20\n', ...Array.from({ length: 8 }, () => { const n = rng.int(3, 60); return `${n}\n${rng.arr(n, 0, 300).join(' ')}\n`; })]; },
});

def({
  slug: 'coin-change-minimum-coins',
  title: 'Coin Change (Minimum Coins)',
  titleVi: 'Đổi tiền với số lượng đồng xu ít nhất',
  difficulty: 'Medium',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'knapsack'],
  statementEn: 'Given n coin denominations c[0..n-1] (infinite supply) and target amount S, find the fewest coins summing to S, or -1 if impossible.',
  statementVi: 'Cho n mệnh giá tiền nguyên dương c[0..n-1] (số lượng không giới hạn) và tổng tiền S. Tìm số đồng xu ít nhất để tạo thành S, hoặc -1 nếu không thể.',
  inputFormatEn: 'Line 1: n and S.\nLine 2: n positive integers.',
  inputFormatVi: 'Dòng 1: n và S.\nDòng 2: n mệnh giá nguyên dương.',
  outputFormatEn: 'Minimum coins, or -1.',
  outputFormatVi: 'Số đồng xu ít nhất, hoặc -1.',
  constraints: '1 <= n <= 100, 0 <= S <= 2 * 10^4, 1 <= c[i] <= 2 * 10^4',
  examples: [{ input: '3 11\n1 2 5\n' }, { input: '1 3\n2\n' }],
  hintsEn: ['Initialize `dp[0] = 0` and `dp[1..S] = INF`.', 'Transition: `dp[x] = min(dp[x], dp[x - coin] + 1)` for `x >= coin`.'],
  hintsVi: ['Khởi tạo `dp[0] = 0`, các ô khác bằng vô cùng.', 'Chuyển trạng thái: `dp[x] = min(dp[x], dp[x - coin] + 1)`.'],
  targetComplexity: { time: 'O(n * S)', space: 'O(S)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], S = t[1], c = t.slice(2, 2 + n);
    const dp = new Int32Array(S + 1).fill(1e9);
    dp[0] = 0;
    for (const v of c) for (let x = v; x <= S; x++) if (dp[x - v] + 1 < dp[x]) dp[x] = dp[x - v] + 1;
    return dp[S] >= 1e9 ? '-1' : String(dp[S]);
  },
  gen(rng) { return ['2 0\n3 5\n', ...Array.from({ length: 9 }, () => { const n = rng.int(1, 8), S = rng.int(1, 300); return `${n} ${S}\n${rng.distinctArr(n, 1, 50).join(' ')}\n`; })]; },
});

def({
  slug: 'coin-combinations-unordered-mod',
  title: 'Coin Combinations II (Unordered Ways Mod 10^9+7)',
  titleVi: 'Đếm cách đổi tiền không phân biệt thứ tự',
  difficulty: 'Medium',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'knapsack'],
  statementEn: 'Given n distinct positive coin denominations and target sum S, count the number of unordered multisets of coins summing to S modulo 1,000,000,007.',
  statementVi: 'Cho n mệnh giá nguyên dương phân biệt và tổng S. Đếm số tổ hợp đồng xu (không phân biệt thứ tự) có tổng bằng S theo modulo 1.000.000.007.',
  inputFormatEn: 'Line 1: n and S.\nLine 2: n distinct positive integers.',
  inputFormatVi: 'Dòng 1: n và S.\nDòng 2: n mệnh giá phân biệt.',
  outputFormatEn: 'Unordered combinations modulo 1,000,000,007.',
  outputFormatVi: 'Số cách theo modulo 1.000.000.007.',
  constraints: '1 <= n <= 100, 0 <= S <= 2 * 10^4',
  examples: [{ input: '3 5\n1 2 5\n' }, { input: '3 9\n2 3 5\n' }],
  hintsEn: ['Outer loop MUST iterate over COINS `c` and inner loop `x = c..S` so combinations are counted in canonical coin order!', 'Swapping the loops would count ordered permutations instead.'],
  hintsVi: ['Vòng ngoài BẮT BUỘC duyệt theo MỆNH GIÁ `c`, vòng trong duyệt tổng `x = c..S` để chỉ đếm tổ hợp không thứ tự!', 'Đảo hai vòng lặp sẽ đếm nhầm thành chỉnh hợp có thứ tự.'],
  targetComplexity: { time: 'O(n * S)', space: 'O(S)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], S = t[1], c = t.slice(2, 2 + n);
    const dp = new Int32Array(S + 1);
    dp[0] = 1;
    for (const v of c) for (let x = v; x <= S; x++) dp[x] = (dp[x] + dp[x - v]) % MOD_NUM;
    return String(dp[S]);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 8), S = rng.int(0, 400); return `${n} ${S}\n${rng.distinctArr(n, 1, 40).join(' ')}\n`; }); },
});

def({
  slug: 'longest-increasing-subsequence',
  title: 'Longest Strictly Increasing Subsequence (O(N log N))',
  titleVi: 'Dãy con tăng nghiêm ngặt dài nhất (LIS O(N log N))',
  difficulty: 'Medium',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'binary-search'],
  statementEn: 'Given n integers a[0..n-1], find the length of the longest strictly increasing subsequence.',
  statementVi: 'Cho mảng n số nguyên a[0..n-1]. Tìm độ dài dãy con tăng nghiêm ngặt dài nhất.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên.',
  outputFormatEn: 'LIS length.',
  outputFormatVi: 'Độ dài LIS.',
  constraints: '1 <= n <= 2 * 10^5, -10^9 <= a[i] <= 10^9',
  examples: [{ input: '8\n10 9 2 5 3 7 101 18\n' }, { input: '7\n7 7 7 7 7 7 7\n' }],
  hintsEn: ['Maintain sorted `tails` where `tails[k]` is the smallest ending element of an increasing subsequence of length k + 1.', 'Use strict `lower_bound(tails, x)` so equal values overwrite rather than extend!'],
  hintsVi: ['Duy trì mảng tăng `tails` lưu phần tử kết thúc nhỏ nhất của dãy tăng độ dài k + 1.', 'Dùng `lower_bound` để đảm bảo tăng NGHIÊM NGẶT (phần tử bằng nhau không làm dài thêm dãy)!'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], tails = [];
    for (let i = 0; i < n; i++) {
      const x = t[1 + i];
      let lo = 0, hi = tails.length;
      while (lo < hi) { const m = (lo + hi) >>> 1; if (tails[m] < x) lo = m + 1; else hi = m; }
      tails[lo] = x;
    }
    return String(tails.length);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 80); return `${n}\n${rng.arr(n, -50, 50).join(' ')}\n`; }); },
});

def({
  slug: 'decode-ways-digit-string-mod',
  title: 'Decode Ways (A=1..Z=26, Mod 10^9+7)',
  titleVi: 'Số cách giải mã chuỗi chữ số (Modulo 10^9+7)',
  difficulty: 'Medium',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'string'],
  statementEn: 'Letters A..Z map to "1".."26". Given a digit string s of length n, compute the number of valid decodings modulo 1,000,000,007 ("06" is invalid; "0" cannot stand alone).',
  statementVi: 'Các chữ cái A..Z mã hóa thành "1".."26". Cho xâu chữ số s, đếm số cách giải mã hợp lệ theo modulo 1.000.000.007 (mã có số 0 đứng đầu như "06" hoặc số "0" lẻ không hợp lệ).',
  inputFormatEn: 'Single digit string s.',
  inputFormatVi: 'Một dòng chứa xâu chữ số s.',
  outputFormatEn: 'Decodings modulo 1,000,000,007.',
  outputFormatVi: 'Số cách giải mã theo modulo 1.000.000.007.',
  constraints: '1 <= |s| <= 2 * 10^5',
  examples: [{ input: '226\n' }, { input: '06\n' }],
  hintsEn: ['Single-digit transition from i-1 requires `s[i-1] != "0"`.', 'Two-digit transition from i-2 requires `10 <= twoDigit <= 26`.'],
  hintsVi: ['Ghép 1 chữ số hợp lệ khi `s[i-1] != "0"`.', 'Ghép 2 chữ số hợp lệ khi giá trị nằm trong đoạn `10..26`.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const s = tok(inp)[0];
    if (s[0] === '0') return '0';
    let p2 = 1, p1 = 1;
    for (let i = 1; i < s.length; i++) {
      let cur = s[i] !== '0' ? p1 : 0;
      const two = (s.charCodeAt(i - 1) - 48) * 10 + (s.charCodeAt(i) - 48);
      if (two >= 10 && two <= 26) cur = (cur + p2) % MOD_NUM;
      p2 = p1; p1 = cur;
    }
    return String(p1);
  },
  gen(rng) { return ['0\n', '10\n', '2101\n', '100\n', ...Array.from({ length: 6 }, () => `${rng.str(1, '12') + rng.str(rng.int(5, 60), '12306')}\n`)]; },
});

def({
  slug: 'maximum-product-subarray',
  title: 'Maximum Product Subarray',
  titleVi: 'Đoạn con liên tiếp có tích lớn nhất',
  difficulty: 'Medium',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'array'],
  statementEn: 'Given n integers a[0..n-1] (|a[i]| <= 10, n <= 18 so exact product fits in signed 64-bit), find the largest product of any non-empty contiguous subarray.',
  statementVi: 'Cho mảng n số nguyên a[0..n-1] (|a[i]| <= 10, n <= 18 để tích nằm gọn trong số nguyên 64-bit). Tìm tích lớn nhất của một đoạn con liên tiếp khác rỗng.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers in [-10, 10].',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên thuộc [-10, 10].',
  outputFormatEn: 'Maximum 64-bit subarray product.',
  outputFormatVi: 'Tích đoạn con lớn nhất.',
  constraints: '1 <= n <= 18, -10 <= a[i] <= 10',
  examples: [{ input: '4\n2 3 -2 4\n' }, { input: '3\n-2 0 -1\n' }],
  hintsEn: ['A negative number flips min and max!', 'Track BOTH `curMax` and `curMin` ending at i: `nextMax = max(x, curMax*x, curMin*x)`.'],
  hintsVi: ['Nhân với số âm làm đảo chiều cực tiểu thành cực đại!', 'Theo dõi đồng thời cả `curMax` và `curMin` kết thúc tại vị trí i.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp), n = Number(t[0]);
    let mx = BigInt(t[1]), mn = mx, best = mx;
    for (let i = 1; i < n; i++) {
      const x = BigInt(t[1 + i]), c1 = mx * x, c2 = mn * x;
      mx = x; if (c1 > mx) mx = c1; if (c2 > mx) mx = c2;
      mn = x; if (c1 < mn) mn = c1; if (c2 < mn) mn = c2;
      if (mx > best) best = mx;
    }
    return String(best);
  },
  gen(rng) { return ['1\n-5\n', '3\n-2 3 -4\n', ...Array.from({ length: 8 }, () => { const n = rng.int(2, 16); return `${n}\n${rng.arr(n, -6, 6).join(' ')}\n`; })]; },
});

def({
  slug: 'partition-equal-subset-sum',
  title: 'Partition Equal Subset Sum',
  titleVi: 'Chia mảng thành hai tập con có tổng bằng nhau',
  difficulty: 'Medium',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'knapsack'],
  statementEn: 'Given n positive integers, output YES if the array can be partitioned into two subsets with equal sums, otherwise NO.',
  statementVi: 'Cho n số nguyên dương. In YES nếu có thể chia mảng thành hai tập con rời nhau có tổng bằng nhau, ngược lại in NO.',
  inputFormatEn: 'Line 1: n.\nLine 2: n positive integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên dương.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= n <= 200, 1 <= a[i] <= 100',
  examples: [{ input: '4\n1 5 11 5\n' }, { input: '4\n1 2 3 5\n' }],
  hintsEn: ['If total sum S is odd, return NO immediately.', 'Run 0/1 subset-sum DP backward `s = S/2 down to x` (or BigInt/bitset shift `bits |= bits << x`).'],
  hintsVi: ['Nếu tổng toàn mảng S lẻ, in ngay NO.', 'Chạy QHĐ cái túi 0/1 duyệt ngược từ `S/2` về `x` để kiểm tra đạt tổng `S/2`.'],
  targetComplexity: { time: 'O(n * sum)', space: 'O(sum)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], a = t.slice(1, 1 + n);
    const sum = a.reduce((x, y) => x + y, 0);
    if (sum % 2 !== 0) return 'NO';
    const half = sum >> 1, dp = new Uint8Array(half + 1);
    dp[0] = 1;
    for (const x of a) for (let s = half; s >= x; s--) if (dp[s - x]) dp[s] = 1;
    return dp[half] ? 'YES' : 'NO';
  },
  gen(rng) { return ['1\n2\n', ...Array.from({ length: 9 }, () => { const n = rng.int(2, 30); return `${n}\n${rng.arr(n, 1, 25).join(' ')}\n`; })]; },
});

def({
  slug: 'longest-valid-parentheses-substring',
  title: 'Longest Valid Parentheses Substring',
  titleVi: 'Đoạn ngoặc đúng liên tiếp dài nhất',
  difficulty: 'Hard',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'stack', 'string'],
  statementEn: 'Given a string s of "(" and ")", find the length of the longest contiguous well-formed parentheses substring (0 if s == "-" or none).',
  statementVi: 'Cho xâu s gồm các dấu "(" và ")". Tìm độ dài xâu con liên tiếp dài nhất là một dãy ngoặc đúng.',
  inputFormatEn: 'Single string s of "(" and ")".',
  inputFormatVi: 'Một dòng chứa xâu ngoặc đơn s.',
  outputFormatEn: 'Maximum valid substring length.',
  outputFormatVi: 'Độ dài đoạn ngoặc đúng dài nhất.',
  constraints: '1 <= |s| <= 2 * 10^5',
  examples: [{ input: '(()\n' }, { input: ')()())\n' }],
  hintsEn: ['Push sentinel index -1 onto a stack: push index on "("; pop on ")".', 'If stack becomes empty after popping, push current index as new base; else update `best = max(best, i - stack.top)`.'],
  hintsVi: ['Đẩy chỉ số nền -1 vào ngăn xếp: gặp "(" đẩy chỉ số i; gặp ")" lấy đỉnh ra.', 'Nếu ngăn xếp rỗng sau khi pop thì đẩy i làm mốc nền mới; ngược lại cập nhật `i - đỉnh_ngăn_xếp`.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const s = tok(inp)[0], st = [-1];
    let best = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') st.push(i);
      else { st.pop(); if (!st.length) st.push(i); else best = Math.max(best, i - st[st.length - 1]); }
    }
    return String(best);
  },
  gen(rng) { return ['(((\n', '()))((\n', ...Array.from({ length: 8 }, () => `${rng.str(rng.int(4, 80), '()')}\n`)]; },
});

def({
  slug: 'weighted-job-scheduling-dp',
  title: 'Weighted Interval Job Scheduling',
  titleVi: 'Lập lịch công việc có trọng số lợi nhuận lớn nhất',
  difficulty: 'Hard',
  topic: '1D Dynamic Programming',
  tags: ['dp', 'binary-search', 'sorting'],
  statementEn: 'Given n jobs (start_i, end_i, profit_i), jobs sharing a boundary `end_a == start_b` DO NOT overlap. Maximize total profit of non-overlapping jobs.',
  statementVi: 'Cho n công việc (start_i, end_i, profit_i); hai việc chạm đầu mút `end_a == start_b` KHÔNG coi là chồng lấn. Tìm tổng lợi nhuận lớn nhất của một tập công việc không giao nhau.',
  inputFormatEn: 'Line 1: n.\nNext n lines: start_i end_i profit_i.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: start_i end_i profit_i.',
  outputFormatEn: 'Maximum 64-bit total profit.',
  outputFormatVi: 'Lợi nhuận lớn nhất.',
  constraints: '1 <= n <= 10^5, 1 <= start_i < end_i <= 10^9, 1 <= profit_i <= 10^9',
  examples: [{ input: '4\n1 2 50\n3 5 20\n6 19 100\n2 100 200\n' }, { input: '5\n1 2 20\n2 5 20\n3 10 100\n4 6 70\n6 9 60\n' }],
  hintsEn: ['Sort jobs by `end_i` ascending.', 'For job i, binary search the last job j with `end_j <= start_i`, then `dp[i] = max(dp[i-1], dp[j] + profit_i)`.'],
  hintsVi: ['Sắp xếp công việc tăng dần theo thời điểm kết thúc `end_i`.', 'Chặt nhị phân tìm công việc cuối cùng `end_j <= start_i` rồi cập nhật `dp[i] = max(dp[i-1], dp[j] + profit_i)`.'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], jobs = [];
    for (let i = 0; i < n; i++) jobs.push([t[1 + 3 * i], t[2 + 3 * i], BigInt(t[3 + 3 * i])]);
    jobs.sort((a, b) => a[1] - b[1]);
    const dp = new Array(n + 1).fill(0n);
    for (let i = 0; i < n; i++) {
      let lo = 0, hi = i;
      while (lo < hi) { const m = (lo + hi) >>> 1; if (jobs[m][1] <= jobs[i][0]) lo = m + 1; else hi = m; }
      const take = dp[lo] + jobs[i][2];
      dp[i + 1] = take > dp[i] ? take : dp[i];
    }
    return String(dp[n]);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 35);
      const rows = Array.from({ length: n }, () => { const s = rng.int(1, 50); return `${s} ${s + rng.int(1, 20)} ${rng.int(10, 500)}`; });
      return `${n}\n${rows.join('\n')}\n`;
    });
  },
});

// ============================================================================
// TOPIC 15: 2D / Interval / Tree DP (15 problems: 171..185 — 3E, 8M, 4H)
// ============================================================================

def({
  slug: 'unique-paths-with-obstacles-mod',
  title: 'Unique Grid Paths With Obstacles (Mod 10^9+7)',
  titleVi: 'Đếm đường đi trên lưới có chướng ngại vật',
  difficulty: 'Easy',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'matrix'],
  statementEn: 'Moving only right or down in an r x c grid (0 = free, 1 = obstacle), count paths from (0, 0) to (r-1, c-1) modulo 1,000,000,007.',
  statementVi: 'Chỉ đi sang phải hoặc xuống dưới trên lưới r x c (0: đi được, 1: vật cản), đếm số đường đi từ (0, 0) tới (r-1, c-1) theo modulo 1.000.000.007.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c integers in {0, 1}.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: c số thuộc {0, 1}.',
  outputFormatEn: 'Paths modulo 1,000,000,007.',
  outputFormatVi: 'Số đường đi theo modulo 1.000.000.007.',
  constraints: '1 <= r, c <= 500',
  examples: [{ input: '3 3\n0 0 0\n0 1 0\n0 0 0\n' }, { input: '2 2\n1 0\n0 0\n' }],
  hintsEn: ['1D rolling row `dp[j]`: if obstacle `dp[j] = 0`, else `dp[j] = (dp[j] + dp[j-1]) % MOD`.', 'Check obstacle at (0, 0) too!'],
  hintsVi: ['Dùng mảng 1 chiều cuốn chiếu: gặp vật cản gán `dp[j] = 0`, ngược lại cộng `dp[j - 1]`.', 'Kiểm tra cả trường hợp ô xuất phát (0, 0) bị chặn!'],
  targetComplexity: { time: 'O(r * c)', space: 'O(c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1], dp = new Int32Array(c);
    dp[0] = t[2] === 0 ? 1 : 0;
    let p = 2;
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) {
      if (t[p++] === 1) dp[j] = 0;
      else if (j > 0) dp[j] = (dp[j] + dp[j - 1]) % MOD_NUM;
    }
    return String(dp[c - 1]);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const r = rng.int(2, 14), c = rng.int(2, 14); return `${r} ${c}\n${Array.from({ length: r }, () => Array.from({ length: c }, () => (rng.next() < 0.2 ? 1 : 0)).join(' ')).join('\n')}\n`; }); },
});

def({
  slug: 'minimum-path-sum-grid',
  title: 'Minimum Path Sum in Grid',
  titleVi: 'Đường đi sang phải/xuống dưới có tổng nhỏ nhất',
  difficulty: 'Easy',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'matrix'],
  statementEn: 'Given an r x c non-negative integer grid, move only right or down from (0, 0) to (r-1, c-1) to minimize the sum of visited cells.',
  statementVi: 'Cho lưới số không âm r x c. Chỉ đi sang phải hoặc xuống dưới từ (0, 0) đến (r-1, c-1), tìm tổng chi phí nhỏ nhất.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c non-negative integers.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: c số nguyên không âm.',
  outputFormatEn: 'Minimum path sum.',
  outputFormatVi: 'Tổng đường đi nhỏ nhất.',
  constraints: '1 <= r, c <= 500, 0 <= g[i][j] <= 10^5',
  examples: [{ input: '3 3\n1 3 1\n1 5 1\n4 2 1\n' }],
  hintsEn: ['`dp[i][j] = g[i][j] + min(dp[i-1][j], dp[i][j-1])`.', 'Compress to a 1D row of length c.'],
  hintsVi: ['`dp[i][j] = g[i][j] + min(dp[i-1][j], dp[i][j-1])`.', 'Nén xuống 1 mảng hàng kích thước c.'],
  targetComplexity: { time: 'O(r * c)', space: 'O(c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1], dp = new Float64Array(c).fill(Infinity);
    dp[0] = 0;
    let p = 2;
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) {
      const v = t[p++];
      dp[j] = (j > 0 ? Math.min(dp[j], dp[j - 1]) : dp[j]) + v;
    }
    return String(dp[c - 1]);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const r = rng.int(1, 14), c = rng.int(1, 14); return `${r} ${c}\n${Array.from({ length: r }, () => rng.arr(c, 0, 100).join(' ')).join('\n')}\n`; }); },
});

def({
  slug: 'pascal-triangle-row-mod',
  title: 'Pascal Triangle K-th Row (Mod 10^9+7)',
  titleVi: 'Dòng thứ K của tam giác Pascal (Modulo 10^9+7)',
  difficulty: 'Easy',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'combinatorics'],
  statementEn: 'Given 0-based row index k (0 <= k <= 2000), output all k + 1 binomial coefficients C(k, 0)..C(k, k) modulo 1,000,000,007.',
  statementVi: 'Cho chỉ số dòng k (0-based, 0 <= k <= 2000). In ra k + 1 hệ số nhị thức C(k, 0)..C(k, k) theo modulo 1.000.000.007.',
  inputFormatEn: 'Single integer k.',
  inputFormatVi: 'Một số nguyên k.',
  outputFormatEn: 'k + 1 space-separated integers.',
  outputFormatVi: 'k + 1 hệ số cách nhau bởi dấu cách.',
  constraints: '0 <= k <= 2000',
  examples: [{ input: '3\n' }, { input: '0\n' }],
  hintsEn: ['Update a 1D array in-place right-to-left: `row[j] = (row[j] + row[j-1]) % MOD`.', 'Requires O(k^2) time and O(k) memory without modular inverses.'],
  hintsVi: ['Cập nhật tại chỗ từ phải sang trái: `row[j] = (row[j] + row[j-1]) % MOD`.', 'Chạy trong O(k^2) thời gian và O(k) bộ nhớ.'],
  targetComplexity: { time: 'O(k^2)', space: 'O(k)' },
  solve(inp) {
    const k = Number(tok(inp)[0]), row = new Int32Array(k + 1);
    row[0] = 1;
    for (let i = 1; i <= k; i++) for (let j = i; j >= 1; j--) row[j] = (row[j] + row[j - 1]) % MOD_NUM;
    return [...row].join(' ');
  },
  gen() { return ['0\n', '1\n', '2\n', '4\n', '5\n', '10\n', '20\n', '35\n', '50\n', '100\n']; },
});

def({
  slug: 'longest-common-subsequence',
  title: 'Longest Common Subsequence (LCS)',
  titleVi: 'Độ dài xâu con chung dài nhất (LCS)',
  difficulty: 'Medium',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'string'],
  statementEn: 'Given two lowercase strings s and t, compute the length of their Longest Common Subsequence.',
  statementVi: 'Cho hai xâu chữ thường s và t. Tìm độ dài xâu con chung dài nhất (không nhất thiết liên tiếp) của s và t.',
  inputFormatEn: 'Line 1: s.\nLine 2: t.',
  inputFormatVi: 'Dòng 1: s.\nDòng 2: t.',
  outputFormatEn: 'LCS length.',
  outputFormatVi: 'Độ dài LCS.',
  constraints: '1 <= |s|, |t| <= 2000',
  examples: [{ input: 'abcde\nace\n' }, { input: 'abc\ndef\n' }],
  hintsEn: ['If s[i] == t[j], dp[i+1][j+1] = 1 + dp[i][j]; else max(dp[i][j+1], dp[i+1][j]).', 'Use two 1D rows for O(min(|s|, |t|)) memory.'],
  hintsVi: ['Nếu s[i] == t[j] thì cộng 1 từ đường chéo; ngược lại lấy max của ô trên và ô trái.', 'Dùng 2 hàng 1 chiều để tối ưu bộ nhớ.'],
  targetComplexity: { time: 'O(|s| * |t|)', space: 'O(min(|s|, |t|))' },
  solve(inp) {
    const [s, t] = tok(inp), m = t.length;
    let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
    for (let i = 0; i < s.length; i++) {
      cur.fill(0);
      for (let j = 0; j < m; j++) cur[j + 1] = s[i] === t[j] ? prev[j] + 1 : Math.max(prev[j + 1], cur[j]);
      [prev, cur] = [cur, prev];
    }
    return String(prev[m]);
  },
  gen(rng) { return Array.from({ length: 10 }, () => `${rng.str(rng.int(3, 45), 'abcdef')}\n${rng.str(rng.int(3, 45), 'abcdef')}\n`); },
});

def({
  slug: 'edit-distance-levenshtein',
  title: 'Edit Distance (Levenshtein)',
  titleVi: 'Khoảng cách chỉnh sửa Levenshtein',
  difficulty: 'Medium',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'string'],
  statementEn: 'Given two lowercase strings s and t, compute the minimum number of single-character insertions, deletions, or replacements to convert s into t.',
  statementVi: 'Cho hai xâu s và t. Tìm số phép chèn, xóa hoặc thay thế một ký tự ít nhất để biến đổi s thành t.',
  inputFormatEn: 'Line 1: s.\nLine 2: t.',
  inputFormatVi: 'Dòng 1: s.\nDòng 2: t.',
  outputFormatEn: 'Minimum edit distance.',
  outputFormatVi: 'Khoảng cách chỉnh sửa nhỏ nhất.',
  constraints: '1 <= |s|, |t| <= 2000',
  examples: [{ input: 'horse\nros\n' }, { input: 'intention\nexecution\n' }],
  hintsEn: ['Base cases: `dp[i][0] = i` and `dp[0][j] = j`.', 'If `s[i-1] == t[j-1]` copy `dp[i-1][j-1]`; else `1 + min(insert, delete, replace)`.'],
  hintsVi: ['Cơ sở: `dp[i][0] = i` và `dp[0][j] = j`.', 'Nếu ký tự bằng nhau lấy đường chéo; ngược lại `1 + min(chèn, xóa, thay)`.'],
  targetComplexity: { time: 'O(|s| * |t|)', space: 'O(|t|)' },
  solve(inp) {
    const [s, t] = tok(inp), m = t.length;
    let prev = Int32Array.from({ length: m + 1 }, (_, j) => j), cur = new Int32Array(m + 1);
    for (let i = 1; i <= s.length; i++) {
      cur[0] = i;
      for (let j = 1; j <= m; j++) cur[j] = s[i - 1] === t[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j - 1], prev[j], cur[j - 1]);
      [prev, cur] = [cur, prev];
    }
    return String(prev[m]);
  },
  gen(rng) { return Array.from({ length: 10 }, () => `${rng.str(rng.int(2, 40), 'abcdef')}\n${rng.str(rng.int(2, 40), 'abcdef')}\n`); },
});

def({
  slug: 'zero-one-knapsack-max-value',
  title: '0/1 Knapsack Maximum Value',
  titleVi: 'Bài toán Cái túi 0/1 cổ điển',
  difficulty: 'Medium',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'knapsack'],
  statementEn: 'Given n items with weight w_i and value v_i (each usable at most once) and bag capacity W, maximize total value within weight W.',
  statementVi: 'Cho n đồ vật có khối lượng w_i và giá trị v_i (mỗi vật chọn tối đa 1 lần) cùng sức chứa túi W. Tìm tổng giá trị lớn nhất không vượt quá khối lượng W.',
  inputFormatEn: 'Line 1: n and W.\nNext n lines: w_i v_i.',
  inputFormatVi: 'Dòng 1: n và W.\nn dòng tiếp: w_i v_i.',
  outputFormatEn: 'Maximum 64-bit value.',
  outputFormatVi: 'Tổng giá trị lớn nhất.',
  constraints: '1 <= n <= 200, 1 <= W <= 2 * 10^4, 1 <= w_i <= W, 1 <= v_i <= 10^9',
  examples: [{ input: '3 8\n3 30\n4 50\n5 60\n' }],
  hintsEn: ['Iterate capacity `c` BACKWARD from `W` down to `w_i`: `dp[c] = max(dp[c], dp[c - w_i] + v_i)`.', 'Backward loop guarantees each item is picked at most once!'],
  hintsVi: ['Duyệt khối lượng `c` LÙI từ `W` về `w_i`: `dp[c] = max(dp[c], dp[c - w_i] + v_i)`.', 'Duyệt lùi đảm bảo mỗi đồ vật không bị chọn lặp!'],
  targetComplexity: { time: 'O(n * W)', space: 'O(W)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], W = t[1];
    const dp = new Array(W + 1).fill(0n);
    for (let i = 0; i < n; i++) {
      const w = t[2 + 2 * i], v = BigInt(t[3 + 2 * i]);
      for (let c = W; c >= w; c--) if (dp[c - w] + v > dp[c]) dp[c] = dp[c - w] + v;
    }
    return String(dp[W]);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(2, 25), W = rng.int(10, 200); return `${n} ${W}\n${Array.from({ length: n }, () => `${rng.int(1, W)} ${rng.int(1, 1000)}`).join('\n')}\n`; }); },
});

def({
  slug: 'longest-palindromic-subsequence',
  title: 'Longest Palindromic Subsequence',
  titleVi: 'Dãy con đối xứng dài nhất',
  difficulty: 'Medium',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'interval-dp', 'string'],
  statementEn: 'Given lowercase string s, find the length of its longest palindromic subsequence (not necessarily contiguous).',
  statementVi: 'Cho xâu chữ thường s. Tìm độ dài dãy con đối xứng dài nhất (không bắt buộc liên tiếp).',
  inputFormatEn: 'Single lowercase string s.',
  inputFormatVi: 'Một dòng chứa xâu s.',
  outputFormatEn: 'Longest palindromic subsequence length.',
  outputFormatVi: 'Độ dài dãy con đối xứng dài nhất.',
  constraints: '1 <= |s| <= 2000',
  examples: [{ input: 'bbbab\n' }, { input: 'cbbd\n' }],
  hintsEn: ['Equivalent to `LCS(s, reverse(s))`, or interval DP `dp[l][r]` with `l` decreasing.', 'Runs in O(n^2) time and O(n) space.'],
  hintsVi: ['Tương đương `LCS(s, đảo_ngược(s))`, hoặc QHĐ trên đoạn `dp[l][r]`.', 'Tốn O(n^2) thời gian và O(n) bộ nhớ.'],
  targetComplexity: { time: 'O(n^2)', space: 'O(n)' },
  solve(inp) {
    const s = tok(inp)[0], t = [...s].reverse().join(''), n = s.length;
    let prev = new Int32Array(n + 1), cur = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) {
      cur.fill(0);
      for (let j = 0; j < n; j++) cur[j + 1] = s[i] === t[j] ? prev[j] + 1 : Math.max(prev[j + 1], cur[j]);
      [prev, cur] = [cur, prev];
    }
    return String(prev[n]);
  },
  gen(rng) { return ['a\n', ...Array.from({ length: 9 }, () => `${rng.str(rng.int(3, 50), 'abcdef')}\n`)]; },
});

def({
  slug: 'maximal-square-binary-matrix',
  title: 'Maximal Square of 1s Area',
  titleVi: 'Hình vuông toàn số 1 có diện tích lớn nhất',
  difficulty: 'Medium',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'matrix'],
  statementEn: 'Given an r x c binary matrix of 0s and 1s, return the AREA (side^2) of the largest square containing only 1s.',
  statementVi: 'Cho ma trận nhị phân r x c. Tìm DIỆN TÍCH (cạnh^2) của hình vuông lớn nhất chỉ gồm toàn số 1.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c integers in {0, 1}.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: c số thuộc {0, 1}.',
  outputFormatEn: 'Maximum square area.',
  outputFormatVi: 'Diện tích hình vuông lớn nhất.',
  constraints: '1 <= r, c <= 500',
  examples: [{ input: '4 5\n1 0 1 0 0\n1 0 1 1 1\n1 1 1 1 1\n1 0 0 1 0\n' }],
  hintsEn: ['If cell (i, j) == 1, `side[i][j] = 1 + min(side[i-1][j], side[i][j-1], side[i-1][j-1])`.', 'Remember to square `maxSide * maxSide` at the end!'],
  hintsVi: ['Nếu ô (i, j) == 1, `side[i][j] = 1 + min(trên, trái, chéo_trên_trái)`.', 'Nhớ bình phương cạnh lớn nhất `maxSide * maxSide` khi in kết quả!'],
  targetComplexity: { time: 'O(r * c)', space: 'O(c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1];
    let prev = new Int32Array(c + 1), cur = new Int32Array(c + 1), best = 0, p = 2;
    for (let i = 1; i <= r; i++) {
      cur.fill(0);
      for (let j = 1; j <= c; j++) if (t[p++] === 1) { cur[j] = 1 + Math.min(prev[j], cur[j - 1], prev[j - 1]); best = Math.max(best, cur[j]); }
      [prev, cur] = [cur, prev];
    }
    return String(best * best);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const r = rng.int(2, 16), c = rng.int(2, 16); return `${r} ${c}\n${Array.from({ length: r }, () => Array.from({ length: c }, () => (rng.next() < 0.7 ? 1 : 0)).join(' ')).join('\n')}\n`; }); },
});

def({
  slug: 'target-sum-sign-assignments',
  title: 'Target Sum (+ / - Sign Assignments)',
  titleVi: 'Đếm cách đặt dấu cộng trừ đạt tổng Target',
  difficulty: 'Medium',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'knapsack'],
  statementEn: 'Place "+" or "-" before each of n non-negative integers a[0..n-1] (sum(a) <= 2000). Count ways to evaluate to `target` (modulo 1,000,000,007).',
  statementVi: 'Đặt dấu "+" hoặc "-" trước mỗi phần tử trong n số nguyên không âm a[0..n-1] (tổng <= 2000). Đếm số cách để biểu thức bằng `target` (modulo 1.000.000.007).',
  inputFormatEn: 'Line 1: n and target.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n và target.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Number of sign assignments modulo 1,000,000,007.',
  outputFormatVi: 'Số cách đặt dấu theo modulo 1.000.000.007.',
  constraints: '1 <= n <= 200, sum(a) <= 2000, -2000 <= target <= 2000',
  examples: [{ input: '5 3\n1 1 1 1 1\n' }, { input: '1 1\n1\n' }],
  hintsEn: ['Let P be sum of "+" elements: `P - (S - P) = target => P = (S + target) / 2`.', 'If `|target| > S` or `(S + target)` is odd return 0; else run 0/1 subset-sum count for P (note a[i] == 0 doubles ways!).'],
  hintsVi: ['Gọi P là tổng nhóm mang dấu "+": `2P = S + target`.', 'Nếu `|target| > S` hoặc `S + target` lẻ thì in 0; ngược lại đếm tập con có tổng P (lưu ý a[i] == 0 nhân đôi số cách!).'],
  targetComplexity: { time: 'O(n * S)', space: 'O(S)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], target = t[1], a = t.slice(2, 2 + n);
    const S = a.reduce((x, y) => x + y, 0);
    if (Math.abs(target) > S || (S + target) % 2 !== 0) return '0';
    const P = (S + target) >> 1, dp = new Int32Array(P + 1);
    dp[0] = 1;
    for (const x of a) for (let s = P; s >= x; s--) dp[s] = (dp[s] + dp[s - x]) % MOD_NUM;
    return String(dp[P]);
  },
  gen(rng) { return ['3 0\n0 0 0\n', ...Array.from({ length: 9 }, () => { const n = rng.int(2, 20), a = rng.arr(n, 0, 10); return `${n} ${rng.int(-30, 30)}\n${a.join(' ')}\n`; })]; },
});

def({
  slug: 'stock-trading-with-cooldown',
  title: 'Best Time to Buy & Sell Stock With 1-Day Cooldown',
  titleVi: 'Mua bán cổ phiếu nhiều lần có ngày nghỉ Cooldown',
  difficulty: 'Medium',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'state-machine'],
  statementEn: 'Given daily prices p[0..n-1], perform unlimited buy/sell transactions (holding at most 1 share), where selling on day i forbids buying on day i + 1. Maximize total profit.',
  statementVi: 'Cho giá cổ phiếu p[0..n-1]. Được mua bán không giới hạn số lần (giữ tối đa 1 cổ phiếu), nhưng sau khi bán ở ngày i bắt buộc nghỉ không được mua ở ngày i + 1. Tìm lợi nhuận lớn nhất.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n giá cổ phiếu.',
  outputFormatEn: 'Maximum profit.',
  outputFormatVi: 'Lợi nhuận lớn nhất.',
  constraints: '1 <= n <= 2 * 10^5, 0 <= p[i] <= 10^6',
  examples: [{ input: '5\n1 2 3 0 2\n' }, { input: '1\n1\n' }],
  hintsEn: ['Track 3 states: `hold` (owning stock), `sold` (just sold today), `rest` (cooldown/ready).', '`nextHold = max(hold, rest - p); nextSold = hold + p; nextRest = max(rest, sold)`.'],
  hintsVi: ['Duy trì máy 3 trạng thái: `hold` (đang giữ), `sold` (vừa bán hôm nay), `rest` (đang nghỉ/sẵn sàng mua).', 'Chuyển trạng thái tuyến tính trong O(1) bộ nhớ.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    let hold = -Infinity, sold = 0, rest = 0;
    for (let i = 0; i < n; i++) {
      const p = t[1 + i], nh = Math.max(hold, rest - p), ns = hold + p, nr = Math.max(rest, sold);
      hold = nh; sold = ns; rest = nr;
    }
    return String(Math.max(sold, rest));
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 60); return `${n}\n${rng.arr(n, 0, 200).join(' ')}\n`; }); },
});

def({
  slug: 'tree-max-weight-independent-set',
  title: 'Maximum Weight Independent Set on Tree (House Robber III)',
  titleVi: 'Tập độc lập có tổng trọng số lớn nhất trên cây',
  difficulty: 'Medium',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'tree-dp', 'dfs'],
  statementEn: 'Given a tree of n vertices (1..n) with non-negative vertex weights w[1..n], choose a subset of vertices with NO two directly connected by an edge to maximize total weight.',
  statementVi: 'Cho cây n đỉnh (1..n) với trọng số không âm w[1..n]. Chọn tập đỉnh sao cho không có hai đỉnh nào kề nhau trực tiếp để tổng trọng số lớn nhất.',
  inputFormatEn: 'Line 1: n.\nLine 2: n weights w[1..n].\nNext n - 1 lines: u v.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n trọng số w[1..n].\nn - 1 dòng tiếp: cạnh u v.',
  outputFormatEn: 'Maximum independent set weight (64-bit integer).',
  outputFormatVi: 'Tổng trọng số tập độc lập lớn nhất.',
  constraints: '1 <= n <= 10^5, 0 <= w[i] <= 10^9',
  examples: [{ input: '4\n3 2 3 3\n1 2\n1 3\n2 4\n' }],
  hintsEn: ['Root at 1 and compute postorder `dp0[u]` (exclude u) and `dp1[u]` (include u).', '`dp1[u] = w[u] + sum(dp0[v])`, `dp0[u] = sum(max(dp0[v], dp1[v]))`.'],
  hintsVi: ['Chọn đỉnh 1 làm gốc và tính từ dưới lên `dp0[u]` (không chọn u) và `dp1[u]` (chọn u).', '`dp1[u] = w[u] + sum(dp0[v])`, `dp0[u] = sum(max(dp0[v], dp1[v]))`.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], w = [0n, ...t.slice(1, 1 + n).map(BigInt)];
    const adj = Array.from({ length: n + 1 }, () => []);
    for (let i = 0; i < n - 1; i++) { const u = t[1 + n + 2 * i], v = t[2 + n + 2 * i]; adj[u].push(v); adj[v].push(u); }
    const par = new Int32Array(n + 1), ord = [1];
    for (let h = 0; h < ord.length; h++) { const u = ord[h]; for (const v of adj[u]) if (v !== par[u]) { par[v] = u; ord.push(v); } }
    const d0 = new Array(n + 1).fill(0n), d1 = [...w];
    for (let i = ord.length - 1; i >= 0; i--) {
      const u = ord[i];
      for (const v of adj[u]) if (v !== par[u]) { d1[u] += d0[v]; d0[u] += d0[v] > d1[v] ? d0[v] : d1[v]; }
    }
    return String(d0[1] > d1[1] ? d0[1] : d1[1]);
  },
  gen(rng) {
    return ['1\n42\n', ...Array.from({ length: 9 }, () => {
      const n = rng.int(2, 35), es = [];
      for (let v = 2; v <= n; v++) es.push(`${rng.int(1, v - 1)} ${v}`);
      return `${n}\n${rng.arr(n, 0, 500).join(' ')}\n${es.join('\n')}\n`;
    })];
  },
});

def({
  slug: 'burst-balloons-interval-dp',
  title: 'Burst Balloons (Interval DP)',
  titleVi: 'Bắn bóng bay tối đa hóa điểm (QHĐ trên đoạn)',
  difficulty: 'Hard',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'interval-dp'],
  statementEn: 'Given n balloons a[0..n-1] (padded with virtual 1s at both ends), bursting balloon k earns `leftNeighbor * a[k] * rightNeighbor` coins (among remaining unburst balloons). Maximize total coins.',
  statementVi: 'Cho n quả bóng a[0..n-1] (hai biên ngoài coi như mang giá trị 1). Bắn quả bóng k nhận được `bên_trái * a[k] * bên_phải` xu (tính trên các quả chưa nổ). Tìm tổng xu lớn nhất.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Maximum coins.',
  outputFormatVi: 'Tổng xu lớn nhất.',
  constraints: '1 <= n <= 200, 0 <= a[i] <= 100',
  examples: [{ input: '4\n3 1 5 8\n' }, { input: '2\n1 5\n' }],
  hintsEn: ['Think in reverse: choose which balloon `k` in open interval `(l, r)` is burst LAST!', 'Then neighbors of `k` at that final moment are fixed as `b[l]` and `b[r]`: `dp[l][r] = max_k(dp[l][k] + dp[k][r] + b[l]*b[k]*b[r])`.'],
  hintsVi: ['Tư duy ngược: xét quả bóng `k` trong khoảng mở `(l, r)` được bắn CUỐI CÙNG!', 'Khi đó hai láng giềng của `k` cố định là `b[l]` và `b[r]`, tách hoàn toàn hai bài toán con `(l, k)` và `(k, r)`.'],
  targetComplexity: { time: 'O(n^3)', space: 'O(n^2)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], b = [1, ...t.slice(1, 1 + n), 1], m = n + 2;
    const dp = Array.from({ length: m }, () => new Int32Array(m));
    for (let len = 2; len < m; len++) for (let l = 0; l + len < m; l++) {
      const r = l + len;
      let best = 0;
      for (let k = l + 1; k < r; k++) best = Math.max(best, dp[l][k] + dp[k][r] + b[l] * b[k] * b[r]);
      dp[l][r] = best;
    }
    return String(dp[0][m - 1]);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 20); return `${n}\n${rng.arr(n, 0, 50).join(' ')}\n`; }); },
});

def({
  slug: 'distinct-subsequences-count-mod',
  title: 'Distinct Subsequences Count (Mod 10^9+7)',
  titleVi: 'Đếm số lần xuất hiện xâu con phân biệt',
  difficulty: 'Hard',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'string'],
  statementEn: 'Given strings s and t, count distinct index sequences in s that spell out t, modulo 1,000,000,007.',
  statementVi: 'Cho hai xâu s và t. Đếm số dãy chỉ số tăng khác nhau trong s ghép thành đúng xâu t theo modulo 1.000.000.007.',
  inputFormatEn: 'Line 1: s.\nLine 2: t.',
  inputFormatVi: 'Dòng 1: s.\nDòng 2: t.',
  outputFormatEn: 'Count modulo 1,000,000,007.',
  outputFormatVi: 'Số lượng theo modulo 1.000.000.007.',
  constraints: '1 <= |s|, |t| <= 2000',
  examples: [{ input: 'rabbbit\nrabbit\n' }, { input: 'babgbag\nbag\n' }],
  hintsEn: ['Maintain 1D `dp[0..|t|]` with `dp[0] = 1`.', 'Scan `j` backward `|t|..1`: whenever `s[i] == t[j-1]`, `dp[j] = (dp[j] + dp[j-1]) % MOD`.'],
  hintsVi: ['Duy trì mảng 1 chiều `dp[0..|t|]` với `dp[0] = 1`.', 'Với mỗi ký tự `s[i]`, duyệt `j` lùi từ `|t|` về 1 để cộng `dp[j - 1]` khi `s[i] == t[j - 1]`.'],
  targetComplexity: { time: 'O(|s| * |t|)', space: 'O(|t|)' },
  solve(inp) {
    const [s, t] = tok(inp), m = t.length, dp = new Int32Array(m + 1);
    dp[0] = 1;
    for (let i = 0; i < s.length; i++) for (let j = m; j >= 1; j--) if (s[i] === t[j - 1]) dp[j] = (dp[j] + dp[j - 1]) % MOD_NUM;
    return String(dp[m]);
  },
  gen(rng) { return Array.from({ length: 10 }, () => `${rng.str(rng.int(6, 50), 'abcde')}\n${rng.str(rng.int(2, 10), 'abcde')}\n`); },
});

def({
  slug: 'longest-increasing-path-matrix',
  title: 'Longest Strictly Increasing Path in a Matrix',
  titleVi: 'Đường đi tăng nghiêm ngặt dài nhất trên ma trận',
  difficulty: 'Hard',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'dfs', 'dag', 'matrix'],
  statementEn: 'Given an r x c integer matrix, find the length (number of cells) of the longest 4-directionally connected strictly increasing path.',
  statementVi: 'Cho ma trận nguyên r x c. Tìm số ô lớn nhất trên một đường đi 4 hướng có giá trị tăng nghiêm ngặt.',
  inputFormatEn: 'Line 1: r and c.\nNext r lines: c integers.',
  inputFormatVi: 'Dòng 1: r và c.\nr dòng tiếp: c số nguyên.',
  outputFormatEn: 'Maximum strictly increasing path length.',
  outputFormatVi: 'Độ dài đường đi tăng lớn nhất.',
  constraints: '1 <= r, c <= 250',
  examples: [{ input: '3 3\n9 9 4\n6 6 8\n2 1 1\n' }, { input: '1 1\n1\n' }],
  hintsEn: ['Strict inequality `g[nx][ny] > g[x][y]` guarantees the implicit graph is a DAG (zero cycles)!', 'Memoize `dp[x][y]` (or sort all r*c cells by value ascending and relax neighbors).'],
  hintsVi: ['Điều kiện tăng nghiêm ngặt tạo thành một DAG không chu trình!', 'Dùng DFS có nhớ `memo[x][y]` hoặc sắp xếp các ô theo giá trị tăng dần để QHĐ.'],
  targetComplexity: { time: 'O(r * c)', space: 'O(r * c)' },
  solve(inp) {
    const t = tok(inp).map(Number), r = t[0], c = t[1];
    const g = Array.from({ length: r }, (_, i) => t.slice(2 + i * c, 2 + (i + 1) * c));
    const cells = [];
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) cells.push([g[i][j], i, j]);
    cells.sort((a, b) => a[0] - b[0]);
    const dp = Array.from({ length: r }, () => new Int32Array(c).fill(1));
    let best = 1;
    for (const [v, x, y] of cells) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < r && ny >= 0 && ny < c && g[nx][ny] > v) {
          dp[nx][ny] = Math.max(dp[nx][ny], dp[x][y] + 1);
          best = Math.max(best, dp[nx][ny]);
        }
      }
    }
    return String(best);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const r = rng.int(2, 14), c = rng.int(2, 14); return `${r} ${c}\n${Array.from({ length: r }, () => rng.arr(c, -20, 40).join(' ')).join('\n')}\n`; }); },
});

def({
  slug: 'sum-of-distances-in-tree-rerooting',
  title: 'Sum of Distances in Tree (Rerooting DP)',
  titleVi: 'Tổng khoảng cách từ mỗi đỉnh tới mọi đỉnh (QHĐ đổi gốc)',
  difficulty: 'Hard',
  topic: '2D / Interval / Tree DP',
  tags: ['dp', 'tree-dp', 'rerooting'],
  statementEn: 'Given a tree on n vertices (1..n), compute for EVERY vertex u = 1..n the sum of shortest-path edge distances from u to all other vertices.',
  statementVi: 'Cho cây vô hướng gồm n đỉnh (1..n). Với MỖI đỉnh u = 1..n, tính tổng khoảng cách theo số cạnh từ u tới tất cả các đỉnh trong cây.',
  inputFormatEn: 'Line 1: n.\nNext n - 1 lines: u v.',
  inputFormatVi: 'Dòng 1: n.\nn - 1 dòng tiếp: cạnh u v.',
  outputFormatEn: 'n space-separated 64-bit distance sums.',
  outputFormatVi: 'n tổng khoảng cách 64-bit cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 10^5',
  examples: [{ input: '6\n1 2\n1 3\n3 4\n3 5\n3 6\n' }, { input: '1\n' }],
  hintsEn: ['Pass 1 (bottom-up from 1): compute `sub[u]` (subtree sizes) and `ans[1] = sum(depth[v])`.', 'Pass 2 (top-down reroot u -> child v): moving root to v makes `sub[v]` nodes 1 step closer and `n - sub[v]` nodes 1 step farther: `ans[v] = ans[u] - sub[v] + (n - sub[v])`!'],
  hintsVi: ['Lượt 1 (dưới lên): tính kích thước cây con `sub[u]` và tổng khoảng cách tại gốc `ans[1]`.', 'Lượt 2 (trên xuống đổi gốc sang con v): `ans[v] = ans[u] - sub[v] + (n - sub[v])`!'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    if (n === 1) return '0';
    const adj = Array.from({ length: n + 1 }, () => []);
    for (let i = 0; i < n - 1; i++) { const u = t[1 + 2 * i], v = t[2 + 2 * i]; adj[u].push(v); adj[v].push(u); }
    const par = new Int32Array(n + 1), dep = new Int32Array(n + 1), ord = [1];
    for (let h = 0; h < ord.length; h++) { const u = ord[h]; for (const v of adj[u]) if (v !== par[u]) { par[v] = u; dep[v] = dep[u] + 1; ord.push(v); } }
    const sub = new Int32Array(n + 1).fill(1), ans = new Array(n + 1).fill(0n);
    for (let u = 1; u <= n; u++) ans[1] += BigInt(dep[u]);
    for (let i = ord.length - 1; i > 0; i--) { const v = ord[i]; sub[par[v]] += sub[v]; }
    for (let i = 1; i < ord.length; i++) { const v = ord[i]; ans[v] = ans[par[v]] + BigInt(n - 2 * sub[v]); }
    return ans.slice(1).map(String).join(' ');
  },
  gen(rng) {
    return ['2\n1 2\n', ...Array.from({ length: 9 }, () => {
      const n = rng.int(3, 40), es = [];
      for (let v = 2; v <= n; v++) es.push(`${rng.int(1, v - 1)} ${v}`);
      return `${n}\n${es.join('\n')}\n`;
    })];
  },
});

// ============================================================================
// TOPIC 16: Greedy, Bitmask & Strings/SAM (15 problems: 186..200 — 5E, 7M, 3H)
// ============================================================================

def({
  slug: 'jump-game-reachability',
  title: 'Jump Game Reachability',
  titleVi: 'Kiểm tra khả năng nhảy tới cuối mảng',
  difficulty: 'Easy',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['greedy', 'array'],
  statementEn: 'Starting at index 0 of array a[0..n-1] where a[i] is maximum jump length from i, determine if index n - 1 is reachable.',
  statementVi: 'Xuất phát từ chỉ số 0 của mảng a[0..n-1] (a[i] là độ dài nhảy tối đa từ i), kiểm tra xem có thể nhảy tới chỉ số n - 1 hay không.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số nguyên không âm.',
  outputFormatEn: 'Print YES or NO.',
  outputFormatVi: 'In YES hoặc NO.',
  constraints: '1 <= n <= 2 * 10^5, 0 <= a[i] <= 10^5',
  examples: [{ input: '5\n2 3 1 1 4\n' }, { input: '5\n3 2 1 0 4\n' }],
  hintsEn: ['Track `furthest = 0`; if `i > furthest` return NO, else `furthest = max(furthest, i + a[i])`.', 'Single O(n) pass.'],
  hintsVi: ['Theo dõi vị trí xa nhất `reach`; nếu `i > reach` kết luận NO, ngược lại cập nhật `max(reach, i + a[i])`.', 'Chỉ tốn O(n) thời gian.'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    let reach = 0;
    for (let i = 0; i < n; i++) { if (i > reach) return 'NO'; reach = Math.max(reach, i + t[1 + i]); }
    return 'YES';
  },
  gen(rng) { return ['1\n0\n', ...Array.from({ length: 9 }, () => { const n = rng.int(2, 60); return `${n}\n${rng.arr(n, 0, 4).join(' ')}\n`; })]; },
});

def({
  slug: 'assign-cookies-greedy',
  title: 'Assign Cookies to Maximize Content Children',
  titleVi: 'Phát bánh quy tối đa hóa số trẻ hài lòng',
  difficulty: 'Easy',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['greedy', 'sorting', 'two-pointers'],
  statementEn: 'Given n children greed factors g[0..n-1] and m cookie sizes s[0..m-1], each child gets at most 1 cookie of size >= g[i]. Maximize satisfied children.',
  statementVi: 'Cho mức đòi hỏi của n trẻ g[0..n-1] và kích cỡ m chiếc bánh s[0..m-1]. Mỗi trẻ nhận tối đa 1 bánh có cỡ >= g[i]. Tìm số trẻ hài lòng nhiều nhất.',
  inputFormatEn: 'Line 1: n and m.\nLine 2: n integers.\nLine 3: m integers.',
  inputFormatVi: 'Dòng 1: n và m.\nDòng 2: n mức đòi hỏi.\nDòng 3: m cỡ bánh.',
  outputFormatEn: 'Maximum content children.',
  outputFormatVi: 'Số trẻ tối đa hài lòng.',
  constraints: '1 <= n, m <= 10^5',
  examples: [{ input: '3 2\n1 2 3\n1 1\n' }, { input: '2 3\n1 2\n1 2 3\n' }],
  hintsEn: ['Sort both `g` and `s` ascending.', 'Match the smallest unsatisfied child with the smallest sufficient cookie.'],
  hintsVi: ['Sắp xếp tăng dần cả hai mảng `g` và `s`.', 'Dùng hai con trỏ ghép chiếc bánh nhỏ nhất đủ lớn cho đứa trẻ dễ tính nhất chưa nhận bánh.'],
  targetComplexity: { time: 'O(n log n + m log m)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], m = t[1];
    const g = t.slice(2, 2 + n).sort((a, b) => a - b), s = t.slice(2 + n, 2 + n + m).sort((a, b) => a - b);
    let i = 0, j = 0;
    while (i < n && j < m) { if (s[j] >= g[i]) i++; j++; }
    return String(i);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 40), m = rng.int(1, 40); return `${n} ${m}\n${rng.arr(n, 1, 30).join(' ')}\n${rng.arr(m, 1, 30).join(' ')}\n`; }); },
});

def({
  slug: 'single-number-bitwise-xor',
  title: 'Single Number (Bitwise XOR)',
  titleVi: 'Tìm phần tử duy nhất xuất hiện một lần (XOR)',
  difficulty: 'Easy',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['bit-manipulation'],
  statementEn: 'In an array of n integers where every element appears twice except for one element that appears once, find that single element in O(n) time and O(1) space.',
  statementVi: 'Trong mảng n số nguyên mà mọi giá trị xuất hiện đúng hai lần ngoại trừ một giá trị xuất hiện đúng một lần, hãy tìm giá trị đó trong thời gian O(n) và bộ nhớ O(1).',
  inputFormatEn: 'Line 1: n (odd).\nLine 2: n integers.',
  inputFormatVi: 'Dòng 1: n (lẻ).\nDòng 2: n số nguyên.',
  outputFormatEn: 'The unique integer.',
  outputFormatVi: 'Số xuất hiện một lần.',
  constraints: '1 <= n <= 2 * 10^5, -10^9 <= a[i] <= 10^9',
  examples: [{ input: '3\n2 2 1\n' }, { input: '5\n4 1 2 1 2\n' }],
  hintsEn: ['`x ^ x == 0` and `x ^ 0 == x`, and XOR is commutative and associative.', 'XOR all n elements together!'],
  hintsVi: ['Dựa vào tính chất `x ^ x == 0` và `x ^ 0 == x`.', 'XOR toàn bộ n phần tử lại với nhau!'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    let x = 0;
    for (let i = 0; i < n; i++) x ^= t[1 + i];
    return String(x);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const k = rng.int(0, 25), pairs = rng.distinctArr(k + 1, -500, 500);
      const solo = pairs.pop(), arr = rng.shuffle([...pairs, ...pairs, solo]);
      return `${arr.length}\n${arr.join(' ')}\n`;
    });
  },
});

def({
  slug: 'minimum-bit-flips-convert-number',
  title: 'Minimum Bit Flips to Convert A to B',
  titleVi: 'Số bit cần lật để biến đổi A thành B',
  difficulty: 'Easy',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['bit-manipulation'],
  statementEn: 'Given two non-negative 60-bit integers A and B, count how many bit positions differ between A and B.',
  statementVi: 'Cho hai số nguyên không âm 60-bit A và B. Đếm số vị trí bit khác nhau giữa A và B.',
  inputFormatEn: 'Single line: A and B.',
  inputFormatVi: 'Một dòng chứa hai số A và B.',
  outputFormatEn: 'Hamming distance popcount(A ^ B).',
  outputFormatVi: 'Số bit cần lật.',
  constraints: '0 <= A, B <= 10^18',
  examples: [{ input: '10 7\n' }, { input: '3 4\n' }],
  hintsEn: ['Compute 64-bit `x = A ^ B` and count set bits via `x &= x - 1` (Brian Kernighan).', 'Use 64-bit integers since A, B <= 10^18.'],
  hintsVi: ['Tính `x = A ^ B` kiểu 64-bit rồi đếm số bit 1 bằng vòng lặp `x &= x - 1`.', 'Nhớ dùng số nguyên 64-bit cho A, B <= 10^18.'],
  targetComplexity: { time: 'O(log(max(A, B)))', space: 'O(1)' },
  solve(inp) {
    const [a, b] = tok(inp).map(BigInt);
    let x = a ^ b, cnt = 0;
    while (x > 0n) { x &= x - 1n; cnt++; }
    return String(cnt);
  },
  gen(rng) { return ['0 0\n', '1000000000000000000 0\n', ...Array.from({ length: 8 }, () => `${BigInt(rng.int(0, 1e9)) * BigInt(rng.int(1, 1e8))} ${BigInt(rng.int(0, 1e9)) * BigInt(rng.int(1, 1e8))}\n`)]; },
});

def({
  slug: 'merge-overlapping-intervals',
  title: 'Merge Overlapping Closed Intervals',
  titleVi: 'Hợp nhất các đoạn đóng chồng lấn',
  difficulty: 'Easy',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['greedy', 'intervals', 'sorting'],
  statementEn: 'Given n closed intervals [l_i, r_i], merge all overlapping or touching (`l_next <= r_cur`) intervals and print the resulting disjoint intervals sorted by start.',
  statementVi: 'Cho n đoạn đóng [l_i, r_i]. Hợp nhất mọi đoạn giao nhau hoặc chạm mút (`l_sau <= r_trước`) và in các đoạn rời nhau kết quả theo thứ tự tăng dần.',
  inputFormatEn: 'Line 1: n.\nNext n lines: l_i r_i.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: l_i r_i.',
  outputFormatEn: 'Merged intervals, one `l r` per line.',
  outputFormatVi: 'Mỗi dòng một đoạn `l r`.',
  constraints: '1 <= n <= 10^5, 0 <= l_i <= r_i <= 10^9',
  examples: [{ input: '4\n1 3\n2 6\n8 10\n15 18\n' }, { input: '2\n1 4\n4 5\n' }],
  hintsEn: ['Sort intervals by `l_i` ascending.', 'Extend `curEnd = max(curEnd, r_i)` when `l_i <= curEnd`, otherwise start a new interval.'],
  hintsVi: ['Sắp xếp các đoạn tăng dần theo đầu trái `l_i`.', 'Mở rộng `curEnd = max(curEnd, r_i)` nếu `l_i <= curEnd`, ngược lại tạo đoạn mới.'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], ivs = [];
    for (let i = 0; i < n; i++) ivs.push([t[1 + 2 * i], t[2 + 2 * i]]);
    ivs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const res = [ivs[0]];
    for (let i = 1; i < n; i++) {
      const last = res[res.length - 1];
      if (ivs[i][0] <= last[1]) last[1] = Math.max(last[1], ivs[i][1]);
      else res.push(ivs[i]);
    }
    return res.map((x) => `${x[0]} ${x[1]}`).join('\n');
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 30); return `${n}\n${Array.from({ length: n }, () => { const a = rng.int(0, 40); return `${a} ${a + rng.int(0, 10)}`; }).join('\n')}\n`; }); },
});

def({
  slug: 'non-overlapping-intervals-min-removals',
  title: 'Non-Overlapping Intervals (Minimum Removals)',
  titleVi: 'Xóa ít đoạn nhất để các đoạn không giao nhau',
  difficulty: 'Medium',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['greedy', 'intervals', 'sorting'],
  statementEn: 'Given n half-open intervals [l_i, r_i) (touching at endpoints `r_a == l_b` is allowed!), find the minimum number of intervals to remove so the rest are pairwise non-overlapping.',
  statementVi: 'Cho n đoạn nửa mở [l_i, r_i) (chạm đầu mút `r_a == l_b` KHÔNG coi là chồng lấn!). Tìm số đoạn ít nhất cần xóa để các đoạn còn lại đôi một không giao nhau.',
  inputFormatEn: 'Line 1: n.\nNext n lines: l_i r_i.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: l_i r_i.',
  outputFormatEn: 'Minimum removals.',
  outputFormatVi: 'Số đoạn ít nhất cần xóa.',
  constraints: '1 <= n <= 10^5, -10^9 <= l_i < r_i <= 10^9',
  examples: [{ input: '4\n1 2\n2 3\n3 4\n1 3\n' }, { input: '3\n1 2\n1 2\n1 2\n' }],
  hintsEn: ['Classic Activity Selection: sort by END time `r_i` ascending to keep as many intervals `kept` as possible.', 'Answer is `n - kept`.'],
  hintsVi: ['Bài toán chọn hoạt động kinh điển: sắp xếp tăng dần theo đầu cuối `r_i` để giữ lại nhiều đoạn nhất `kept`.', 'Đáp án là `n - kept`.'],
  targetComplexity: { time: 'O(n log n)', space: 'O(1) extra' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], ivs = [];
    for (let i = 0; i < n; i++) ivs.push([t[1 + 2 * i], t[2 + 2 * i]]);
    ivs.sort((a, b) => a[1] - b[1]);
    let kept = 0, lastEnd = -Infinity;
    for (const [l, r] of ivs) if (l >= lastEnd) { kept++; lastEnd = r; }
    return String(n - kept);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 35); return `${n}\n${Array.from({ length: n }, () => { const a = rng.int(-20, 20); return `${a} ${a + rng.int(1, 12)}`; }).join('\n')}\n`; }); },
});

def({
  slug: 'gas-station-circular-tour',
  title: 'Gas Station Circular Tour',
  titleVi: 'Trạm xăng khởi hành đi trọn vòng tròn',
  difficulty: 'Medium',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['greedy', 'array'],
  statementEn: 'Given gas[0..n-1] and travel cost[0..n-1] around n circular stations, find the earliest 0-based starting station from which you can complete a clockwise circuit (starting with tank 0), or -1 if impossible.',
  statementVi: 'Cho lượng xăng gas[0..n-1] và chi phí đi tới trạm kế cost[0..n-1] trên vòng tròn n trạm. Tìm chỉ số 0-based nhỏ nhất có thể xuất phát (bình rỗng ban đầu) đi hết một vòng, hoặc -1 nếu không thể.',
  inputFormatEn: 'Line 1: n.\nLine 2: n integers gas[0..n-1].\nLine 3: n integers cost[0..n-1].',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n số gas.\nDòng 3: n số cost.',
  outputFormatEn: 'Smallest valid starting index, or -1.',
  outputFormatVi: 'Chỉ số trạm xuất phát nhỏ nhất, hoặc -1.',
  constraints: '1 <= n <= 2 * 10^5, 0 <= gas[i], cost[i] <= 10^6',
  examples: [{ input: '5\n1 2 3 4 5\n3 4 5 1 2\n' }, { input: '3\n2 3 4\n3 4 3\n' }],
  hintsEn: ['Tour exists iff `sum(gas) >= sum(cost)`.', 'Reset `start = i + 1, tank = 0` whenever running `tank < 0` (to pick earliest start on zero-diff ties, only reset on `< 0`!).'],
  hintsVi: ['Đi hết vòng khi và chỉ khi tổng xăng >= tổng chi phí.', 'Đặt lại `start = i + 1, tank = 0` mỗi khi `tank < 0` (chỉ đặt lại khi âm nghiêm ngặt để giữ chỉ số nhỏ nhất!).'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], g = t.slice(1, 1 + n), c = t.slice(1 + n, 1 + 2 * n);
    let tot = 0, tank = 0, st = 0;
    for (let i = 0; i < n; i++) { const d = g[i] - c[i]; tot += d; tank += d; if (tank < 0) { tank = 0; st = i + 1; } }
    return tot < 0 ? '-1' : String(st % n);
  },
  gen(rng) { return ['3\n0 0 5\n0 0 2\n', ...Array.from({ length: 9 }, () => { const n = rng.int(2, 40); return `${n}\n${rng.arr(n, 0, 20).join(' ')}\n${rng.arr(n, 0, 20).join(' ')}\n`; })]; },
});

def({
  slug: 'minimum-meeting-rooms-sweep',
  title: 'Minimum Meeting Rooms Required',
  titleVi: 'Số phòng họp tối thiểu cần dùng (Sweep Line)',
  difficulty: 'Medium',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['greedy', 'sweep-line', 'heap'],
  statementEn: 'Given n meeting intervals [start_i, end_i) (a room freed at time t can immediately host a meeting starting at t), find the minimum number of concurrent rooms needed.',
  statementVi: 'Cho n cuộc họp [start_i, end_i) (phòng kết thúc lúc t có thể dùng ngay cho cuộc họp bắt đầu lúc t). Tìm số phòng họp tối thiểu.',
  inputFormatEn: 'Line 1: n.\nNext n lines: start_i end_i.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: start_i end_i.',
  outputFormatEn: 'Minimum rooms.',
  outputFormatVi: 'Số phòng ít nhất.',
  constraints: '1 <= n <= 10^5, 0 <= start_i < end_i <= 10^9',
  examples: [{ input: '3\n0 30\n5 10\n15 20\n' }, { input: '2\n7 10\n2 4\n' }],
  hintsEn: ['Sort all +1 start events and -1 end events, processing `-1` BEFORE `+1` on equal timestamps!', 'Maximum prefix sum of events is the exact room count.'],
  hintsVi: ['Tạo sự kiện +1 tại start và -1 tại end; khi trùng thời điểm xử lý `-1` TRƯỚC `+1`!', 'Giá trị lớn nhất của tổng cộng dồn chính là số phòng cần thiết.'],
  targetComplexity: { time: 'O(n log n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], ev = [];
    for (let i = 0; i < n; i++) { ev.push([t[1 + 2 * i], 1]); ev.push([t[2 + 2 * i], -1]); }
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cur = 0, best = 0;
    for (const [, d] of ev) { cur += d; if (cur > best) best = cur; }
    return String(best);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 35); return `${n}\n${Array.from({ length: n }, () => { const s = rng.int(0, 30); return `${s} ${s + rng.int(1, 15)}`; }).join('\n')}\n`; }); },
});

def({
  slug: 'partition-labels-greedy',
  title: 'Partition Labels Into Maximum Disjoint Parts',
  titleVi: 'Chia xâu thành nhiều đoạn rời nhau nhất theo chữ cái',
  difficulty: 'Medium',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['greedy', 'two-pointers', 'string'],
  statementEn: 'Partition lowercase string s into as many contiguous parts as possible so that each letter appears in at most one part. Output the lengths of the parts in order.',
  statementVi: 'Chia xâu chữ thường s thành nhiều đoạn liên tiếp nhất sao cho mỗi chữ cái chỉ xuất hiện trong tối đa một đoạn. In độ dài các đoạn theo thứ tự từ trái sang phải.',
  inputFormatEn: 'Single lowercase string s.',
  inputFormatVi: 'Một dòng chứa xâu s.',
  outputFormatEn: 'Space-separated partition lengths.',
  outputFormatVi: 'Độ dài các đoạn cách nhau bởi dấu cách.',
  constraints: '1 <= |s| <= 2 * 10^5',
  examples: [{ input: 'ababcbacadefegdehijhklij\n' }, { input: 'eccbbbbdec\n' }],
  hintsEn: ['Record `last[c]` = rightmost index of each character c.', 'Sweep `i`: extend `end = max(end, last[s[i]])`; whenever `i == end`, cut a partition!'],
  hintsVi: ['Lưu vị trí xuất hiện cuối cùng `last[c]` của từng chữ cái.', 'Quét `i`, mở rộng `end = max(end, last[s[i]])`; mỗi khi `i == end` thì chốt một đoạn!'],
  targetComplexity: { time: 'O(n)', space: 'O(1)' },
  solve(inp) {
    const s = tok(inp)[0], last = new Int32Array(26);
    for (let i = 0; i < s.length; i++) last[s.charCodeAt(i) - 97] = i;
    const out = [];
    let st = 0, end = 0;
    for (let i = 0; i < s.length; i++) {
      end = Math.max(end, last[s.charCodeAt(i) - 97]);
      if (i === end) { out.push(end - st + 1); st = i + 1; }
    }
    return out.join(' ');
  },
  gen(rng) { return Array.from({ length: 10 }, () => `${rng.str(rng.int(4, 30), 'abcd') + rng.str(rng.int(4, 30), 'efgh')}\n`); },
});

def({
  slug: 'kmp-pattern-occurrences',
  title: 'Pattern Matching Occurrences (KMP)',
  titleVi: 'Tìm mọi vị trí xuất hiện của xâu mẫu (Thuật toán KMP)',
  difficulty: 'Medium',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['string', 'kmp'],
  statementEn: 'Given text T and pattern P (overlapping matches allowed), find all 0-based starting indices in T where P occurs, or print -1 if none.',
  statementVi: 'Cho văn bản T và xâu mẫu P (cho phép các lần khớp chồng lấn nhau). In tất cả các chỉ số bắt đầu 0-based của P trong T, hoặc in -1 nếu không xuất hiện.',
  inputFormatEn: 'Line 1: text T.\nLine 2: pattern P.',
  inputFormatVi: 'Dòng 1: văn bản T.\nDòng 2: xâu mẫu P.',
  outputFormatEn: 'Space-separated 0-based indices, or -1.',
  outputFormatVi: 'Các vị trí khớp cách nhau bởi dấu cách, hoặc -1.',
  constraints: '1 <= |T|, |P| <= 2 * 10^5',
  examples: [{ input: 'aaaaa\naa\n' }, { input: 'ababcababa\nababa\n' }],
  hintsEn: ['Build prefix-function `pi` over P (or `P + "#" + T`).', 'Every position with `pi == |P|` yields an exact occurrence in O(|T| + |P|) time!'],
  hintsVi: ['Tính mảng hàm tiền tố `pi` của xâu ghép `P + "#" + T`.', 'Mọi vị trí đạt `pi == |P|` tương ứng với một lần xuất hiện trong thời gian O(|T| + |P|)!'],
  targetComplexity: { time: 'O(|T| + |P|)', space: 'O(|P|)' },
  solve(inp) {
    const [T, P] = tok(inp), s = `${P}#${T}`, pi = new Int32Array(s.length), m = P.length, out = [];
    for (let i = 1; i < s.length; i++) {
      let j = pi[i - 1];
      while (j > 0 && s[i] !== s[j]) j = pi[j - 1];
      if (s[i] === s[j]) j++;
      pi[i] = j;
      if (j === m) out.push(i - 2 * m);
    }
    return out.length ? out.join(' ') : '-1';
  },
  gen(rng) { return ['abc\nabcd\n', ...Array.from({ length: 9 }, () => `${rng.str(rng.int(15, 80), 'ab')}\n${rng.str(rng.int(2, 6), 'ab')}\n`)]; },
});

def({
  slug: 'z-algorithm-prefix-matches',
  title: 'Z-Function Array (Linear Prefix Matching)',
  titleVi: 'Tính mảng hàm Z khớp tiền tố tuyến tính',
  difficulty: 'Medium',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['string', 'z-algorithm'],
  statementEn: 'Given lowercase string s of length n, output Z[0..n-1] where Z[0] = n and for i >= 1, Z[i] is the length of the longest common prefix of s and s[i..n-1].',
  statementVi: 'Cho xâu chữ thường s độ dài n. Tính mảng Z[0..n-1] với quy ước Z[0] = n và với i >= 1, Z[i] là độ dài tiền tố chung dài nhất của s và hậu tố s[i..n-1].',
  inputFormatEn: 'Single lowercase string s.',
  inputFormatVi: 'Một dòng chứa xâu s.',
  outputFormatEn: 'n space-separated Z-values.',
  outputFormatVi: 'n giá trị Z cách nhau bởi dấu cách.',
  constraints: '1 <= n <= 2 * 10^5',
  examples: [{ input: 'aaaaa\n' }, { input: 'aaabaab\n' }],
  hintsEn: ['Maintain rightmost Z-box `[l, r]`: initialize `z[i] = min(r - i + 1, z[i - l])` when `i <= r`, then extend trivially.', 'Each character comparison beyond `r` advances `r`, bounding total work by O(n).'],
  hintsVi: ['Duy trì hộp khớp phải nhất `[l, r]`: khởi tạo `z[i] = min(r - i + 1, z[i - l])` khi `i <= r` rồi mở rộng tiếp.', 'Mỗi bước mở rộng làm tăng `r`, đảm bảo độ phức tạp tuyến tính O(n).'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const s = tok(inp)[0], n = s.length, z = new Int32Array(n);
    z[0] = n;
    for (let i = 1, l = 0, r = 0; i < n; i++) {
      if (i <= r) z[i] = Math.min(r - i + 1, z[i - l]);
      while (i + z[i] < n && s[z[i]] === s[i + z[i]]) z[i]++;
      if (i + z[i] - 1 > r) { l = i; r = i + z[i] - 1; }
    }
    return [...z].join(' ');
  },
  gen(rng) { return ['a\n', 'abababab\n', ...Array.from({ length: 8 }, () => `${rng.str(rng.int(5, 70), 'abc')}\n`)]; },
});

def({
  slug: 'candy-distribution-two-pass',
  title: 'Candy Distribution (Two-Pass Greedy)',
  titleVi: 'Chia kẹo tối thiểu theo xếp hạng láng giềng',
  difficulty: 'Medium',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['greedy', 'array'],
  statementEn: 'Given ratings r[0..n-1] of n children in a line, each child gets >= 1 candy and any child with a strictly higher rating than an immediate neighbor gets strictly more candies than that neighbor. Minimize total candies.',
  statementVi: 'Cho điểm đánh giá r[0..n-1] của n trẻ xếp hàng ngang. Mỗi trẻ có ít nhất 1 kẹo và trẻ có điểm cao hơn nghiêm ngặt người đứng ngay cạnh phải được nhiều kẹo hơn người đó. Tìm tổng số kẹo ít nhất.',
  inputFormatEn: 'Line 1: n.\nLine 2: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nDòng 2: n điểm đánh giá.',
  outputFormatEn: 'Minimum total candies (64-bit integer).',
  outputFormatVi: 'Tổng số kẹo tối thiểu.',
  constraints: '1 <= n <= 2 * 10^5, 0 <= r[i] <= 10^6',
  examples: [{ input: '3\n1 0 2\n' }, { input: '3\n1 2 2\n' }],
  hintsEn: ['Pass 1 left-to-right: if `r[i] > r[i-1]`, `c[i] = c[i-1] + 1` else `1`.', 'Pass 2 right-to-left: if `r[i] > r[i+1]`, `c[i] = max(c[i], c[i+1] + 1)`.'],
  hintsVi: ['Lượt 1 quét trái sang phải đảm bảo điều kiện với người bên trái.', 'Lượt 2 quét phải sang trái lấy `max(c[i], c[i+1] + 1)` khi `r[i] > r[i+1]`.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0], r = t.slice(1, 1 + n), c = new Int32Array(n).fill(1);
    for (let i = 1; i < n; i++) if (r[i] > r[i - 1]) c[i] = c[i - 1] + 1;
    let sum = BigInt(c[n - 1]);
    for (let i = n - 2; i >= 0; i--) { if (r[i] > r[i + 1]) c[i] = Math.max(c[i], c[i + 1] + 1); sum += BigInt(c[i]); }
    return String(sum);
  },
  gen(rng) { return Array.from({ length: 10 }, () => { const n = rng.int(1, 70); return `${n}\n${rng.arr(n, 0, 15).join(' ')}\n`; }); },
});

def({
  slug: 'traveling-salesperson-bitmask-dp',
  title: 'Traveling Salesperson Exact Tour (Bitmask DP)',
  titleVi: 'Chu trình Hamilton chi phí nhỏ nhất (Bitmask DP)',
  difficulty: 'Hard',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['dp', 'bitmask', 'graph'],
  statementEn: 'Given an n x n non-negative directed distance matrix d[i][j] (2 <= n <= 15), find the minimum cost tour starting at city 0, visiting every city 0..n-1 exactly once, and returning to city 0.',
  statementVi: 'Cho ma trận khoảng cách có hướng không âm n x n (2 <= n <= 15). Tìm chu trình chi phí nhỏ nhất xuất phát từ đỉnh 0, đi qua đúng mỗi đỉnh một lần và quay về 0.',
  inputFormatEn: 'Line 1: n.\nNext n lines: n non-negative integers.',
  inputFormatVi: 'Dòng 1: n.\nn dòng tiếp: n số nguyên không âm.',
  outputFormatEn: 'Minimum tour cost.',
  outputFormatVi: 'Chi phí chu trình nhỏ nhất.',
  constraints: '2 <= n <= 15, 0 <= d[i][j] <= 10^6',
  examples: [{ input: '4\n0 10 15 20\n10 0 35 25\n15 35 0 30\n20 25 30 0\n' }],
  hintsEn: ['State `dp[mask][u]` = min cost starting at 0, visiting `mask`, ending at `u` (with bit 0 always set).', 'Close the cycle via `min_{u=1..n-1} (dp[(1<<n)-1][u] + d[u][0])`.'],
  hintsVi: ['Trạng thái `dp[mask][u]`: chi phí nhỏ nhất từ 0 đi hết tập `mask` và đứng tại `u`.', 'Khép vòng bằng `min(dp[(1<<n)-1][u] + d[u][0])`.'],
  targetComplexity: { time: 'O(n^2 * 2^n)', space: 'O(n * 2^n)' },
  solve(inp) {
    const t = tok(inp).map(Number), n = t[0];
    const d = Array.from({ length: n }, (_, i) => t.slice(1 + i * n, 1 + (i + 1) * n));
    const M = 1 << n, dp = new Float64Array(M * n).fill(Infinity);
    dp[1 * n + 0] = 0;
    for (let mask = 1; mask < M; mask += 2) {
      for (let u = 0; u < n; u++) {
        const cur = dp[mask * n + u];
        if (cur === Infinity) continue;
        for (let v = 1; v < n; v++) if (!(mask & (1 << v))) {
          const nm = mask | (1 << v), nv = cur + d[u][v];
          if (nv < dp[nm * n + v]) dp[nm * n + v] = nv;
        }
      }
    }
    let ans = Infinity;
    for (let u = 1; u < n; u++) ans = Math.min(ans, dp[(M - 1) * n + u] + d[u][0]);
    return String(ans);
  },
  gen(rng) {
    return Array.from({ length: 10 }, () => {
      const n = rng.int(2, 11);
      const rows = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => (i === j ? 0 : rng.int(1, 100))).join(' '));
      return `${n}\n${rows.join('\n')}\n`;
    });
  },
});

def({
  slug: 'manacher-palindromes-length-and-count',
  title: 'Longest Palindrome & Total Palindromic Substrings (Manacher)',
  titleVi: 'Độ dài đối xứng dài nhất & Tổng xâu con đối xứng (Manacher)',
  difficulty: 'Hard',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['string', 'manacher'],
  statementEn: 'Given lowercase string s of length n (1 <= n <= 2 * 10^5), compute in O(n) time BOTH the maximum length of a palindromic substring AND the total count of palindromic substrings.',
  statementVi: 'Cho xâu chữ thường s độ dài n (1 <= n <= 2 * 10^5). Trong thời gian tuyến tính O(n), hãy tính ĐỒNG THỜI độ dài xâu con đối xứng dài nhất VÀ tổng số xâu con liên tiếp đối xứng.',
  inputFormatEn: 'Single lowercase string s.',
  inputFormatVi: 'Một dòng chứa xâu s.',
  outputFormatEn: 'max_len total_palindromes.',
  outputFormatVi: 'độ_dài_lớn_nhất tổng_số_đối_xứng.',
  constraints: '1 <= n <= 2 * 10^5',
  examples: [{ input: 'aaa\n' }, { input: 'babad\n' }],
  hintsEn: ['Run Manacher on `#`-interleaved string `t = "#a#b#...#"` of length `2n + 1` (or separate odd `d1` and even `d2` radii).', 'Odd radius `d1[i]` contributes `d1[i]` palindromes (max len `2*d1[i]-1`); even radius `d2[i]` contributes `d2[i]` palindromes (max len `2*d2[i]`).'],
  hintsVi: ['Chạy thuật toán Manacher tính bán kính đối xứng lẻ `d1[i]` và chẵn `d2[i]` trong O(n).', 'Tổng mọi `d1[i] + d2[i]` là tổng số xâu đối xứng; cực đại `max(2*d1[i]-1, 2*d2[i])` là độ dài lớn nhất.'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const s = tok(inp)[0], n = s.length, d1 = new Int32Array(n), d2 = new Int32Array(n);
    let maxLen = 1, total = 0n;
    for (let i = 0, l = 0, r = -1; i < n; i++) {
      let k = i > r ? 1 : Math.min(d1[l + r - i], r - i + 1);
      while (i - k >= 0 && i + k < n && s[i - k] === s[i + k]) k++;
      d1[i] = k--;
      maxLen = Math.max(maxLen, 2 * d1[i] - 1);
      total += BigInt(d1[i]);
      if (i + k > r) { l = i - k; r = i + k; }
    }
    for (let i = 0, l = 0, r = -1; i < n; i++) {
      let k = i > r ? 0 : Math.min(d2[l + r - i + 1], r - i + 1);
      while (i - k - 1 >= 0 && i + k < n && s[i - k - 1] === s[i + k]) k++;
      d2[i] = k--;
      maxLen = Math.max(maxLen, 2 * d2[i]);
      total += BigInt(d2[i]);
      if (i + k > r) { l = i - k - 1; r = i + k; }
    }
    return `${maxLen} ${total}`;
  },
  gen(rng) { return ['a\n', 'abba\n', ...Array.from({ length: 8 }, () => `${rng.str(rng.int(5, 80), 'abc')}\n`)]; },
});

def({
  slug: 'count-distinct-substrings-suffix-automaton',
  title: 'Count Distinct Non-Empty Substrings (Suffix Automaton)',
  titleVi: 'Đếm số xâu con phân biệt khác rỗng (Suffix Automaton)',
  difficulty: 'Hard',
  topic: 'Greedy, Bitmask & Strings/SAM',
  tags: ['string', 'suffix-automaton'],
  statementEn: 'Given a lowercase string s of length n (1 <= n <= 10^5), compute the exact number of distinct non-empty substrings of s in O(n) time.',
  statementVi: 'Cho xâu chữ thường s độ dài n (1 <= n <= 10^5). Tính số lượng xâu con liên tiếp phân biệt khác rỗng của s trong thời gian tuyến tính O(n).',
  inputFormatEn: 'Single lowercase string s.',
  inputFormatVi: 'Một dòng chứa xâu s.',
  outputFormatEn: '64-bit count of distinct non-empty substrings.',
  outputFormatVi: 'Số lượng xâu con phân biệt (64-bit).',
  constraints: '1 <= n <= 10^5',
  examples: [{ input: 'ababa\n' }, { input: 'aaaaa\n' }],
  hintsEn: ['Build a Suffix Automaton (SAM) with ` <= 2n - 1` states in O(26 * n) time.', 'Each non-root state `v` represents `len[v] - len[link[v]]` distinct endpos-equivalent substrings; sum over all `v > 0`!'],
  hintsVi: ['Dựng Suffix Automaton (SAM) gồm tối đa `2n - 1` trạng thái trong thời gian tuyến tính.', 'Mỗi trạng thái `v > 0` đại diện cho đúng `len[v] - len[link[v]]` xâu con phân biệt; lấy tổng trên mọi `v > 0`!'],
  targetComplexity: { time: 'O(n)', space: 'O(n)' },
  solve(inp) {
    const s = tok(inp)[0], maxSt = Math.max(4, 2 * s.length + 2);
    const len = new Int32Array(maxSt), link = new Int32Array(maxSt).fill(-1), next = new Int32Array(maxSt * 26).fill(-1);
    let sz = 1, last = 0;
    for (let idx = 0; idx < s.length; idx++) {
      const c = s.charCodeAt(idx) - 97, cur = sz++;
      len[cur] = len[last] + 1;
      let p = last;
      while (p !== -1 && next[p * 26 + c] === -1) { next[p * 26 + c] = cur; p = link[p]; }
      if (p === -1) link[cur] = 0;
      else {
        const q = next[p * 26 + c];
        if (len[p] + 1 === len[q]) link[cur] = q;
        else {
          const clone = sz++;
          len[clone] = len[p] + 1;
          link[clone] = link[q];
          next.copyWithin(clone * 26, q * 26, q * 26 + 26);
          while (p !== -1 && next[p * 26 + c] === q) { next[p * 26 + c] = clone; p = link[p]; }
          link[q] = link[cur] = clone;
        }
      }
      last = cur;
    }
    let ans = 0n;
    for (let v = 1; v < sz; v++) ans += BigInt(len[v] - len[link[v]]);
    return String(ans);
  },
  gen(rng) { return ['a\n', 'abcde\n', ...Array.from({ length: 8 }, () => `${rng.str(rng.int(5, 90), 'abcd')}\n`)]; },
});

// ============================================================================
// BUILD, DETERMINISTIC REFERENCE VERIFICATION & DIRECT R2 UPLOAD
// ============================================================================

function resolveWranglerConfigPaths() {
  const home = os.homedir();
  const paths = [];
  if (process.env.APPDATA) paths.push(path.join(process.env.APPDATA, 'xdg.config', '.wrangler', 'config', 'default.toml'));
  paths.push(path.join(home, '.wrangler', 'config', 'default.toml'), path.join(home, '.config', '.wrangler', 'config', 'default.toml'));
  return paths;
}

function readWranglerTokenInMemory() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN.trim();
  for (const p of resolveWranglerConfigPaths()) {
    if (!fs.existsSync(p)) continue;
    const m = fs.readFileSync(p, 'utf8').match(/^\s*oauth_token\s*=\s*"([^"]+)"/m);
    if (m?.[1]) return m[1].trim();
  }
  throw new Error('Wrangler OAuth token not found in default.toml');
}

function resolveWranglerJs() {
  const candidates = [
    path.join(CLOUD_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    path.join(ROOT_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'wrangler', 'bin', 'wrangler.js') : '',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

async function refreshWranglerTokenIfNeeded() {
  try {
    const wjs = resolveWranglerJs();
    const cfg = path.join(CLOUD_DIR, 'wrangler.jsonc');
    if (wjs) await execFileAsync(process.execPath, [wjs, 'whoami', '--config', cfg], { cwd: CLOUD_DIR, windowsHide: true, timeout: 25_000 });
  } catch {}
  return readWranglerTokenInMemory();
}

async function putR2Json(key, jsonString, token) {
  const buf = Buffer.from(jsonString, 'utf8');
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET_NAME}/objects/${key.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(buf.length),
    },
    body: buf,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} uploading ${key}: ${errTxt.slice(0, 200)}`);
  }
  await res.body?.cancel();
  return { key, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

async function getR2Verify(key, token) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET_NAME}/objects/${key.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Verify GET failed for ${key}: HTTP ${res.status}`);
  const txt = await res.text();
  return JSON.parse(txt);
}

async function main() {
  const t0 = Date.now();
  assert.equal(RAW_SPECS.length, 200, `Expected exactly 200 DSA specs, got ${RAW_SPECS.length}`);

  const seenSlugs = new Set();
  const counts = { Easy: 0, Medium: 0, Hard: 0 };
  const topicCounts = new Map(TOPICS.map((t) => [t.name, 0]));

  const indexProblems = [];
  /** @type {Record<string, any>} */
  const problemsMap = {};
  /** @type {Record<string, { input: string, output: string }[]>} */
  const testsMap = {};

  let totalPublicCases = 0;
  let totalHiddenCases = 0;

  for (let idx = 0; idx < RAW_SPECS.length; idx++) {
    const sp = RAW_SPECS[idx];
    const number = idx + 1;
    const id = `dsa-${String(number).padStart(3, '0')}`;
    assert(!seenSlugs.has(sp.slug), `Duplicate slug: ${sp.slug}`);
    seenSlugs.add(sp.slug);

    const topicMeta = TOPIC_MAP.get(sp.topic);
    assert(topicMeta, `Unknown topic on ${id}: ${sp.topic}`);
    assert(sp.difficulty === 'Easy' || sp.difficulty === 'Medium' || sp.difficulty === 'Hard', `Bad difficulty on ${id}`);
    counts[sp.difficulty]++;
    topicCounts.set(sp.topic, topicCounts.get(sp.topic) + 1);

    // 1. Verify and populate exact outputs for public examples using the reference solver
    assert(Array.isArray(sp.examples) && sp.examples.length >= 1, `Missing examples on ${id}`);
    const verifiedExamples = sp.examples.map((ex, eIdx) => {
      const normIn = ex.input.endsWith('\n') ? ex.input : `${ex.input}\n`;
      const out1 = String(sp.solve(normIn)).trim();
      const out2 = String(sp.solve(normIn)).trim();
      assert.equal(out1, out2, `Non-deterministic solver on ${id} example ${eIdx}`);
      assert(out1.length > 0 && !out1.includes('NaN') && !out1.includes('undefined'), `Invalid solver output "${out1}" on ${id} example ${eIdx}`);
      if (ex.output !== undefined) assert.equal(out1, String(ex.output).trim(), `Example mismatch on ${id}`);
      totalPublicCases++;
      return {
        input: normIn,
        output: out1,
        ...(ex.explanationEn ? { explanationEn: ex.explanationEn } : {}),
        ...(ex.explanationVi ? { explanationVi: ex.explanationVi } : {}),
      };
    });

    // 2. Generate and verify 10 hidden edge/stress testcases using seeded PRNG
    const rng = makeRng(0x9e3779b9 ^ (number * 2654435761));
    const rawHiddenInputs = sp.gen(rng);
    assert(Array.isArray(rawHiddenInputs) && rawHiddenInputs.length >= 8 && rawHiddenInputs.length <= 12, `${id} hidden count ${rawHiddenInputs?.length} outside 8..12`);
    const verifiedHidden = rawHiddenInputs.map((rawIn, hIdx) => {
      const normIn = rawIn.endsWith('\n') ? rawIn : `${rawIn}\n`;
      const out = String(sp.solve(normIn)).trim();
      assert(out.length > 0 && !out.includes('NaN') && !out.includes('undefined') && !out.includes('Infinity'), `Bad hidden output "${out}" on ${id}#${hIdx}`);
      totalHiddenCases++;
      return { input: normIn, output: out };
    });

    const timeLimitMs = sp.timeLimitMs ?? (sp.difficulty === 'Hard' ? 2000 : 1500);
    const memoryLimitMb = sp.memoryLimitMb ?? 256;
    const starterCode = sp.starterCode ?? buildStarterCode(sp.title, sp.inputFormatEn);
    const sourceRef = sp.sourceRef ?? { sourceId: topicMeta.sourceId, path: topicMeta.sourcePath };
    const targetComplexity = {
      time: sp.targetComplexity.time,
      space: sp.targetComplexity.space,
      rationaleEn: sp.hintsEn[0],
      rationaleVi: sp.hintsVi[0],
    };

    indexProblems.push({
      id,
      number,
      slug: sp.slug,
      title: sp.title,
      titleVi: sp.titleVi,
      difficulty: sp.difficulty,
      topic: sp.topic,
      topicVi: topicMeta.nameVi,
      topicId: topicMeta.id,
      tags: sp.tags,
      timeLimitMs,
      memoryLimitMb,
      targetComplexity: { time: targetComplexity.time, space: targetComplexity.space },
      sourceRef,
    });

    problemsMap[id] = {
      id,
      number,
      slug: sp.slug,
      title: sp.title,
      titleVi: sp.titleVi,
      difficulty: sp.difficulty,
      topic: sp.topic,
      topicVi: topicMeta.nameVi,
      topicId: topicMeta.id,
      tags: sp.tags,
      statementEn: sp.statementEn,
      statementVi: sp.statementVi,
      inputFormatEn: sp.inputFormatEn,
      inputFormatVi: sp.inputFormatVi,
      outputFormatEn: sp.outputFormatEn,
      outputFormatVi: sp.outputFormatVi,
      constraints: sp.constraints,
      examples: verifiedExamples,
      hintsEn: sp.hintsEn,
      hintsVi: sp.hintsVi,
      starterCode,
      timeLimitMs,
      memoryLimitMb,
      targetComplexity,
      sourceRef,
    };

    testsMap[id] = verifiedHidden;
  }

  // Spot-checkSuffix Automaton & Classic examples explicitly to double-verify mathematical accuracy
  assert.equal(problemsMap['dsa-001'].examples[0].output, '0 1');
  assert.equal(problemsMap['dsa-026'].examples[0].output, '6'); // Trapping Rain Water [0,1,0,2,1,0,1,3,2,1,2,1] -> 6
  assert.equal(problemsMap['dsa-049'].examples[0].output, '10'); // Largest Rectangle [2,1,5,6,2,3] -> 10
  assert.equal(problemsMap['dsa-117'].examples[1].output, '92'); // 8-Queens -> 92
  assert.equal(problemsMap['dsa-182'].examples[0].output, '167'); // Burst Balloons [3,1,5,8] -> 167
  assert.equal(problemsMap['dsa-198'].examples[0].output, '80'); // TSP 4 cities -> 80
  assert.equal(problemsMap['dsa-200'].examples[0].output, '9'); // Distinct substrings of "ababa" -> 9

  const indexPayload = {
    version: 1,
    total: 200,
    counts,
    topics: TOPICS.map((t) => ({ id: t.id, name: t.name, nameVi: t.nameVi, count: topicCounts.get(t.name) })),
    problems: indexProblems,
  };
  const problemsPackPayload = { version: 1, total: 200, problems: problemsMap };
  const testsPackPayload = { version: 1, total: 200, totalHiddenCases, tests: testsMap };

  const indexJson = JSON.stringify(indexPayload);
  const problemsJson = JSON.stringify(problemsPackPayload);
  const testsJson = JSON.stringify(testsPackPayload);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'index.json'), indexJson, 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'problems-pack.json'), problemsJson, 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'tests-pack.json'), testsJson, 'utf8');

  if (fs.existsSync(path.join(CLOUD_DIR, 'out', 'r2'))) {
    fs.mkdirSync(R2_MIRROR_DIR, { recursive: true });
    fs.writeFileSync(path.join(R2_MIRROR_DIR, 'index.json'), indexJson, 'utf8');
    fs.writeFileSync(path.join(R2_MIRROR_DIR, 'problems-pack.json'), problemsJson, 'utf8');
    fs.writeFileSync(path.join(R2_MIRROR_DIR, 'tests-pack.json'), testsJson, 'utf8');
  }

  console.log(
    `[build-dsa-bank] Verified 200/200 problems (${counts.Easy} Easy, ${counts.Medium} Medium, ${counts.Hard} Hard across ${TOPICS.length} topics) | ` +
      `${totalPublicCases} public + ${totalHiddenCases} hidden = ${totalPublicCases + totalHiddenCases} verified testcases in ${Date.now() - t0}ms`,
  );
  console.log(
    `[build-dsa-bank] Sizes: dsa/index.json ${(Buffer.byteLength(indexJson) / 1024).toFixed(1)} KB | ` +
      `dsa/problems-pack.json ${(Buffer.byteLength(problemsJson) / 1024).toFixed(1)} KB | ` +
      `dsa/tests-pack.json ${(Buffer.byteLength(testsJson) / 1024).toFixed(1)} KB`,
  );

  if (NO_UPLOAD) return;

  const token = await refreshWranglerTokenIfNeeded();
  const uploads = await Promise.all([
    putR2Json('dsa/index.json', indexJson, token),
    putR2Json('dsa/problems-pack.json', problemsJson, token),
    putR2Json('dsa/tests-pack.json', testsJson, token),
  ]);

  // Record sha256 in cloud/out/r2-uploaded.json so future upload-r2 runs recognize them
  if (fs.existsSync(UPLOADED_STATE_FILE)) {
    try {
      const st = JSON.parse(fs.readFileSync(UPLOADED_STATE_FILE, 'utf8')) ?? {};
      for (const u of uploads) st[u.key] = u.sha256;
      fs.writeFileSync(UPLOADED_STATE_FILE, JSON.stringify(st, null, 2), 'utf8');
    } catch {}
  }

  // Live round-trip verification from Cloudflare R2
  const [liveIdx, liveProbs, liveTests] = await Promise.all([
    getR2Verify('dsa/index.json', token),
    getR2Verify('dsa/problems-pack.json', token),
    getR2Verify('dsa/tests-pack.json', token),
  ]);
  assert.equal(liveIdx.total, 200);
  assert.equal(Object.keys(liveProbs.problems).length, 200);
  assert.equal(Object.keys(liveTests.tests).length, 200);
  console.log(`[build-dsa-bank] Uploaded & verified live in R2 (${BUCKET_NAME}): dsa/index.json, dsa/problems-pack.json, dsa/tests-pack.json!`);
}

main().catch((err) => {
  console.error('[build-dsa-bank] FAILED:', err);
  process.exit(1);
});
