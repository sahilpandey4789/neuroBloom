// ---------------------------------------------------------------
// lib/vectorStore.js
// Real semantic vector store — works out of the box, no external
// account required. Uses @xenova/transformers to compute sentence
// embeddings LOCALLY inside this Node process (all-MiniLM-L6-v2),
// then cosine similarity search over those embeddings. This is
// genuine retrieval-by-meaning, not just "last 5 entries."
//
// Want managed Pinecone instead (as named in the original report)?
// Just set PINECONE_API_KEY + PINECONE_INDEX in .env — this module
// automatically switches to Pinecone for storage/search, same
// interface, zero changes anywhere else in the app.
// ---------------------------------------------------------------

let embedderPromise = null;
function getEmbedder() {
  if (!embedderPromise) {
    // @xenova/transformers is ESM-only; dynamic import works fine from CJS.
    embedderPromise = import('@xenova/transformers').then(({ pipeline }) =>
      pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2')
    );
  }
  return embedderPromise;
}

async function embed(text) {
  const model = await getEmbedder();
  const output = await model(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}

function cosineSim(a, b) {
  // Vectors are already L2-normalized above, so the dot product IS the cosine similarity.
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

// ---------- Optional Pinecone backend ----------
let pineconeIndexPromise = null;
function getPineconeIndex() {
  if (!process.env.PINECONE_API_KEY || !process.env.PINECONE_INDEX) return Promise.resolve(null);
  if (!pineconeIndexPromise) {
    pineconeIndexPromise = import('@pinecone-database/pinecone').then(({ Pinecone }) => {
      const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
      return pc.index(process.env.PINECONE_INDEX);
    });
  }
  return pineconeIndexPromise;
}

// Call after an entry is saved (has a real id) to index it for future retrieval.
async function indexEntry(id, text, vector) {
  const index = await getPineconeIndex();
  if (!index) return; // local mode: the embedding is already stored on the entry itself (see db.js)
  await index.upsert([{ id: String(id), values: vector, metadata: { text } }]);
}

// candidates: local entries array (each may have an `embedding` field) — used only in local mode.
async function semanticSearch(queryText, candidates, topK = 5) {
  const index = await getPineconeIndex();
  const queryVector = await embed(queryText);

  if (index) {
    const result = await index.query({ vector: queryVector, topK, includeMetadata: true });
    return (result.matches || []).map((m) => ({ id: m.id, score: m.score, text: m.metadata?.text || '' }));
  }

  return candidates
    .filter((c) => Array.isArray(c.embedding))
    .map((c) => ({ id: c.id, text: c.text, score: cosineSim(queryVector, c.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

module.exports = { embed, indexEntry, semanticSearch };
