// Match the subject of the story, independently of the publisher, channel
// and tag. Anchor product aliases to names that identify the company.
export const brandCatalog = [
  ['Google', /Google|DeepMind|Gemini|Android|Pixel \d+|ChromeOS/iu],
  ['OpenAI', /OpenAI|Open AI|ChatGPT|GPT(?:[- ]?\d+[a-z]?)?|DALL[· -]E|Skydive(?=.*(?:Windows|macOS|ChatGPT|OpenAI))|Codex CLI/iu],
  ['Anthropic', /Anthropic|Claude(?! Monet| Debussy| Lévi-Strauss| Van Damme)|(?:Opus|Sonnet|Haiku) \d+\.\d+/iu],
  ['Microsoft', /Microsoft|Windows|Azure/iu],
  ['Apple', /Apple|iPhone|iPad|macOS|MacBook|iOS|AirPods|watchOS|Vision Pro/iu],
  ['Meta', /Meta|META|[Mm]eta AI|Llama[- ]?\d+|MetaQuest/u],
  ['NVIDIA', /NVIDIA|GeForce|RTX[ -]?\d{4}|CUDA/iu],
  ['xAI', /xAI|Grok/iu],
  ['DeepSeek', /DeepSeek/iu],
  ['Mistral', /Mistral|Codestral/iu],
  ['Perplexity', /Perplexity/iu],
  ['Hugging Face', /Hugging ?Face/iu],
  ['GitHub', /GitHub/iu],
  ['Cursor', /Cursor/u],
  ['Cohere', /Cohere/u],
  ['Alibaba', /Alibaba/iu],
  ['Qwen', /Qwen\d*/iu],
  ['ByteDance', /ByteDance/iu],
  ['Kimi', /Kimi(?! R[aä]ikk[oö]nen| Antonelli)|Moonshot AI/iu],
  ['MiniMax', /MiniMax|MINIMAX/u],
  ['Midjourney', /Midjourney/iu],
  ['Runway', /Runway/u],
  ['ElevenLabs', /Eleven ?Labs/iu],
  ['Adobe', /Adobe|Photoshop|Illustrator|Premiere Pro|After Effects/iu],
  ['Figma', /Figma/iu],
  ['YouTube', /YouTube/iu],
  ['Netflix', /Netflix/iu],
  ['Spotify', /Spotify/iu],
  ['TikTok', /TikTok/iu],
  ['Instagram', /Instagram/iu],
  ['WhatsApp', /WhatsApp/iu],
  ['Facebook', /Facebook/iu],
  ['Discord', /Discord/u],
  ['Reddit', /Reddit/iu],
  ['Telegram', /Telegram/iu],
  ['Twitch', /Twitch/u],
  ['Wikipedia', /Wikipedia/iu],
  ['Samsung', /Samsung|Galaxy (?:S\d+|Z Fold|Z Flip|Watch|Tab)/iu],
  ['Intel', /Intel|INTEL/u],
  ['AMD', /AMD|Ryzen|Radeon/iu],
  ['Qualcomm', /Qualcomm|Snapdragon/iu],
  ['Xiaomi', /Xiaomi|Redmi/iu],
  ['Huawei', /Huawei/iu],
  ['Tesla', /Tesla|Cybertruck/iu],
  ['SpaceX', /SpaceX|Starlink|Falcon 9|Falcon Heavy/iu],
  ['NASA', /NASA/iu],
  ['PlayStation', /PlayStation|PS[1-6](?: Pro)?/iu],
  ['Sony', /Sony/iu],
  ['Steam', /Steam/u],
  ['Epic Games', /Epic Games|Unreal Engine|Fortnite/iu],
  ['Ubisoft', /Ubisoft/iu],
  ['Riot Games', /Riot Games|League of Legends|Valorant/iu],
  ['Rockstar Games', /Rockstar Games|Grand Theft Auto|GTA [IVX\d]+/iu],
  ['EA', /EA|Electronic Arts/u],
  ['Roblox', /Roblox/iu],
  ['SEGA', /SEGA|Sega/u],
  ['Konami', /Konami/iu],
  ['Suno', /Suno/u],
  ['HBO', /HBO/iu],
  ['Amazon', /Amazon|AWS|Prime Video|Kindle/iu],
  ['Nintendo', /Nintendo/iu],
  ['Xbox', /Xbox/iu],
  ['Warner Bros.', /Warner Bros|Warner Brothers/iu]
].map(([name, pattern]) => ({
  name, id: name.toLowerCase().replace(/[^a-z]/g, ''),
  match: new RegExp('(?<![\\p{L}\\p{N}])(' + pattern.source + ')(?![\\p{L}\\p{N}])', pattern.flags)
}))

export function newsBrands(part, headline = part.title) {
  const { clip } = part
  const text = [headline, part.title !== headline && part.title, clip.model, clip.label, clip.detail,
    ...(clip.insights || []).flatMap(s => [s.title, s.text])].filter(Boolean).join('\n')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
  return brandCatalog.flatMap(({ id, name, match }) => {
    const index = text.search(match)
    return index < 0 ? [] : [{ id, name, index }]
  }).sort((a, b) => a.index - b.index).slice(0, 2)
}

export function brandIcons(part, headline) {
  const found = newsBrands(part, headline)
  if (!found.length) return
  const group = document.createElement('span')
  group.className = 'edition-brands'
  const ns = 'http://www.w3.org/2000/svg'
  for (const { id, name } of found) {
    const icon = document.createElementNS(ns, 'svg')
    icon.setAttribute('role', 'img')
    icon.setAttribute('aria-label', name)
    const title = document.createElementNS(ns, 'title')
    title.textContent = name
    const use = document.createElementNS(ns, 'use')
    use.setAttribute('href', '/news-brands.svg#' + id)
    icon.append(title, use)
    group.append(icon)
  }
  return group
}
