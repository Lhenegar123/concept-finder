// Cloudflare Worker: holds the Gemini key and finds moments in a YouTube video.
// Secrets to add in Cloudflare: GEMINI_KEY, PASSCODE. Optional KV binding: CACHE.
const SITE = 'https://lhenegar123.github.io';
const MODEL = 'gemini-3.8-flash';

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: {
  'Content-Type': 'application/json', 'Access-Control-Allow-Origin': SITE,
  'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' } });

const secs = t => String(t).split(':').reduce((a, n) => a * 60 + Number(n), 0);

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return reply({});
    if (request.method !== 'POST') return reply({ error: 'POST only' }, 405);
    let b;
    try { b = await request.json(); } catch { return reply({ error: 'Bad request' }, 400); }
    if (!env.PASSCODE || b?.passcode !== env.PASSCODE) return reply({ error: 'Wrong team passcode' }, 401);
    const concept = String(b.concept || '').trim().toLowerCase().slice(0, 80);
    if (!/^[\w-]{11}$/.test(b.videoId || '') || !concept) return reply({ error: 'Need a video and a concept' }, 400);

    const cacheKey = b.videoId + '|' + concept;
    const saved = env.CACHE && await env.CACHE.get(cacheKey, 'json');
    if (saved) return reply({ moments: saved });

    const prompt = `Watch this video. Find moments from real UFC fights where this technique or concept is done exceptionally well: "${concept}". ` +
      'Only include live fight footage you can see. Skip gym instruction, drills, animations and talk without the action. ' +
      'Skip weak or unclear examples. ' +
      'Give start and end as MM:SS from the beginning of the video, with a short note on what happens. Return an empty list if there are none.';
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': String(env.GEMINI_KEY || '').replace(/\s/g, '') },
      body: JSON.stringify({
        contents: [{ parts: [{ file_data: { file_uri: 'https://www.youtube.com/watch?v=' + b.videoId } }, { text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'ARRAY', items: { type: 'OBJECT',
          properties: { start: { type: 'STRING' }, end: { type: 'STRING' }, note: { type: 'STRING' } },
          required: ['start', 'end', 'note'] } } }
      })
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) { const k = String(env.GEMINI_KEY || '').replace(/\s/g, ''); const msg = j?.error?.message || 'Gemini error ' + r.status; return reply({ error: r.status === 429 ? 'Free daily limit reached. Try again tomorrow.' : msg + (/api key|permission/i.test(msg) ? ` (saved key: ${k.length} characters, starts "${k.slice(0, 3)}")` : '') }, 502); }
    let list;
    try { list = JSON.parse(j.candidates[0].content.parts.map(p => p.text || '').join('')); } catch { list = null; }
    if (!Array.isArray(list)) return reply({ error: 'Gemini did not return a list. Try again.' }, 502);
    const moments = list.map(m => ({ start: secs(m.start), end: secs(m.end), note: String(m.note || '').slice(0, 120) }))
      .filter(m => m.start >= 0 && m.end >= m.start)
      .map(m => ({ ...m, end: Math.max(m.end, m.start + 3) }));
    if (env.CACHE && moments.length) await env.CACHE.put(cacheKey, JSON.stringify(moments));
    return reply({ moments });
  }
};
