import { pipeline, env } from '@xenova/transformers';
import path from 'path';
import fs from 'fs';

// Configure Transformers.js cache to local workspace dir
const cacheDir = path.join(process.cwd(), '.cache/transformers');
if (!fs.existsSync(cacheDir)) {
  fs.mkdirSync(cacheDir, { recursive: true });
}
env.cacheDir = cacheDir;

let extractor: any = null;

async function getExtractor() {
  if (!extractor) {
    console.log('[NLP] Loading multilingual embedding model (Xenova/paraphrase-multilingual-MiniLM-L12-v2)...');
    extractor = await pipeline('feature-extraction', 'Xenova/paraphrase-multilingual-MiniLM-L12-v2');
    console.log('[NLP] Model ready.');
  }
  return extractor;
}

/** Simple cosine similarity */
function cosineSimilarity(v1: number[], v2: number[]) {
  let dotProduct = 0;
  let norm1 = 0;
  let norm2 = 0;
  for (let i = 0; i < v1.length; i++) {
    dotProduct += v1[i]! * v2[i]!;
    norm1 += v1[i]! * v1[i]!;
    norm2 += v2[i]! * v2[i]!;
  }
  return dotProduct / (Math.sqrt(norm1) * Math.sqrt(norm2));
}

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const { segments } = body;

  if (!segments || !Array.isArray(segments) || segments.length === 0) {
    throw createError({ statusCode: 400, statusMessage: 'Segments are required for analysis.' });
  }

  try {
    const pipe = await getExtractor();

    // 1. Group segments into blocks of ~15 seconds to reduce embedding overhead
    // and provide enough context for similarity
    const blocks: any[] = [];
    let currentBlock: any = null;

    for (const seg of segments) {
      if (!currentBlock || (seg.timestamp[0] - currentBlock.start > 15)) {
        if (currentBlock) blocks.push(currentBlock);
        currentBlock = {
          text: seg.text,
          start: seg.timestamp[0],
          end: seg.timestamp[1],
        };
      } else {
        currentBlock.text += ' ' + seg.text;
        currentBlock.end = seg.timestamp[1];
      }
    }
    if (currentBlock) blocks.push(currentBlock);

    // 2. Extract features (embeddings) for each block
    console.log(`[NLP] Analyzing ${blocks.length} blocks...`);
    const embeddings = await Promise.all(
      blocks.map(async (block) => {
        const output = await pipe(block.text, { pooling: 'mean', normalize: true });
        return Array.from(output.data) as number[];
      })
    );

    // 3. Smart Clustering for Shorts (Targeting 60-120s)
    const topics: any[] = [];
    let currentTopic: any = {
      blocks: [blocks[0]],
      embedding: embeddings[0],
      start: blocks[0].start,
      end: blocks[0].end,
    };

    const MIN_DURATION = 60; // 1 minute
    const IDEAL_MAX_DURATION = 100; // Target max duration (1m 40s)
    const ABSOLUTE_MAX_DURATION = 120; // Hard limit (2 minutes)
    const SIMILARITY_THRESHOLD = 0.7;

    for (let i = 1; i < blocks.length; i++) {
      const similarity = cosineSimilarity(embeddings[i] as number[], currentTopic.embedding);
      const duration = blocks[i].end - currentTopic.start;

      const fullTextSoFar = currentTopic.blocks.map((b: any) => b.text).join(' ').trim();
      
      // Detect open quotes (standard and smart quotes)
      const quoteCount = (fullTextSoFar.match(/"/g) || []).length;
      const smartQuoteOpenCount = (fullTextSoFar.match(/[“‘«]/g) || []).length;
      const smartQuoteCloseCount = (fullTextSoFar.match(/[”’»]/g) || []).length;
      const isInQuote = (quoteCount % 2 !== 0) || (smartQuoteOpenCount > smartQuoteCloseCount);

      const lastBlockText = currentTopic.blocks[currentTopic.blocks.length - 1].text.trim();
      const gap = blocks[i].start - currentTopic.end;
      
      // Improved sentence end check (handles punctuation inside quotes and longer pauses)
      const isSentenceEnd = /[\\.!?]["'”’»]?$/.test(lastBlockText) || gap > 1.2;
      const isMidSentence = !isSentenceEnd || isInQuote;

      // Group if:
      // 1. It hasn't reached MIN_DURATION yet
      // 2. OR it hasn't reached IDEAL_MAX_DURATION and is similar
      // 3. OR it's mid-sentence or mid-quote, BUT it MUST NOT exceed ABSOLUTE_MAX_DURATION
      let shouldGroup = false;
      if (duration < MIN_DURATION) {
        shouldGroup = true;
      } else if (duration < IDEAL_MAX_DURATION && similarity > SIMILARITY_THRESHOLD) {
        shouldGroup = true;
      } else if (isMidSentence && duration < ABSOLUTE_MAX_DURATION) {
        shouldGroup = true; // allow slight extension to finish sentence/quote, up to absolute max
      }

      if (shouldGroup) {
        currentTopic.blocks.push(blocks[i]);
        currentTopic.end = blocks[i].end;
        // Update centroid
        currentTopic.embedding = currentTopic.embedding.map((v: number, idx: number) => (v + (embeddings[i] as number[])[idx]!) / 2);
      } else {
        topics.push(currentTopic);
        currentTopic = {
          blocks: [blocks[i]],
          embedding: embeddings[i],
          start: blocks[i].start,
          end: blocks[i].end,
        };
      }
    }
    topics.push(currentTopic);

    // 4. Format topics for UI
    const formattedTopics = topics
      .filter(t => (t.end - t.start) >= 30) // Filter out very short noise
      .map((t, idx) => {
        const fullText = t.blocks.map((b: any) => b.text).join(' ');
        const words = fullText.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/);
        const freq: any = {};
        words.forEach((w: string) => {
          // Filter common Indonesian stop words and short words
          const stopWords = ['adalah', 'yang', 'untuk', 'dengan', 'dalam', 'bahwa', 'secara', 'karena', 'sudah', 'telah'];
          if (w.length > 4 && !stopWords.includes(w)) freq[w] = (freq[w] || 0) + 1;
        });

        const topKeywords = Object.entries(freq)
          .sort((a: any, b: any) => b[1] - a[1])
          .slice(0, 3)
          .map(e => e[0]);

        // Attempt to generate a catchy title (Question or Statement)
        let dynamicTitle = '';
        
        // 1. Try to find an actual question in the text
        const questionMatch = fullText.match(/([^.!?\n]+)\?/);
        if (questionMatch && questionMatch[1].trim().split(' ').length < 10) {
          dynamicTitle = questionMatch[0].trim();
        } 
        
        // 2. If no short question, use keywords
        if (!dynamicTitle && topKeywords.length > 0) {
          const firstKW = topKeywords[0];
          if (firstKW) {
            const prefixes = ['Mengapa', 'Apa itu', 'Kisah', 'Tentang', 'Dibalik', 'Fakta', 'Rahasia'];
            const prefix = prefixes[Math.floor(Math.random() * prefixes.length)] || 'Tentang';
            const subject = firstKW.charAt(0).toUpperCase() + firstKW.slice(1);
            dynamicTitle = `${prefix} ${subject}${prefix === 'Mengapa' || prefix === 'Apa itu' ? '?' : ''}`;
          }
        }

        // 3. Fallback to original logic if needed
        if (!dynamicTitle) {
          dynamicTitle = t.blocks[0].text.split(' ').slice(0, 6).join(' ') + '...';
        }

        if (dynamicTitle.length > 60) dynamicTitle = dynamicTitle.substring(0, 57) + '...';

        const duration = t.end - t.start;

        return {
          title: dynamicTitle,
          summary: fullText.substring(0, 150) + '...',
          start: t.start,
          end: t.end,
          duration: Math.round(duration),
          tags: topKeywords.length ? topKeywords : ['Highlight ' + (idx + 1)]
        };
      });

    return { 
      success: true, 
      topics: formattedTopics.slice(0, 12) 
    };

  } catch (error: any) {
    console.error('[NLP Error]:', error);
    throw createError({
      statusCode: 500,
      statusMessage: 'Gagal melakukan analisis topik: ' + error.message,
    });
  }
});

