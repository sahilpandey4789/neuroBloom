// ---------------------------------------------------------------
// lib/agents.js
// The real multi-agent pipeline — now genuinely orchestrated with
// LangChain.js (RunnableSequence chains around ChatGroq), matching
// the architecture named in the project report. Each agent is its
// own prompt + model + parser chain; runPipeline() sequences them.
//
// Pipeline shape:
//   1. retrieveContext()   -> real semantic vector search (lib/vectorStore.js),
//                              not just recency
//   2. emotionAgent()      -> LangChain chain reading THIS entry's tone
//   3. patternAgent()      -> LangChain chain comparing against retrieved history
//   4. interventionAgent() -> LangChain chain producing one CBT-grounded step
// ---------------------------------------------------------------
const { ChatGroq } = require('@langchain/groq');
const { RunnableSequence } = require('@langchain/core/runnables');
const { PromptTemplate } = require('@langchain/core/prompts');
const { StringOutputParser } = require('@langchain/core/output_parsers');

const db = require('./db');
const vectorStore = require('./vectorStore');

const MODEL = 'llama-3.3-70b-versatile';

function requireKey() {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is missing. Add it to your .env file — see README.md.');
  }
}

function getModel(opts = {}) {
  requireKey();
  return new ChatGroq({
    apiKey: process.env.GROQ_API_KEY,
    model: MODEL,
    temperature: opts.temperature ?? 0.6,
    maxTokens: opts.maxTokens ?? 400
  });
}

function parseJsonSafe(raw) {
  const cleaned = raw.replace(/```json|```/g, '').trim();
  return JSON.parse(cleaned);
}

// ---------- Step 1: Semantic Retrieval (real vector RAG) ----------
async function retrieveContext(text, limit = 5) {
  const all = db.getAll();
  return vectorStore.semanticSearch(text, all, limit);
}

// ---------- Step 2: Emotion Agent (LangChain chain) ----------
const emotionPrompt = PromptTemplate.fromTemplate(
  `You are the Emotion Agent inside a mental wellness journaling app.
Read ONLY the entry given (ignore any history). Reply with strict JSON:
{{"label": "short emotion label, 2-4 words", "tone": "one sentence describing the emotional tone", "moodScore": integer 1-10 where 10 is very positive and 1 is very distressed}}
No text outside the JSON.

Entry: {text}`
);

async function emotionAgent(text) {
  const chain = RunnableSequence.from([emotionPrompt, getModel({ temperature: 0.4 }), new StringOutputParser()]);
  const raw = await chain.invoke({ text });
  return parseJsonSafe(raw);
}

// ---------- Step 3: Pattern Agent (LangChain chain, semantic context) ----------
const patternPrompt = PromptTemplate.fromTemplate(
  `You are the Pattern Agent inside a mental wellness journaling app.
Compare the NEW entry against the semantically related past entries below (retrieved by MEANING via
vector similarity, not just recency) and identify whether it reflects a recurring theme or a one-off.
Reply with strict JSON:
{{"isRecurring": boolean, "note": "one sentence explaining what you found, referencing the past entries if relevant"}}
No text outside the JSON.

Retrieved past entries (most semantically similar first):
{history}

New entry:
{text}`
);

async function patternAgent(text, retrieved) {
  const historyText = retrieved.length
    ? retrieved.map((e, i) => `${i + 1}. (similarity ${e.score?.toFixed(2) ?? '—'}) ${e.text}`).join('\n')
    : 'No semantically related past entries yet.';
  const chain = RunnableSequence.from([patternPrompt, getModel({ temperature: 0.5 }), new StringOutputParser()]);
  const raw = await chain.invoke({ history: historyText, text });
  return parseJsonSafe(raw);
}

// ---------- Step 4: Intervention Agent (LangChain chain) ----------
const interventionPrompt = PromptTemplate.fromTemplate(
  `You are the Intervention Agent inside a mental wellness journaling app.
Based on the emotion reading and pattern reading given, suggest ONE small, concrete, CBT-grounded
next step the user can do in under 5 minutes. Be warm but brief, plain language, no clinical jargon,
no diagnosis. If the entry suggests crisis-level distress (self-harm, suicidal ideation, hopelessness
about being alive), instead gently and clearly point them toward reaching out to a real helpline or
trusted person right now, and set "isCrisis": true.
Reply with strict JSON:
{{"suggestion": "the concrete step or crisis guidance, 1-3 sentences", "isCrisis": boolean}}
No text outside the JSON.

Entry: {text}
Emotion reading: {emotionLabel} — {emotionTone}
Pattern reading: {patternNote}`
);

async function interventionAgent(text, emotion, pattern) {
  const chain = RunnableSequence.from([interventionPrompt, getModel({ temperature: 0.5 }), new StringOutputParser()]);
  const raw = await chain.invoke({
    text,
    emotionLabel: emotion.label,
    emotionTone: emotion.tone,
    patternNote: pattern.note
  });
  return parseJsonSafe(raw);
}

// ---------- Orchestration ----------
// This is the LangChain-orchestrated sequence: retrieval -> emotion -> pattern -> intervention.
// The embedding computed here is returned so server.js can persist it on the saved entry
// (local mode) and/or index it in Pinecone (managed mode) once the entry has a real id.
async function runPipeline(text) {
  const [retrieved, embedding] = await Promise.all([retrieveContext(text, 5), vectorStore.embed(text)]);
  const emotion = await emotionAgent(text);
  const pattern = await patternAgent(text, retrieved);
  const intervention = await interventionAgent(text, emotion, pattern);

  return {
    retrieval: {
      count: retrieved.length,
      matches: retrieved.map((r) => ({ text: r.text, score: r.score }))
    },
    emotion,
    pattern,
    intervention,
    embedding
  };
}

// ---------- Streaming Companion Agent (real-time reply, pushed via Socket.io) ----------
// Streams raw text chunks straight from Groq as they're generated — this is what
// server.js relays over a socket connection for the live "typing" effect in the UI.
async function* companionAgentStream(text, emotion, pattern, intervention) {
  requireKey();
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: MODEL,
      stream: true,
      temperature: 0.75,
      max_tokens: 220,
      messages: [
        {
          role: 'system',
          content:
            'You are the warm, human-sounding voice of a mental wellness journaling app. ' +
            'You just read someone\'s journal entry and the internal analysis of it. ' +
            'Write a short, genuine, spoken-out-loud-feeling reply directly to them (2-4 sentences) — ' +
            'like a caring friend who actually understood what they wrote, not a bot summarizing. ' +
            'No bullet points, no headers, no "as an AI". Just talk to them.'
        },
        {
          role: 'user',
          content: `Their entry: "${text}"\nEmotion read: ${emotion.label} — ${emotion.tone}\nPattern read: ${pattern.note}\nSuggested step: ${intervention.suggestion}`
        }
      ]
    })
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Groq stream error (${res.status}): ${errText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') return;
      try {
        const json = JSON.parse(payload);
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch (e) {
        // skip malformed chunk
      }
    }
  }
}

// ---------- Weekly Reflection Agent ----------
async function weeklyReflectionAgent(entries) {
  if (entries.length === 0) {
    return { narrative: 'No entries yet this week — write a few and check back here.', theme: null };
  }
  const entryText = entries
    .map((e, i) => `${i + 1}. (${e.createdAt.slice(0, 10)}, mood score ${e.moodScore ?? '—'}/10) ${e.text}`)
    .join('\n');

  const reflectionPrompt = PromptTemplate.fromTemplate(
    `You are a reflective writing agent inside a mental wellness app.
Given a list of someone's recent journal entries, write a short second-person narrative (4-6 sentences)
that connects the dots across entries — like a gentle, honest recap of their week, not a list.
Notice genuine shifts or throughlines if there are any. Warm but truthful, no toxic positivity.
Reply with strict JSON: {{"narrative": "the recap text", "theme": "one short phrase naming the week's throughline"}}. No text outside JSON.

Entries:
{entryText}`
  );
  const chain = RunnableSequence.from([reflectionPrompt, getModel({ temperature: 0.65 }), new StringOutputParser()]);
  const raw = await chain.invoke({ entryText });
  return parseJsonSafe(raw);
}

module.exports = { runPipeline, retrieveContext, companionAgentStream, weeklyReflectionAgent };
