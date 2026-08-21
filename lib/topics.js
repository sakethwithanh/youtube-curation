/* Topics are the user's own categories.
   They do three jobs:
     1. they are the reason chips in the gate ("what are you here for?")
     2. they tell Groq what this particular user counts as worth watching
     3. picking one as a reason raises that topic's weight for future videos

   Everything here is editable in the options page. */

export const DEFAULT_TOPICS = [
  {
    id: 'genai',
    label: 'Gen AI',
    keywords: [
      'llm', 'transformer', 'attention', 'embedding', 'diffusion', 'gpt', 'claude',
      'gemini', 'llama', 'qwen', 'fine-tuning', 'finetuning', 'lora', 'rlhf',
      'quantization', 'quantisation', 'inference', 'interpretability', 'autoencoder',
      'agent', 'agents', 'rag', 'retrieval', 'prompt', 'tokenizer', 'gradient',
      'neural', 'training', 'benchmark', 'eval', 'alignment', 'reasoning',
      'pytorch', 'cuda', 'gpu', 'machine learning', 'deep learning'
    ]
  },
  {
    id: 'philosophy',
    label: 'Philosophy',
    keywords: [
      'philosophy', 'philosophical', 'metaphysics', 'epistemology', 'ontology',
      'ethics', 'moral', 'consciousness', 'phenomenology', 'existentialism',
      'stoicism', 'stoic', 'determinism', 'free will', 'nihilism', 'dialectic',
      'kant', 'hegel', 'nietzsche', 'wittgenstein', 'heidegger', 'spinoza',
      'hume', 'aristotle', 'plato', 'descartes', 'chalmers', 'dennett',
      'popper', 'kuhn', 'sartre', 'camus'
    ]
  },
  {
    id: 'computer-science',
    label: 'Computer science',
    keywords: [
      'computer science', 'algorithm', 'algorithms', 'data structure',
      'complexity', 'compiler', 'interpreter', 'type system', 'lambda calculus',
      'turing', 'automata', 'formal methods', 'proof assistant', 'concurrency',
      'operating system', 'kernel', 'database', 'query planner',
      'distributed', 'consensus', 'raft', 'paxos', 'networking', 'protocol',
      'cryptography', 'hashing', 'compression', 'graphics', 'shader', 'simd',
      'assembly', 'bytecode', 'garbage collection', 'rust', 'zig', 'haskell',
      'lisp', 'systems programming', 'low level', 'from scratch', 'rabbit hole',
      'web dev', 'frontend', 'backend', 'devops', 'kubernetes', 'linux'
    ]
  },
  {
    id: 'learning',
    label: 'Learning',
    keywords: [
      'lecture', 'course', 'seminar', 'derivation', 'proof', 'theorem',
      'explained', 'intuition', 'walkthrough', 'deep dive', 'internals',
      'fundamentals', 'first principles', 'mit', 'stanford', 'berkeley',
      'mathematics', 'algebra', 'calculus', 'probability', 'statistics',
      'physics', 'quantum', 'economics', 'history', 'documentary', 'paper',
      'research', 'architecture', 'how it works', 'behind the scenes'
    ]
  }
];

/** Slug a label into a stable id. */
export const toId = (label) =>
  String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) ||
  'topic';

/**
 * Best-matching topic for a video, by keyword hits in title + channel.
 * @returns {{id: string, label: string, hits: number} | null}
 */
export function matchTopic(item, topics) {
  const hay = `${item.title || ''} ${item.channel || ''}`.toLowerCase();
  let best = null;
  for (const t of topics || []) {
    let hits = 0;
    for (const kw of t.keywords || []) {
      const k = String(kw).toLowerCase().trim();
      if (k && hay.includes(k)) hits++;
    }
    if (hits > 0 && (!best || hits > best.hits)) best = { id: t.id, label: t.label, hits };
  }
  return best;
}

/* Topic bias used to live here. It is now superseded by lib/profile.js, which
   learns per-tag and per-channel weights from Interested / Not for me. A topic
   match contributes a fixed MIX.topic term inside rank(); nothing in this file
   scores any more. */
