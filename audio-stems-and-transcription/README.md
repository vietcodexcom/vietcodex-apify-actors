Separate vocals & instrumentals (`2stems` or `4stems` via Demucs) or transcribe multilingual speech (Vietnamese, Chinese, English, auto) into clean text, `.srt`, `.vtt`, and timestamped JSON using **Vietcodex GPU API** — with **zero charge on failed jobs** and up to **166 free transcription minutes/month** on Apify's `$5` starter credit.

## Key Capabilities

- **Two High-Demand Workflows in One Actor:**
  - `transcribe` (**`$0.03 / min`**): Multilingual speech-to-text (Whisper / FunASR) outputting text, `.srt`, `.vtt`, and timestamped JSON segments.
  - `separate_stems` (**`$0.06 / min`**): AI vocal/instrumental (`2stems`) or vocals/drums/bass/other (`4stems`) separation via Demucs with signed download URLs.
- **Standby & Batch Modes:** Supports both standard Apify Actor runs and low-latency **Standby Server Mode** (`POST /run`, `GET /health`) for AI agents and n8n workflows.
- **Strict Billing Safety:** Only charges after the job reaches `DONE`. Invalid URLs and failed jobs cost `$0.00`.

## Pricing (Pay-Per-Event)

| Event | Mode | Rate | Covered by `$5` Apify Free Credit |
| :--- | :--- | ---: | ---: |
| `audio-minute-transcribed` | `transcribe` | `$0.03 / rounded-up min` | ~166 minutes / month |
| `audio-minute-separated` | `separate_stems` | `$0.06 / rounded-up min` | ~83 minutes / month |

## Input Example

```json
{
  "audioUrl": "https://cdn.example.com/audio/podcast-clip.mp3",
  "mode": "separate_stems",
  "stems": "2stems"
}
```

## Related Vietcodex Tools & APIs

| Tool / Platform | Use Case | Link |
| :--- | :--- | :--- |
| **Video Hardsub SRT OCR** | Extract burned-in hardcoded subtitles from videos into `.srt` files | [vietcodex/video-hardsub-srt-ocr](https://apify.com/vietcodex/video-hardsub-srt-ocr) |
| **Vietnamese PDF Table OCR** | Extract scanned/digital Vietnamese PDF tables to JSON, Markdown & Excel | [vietcodex/vietnamese-pdf-table-ocr](https://apify.com/vietcodex/vietnamese-pdf-table-ocr) |
| **Vietcodex Unified API & Console** | Direct REST & MCP gateway (200 free starter credits) | [https://api.vietcodex.com/console](https://api.vietcodex.com/console) |
