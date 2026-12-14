Extract burned-in (hardcoded) subtitles from MP4, Douyin, TikTok, Bilibili, and Reels videos into clean, time-synced `.srt` files using OCR. Powered by VietCodex multi-engine subtitle recognition with **zero charge on failed jobs** and **up to ~62 free-tier video minutes per month** using Apify's free `$5` starter platform credit.

## Key Capabilities

- **True Hardsub OCR:** Extracts text rendered directly into video pixels (not soft-muxed subtitle tracks) across Chinese (`zh`), Vietnamese (`vi`), English (`en`), or `auto` detection.
- **Standby & Batch Modes:** Supports both standard Apify Actor runs and low-latency **Standby Server Mode** (`POST /run`, `GET /health`) for real-time AI agents and MCP clients.
- **Strict Billing Safety:** Validates your HTTPS `videoUrl` before any remote call and only triggers Pay-Per-Event billing after OCR completes successfully (`DONE`).
- **Limited Permissions Ready:** Designed for **Limited Permissions** in Apify Console so it is discoverable and callable via `mcp.apify.com` and AI agent workflows.

## Pricing

This Actor uses **Pay-Per-Event (PPE)** pricing: **`$0.08` USD per rounded-up video minute** (`video-minute-processed`, minimum 1 minute per completed video). Failed, timed-out, or invalid requests are **never charged**.

### How much does it cost to extract burned-in subtitles?

| Plan / Usage Tier | Monthly Apify Credit / Volume | Effective Rate | Estimated Minutes Covered |
| --- | --- | --- | --- |
| **Free Tier** | `$5.00` Apify Starter Credit | `$0.08 / min` | ~62 free video minutes/month |
| **Bronze** | ~250 minutes/month (`$20.00`) | `$0.08 / min` | ~250 video minutes |
| **Silver** | ~1,250 minutes/month (`$100.00`) | `$0.08 / min` | ~1,250 video minutes |
| **Gold** | ~5,000+ minutes/month (`$400.00+`) | `$0.08 / min` (custom enterprise API available) | ~5,000+ video minutes |

### Billing Rules

- A `45`-second clip is rounded up to `1` minute (`$0.08`).
- A `135`-second clip (`2m 15s`) is rounded up to `3` minutes (`$0.24`).
- Non-HTTPS URLs, HTTP 4xx/5xx errors, and failed OCR jobs incur `$0.00`.

## Input Configuration

Provide a public `https://` URL to the video file.

### Input JSON Example

```json
{
  "videoUrl": "https://cdn.example.com/clips/douyin-sample.mp4",
  "language": "auto",
  "maxChargeUsd": 2.0
}
```

### Input Fields

| Field | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `videoUrl` | `string` | Yes | — | Public `https://` URL of the MP4/video file. |
| `language` | `string` | No | `"auto"` | Subtitle language hint: `auto`, `zh`, `vi`, or `en`. |
| `maxChargeUsd` | `number` | No | `2.0` | Advisory USD cap hint (`>= 0.08`). |

## Output Format

Each standard batch run pushes one structured item to the default Apify dataset, while Standby `POST /run` mode returns the JSON object directly in the HTTP response without writing to a shared dataset.

### Output JSON Example

```json
{
  "videoUrl": "https://cdn.example.com/clips/douyin-sample.mp4",
  "language": "zh",
  "durationSec": 135,
  "numSegments": 42,
  "srt": "1\n00:00:01,100 --> 00:00:03,400\n你好世界\n",
  "jobId": "job_9f4b2c10"
}
```

## Native n8n Integration

Use an n8n **HTTP Request** node pointing at the Actor's Apify Standby endpoint (or the official Apify n8n node) to extract subtitles inside automated video-translation pipelines:

```json
{
  "method": "POST",
  "url": "https://vietcodex--video-hardsub-srt-ocr.apify.actor/run",
  "authentication": "genericCredentialType",
  "headers": {
    "Authorization": "Bearer YOUR_APIFY_API_TOKEN",
    "Content-Type": "application/json"
  },
  "body": {
    "videoUrl": "={{ $json.videoUrl }}",
    "language": "auto"
  }
}
```

## Console Setup & MCP Indexing

- Set environment secret `VIETCODEX_APIFY_BRIDGE_KEY` (and optional `VIETCODEX_API_URL`, defaulting to `https://api.vietcodex.com`) in Actor settings before publishing.
- Enable **Limited Permissions** in Apify Console (`Settings -> Permissions -> Limited permissions`) so this Standby Actor is indexed on `mcp.apify.com` and compatible with zero-trust AI agent integrations.

## Related VietCodex Tools & APIs

| Tool / Platform | Use Case | Link |
| --- | --- | --- |
| **Vietnamese PDF Table OCR** | Extract scanned/digital Vietnamese PDF tables to JSON, Markdown & Excel | [vietcodex/vietnamese-pdf-table-ocr](https://apify.com/vietcodex/vietnamese-pdf-table-ocr) |
| **VietCodex Unified API** | Direct REST & MCP gateway for video OCR, PDF tables, audio stems & more | [https://api.vietcodex.com](https://api.vietcodex.com) |
