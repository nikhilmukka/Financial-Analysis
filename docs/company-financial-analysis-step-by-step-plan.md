# Company Financial Analysis Step-by-Step Plan

## 1. Product Direction

The website is being pivoted from personal bank statement analysis to a company-focused research workspace.

The product goal is:

- analyze company results, annual reports, presentations, and exchange disclosures
- help understand the current financial situation of a company
- identify positives and negatives
- compare the company with its peers
- organize source documents and analyses in one place

The primary focus for now is:

- Indian listed companies

The supporting source types will be:

- quarterly results
- yearly results
- annual reports
- investor presentations
- exchange announcements
- company investor-relations pages

## 2. What The Product Should Do

The product should answer these questions:

1. What is happening in the company right now?
2. What improved this quarter or year?
3. What deteriorated this quarter or year?
4. What is management signaling?
5. How does the company compare with peers?
6. What should the user monitor next?

The product should not feel like a filing storage tool.

Source documents are supporting evidence, not the core user experience.

## 3. Product Modules

### 3.1 Coverage Universe

The user should be able to:

- add companies
- assign sector
- assign exchange
- assign peer group
- define peer tickers
- save coverage notes

### 3.2 Source Collection

The system should be able to:

- search for official company result documents
- save result documents locally in the project data folder
- allow manual source links when auto-search is not sufficient

### 3.3 Company Analysis

For each company, the system should generate:

- company summary
- positives
- negatives
- watch items
- key metrics summary
- overall interpretation

### 3.4 Peer Comparison

For each company, the system should compare:

- growth
- profitability
- balance-sheet quality
- management commentary tone
- strengths versus peers
- weaknesses versus peers

### 3.5 Review Dashboard

The main company page should show:

- latest sources
- latest analysis
- peer comparison
- current research view

## 4. Agent Architecture

We want three agents or agent-like workflows.

### Agent 1: Source Retrieval Agent

Purpose:

- search and save source documents for a company

Responsibilities:

- accept company name and ticker
- find official source links
- prioritize trusted sources
- download or save the source locally
- store metadata in the database

Preferred source order for India:

1. NSE
2. BSE
3. Company investor-relations pages
4. Annual report / presentation pages

Outputs:

- local saved file path
- source URL
- source type
- period label
- filing/result date

### Agent 2: Company Analysis Agent

Purpose:

- analyze the company’s source material and describe the current financial situation

Responsibilities:

- read the latest company source documents
- summarize the company’s current position
- produce positives
- produce negatives
- produce watch items
- identify key metrics or trends

Outputs:

- structured JSON analysis
- company summary
- positives
- negatives
- watch items
- key metrics
- overall view

### Agent 3: Peer Comparison Agent

Purpose:

- compare the target company against its peers

Responsibilities:

- load analyzed source material of peer companies
- compare the company against peer analyses
- identify where it is stronger
- identify where it is weaker
- produce a comparison verdict

Outputs:

- strengths versus peers
- weaknesses versus peers
- peer highlights
- overall verdict

## 5. Current Build Status

What is already done:

- project cloned and running locally
- old personal bank statement flow inspected
- database expanded with company, filing, and peer comparison tables
- backend pivoted toward company records and source-document workflows
- first dashboard UI created around company analysis
- placeholder source-fetch flow currently exists

What is still incomplete:

- Indian-source retrieval logic is not yet correct
- old legacy retail-analysis code paths still exist conceptually in the project history
- result-source extraction needs to be rebuilt for India
- peer comparison needs deeper data-quality handling
- document parsing for PDFs is not yet production-ready
- UI still needs refinement to feel like a serious financial research product

## 6. Step-by-Step Build Plan

### Phase 1: Product Structure Cleanup

Goal:

- fully align the app with the company-analysis product

Steps:

1. Replace any remaining retail or personal-finance language.
2. Clean up the homepage and company dashboard wording.
3. Remove or repurpose obsolete pages if they are no longer relevant.
4. Keep the UI centered on company situation, not document upload mechanics.

Success criteria:

- no retail banking language remains in the visible product
- homepage clearly describes company financial analysis

### Phase 2: India Source Retrieval Agent

Goal:

- build a reliable way to fetch source documents for Indian listed companies

Steps:

1. Define trusted source strategy for Indian companies.
2. Build company-source lookup for:
   - NSE
   - BSE
   - company investor-relations pages
3. Normalize source metadata:
   - source type
   - period
   - date
   - local file path
4. Save source documents under company-specific folders.
5. Add manual fallback entry for cases where automated retrieval fails.

Success criteria:

- user can choose a company and fetch meaningful source documents
- documents are saved locally and linked in the app

### Phase 3: Document Parsing

Goal:

- turn saved documents into text the LLM can analyze well

Steps:

1. Support HTML/text extraction first.
2. Add PDF text extraction.
3. Clean and normalize extracted text.
4. Store extracted text in the database.
5. Detect empty or low-quality parsing and show fallback warnings.

Success criteria:

- saved source documents can be converted to analysis-ready text

### Phase 4: Company Analysis Agent

Goal:

- produce useful company analysis from source documents

Steps:

1. Define strict LLM JSON output format.
2. Analyze latest result document set.
3. Generate:
   - company summary
   - positives
   - negatives
   - watch items
   - key metrics
   - overall view
4. Save analysis in the database.
5. Show analysis clearly on the company page.

Success criteria:

- every analyzed company shows a usable situation summary

### Phase 5: Peer Comparison Agent

Goal:

- compare company analyses against peer companies

Steps:

1. Ensure peer companies can be stored and analyzed first.
2. Load the latest analyzed source for each peer.
3. Compare focal company versus peer group.
4. Generate:
   - strengths vs peers
   - weaknesses vs peers
   - peer highlights
   - overall verdict
5. Save comparison results in the database.
6. Show the latest comparison in the company dashboard.

Success criteria:

- user can review how a company compares with peers without reading every source manually

### Phase 6: Dashboard UX Refinement

Goal:

- make the product feel professional and easy to use

Steps:

1. Improve page hierarchy and layout.
2. Make source documents secondary to the analysis.
3. Add clearer company cards and states.
4. Add loading, empty, and error states.
5. Refine colors and typography to suit a financial product.

Success criteria:

- the product looks like a research platform rather than an internal tool

### Phase 7: Research Workflow Enhancements

Goal:

- support practical analysis work beyond a basic demo

Possible additions:

- historical result timeline
- previous-quarter comparison
- management commentary extraction
- key metric trend cards
- watchlist
- company notes
- analysis export

Success criteria:

- users can use the product repeatedly as a research workspace

## 7. Immediate Next Build Order

This should be the exact next order:

1. Finish removing remaining old product language and obsolete page flows.
2. Rebuild source retrieval specifically for Indian listed companies.
3. Add robust source parsing for HTML and PDF.
4. Strengthen company analysis output.
5. Strengthen peer comparison.
6. Polish the dashboard UX.

## 8. Technical Notes

Current backend stack:

- Node.js
- Express
- SQLite
- OpenAI API

Current local storage strategy:

- company source documents stored under `data/company-filings`

Current key environment variables:

- `OPENAI_API_KEY`
- `OPENAI_MODEL`

Future likely additions:

- source-agent configuration
- scraping/parser settings
- file-processing limits

## 9. Risks And Constraints

### Source Availability Risk

Indian listed company result documents may be published in different formats and places.

Mitigation:

- start with trusted source priorities
- support manual URLs

### Parsing Quality Risk

PDFs and investor presentations may parse poorly.

Mitigation:

- prefer HTML/text where possible
- add parser fallback and quality checks

### LLM Reliability Risk

Model output may be generic if prompts are weak.

Mitigation:

- use strict structured output
- tie prompt strongly to source text

### Product Focus Risk

The app can drift into being a document manager.

Mitigation:

- keep current company situation and peer view as the primary output

## 10. Definition Of Success For This Pivot

The pivot is successful when:

1. A user can add an Indian listed company.
2. The system can save meaningful result-source documents.
3. The system can summarize the company’s current situation.
4. The system can compare the company with peers.
5. The UI feels like a company financial analysis product rather than a raw filing repository.

## 11. What We Should Build Next

The next concrete engineering task should be:

- replace the current U.S.-SEC-focused fetch logic with an Indian-company source retrieval workflow

That is the most important next step because the product now correctly describes Indian company financial analysis, but the source retrieval layer still needs to match that product direction.
