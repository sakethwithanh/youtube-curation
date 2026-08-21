// Cold-start training data. Edit these lists in the options page.

export const DEFAULT_POSITIVE = [
  // Gen AI / ML engineering
  'transformer architecture explained attention mechanism',
  'building a neural network from scratch in python',
  'llm fine tuning lora qlora tutorial',
  'diffusion models explained the math',
  'reinforcement learning from human feedback rlhf deep dive',
  'mechanistic interpretability sparse autoencoders',
  'paper walkthrough attention is all you need',
  'cuda kernel optimisation for inference',
  'retrieval augmented generation architecture tradeoffs',
  'mixture of experts routing explained',
  'vector database internals hnsw index',
  'distributed training data parallel tensor parallel',
  'model quantisation int4 gptq awq explained',
  'agent evaluation harness benchmark design',
  // Philosophy
  'philosophy of mind consciousness hard problem',
  'stoicism marcus aurelius meditations lecture',
  'epistemology what can we know justified belief',
  'kant critique of pure reason explained',
  'nietzsche will to power genealogy of morals',
  'ethics trolley problem utilitarianism deontology',
  'phenomenology husserl heidegger being and time',
  'free will determinism compatibilism debate',
  'wittgenstein language games private language',
  'existentialism sartre camus absurdism',
  // General learning / depth
  'university lecture series full course',
  'how it actually works engineering breakdown',
  'mathematics proof intuition linear algebra',
  'systems design deep dive distributed systems',
  'economics explained monetary policy inflation',
  'history documentary primary sources analysis',
  'long form interview researcher scientist',
  'physics quantum mechanics lecture derivation',
  'compiler design type systems explained',
  'operating systems memory management internals'
];

export const DEFAULT_NEGATIVE = [
  'reaction video i watched this',
  'prank gone wrong hilarious',
  'daily vlog my morning routine',
  'drama channel exposed gossip tea',
  'unboxing haul review sponsored',
  'top 10 fails compilation funny moments',
  'tier list ranking every character',
  'gameplay walkthrough part 47 no commentary',
  'asmr relaxing sounds sleep',
  'celebrity interview red carpet',
  'roast diss track beef',
  'cringe compilation try not to laugh',
  'you wont believe what happened next shocking',
  '24 hours challenge inside a box',
  'i spent 50000 dollars on this',
  'official trailer teaser first look',
  'official music video lyrics',
  'cricket football match highlights',
  'movie explained in 10 minutes recap',
  'shorts viral trending meme',
  'get rich quick passive income side hustle',
  'day in the life of a software engineer aesthetic',
  'crypto pump next 100x altcoin gem',
  'motivational speech edit gym phonk',
  'news debate panel shouting prime time',
  'astrology horoscope prediction',
  'sneak peek episode recap season finale reaction'
];

export const DEFAULT_SETTINGS = {
  enabled: true,

  // Ranking, not gating. There is no score at which a video is removed.
  reorder: true,            // move strong cards up, weak cards to the end
  promoteFraction: 0.25,    // top quarter of a batch is marked "for you"
  demoteFraction: 0.35,     // bottom third is moved to the end of the feed
  exploreRate: 0.15,        // share of cards shown high despite low confidence

  // The gate: one question, on click.
  gateMode: 'all',          // 'all' | 'off'

  // Forward verdicts into YouTube's own 3-dot menu, so YouTube's algorithm
  // learns too. YouTube has no positive item, hence nativeInterested is opt-in
  // and writes to Watch later, a real playlist.
  nativeFeedback: true,
  nativeInterested: 'none', // 'none' | 'watchLater'
  menuLabels: null,         // { notInterested: [...], dontRecommend: [...] } for non-English YouTube

  // The only removals in the system, and both are your rules.
  hideShorts: true,
  channelBlock: [],
  channelAllow: [],

  // Display
  theme: 'auto',            // 'auto' | 'dark' | 'light'
  showBanner: true,
  showScores: false,        // score + confidence badge, for tuning

  // Groq: substance score and semantic tags in one call
  scorer: 'hybrid',         // 'hybrid' | 'local'
  groqKey: '',
  groqModel: 'llama-3.1-8b-instant',
  groqBatchSize: 20,
  groqLabelWeight: 0.5,     // how hard Groq's score trains the local text model

  topics: null              // null = DEFAULT_TOPICS from lib/topics.js
};

// Single-token seeds. Phrase seeds alone leave most vocabulary at weight zero,
// so an unseen title collapses to the bias. These give the common signal words
// a direct weight each.
export const DEFAULT_POSITIVE_TOKENS = [
  'lecture','lectures','course','seminar','tutorial','derivation','proof','theorem',
  'explained','intuition','walkthrough','deep','dive','internals','architecture',
  'fundamentals','principles','theory','analysis','critique','argument','dialectic',
  'transformer','attention','embedding','tokenizer','gradient','backpropagation',
  'optimizer','quantization','quantisation','inference','finetuning','fine','tuning',
  'lora','rlhf','diffusion','autoencoder','interpretability','benchmark','eval',
  'kernel','compiler','distributed','concurrency','algorithm','complexity',
  'philosophy','philosophical','metaphysics','epistemology','ontology','ethics',
  'consciousness','phenomenology','existentialism','stoicism','determinism',
  'kant','hegel','nietzsche','wittgenstein','heidegger','spinoza','hume','aristotle',
  'plato','descartes','chalmers','dennett','popper','kuhn',
  'paper','arxiv','research','researcher','professor','phd','thesis','mathematics',
  'linear','algebra','calculus','probability','statistics','physics','quantum',
  'economics','monetary','macroeconomics','history','historian','primary','source',
  'documentary','interview','conversation','debate','masterclass','workshop',
  'mit','ocw','stanford','berkeley','harvard','oxford','cambridge','caltech',
  'introduction','algorithms','machine','learning','neural','networks','systems',
  'design','implementation','scratch','build','building','compiler','interpreter',
  'formal','proofs','rigorous','notes','textbook','chapter','module','unit',
  'nlp','vision','transformers','attention','tokens','scaling','laws','emergence',
  'agents','evaluation','alignment','reasoning','distillation','pretraining'
];

export const DEFAULT_NEGATIVE_TOKENS = [
  'reaction','reacting','reacts','react','vlog','vlogs','prank','pranks','drama',
  'exposed','exposing','tea','gossip','beef','roast','roasting','diss','cringe',
  'unboxing','haul','giveaway','challenge','challenges','compilation','fails',
  'moments','tierlist','tier','ranking','ranked','top','best','worst','ultimate',
  'shocking','insane','crazy','unbelievable','wont','wouldnt','shouldnt','literally',
  'gone','wrong','hours','minutes','days','spent','tried','trying','testing',
  'mrbeast','beast','viral','trending','meme','memes','shorts','edit','edits',
  'gameplay','gaming','gamer','speedrun','walkthrough_gaming','noob','pro',
  'highlights','goals','wickets','innings','match','tournament','esports',
  'trailer','teaser','clip','clips','scene','scenes','recap','ending','spoiler',
  'season','episode','finale','netflix','mcu','anime','manga',
  'song','songs','lyrics','remix','mashup','cover','phonk','aesthetic','asmr',
  'crypto','bitcoin','altcoin','pump','moon','100x','1000x','passive','income',
  'hustle','grind','millionaire','rich','money','luxury','lifestyle','routine',
  'motivation','motivational','mindset','manifest','astrology','horoscope','zodiac',
  'celebrity','bollywood','hollywood','actress','actor','couple','breakup','wedding',
  'shocked','reacted','omg','wtf','lol','funny','hilarious','satisfying','oddly',
  'movie','movies','film','films','trailer2','sneak','peek','blooper','deleted',
  'girlfriend','boyfriend','husband','wife','family','mom','dad','sister','brother',
  'shopping','food','eating','mukbang','recipe','restaurant','travel','trip','tour',
  'iphone','samsung','gadget','tech','specs','leak','leaks','rumour','rumor',
  'try','guess','rate','judge','tries','guessing','ranking2','versus','fight','fights'
];
