# FAQ assistant

Mission Control has an assistant that answers questions about AgentOS itself, from AgentOS's
own documentation, with sources. Open it with **Ask AgentOS** (bottom right of every screen),
the full view at **Help & FAQ → Ask AgentOS** (`#/help/ask`), or the button on the landing
site. Operators manage it under **Help & FAQ → Admin** (`#/help/admin`).

## How it answers

```
question -> intent -> (follow-up joined with the previous question) -> FAQ match? -> retrieval
         -> relevant enough? -> AI writes the answer from the passages (if available) -> cited?
         -> otherwise the best passage sentences, or "not in the docs"
```

| Step | What happens |
| --- | --- |
| Intent | Greetings, "open approvals" (a button to that screen), "plan a trip to Goa" (a button that opens the role's form with the goal filled in), "talk to a person" (sends the conversation to the operator's inbox), or a question. Nothing runs until you press the button. |
| Follow-ups | "and in demo mode?" or "does it work offline?" are searched together with your previous question. "This app", "the platform" and "here" are read as AgentOS. |
| FAQ fast path | A question that means the same as an FAQ (embedding similarity 0.80, or 0.72 when the full search agrees) gets that FAQ directly, with no model call. |
| Retrieval | Hybrid: BM25 keyword ranking plus semantic similarity (fastembed, `BAAI/bge-small-en-v1.5`), fused by reciprocal rank. Passages below the relevance threshold (similarity 0.55) are not used. |
| AI answer | When a model and the assistant's budget are available, the model writes 1 to 5 sentences from the retrieved passages only and must cite them. An answer that cites nothing it was given is discarded. |
| Extractive | No model (demo, budget used, provider down, uncited answer): the most relevant sentences of the best passage, labelled "From the docs". |
| Unknown | Nothing relevant: "I couldn't find that in the AgentOS documentation, so I won't guess." The question is listed for the operator under Unanswered. |

Every answer says how it was made (From the FAQ, AI answer from the docs, From the docs, Not
in the docs) and shows its sources: FAQ and role sources open the right screen; doc sources
show the passage.

## Knowledge

`README.md`, every `docs/*.md` (not `docs/reviews/`), the 9 role manifests, the built-in FAQ
(`docs/faq.md`, generated from the in-app FAQ), FAQs operators add, and Markdown or text
documents they upload (5 MB each). Markdown is split by heading into passages of up to 320
words with overlap. Vectors are cached in `.agentos/assistant-vectors.sqlite3` by content, so
rebuilds only embed what changed. Keyword search is ready at once; semantic search is added
in the background (about 30 seconds the first time, then from cache).

## The avatar

An original Norse "god of mischief" trickster, drawn from mythology rather than any film or
comic design: a pale sculpted face, dark swept-back hair, a gold circlet with twisted
back-swept horns, glowing emerald eyes, arched brows (one raised, slyly), a smirk, a high green
collar with gold trim, orbiting rune rings, emerald sparks and a rune-lit stone pedestal. It
is procedural (no model or texture downloads), rendered with Babylon.js and animated with GSAP.
Its state comes from the app, in this order:

| State | When | What he does |
| --- | --- | --- |
| Listening | the microphone is on | leans in, eyes widen, mouth and runes follow your voice level |
| Thinking | a question is in flight | leans back, eyes brighten and glance up, runes spin fast |
| Speaking | an answer is streaming in, or being read aloud | the mouth follows the speech |
| Success / Error | a moment after an answer / after a failure or an unanswerable question | a gold flash and a wider smirk / red runes, a frown and a shake |
| Greeting | the assistant was just opened | a bow, a burst of sparks, the full smirk |
| Idle | otherwise | a slow float, a blink now and then, the sly raised brow |

With Performance mode on, no WebGL, reduced motion, or any 3D error, a 2D trickster with the
same states is shown instead.

### Your own 3D model

Put a rigged `.glb` in `.agentos/avatars/` (the newest one is used; up to 150 MB) or set
`AGENTOS_ASSISTANT_AVATAR` to its path, and restart the backend. It replaces the trickster
everywhere, served from `/assistant/avatar-model`. The same states drive the model's own
skeleton (Mixamo-style bone names: `Head`, `Neck`, `Spine2`, `LeftArm`, `RightArm`): the head
follows the pointer and the hands gesture through every finger joint: a wave to greet, a
cupped hand to listen, an index finger raised beside the head to think, a thumbs-up on
success and a shrug on an error. While answering, it moves through a repertoire every couple
of seconds (palms up presenting, pointing, a wide open sweep, framing an idea, a hand on the
chest, a closed-hand emphasis), with beats, lifts and finger spreads riding on the speech. It speaks like the built-in avatar: while an answer is read aloud
(ElevenLabs or the browser voice) the head nods and its emissive parts (eyes, lights, an arc
reactor) pulse with the speech's real loudness. A mouth is added to the face where the
model has none to move (a helmet, say): its place is found from the model's geometry (the front
of the head, below the eyes), and it opens and closes with the loudness of the audio.

- Lighting is a studio environment built in code; nothing but the model is downloaded.
- The model's glTF credits (`asset.extras`: title, author, license, source) are shown under it,
  as CC BY and similar licences require. You are responsible for having the right to use the
  model and any character or trademark it depicts.
- Large models load slowly: re-encode textures to 2048 px JPEG first (a 187 MB Sketchfab
  download became 40 MB). If the model fails to load, the trickster is shown. The Babylon.js scene is a separate, lazily loaded part of the
app (about 330 KB compressed), fetched only when the assistant opens in 3D; rendering pauses
while the page is hidden.

## Voice

- **Ask by voice** (microphone button): the browser's Web Speech API with live transcription;
  the browser asks for microphone access. Supported in Chrome, Edge and Safari; the button is
  hidden elsewhere. Some browsers send the audio to their own speech service.
- **Read answers aloud** (toggle under the input) speaks every answer:
  - **ElevenLabs** when `ELEVENLABS_API_KEY` is set in `.env` (live mode only): a stock voice
    (default "Daniel", a deep, authoritative British male), synthesised by the server so the key
    never reaches the browser. The mouth follows the audio's real loudness. If ElevenLabs fails
    (quota, network), the browser voice takes over.
  - Otherwise the browser's own voice, tuned lower and slower (a British English male voice where
    the browser has one); the mouth follows word boundaries.
  - Interrupt with **Stop speaking**, by asking again, or by closing the panel.
- Offline demo mode never sends text to ElevenLabs.

## Admin (operator role)

Usage (questions, conversations, model calls, median reply time, helpful rate, questions per
day, most asked, how answers were made), unanswered questions (turn one into an FAQ in one
click), your FAQs (add, edit, delete), documents (upload, delete), rebuild the index, and
conversations. Viewers can ask but not administer; the API enforces it.

## Setup and configuration

| Setting | What it does |
| --- | --- |
| `pip install -e "./backend[assistant]"` | Installs fastembed for semantic search. Without it, keyword search and the FAQ fast path still work. The model (about 65 MB) downloads on first use into `.agentos/fastembed`. |
| `AGENTOS_ASSISTANT_EMBEDDINGS=0` | Turns semantic search off (keyword search only). |
| `AGENTOS_MODEL_PROVIDER`, `AGENTOS_MODEL`, keys | The same model the roles use (Groq, OpenRouter or Ollama). Keys stay in `.env` on the server. |
| `agentos assistant-model` | Creates the assistant's own model budget (26 requests, its own policy file in `.agentos/assistant-model/`), so FAQ chat never spends Developer, Creator or Student requests. Run from the `AgentOS-main` folder with the backend stopped: `.venv-runtime\Scripts\python.exe -m agentos assistant-model --days 30 --spend-control "how spending is capped"`. Without it, answers are extractive. |
| `AGENTOS_ASSISTANT_POLICY`, `AGENTOS_ASSISTANT_LEDGER` | Optional paths for that policy and ledger. |
| `ELEVENLABS_API_KEY` | Speaks answers with ElevenLabs (live mode). Your key from elevenlabs.io; its plan's character quota applies. |
| `ELEVENLABS_VOICE_ID` | Optional: another voice from your ElevenLabs account (default: the stock voice "Daniel"). Use only voices you have the rights to; never a clone of a real person without their consent. |
| `ELEVENLABS_MODEL_ID` | Optional: the ElevenLabs model (default `eleven_turbo_v2_5`). |
| `AGENTOS_ASSISTANT_AVATAR` | Optional: path to your own `.glb` avatar (default: the newest in `.agentos/avatars/`). |

In offline demo mode the assistant never calls a model; its conversations are stored apart in
`.agentos/demo/assistant.sqlite3` (live: `.agentos/assistant.sqlite3`).

## API

| Method | Path | Who |
| --- | --- | --- |
| POST | `/assistant/ask` (`{message, conversation_id?}`, Server-Sent Events: `status`, `token`, `done`, `error`) | anyone |
| GET | `/assistant/status`, `/assistant/suggestions`, `/assistant/faqs` | anyone |
| GET | `/assistant/avatar-model` (your `.glb`; 404 when there is none) | anyone |
| POST | `/assistant/feedback`, `/assistant/handoff` | anyone |
| POST | `/assistant/speak` (`{text}` → `audio/mpeg`; 409 when the browser voice should be used) | anyone |
| POST, PUT, DELETE | `/assistant/faqs`, `/assistant/faqs/{id}` | operator |
| GET, POST, DELETE | `/assistant/documents`, `/assistant/documents/{id}` | operator |
| POST | `/assistant/index/rebuild` | operator |
| GET | `/assistant/conversations`, `/assistant/conversations/{id}`, `/assistant/unanswered`, `/assistant/analytics` | operator |
| POST | `/assistant/unanswered/{id}/resolve` | operator |

Limits: 20 questions a minute per client, 1,000 characters a question, the last 6 turns as
context, uploads `.md` or `.txt` up to 5 MB.

## Limitations

- Answers are only as good as the docs; the assistant does not read your missions or data.
- The answer is generated first and then streamed in short pieces; it is not token-by-token
  generation from the model.
- The built-in avatar is procedural and stylised. A custom model moves its head, spine and arms
  and pulses its lights with speech; there is no Rive animation or viseme lip-sync.
- ElevenLabs speech is generated per answer (not streamed), so long answers take a moment to start.
- No PDF or Word uploads (Markdown and text only).
- Server-side speech-to-text is not implemented; listening uses the browser.
- Rate limits are per server process and reset on restart.
