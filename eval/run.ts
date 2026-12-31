import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { answerFromKnowledgeBase } from '../server/gemini.js';

interface EvalQuestion {
  id: number;
  category: 'fact' | 'must_not_know' | 'tricky';
  question: string;
  expected: string;
  expectFound: boolean;
  mustIncludeAnyGroups: string[][];
}

interface EvalResultRow {
  id: number;
  category: EvalQuestion['category'];
  question: string;
  expected: string;
  actualAnswer: string;
  found: boolean;
  sourcePages: number[];
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  timeMs: number;
  pass: boolean;
  failureReasons: string[];
}

// Each question uses 2 Gemini calls (router + answer).
// Waiting at least 4.5s per question keeps us <= 26.6 Gemini calls/min (safely under 30/min).
const MIN_INTERVAL_MS = 4500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeMdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function evaluateAnswer(
  q: EvalQuestion,
  actualAnswer: string,
  found: boolean
): { pass: boolean; failureReasons: string[] } {
  const failureReasons: string[] = [];
  const lower = actualAnswer.toLowerCase();

  if (q.expectFound !== found) {
    failureReasons.push(`Expected found=${q.expectFound}, got found=${found}`);
  }

  for (const group of q.mustIncludeAnyGroups) {
    const matched = group.some((term) => lower.includes(term.toLowerCase()));
    if (!matched) {
      failureReasons.push(`Missing expected fact (any of: ${group.join(' | ')})`);
    }
  }

  return {
    pass: failureReasons.length === 0,
    failureReasons,
  };
}

async function main() {
  const evalDir = path.resolve(process.cwd(), 'eval');
  const questionsPath = path.join(evalDir, 'questions.json');
  const questions = JSON.parse(
    fs.readFileSync(questionsPath, 'utf8')
  ) as EvalQuestion[];

  const rows: EvalResultRow[] = [];

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const start = performance.now();

    let actualAnswer = '';
    let found = false;
    let sourcePages: number[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let thinkingTokens = 0;
    let totalTokens = 0;
    let estimatedCostUsd = 0;
    let errorMsg: string | null = null;

    try {
      const res = await answerFromKnowledgeBase(q.question, []);
      actualAnswer = res.answer;
      found = res.found;
      sourcePages = Array.from(new Set(res.sources.map((s) => s.page))).sort(
        (a, b) => a - b
      );
      inputTokens = res.usage.inputTokens;
      outputTokens = res.usage.outputTokens;
      thinkingTokens = res.usage.thinkingTokens;
      totalTokens = res.usage.totalTokens;
      estimatedCostUsd = res.usage.estimatedCostUsd;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
      actualAnswer = `ERROR: ${errorMsg}`;
    }

    const timeMs = Math.round(performance.now() - start);
    const { pass, failureReasons } = errorMsg
      ? { pass: false, failureReasons: [`Runtime error: ${errorMsg}`] }
      : evaluateAnswer(q, actualAnswer, found);

    rows.push({
      id: q.id,
      category: q.category,
      question: q.question,
      expected: q.expected,
      actualAnswer,
      found,
      sourcePages,
      inputTokens,
      outputTokens,
      thinkingTokens,
      totalTokens,
      estimatedCostUsd,
      timeMs,
      pass,
      failureReasons,
    });

    console.log(
      `[${q.id}/${questions.length}] ${pass ? 'PASS' : 'FAIL'} (${timeMs} ms, ${totalTokens} tok, $${estimatedCostUsd.toFixed(6)})`
    );

    if (i + 1 < questions.length) {
      const waitMs = Math.max(0, MIN_INTERVAL_MS - timeMs);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
    }
  }

  const passedCount = rows.filter((r) => r.pass).length;
  const failedRows = rows.filter((r) => !r.pass);
  const sumInput = rows.reduce((s, r) => s + r.inputTokens, 0);
  const sumOutput = rows.reduce((s, r) => s + r.outputTokens, 0);
  const sumThink = rows.reduce((s, r) => s + r.thinkingTokens, 0);
  const sumTotalTokens = rows.reduce((s, r) => s + r.totalTokens, 0);
  const sumCost = Number(
    rows.reduce((s, r) => s + r.estimatedCostUsd, 0).toFixed(6)
  );
  const avgTimeMs = Math.round(
    rows.reduce((s, r) => s + r.timeMs, 0) / Math.max(rows.length, 1)
  );
  const avgCost = Number((sumCost / Math.max(rows.length, 1)).toFixed(6));
  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';

  const summary = {
    runDate: new Date().toISOString(),
    model,
    totalCases: rows.length,
    passed: passedCount,
    failed: failedRows.length,
    passRatePercent: Number(((passedCount / Math.max(rows.length, 1)) * 100).toFixed(1)),
    inputTokens: sumInput,
    outputTokens: sumOutput,
    thinkingTokens: sumThink,
    totalTokens: sumTotalTokens,
    totalCostUsd: sumCost,
    avgCostPerQueryUsd: avgCost,
    avgTimeMs,
  };

  fs.writeFileSync(
    path.join(evalDir, 'results.json'),
    JSON.stringify({ summary, results: rows }, null, 2),
    'utf8'
  );

  const byCategory = (cat: EvalQuestion['category']) => {
    const subset = rows.filter((r) => r.category === cat);
    const ok = subset.filter((r) => r.pass).length;
    return `${ok}/${subset.length}`;
  };

  const mdLines: string[] = [
    '# Alumnx AI Labs Assistant — Evaluation Report',
    '',
    `- **Run date:** ${summary.runDate}`,
    `- **Model:** \`${summary.model}\``,
    `- **Score:** **${summary.passed}/${summary.totalCases} PASS (${summary.passRatePercent}%)**`,
    `  - Facts: ${byCategory('fact')}`,
    `  - Must say it does not know: ${byCategory('must_not_know')}`,
    `  - Tricky: ${byCategory('tricky')}`,
    `- **Total tokens:** ${summary.totalTokens.toLocaleString()} (in ${summary.inputTokens.toLocaleString()} · out ${summary.outputTokens.toLocaleString()} · think ${summary.thinkingTokens.toLocaleString()})`,
    `- **Total estimated cost:** $${summary.totalCostUsd.toFixed(6)} (avg $${summary.avgCostPerQueryUsd.toFixed(6)} / query)`,
    `- **Average latency:** ${summary.avgTimeMs} ms / query`,
    '',
    '## Failures',
    '',
  ];

  if (failedRows.length === 0) {
    mdLines.push('None — all 30 test cases passed.');
  } else {
    for (const f of failedRows) {
      mdLines.push(
        `- **#${f.id} (${f.category}) — ${f.question}**`,
        `  - **Expected:** ${f.expected}`,
        `  - **Actual:** ${f.actualAnswer}`,
        `  - **Reasons:** ${f.failureReasons.join('; ')}`
      );
    }
  }

  mdLines.push(
    '',
    '## Detailed Results',
    '',
    '| # | Category | Question | Expected | Actual Answer | Source Page | Tokens (In / Out / Think) | Cost ($) | Time (ms) | Result |',
    '| ---: | --- | --- | --- | --- | --- | --- | ---: | ---: | --- |'
  );

  for (const r of rows) {
    const pages = r.sourcePages.length > 0 ? r.sourcePages.map((p) => `p.${p}`).join(', ') : '—';
    mdLines.push(
      `| ${r.id} | ${r.category} | ${escapeMdCell(r.question)} | ${escapeMdCell(r.expected)} | ${escapeMdCell(r.actualAnswer)} | ${pages} | ${r.inputTokens} / ${r.outputTokens} / ${r.thinkingTokens} | $${r.estimatedCostUsd.toFixed(6)} | ${r.timeMs} | **${r.pass ? 'PASS' : 'FAIL'}** |`
    );
  }

  fs.writeFileSync(path.join(evalDir, 'REPORT.md'), mdLines.join('\n') + '\n', 'utf8');
  console.log('\nEVAL_SUMMARY:', JSON.stringify(summary));
}

main().catch((err) => {
  console.error('Eval run failed:', err);
  process.exit(1);
});
