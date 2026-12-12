# AI policy (ENG-2)

What AI may and may not make for videos produced with this framework. Source of truth: the user's binding
decisions in the channel-manager repo, `progress/decisions.md` (items 2, 8, 12) and open question O-22.
The release pack carries an "AI used" field taken from this file (REL-4).

| Use | Allowed? | Rule | Disclosure |
|---|---|---|---|
| Video frames (anything visible in the video) | **No** | Every frame is made by code. No AI video generation (Veo, Sora, Kling, Runway, Wan, ...). | - |
| Upscaling, frame interpolation | **No** | Not used (research: harmful for this content). | - |
| AI images inside the video | **No** | Only if the user says so later. | - |
| AI images for thumbnails | Yes | Free or local tools only; no paid cloud service unless the user says so. Thumbnail only, never in the video. | Follow each platform's rule for altered or synthetic content. |
| Voice (TTS) | Yes, local only | Local models (e.g. Kokoro, Chatterbox). Not used by the sim channel today. | Disclose synthetic voice where the platform asks. |
| Sound-effect models (e.g. Stable Audio Open) | **No, until the user decides** | Open question O-22; listed as `model:ai-sound-effects` (not allowed) in `registry/licences.json`. Procedural synthesis and licensed samples only. | - |
| Coding agents (Claude Code etc.) writing the code, scene specs, titles, descriptions | Yes | Agent-written text is reviewed by the user before upload. Quality checks: automatic checks plus the user's own review, never agent judgement alone (decision 28). | Not needed: the video itself is code-made. |

Rules for agents:
- A new asset (font, sample, music, model, library) needs a record in `registry/licences.json` before it is used
  in a render. `npm run licences -- --check` must pass (unknown or "no" blocks).
- Any AI tool not in the table above is not allowed until the user adds it here.
