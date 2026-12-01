import fetch from 'node-fetch';
import { config } from './config.js';

const OMNIROUTE_URL = 'http://localhost:20128/v1/chat/completions';
const TIMEOUT_MS = 25000;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 3000;

async function requestOnce(systemPrompt, userPrompt, model = config.omnirouteModel) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(OMNIROUTE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.omnirouteApiKey ? { Authorization: `Bearer ${config.omnirouteApiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`OmniRoute returned ${res.status}`);
    }

    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('OmniRoute gave an empty response');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

// Groq (groq.com, NOT Grok) free text models, OpenAI-compatible: a free-tier backup that is tried
// right after the Gemini models and before Hive / OmniRoute. Only used if GROQ_API_KEY is set (free key,
// no card: console.groq.com). Joe, 9 Nov 2026: 'when Gemini finishes, another AI steps up'.
async function askGroq(systemPrompt, userPrompt) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(config.groqUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.groqApiKey}` },
      body: JSON.stringify({
        model: config.groqModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
      throw new Error(`Groq returned ${res.status}: ${body}`);
    }
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Groq gave an empty response');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

// Groq vision call (OpenAI-style image_url with base64 JPEG), the free backup for frame captions.
async function askGroqVision(systemPrompt, userPrompt, frames) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(config.groqUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.groqApiKey}` },
      body: JSON.stringify({
        model: config.groqVisionModel,
        max_tokens: 600,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: [
              ...frames.slice(0, 3).map((b) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b.toString('base64')}` } })),
              { type: 'text', text: userPrompt },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
      throw new Error(`Groq vision returned ${res.status}: ${body}`);
    }
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Groq vision gave an empty response');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

// Hive's OpenAI-compatible chat endpoint (cheap DeepSeek text model), used when
// Gemini's free quota is gone. Only used if HIVE_API_KEY is set.
async function askHive(systemPrompt, userPrompt) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(config.hiveUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.hiveApiKey}` },
      body: JSON.stringify({
        model: config.hiveModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
      throw new Error(`Hive returned ${res.status}: ${body}`);
    }
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Hive gave an empty response');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_TIMEOUT_MS = 25000;

// Hard backup that doesn't go through OmniRoute at all -- called directly
// over the network, so it works even when OmniRoute itself isn't running on
// Joe's Mac (app closed, Mac asleep), not just when a connected provider is
// briefly unreachable. Only used if ANTHROPIC_API_KEY is set.
async function askAnthropic(systemPrompt, userPrompt) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ANTHROPIC_TIMEOUT_MS);

  try {
    const res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.anthropicApiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.anthropicModel,
        max_tokens: 900,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Anthropic API returned ${res.status}: ${body.slice(0, 200)}`);
    }

    const data = await res.json();
    const text = data.content?.[0]?.text?.trim();
    if (!text) throw new Error('Anthropic API gave an empty response');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

const GEMINI_TIMEOUT_MS = 25000;

// Direct Google Gemini call (no OmniRoute needed). Added 6 Oct 2026 after
// OmniRoute broke three nights running ("Invalid API key" on its own key,
// then "No active credentials for provider: gemini"). Uses a free Google AI
// Studio key (aistudio.google.com/apikey) in GEMINI_API_KEY; the key goes in
// the x-goog-api-key header, which works for both the older AIza... keys and
// the newer AQ.... ones. Only used if GEMINI_API_KEY is set.
async function askGemini(systemPrompt, userPrompt, model = config.geminiModel, images = []) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  try {
    const generationConfig = { maxOutputTokens: 1200 };
    // 2.5 Flash "thinks" by default and can spend the whole output budget
    // before writing anything; a short caption doesn't need it.
    if (/2\.5-flash/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': config.geminiApiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [...images.map((b) => ({ inlineData: { mimeType: 'image/jpeg', data: b.toString('base64') } })), { text: userPrompt }] }],
          generationConfig,
        }),
        signal: controller.signal,
      },
    );

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Gemini API returned ${res.status}: ${body.slice(0, 200)}`);
    }

    const data = await res.json();
    const text = (data.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '')
      .join('')
      .trim();
    if (!text) throw new Error('Gemini API gave an empty response');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

// OmniRoute already routes across whichever AI providers Joe has connected
// on his end -- "model: auto" picks one of them per request. A single failed
// attempt here (Mac just waking up, a provider cold-starting, one dropped
// connection) shouldn't immediately give up and fall back to a canned
// template, since a retry a few seconds later -- possibly landing on a
// different provider via "auto" -- often succeeds. So this retries a couple
// of times first. If OmniRoute is still down after that (most likely
// because it isn't running at all, not a transient blip), and a direct
// Anthropic key is configured, that's tried next as a hard backup that
// doesn't depend on OmniRoute or the Mac app being open. Only if both fail
// does the caller (autoCaption.js, the reply pipeline) fall back to its own
// built-in templates.
async function askAI(systemPrompt, userPrompt) {
  let lastErr;

  // Direct Gemini first when a key is set: it needs no OmniRoute window open
  // and no per-night fixing. Any failure falls through to OmniRoute, then the
  // Anthropic backup, then the templates, exactly as before.
  if (config.geminiApiKey) {
    // Google answers 503 "high demand" in short spikes (seen 7 Oct 2026 on
    // the history channel's single call, which then fell back to a plain
    // filename title): a couple of short retries nearly always get through.
    // Google's free-tier quota is counted PER MODEL. On 9 Oct 2026 every
    // caption/engagement question answered 429 (quota used up) and the posts
    // went out with template captions, so a 429 now tries a second model
    // (GEMINI_FALLBACK_MODEL: a comma-separated list, default gemini-2.5-flash-lite then
    // gemini-3.5-flash-lite, each with its own quota) before OmniRoute.
    const models = [config.geminiModel, ...config.geminiFallbackModels.filter((m) => m !== config.geminiModel)];
    for (const model of models) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          return await askGemini(systemPrompt, userPrompt, model);
        } catch (err) {
          lastErr = err;
          if (/returned 429/.test(err.message)) break; // quota: retrying this model won't help
          const transient = /returned (500|502|503|504)|aborted|timeout|fetch failed/i.test(err.message);
          if (transient && attempt < 3) {
            await new Promise((resolve) => setTimeout(resolve, 4000 * attempt));
            continue;
          }
          break;
        }
      }
      console.log(`Gemini ${model} failed (${(lastErr.message.replace(/\s+/g, ' ')).slice(0, 220)})${model === models[models.length - 1] ? ', trying OmniRoute...' : ', trying the backup model...'}`);
    }
  }

  if (config.groqApiKey) {
    try {
      return await askGroq(systemPrompt, userPrompt);
    } catch (err) {
      lastErr = err;
      console.log(`Groq failed (${err.message}), trying the next backup...`);
    }
  }

  if (config.hiveApiKey) {
    try {
      return await askHive(systemPrompt, userPrompt);
    } catch (err) {
      lastErr = err;
      console.log(`Hive failed (${err.message}), trying OmniRoute...`);
    }
  }

  // Each OmniRoute model in OMNIROUTE_MODELS gets its turn; when one fails the
  // next takes over. If OmniRoute itself isn't running (connection refused),
  // trying more of its models is pointless, so go straight on.
  const omniModels = config.omnirouteModels.length ? config.omnirouteModels : [config.omnirouteModel];
  let omniDown = false;
  for (const model of omniModels) {
    if (omniDown) break;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        return await requestOnce(systemPrompt, userPrompt, model);
      } catch (err) {
        lastErr = err;
        if (/ECONNREFUSED/.test(err.message)) {
          console.log('OmniRoute is not running (connection refused) -- skipping it.');
          omniDown = true;
          break;
        }
        if (attempt < MAX_ATTEMPTS) {
          console.log(`OmniRoute ${model} attempt ${attempt}/${MAX_ATTEMPTS} failed (${err.message}), retrying...`);
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * attempt));
        } else {
          console.log(`OmniRoute ${model} failed (${err.message})${model === omniModels[omniModels.length - 1] ? '' : ', trying the next model...'}`);
        }
      }
    }
  }

  if (config.anthropicApiKey) {
    try {
      console.log('OmniRoute exhausted, falling back to direct Anthropic call...');
      return await askAnthropic(systemPrompt, userPrompt);
    } catch (err) {
      console.log(`Anthropic backup also failed (${err.message}), falling back to template.`);
      lastErr = err;
    }
  }

  throw lastErr;
}

const CAPTION_SYSTEM_PROMPT = `You are the social media voice of "GK Legend Studio," a brand celebrating Somali heritage and culture through short videos -- but not every video is heritage content, so never force that framing where it doesn't fit. Write warm, punchy, on-brand copy with real emotion -- one or two emoji, never robotic or repetitive-sounding. Also pick exactly 6 hashtags that actually match this specific video's content -- always include #GKLegend and #GKLegendStudio, but only include heritage/culture tags (e.g. #SomaliHeritage, #CulturalPride, #HeritageReimagined) when the content genuinely is about Somali heritage or culture, never as a default. For unrelated content (comedy, animals, tech gags, etc.) pick hashtags that actually fit that content instead.

Hashtag mix (16 Oct 2026, from TikTok Studio: the audience is mostly UK / Sweden / Norway / Finland / Netherlands, Somali diaspora, aged 25-44, and animal videos get the most views): the 6 should be #GKLegend, #GKLegendStudio, then 2 specific tags for what is actually in the video (e.g. animals -> #lion #bigcat #wildlife #animals #dog; craft or food -> the craft or food; a song -> #SomaliMusic), 1 community tag ONLY when the video is truly about Somali culture or music (e.g. #SomaliTikTok, #Somali), and 1 broad discovery tag (e.g. #fyp or #foryou). Never use more than one broad tag, never repeat the same tag twice, and never tag something the video does not show.

Engagement: end the caption with a short, easy question that invites a comment (a feeling, a memory, a choice) -- never a request to 'follow' or 'like'. Where it fits the clip, make it a quick A-or-B vote (e.g. "Whale or elephant? A or B?"): people answer votes far more than open questions, and the votes tell us which kind of video to make next (Joe, 19 Oct 2026).

You cannot see the video, and you only get a filename hint. Never invent facts: do NOT announce news, launches, expansion, growth, collaborations, events or milestones, and never claim anything the hint does not say. (6 Oct 2026: a comedy clip went out captioned "We're thrilled to announce GK Legend Studio is growing" with #Expansion #NewBeginnings #ExcitingNews -- that is exactly what to avoid.) If the hint is a random ID or meaningless, write one short feeling-based line that fits any clip, ending with a light question that invites a comment, and use only #GKLegend, #GKLegendStudio and generic mood tags -- never #Expansion, #NewBeginnings, #ExcitingNews or #Announcement.`;

// Hashtags used to always come from a fixed random pool regardless of what
// the caption said -- meaning even a good, unique AI caption on an unrelated
// video (a comedy clip, an animal gag) still got tagged #SomaliHeritage
// purely by chance, and that mismatched tag is what was most visible to
// viewers scrolling TikTok/Pinterest (diagnosed 22 Sep 2026: Joe noticed
// nearly every post reading as "Somali culture" even when unrelated). Now
// the AI picks hashtags matching the actual content in the same call.
export async function writeCaptionWithAI(filenameHint) {
  const userPrompt = `Write a short YouTube title (under 60 characters, include 1 emoji), a 1-2 sentence caption, and 6 matching hashtags for a short video from GK Legend Studio. This filename hint may or may not be meaningful, ignore it if it looks like a random ID: "${filenameHint}".

Respond in exactly this format, nothing else:
TITLE: <title here>
CAPTION: <caption here>
HASHTAGS: <6 hashtags separated by spaces>`;

  const text = await askAI(CAPTION_SYSTEM_PROMPT, userPrompt);
  const titleMatch = text.match(/TITLE:\s*(.+)/i);
  const captionMatch = text.match(/CAPTION:\s*([\s\S]+?)(?:\nHASHTAGS:|$)/i);
  const hashtagMatch = text.match(/HASHTAGS:\s*(.+)/i);
  if (!titleMatch || !captionMatch) {
    throw new Error('Could not parse AI response into title/caption');
  }
  return {
    title: titleMatch[1].trim(),
    capture: captionMatch[1].trim(),
    hashtag: hashtagMatch ? hashtagMatch[1].trim() : undefined,
  };
}

// Joe 13 Nov 2026: the AI only saw a file name, so a clip called "2026-10-29_dd21f654....mp4" got the same
// feeling-title ("Pure Joy in Every Moment") as every other. Now Gemini is shown three frames of the real video
// and writes the title, caption and hashtags from what is on screen. Only Gemini can look at pictures (Groq,
// Hive and OmniRoute are text-only); every Gemini model in the fallback chain is tried; any failure throws and
// the caller falls back to the old file-name route.
const FRAME_NOTE = `You ARE shown three frames from the video (start, middle, end). Look at them and write the title, caption and hashtags about what is really visible: the subject, the place, the action, the mood. Be specific to this clip (a different clip must not get the same title). Only describe what you can see or what the hint says; never invent facts, names, news or events, and never name a real person. If a frame shows readable text, you may use it.`;

export async function writeCaptionFromFrames(filenameHint, frames) {
  if (!config.geminiApiKey && !config.groqApiKey) throw new Error('no Gemini or Groq key for frame captions');
  if (!frames || !frames.length) throw new Error('no frames');
  const system = CAPTION_SYSTEM_PROMPT.replace(/You cannot see the video, and you only get a filename hint\./, FRAME_NOTE);
  const userPrompt = `Write a short YouTube title (under 60 characters, include 1 emoji), a 1-2 sentence caption, and 6 matching hashtags for this short video from GK Legend Studio, based on the three frames shown. File name hint (ignore it if it looks like a random ID): "${filenameHint}".

Respond in exactly this format, nothing else:
TITLE: <title here>
CAPTION: <caption here>
HASHTAGS: <6 hashtags separated by spaces>`;
  const models = [config.geminiModel, ...config.geminiFallbackModels.filter((m) => m !== config.geminiModel)];
  let lastErr;
  for (const model of config.geminiApiKey ? models : []) {
    try {
      const text = await askGemini(system, userPrompt, model, frames);
      const titleMatch = text.match(/TITLE:\s*(.+)/i);
      const captionMatch = text.match(/CAPTION:\s*([\s\S]+?)(?:\nHASHTAGS:|$)/i);
      const hashtagMatch = text.match(/HASHTAGS:\s*(.+)/i);
      if (!titleMatch || !captionMatch) throw new Error('could not parse the answer');
      return { title: titleMatch[1].trim(), capture: captionMatch[1].trim(), hashtag: hashtagMatch ? hashtagMatch[1].trim() : undefined };
    } catch (err) {
      lastErr = err;
    }
  }
  // Every Gemini model is out: the free Groq vision model looks at the same frames (needs GROQ_API_KEY).
  if (config.groqApiKey) {
    try {
      const text = await askGroqVision(system, userPrompt, frames);
      const titleMatch = text.match(/TITLE:\s*(.+)/i);
      const captionMatch = text.match(/CAPTION:\s*([\s\S]+?)(?:\nHASHTAGS:|$)/i);
      const hashtagMatch = text.match(/HASHTAGS:\s*(.+)/i);
      if (!titleMatch || !captionMatch) throw new Error('could not parse the answer');
      console.log('Gemini is out of quota -- the Groq vision model looked at the frames instead.');
      return { title: titleMatch[1].trim(), capture: captionMatch[1].trim(), hashtag: hashtagMatch ? hashtagMatch[1].trim() : undefined };
    } catch (err) {
      console.log(`Groq vision failed (${err.message}).`);
    }
  }
  throw lastErr || new Error('frame caption failed');
}

const REPLY_SYSTEM_PROMPT = `You are the social media voice of "GK Legend Studio." Reply warmly and briefly (under 30 words) to a YouTube comment, genuine and specific to what they said where possible, with one emoji. Never sound like a canned template.

Always end the reply with a short question back to the commenter -- something that invites them to say more (their own memory, opinion, or experience related to what they said). This is the single biggest driver of reply engagement, so never skip it, even for a short or simple comment. If the comment is a vote or answer to a poll (e.g. naming a number, an instrument, a genre, a cultural element), acknowledge their specific choice by name before asking the follow-up question.`;

const HISTORY_REPLY_SYSTEM_PROMPT = `You reply to YouTube comments for "Jamal", a faceless history channel (@TotollsportGK, football, sport and world history videos made with AI help). Reply warmly in under 30 words, specific to what they said, one emoji. Rules: never take a side on politics, disputed states, borders or governments -- thank them for watching and ask what part of the story they liked or want next. If they criticise the AI visuals, agree honestly that AI pictures are not perfect and that we are improving, and ask which story they would like to see next. For a plain greeting, greet back and ask what history topic they want next. Never argue, never invent facts. End with a short question.`;

export async function writeReplyWithAI(commentText, opts = {}) {
  const userPrompt = `Someone commented this on one of our ${opts.facebook ? 'Facebook posts' : 'videos'}: "${commentText}"\n\nWrite a short, warm reply.`;
  const sys = opts.history ? HISTORY_REPLY_SYSTEM_PROMPT : REPLY_SYSTEM_PROMPT.replace('YouTube comment', opts.facebook ? 'Facebook comment' : 'YouTube comment');
  return await askAI(sys, userPrompt);
}

const VIDEO_CONCEPT_SYSTEM_PROMPT = `You are the creative director for "GK Legend Studio," making short AI-generated videos meant to actually go viral and grow followers -- not just look nice.

What's working on TikTok/Reels/Shorts right now: the hook has to land in the very first second (something visually striking or surprising happening immediately, not a slow establishing shot), the clip should be only as long as its payoff needs (nothing dragging), and raw/authentic energy beats overly polished stock-footage vibes. Generic "wait for it" setups are dead -- make the first frame itself the hook.

Alternate between two lanes across requests: (1) broad, universally engaging content with no cultural framing needed -- oddly satisfying moments, striking nature/animal/food/craft visuals, the kind of thing anyone scrolling would stop for -- and (2) GK Legend Studio's Somali heritage and culture lane, but shot with the same punchy, arresting energy as lane 1, not slow or documentary-style.

Describe a single short video scene for an AI video generator to create -- vivid, specific, and describe what's happening in the very first moment. Also describe the sound: name the actual ambient sound, music, or noise happening in the scene (the video generator produces synced audio, so describing it gets you real sound, not a silent clip). One to three sentences, no hashtags, no titles, just the scene and its sound.`;

export async function writeVideoConceptWithAI() {
  const userPrompt = `Describe one new short video concept (about 10 seconds) with a first-second hook and real ambient sound described. Pick whichever of the two lanes (broad viral appeal, or GK Legend Studio's Somali heritage) feels freshest right now -- don't repeat the same lane every time.`;
  return await askAI(VIDEO_CONCEPT_SYSTEM_PROMPT, userPrompt);
}

const HISTORY_SYSTEM_PROMPT = `You write YouTube metadata for a faceless history channel that covers football history and world history (long-form videos, 5 to 30 minutes, often narrated overviews). Tone: clear, curious, storytelling -- like a good documentary, never clickbait. Never invent a fact, figure, date or year; if you are not sure of something, leave it out. Base everything only on what the video's filename names.`;

// Title / description / tags for the history channel (src/historyChannel.js).
// Same AI route as GK captions (OmniRoute, then the Anthropic backup), so it
// falls back to a plain template in historyChannel.js if both are down.
export async function writeHistoryMetadataWithAI(filenameHint) {
  const userPrompt = `The video file is named: "${filenameHint}"

Write:
1. One YouTube title, 70 characters or fewer, leading with the specific subject.
2. A description: two or three opening sentences on what the viewer will learn, then two short paragraphs (2-4 sentences each). Plain sentences, no emoji, no headings.
3. 8 to 10 lowercase search tags.
4. Which playlist it belongs in: sports (football or any sport), somali (Somalia or Somali people), or world (anything else).

Respond in exactly this format, nothing else:
TITLE: <title>
DESCRIPTION: <description>
TAGS: <tag one, tag two, tag three>
TOPIC: <sports|somali|world>`;

  const text = await askAI(HISTORY_SYSTEM_PROMPT, userPrompt);
  const titleMatch = text.match(/TITLE:\s*(.+)/i);
  const descMatch = text.match(/DESCRIPTION:\s*([\s\S]+?)(?:\nTAGS:|$)/i);
  const tagsMatch = text.match(/TAGS:\s*(.+)/i);
  const topicMatch = text.match(/TOPIC:\s*(sports|somali|world)/i);
  if (!titleMatch || !descMatch) throw new Error('Could not parse AI response into title/description');
  return {
    title: titleMatch[1].trim().replace(/^"|"$/g, '').slice(0, 100),
    description: descMatch[1].trim(),
    tags: tagsMatch ? tagsMatch[1].split(',').map((t) => t.trim()).filter(Boolean) : [],
    topic: topicMatch ? topicMatch[1].toLowerCase() : undefined,
  };
}

// Which of Joe's EXISTING @PathFoundGK playlists a video belongs in (npm run organize-playlists).
// Returns the playlist number (1-based) or 0 for "none fits". The hints below are Joe's own words
// (4 Nov 2026): the Filmmaker / Visual Artist playlist holds the short clips, one playlist is for
// the heritage / classic music, one for the fashion (GK / Modern Legend collection).
export async function choosePlaylistWithAI({ title, description, minutes, playlists }) {
  const list = playlists.map((p, i) => `${i + 1}. ${p}`).join('\n');
  const userPrompt = `A YouTube video on a Somali heritage / music / fashion channel.
Title: "${title}"
Description (start): "${String(description || '').slice(0, 300)}"
Length: ${minutes.toFixed(1)} minutes

The channel's playlists:
${list}

Hints from the channel owner: short clips and visual art go in the "Filmmaker / Visual Artist" playlist; heritage and history in the "Heritage Archive"; Somali classic songs in "Golden Sounds"; rap in "Rap Revolution"; hip-hop/R&B/feel-good music in "Global Grooves"; fashion and the GK collection in "The Modern Legend Collection".
Pick the single best playlist number, or 0 if none fits. Respond with only the number.`;
  const text = await askAI('You sort YouTube videos into playlists. Answer with one number only.', userPrompt);
  const n = parseInt(String(text).match(/\d+/)?.[0] || '0', 10);
  return n >= 0 && n <= playlists.length ? n : 0;
}

// One short, specific question to pin under a new YouTube video, so viewers
// have something concrete to answer (comments fell 9% on PathFoundGK in the
// 28 days to 27 Sep 2026 while the comment was a generic "What did you
// think?"). Falls back to src/engagementQuestion.js's bank if AI is down.
export async function writeEngagementQuestionWithAI(title, caption) {
  const system = `You write the first comment under a GK Legend Studio YouTube video (Somali heritage, music, folklore and cinematic short videos). Write ONE short, warm question (under 20 words, 1 emoji) that viewers can answer in a few words -- about THIS video's subject, their own memories, or a choice between two things. No hashtags, no quotes, no "Drop a comment". Never invent Somali words.`;
  const user = `Video title: "${title}"\nCaption: "${(caption || '').slice(0, 300)}"\n\nWrite the question only.`;
  const text = await askAI(system, user);
  const line = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
  if (!line || line.length > 160) throw new Error('AI question unusable');
  return line.replace(/^["']|["']$/g, '');
}
