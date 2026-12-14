Extract structured JSON tables, clean Markdown, and downloadable Excel (`.xlsx`) workbooks from scanned or digital Vietnamese and multilingual PDFs. Built for financial statements, invoices, and customs declarations with **zero charge on failed jobs** and **up to 500 free-tier PDF pages per month** using Apify's free `$5` starter platform credit.

## Key Capabilities

- **Vietnamese Diacritic & Layout Accuracy:** Preserves full Vietnamese tone marks (`ă, â, đ, ê, ô, ơ, ư`) and multi-column row alignment across scanned and native PDFs.
- **Borderless Table Support:** Toggle `borderless: true` for invoices, bank statements, and financial tables without visible cell borders.
- **Multiple Formats in One Call:** Returns `tables_json`, `tables_markdown`, and an HMAC-signed `xlsx_url` ready for Excel or Google Sheets.
- **Standby & Batch Modes:** Supports both standard Apify Actor runs and low-latency **Standby Server Mode** (`POST /run`, `GET /health`).
- **Limited Permissions Ready:** Configured for **Limited Permissions** in Apify Console for full `mcp.apify.com` discoverability.

## Pricing

This Actor uses **Pay-Per-Event (PPE)** pricing: **`$0.01` USD per PDF page processed** (`pdf-page-processed`, clamped `1` to `10` pages per document). Invalid inputs and failed gateway jobs are **never charged**.

### How much does it cost to extract Vietnamese PDF tables?

| Plan / Usage Tier | Monthly Apify Credit / Volume | Effective Rate | Estimated Pages Covered |
| --- | --- | --- | --- |
| **Free Tier** | `$5.00` Apify Starter Credit | `$0.01 / page` | Up to 500 free pages/month |
| **Bronze** | ~2,000 pages/month (`$20.00`) | `$0.01 / page` | ~2,000 PDF pages |
| **Silver** | ~10,000 pages/month (`$100.00`) | `$0.01 / page` | ~10,000 PDF pages |
| **Gold** | ~40,000+ pages/month (`$400.00+`) | `$0.01 / page` (volume API plans available) | ~40,000+ PDF pages |

### Billing Rules

- Each completed PDF charges exact detected pages clamped between `1` and `10` (`Math.min(10, Math.max(1, pages))`).
- Non-HTTPS URLs, HTTP 4xx/5xx responses, and failed OCR jobs incur `$0.00`.

## Input Configuration

Provide a public `https://` URL pointing to a PDF file.

### Input JSON Example

```json
{
  "pdfUrl": "https://cdn.example.com/reports/bao-cao-tai-chinh.pdf",
  "borderless": false,
  "includeExcelUrl": true
}
```

### Input Fields

| Field | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `pdfUrl` | `string` | Yes | — | Public `https://` URL of the target PDF document. |
| `borderless` | `boolean` | No | `false` | Enable layout detection for tables without grid borders. |
| `includeExcelUrl` | `boolean` | No | `true` | Include signed temporary `.xlsx` download URL (`xlsx_url`). |

## Output Format

Each standard batch run pushes one item to the default Apify dataset, while Standby `POST /run` mode returns the JSON response directly over HTTP without writing to a shared dataset.

### Output JSON Example

```json
{
  "pdfUrl": "https://cdn.example.com/reports/bao-cao-tai-chinh.pdf",
  "borderless": false,
  "pages": 4,
  "tables_json": [
    {
      "page": 1,
      "rows": [
        ["Khoản mục", "Số tiền (VND)"],
        ["Doanh thu thuần", "1,250,000,000"]
      ]
    }
  ],
  "tables_markdown": "| Khoản mục | Số tiền (VND) |\n| --- | --- |\n| Doanh thu thuần | 1,250,000,000 |",
  "xlsx_url": "https://api.vietcodex.com/v1/artifacts/job_pdf_123/tables.xlsx?exp=1760000000&sig=...",
  "jobId": "job_pdf_123"
}
```

## Native n8n Integration

Connect an n8n **HTTP Request** node directly to the Apify Standby endpoint to parse invoices or financial PDFs into structured rows:

```json
{
  "method": "POST",
  "url": "https://vietcodex--vietnamese-pdf-table-ocr.apify.actor/run",
  "authentication": "genericCredentialType",
  "headers": {
    "Authorization": "Bearer YOUR_APIFY_API_TOKEN",
    "Content-Type": "application/json"
  },
  "body": {
    "pdfUrl": "={{ $json.pdfUrl }}",
    "borderless": true,
    "includeExcelUrl": true
  }
}
```

## Console Setup & MCP Indexing

- Set environment secret `VIETCODEX_APIFY_BRIDGE_KEY` (and optional `VIETCODEX_API_URL`, defaulting to `https://api.vietcodex.com`) in Actor settings before publishing.
- Enable **Limited Permissions** in Apify Console (`Settings -> Permissions -> Limited permissions`) so `mcp.apify.com` indexes this Actor for AI assistants.

## Related VietCodex Tools & APIs

| Tool / Platform | Use Case | Link |
| --- | --- | --- |
| **Video Hardsub SRT OCR** | Extract burned-in hardcoded subtitles from videos into `.srt` files | [vietcodex/video-hardsub-srt-ocr](https://apify.com/vietcodex/video-hardsub-srt-ocr) |
| **VietCodex Unified API** | Direct REST & MCP gateway for PDF tables, video OCR, audio stems & more | [https://api.vietcodex.com](https://api.vietcodex.com) |
