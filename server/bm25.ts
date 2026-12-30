import { KNOWLEDGE_CHUNKS, type KnowledgeChunk } from './knowledge.js';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'do', 'does',
  'for', 'from', 'had', 'has', 'have', 'he', 'her', 'his', 'how', 'i', 'if',
  'in', 'into', 'is', 'it', 'its', 'me', 'my', 'no', 'not', 'of', 'on', 'or',
  'our', 'out', 'she', 'so', 'some', 'tell', 'than', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'to', 'up', 'us', 'was',
  'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with',
  'you', 'your',
]);

const K1 = 1.5;
const B = 0.75;

export function tokenizeForBm25(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

interface IndexedChunk {
  chunk: KnowledgeChunk;
  length: number;
  termFreqs: Map<string, number>;
}

const INDEXED_CHUNKS: IndexedChunk[] = KNOWLEDGE_CHUNKS.map((chunk) => {
  // Weight section title slightly higher by including it twice
  const tokens = tokenizeForBm25(`${chunk.section} ${chunk.section} ${chunk.content}`);
  const termFreqs = new Map<string, number>();
  for (const token of tokens) {
    termFreqs.set(token, (termFreqs.get(token) ?? 0) + 1);
  }
  return {
    chunk,
    length: tokens.length,
    termFreqs,
  };
});

const DOC_COUNT = INDEXED_CHUNKS.length;
const AVG_DOC_LEN =
  INDEXED_CHUNKS.reduce((sum, doc) => sum + doc.length, 0) / Math.max(DOC_COUNT, 1);

const DOC_FREQS = new Map<string, number>();
for (const doc of INDEXED_CHUNKS) {
  for (const term of doc.termFreqs.keys()) {
    DOC_FREQS.set(term, (DOC_FREQS.get(term) ?? 0) + 1);
  }
}

export interface RetrievedChunk {
  chunk: KnowledgeChunk;
  score: number;
}

export function searchChunksBM25(query: string, topK = 4): RetrievedChunk[] {
  const queryTerms = tokenizeForBm25(query);
  if (queryTerms.length === 0) return [];

  const uniqueTerms = Array.from(new Set(queryTerms));
  const scored: RetrievedChunk[] = [];

  for (const doc of INDEXED_CHUNKS) {
    let score = 0;

    for (const term of uniqueTerms) {
      const tf = doc.termFreqs.get(term) ?? 0;
      if (tf === 0) continue;

      const df = DOC_FREQS.get(term) ?? 0;
      const idf = Math.log(1 + (DOC_COUNT - df + 0.5) / (df + 0.5));
      const numerator = tf * (K1 + 1);
      const denominator = tf + K1 * (1 - B + B * (doc.length / AVG_DOC_LEN));
      score += idf * (numerator / denominator);
    }

    if (score > 0) {
      scored.push({ chunk: doc.chunk, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
