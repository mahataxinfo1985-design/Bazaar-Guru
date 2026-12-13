# HSN Master Dataset Source, Version & Coverage Report

**Current Dataset Version:** `CBIC-GST-CORE-2026.1`  
**Source:** CBIC GST Tariff Schedule (WCO HS Chapters 01–98 + SAC Chapter 99 & Core 4/6/8-digit Tariff Headings)  
**Full 8-Digit Customs Tariff Loaded:** **No** (`fullTariffLoaded: false`)

---

## 1. Current Dataset Coverage

- **Total Authoritative Records Seeded:** `222` verified records:
  - **Chapters (`2-digit`):** All `98` official WCO / Indian Customs chapters (`01`–`98`, skipping reserved `77`) + Chapter `99` (`SAC — All Services`).
  - **Headings (`4-digit`), Subheadings (`6-digit`), & Tariff Items (`8-digit`):** `95` verified common commercial GST goods headings (agriculture, dairy, food, salt, cement, fuels, pharmaceuticals, plastics, rubber `4016`/`40169320`, textiles, footwear, metals, machinery `8471`/`84713010`, electronics `8517`, vehicles, furniture) + `28` official Services Accounting Codes (`9954`–`9997`, IT `998313`/`998314`, accounting `998222`).

> **Honesty & Coverage Disclosure:**  
> Bazaar-Guru does **not** claim comprehensive coverage of the complete ~12,000–20,000 8-digit Indian Customs Tariff Schedule in this repository bundle. Only authentic, verified classification descriptions are loaded by default. Any 6-digit or 8-digit code not present in the database is strictly rejected on new creates until an official CBIC CSV/JSON tariff dump is imported.

---

## 2. Loading the Complete Official 8-Digit CBIC Dataset

An official CBIC HSN/SAC CSV or JSON file (`code,description,codeType,effectiveFrom,effectiveTo,isActive`) can be ingested at any time via either:

1. **CLI Loader Script:**
   ```bash
   npx tsx scripts/import_hsn_dataset.ts --file path/to/cbic_hsn_full.csv --version CBIC-2026-Q4 --source "CBIC Official Gazette"
   ```
2. **Authenticated REST Endpoint:**
   `POST /api/hsn/import` with `{ content, format: "csv" | "json", datasetVersion, source }`.

Both mechanisms automatically parse hierarchy (`chapter`, `heading`, `subheading`, `tariffItem`, `parentCode`), reject malformed entries, and update `/api/hsn/stats` cleanly.
