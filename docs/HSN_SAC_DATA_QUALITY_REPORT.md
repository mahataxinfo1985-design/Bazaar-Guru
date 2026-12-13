# Bazaar-Guru: HSN_SAC.xlsx Data Quality Report

**Source File:** `HSN_SAC.xlsx` (`SHA-256: 051108e31063f1ef0d6dfb005a622bcc848878fa2d94fae51a73e67f8916871e`)

## Summary

- **`HSN_MSTR`:** 21,935 rows scanned, **0 duplicates**, **0 empty codes**, **21 data-quality warnings**.
- **`SAC_MSTR`:** 681 rows scanned, **0 duplicates**, **0 empty codes**, **0 data-quality warnings**.

No descriptions were fabricated, altered, or interpolated for any row.

## Detailed Findings in `HSN_MSTR`

### 1. Formula Error Resulting in Missing Description (`1` row)
- **Excel Row `10762` | `HSN_CD`: `52083110`**
  - Cell `B10762` in `HSN_MSTR` contains a broken Excel formula (`t: 'e'`, raw formula `'--- LUNGI'`, evaluated display value `'#NAME?'`).
  - **Handling:** Stored with `description = NULL` in `hsn_master` and logged as `FORMULA_ERROR_DESCRIPTION`.

### 2. Placeholder `"-"` Descriptions (`20` rows)
The following 20 valid HSN entries contain literal `"-"` in `HSN_Description` and are preserved verbatim with `PLACEHOLDER_DESCRIPTION` warnings:
- Row `1002`: `0503`
- Row `2271`: `1402`
- Row `2490`: `1519`
- Row `3047`: `22082020`
- Row `3048`: `22082090`
- Row `3053`: `22083010`
- Row `3058`: `22083020`
- Row `3059`: `22083030`
- Row `3060`: `22083090`
- Row `3066`: `22084010`
- Row `3069`: `22084020`
- Row `3073`: `22085010`
- Row `3077`: `22085020`
- Row `3080`: `22085093`
- Row `3084`: `22087010`
- Row `3087`: `22087020`
- Row `3091`: `22089010`
- Row `3095`: `22089020`
- Row `3096`: `22089090`
- Row `4516`: `2851`

### 3. Codes Containing Internal Whitespace (`2` rows)
The following codes contain an embedded space in `HSN_CD` and are preserved verbatim as strings (surrounding trim only):
- Row `3193`: `'2307 00'`
- Row `3394`: `'2514 00'`

### 4. Non-Standard Code Lengths (`7` rows)
While most HSN codes are 2, 4, 6, or 8 characters, 3 codes have length 5 and 4 entries have string length 7 (including the two `'XXXX 00'` entries above). All exact codes in `HSN_MSTR` are preserved and validated by exact table lookup rather than hardcoded length rejection.
